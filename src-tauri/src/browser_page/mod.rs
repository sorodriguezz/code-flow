//! The pages of «Navegador», driven from Rust: what the agents' browser tools act through, and what
//! the window's own panel of requests and console reads.
//!
//! # How a page is reached
//!
//! Every tab is a native child webview of the browser window (`browser_window.rs`). Its origin is the
//! site's, so the page cannot call the app — and must not be able to. The app reaches *into* it
//! instead: `Webview::eval_with_callback` runs a script in the page and hands back its value as JSON,
//! on macOS (WebKit) and Windows (WebView2) alike. Nothing listens in the page for the app.
//!
//! `agent.js` is injected at document start into every page the window opens (and again in front
//! of every call, idempotently): it records the page's requests and console, and gives the app
//! `__cfAgent` — a snapshot with a number for every control, click, type, key, scroll. A value that
//! is a promise is parked in the page and claimed by polling, since neither engine awaits one.
//!
//! # The log
//!
//! The page keeps its own last 400 requests and console lines; [`collect`] takes what changed since
//! the last time and keeps it here, per tab, across navigations (as Chrome's «Preserve log»), so a
//! form that posts and redirects still shows the post. It is taken when the panel polls and when an
//! agent asks — not on a timer, so a tab nobody looks at costs nothing.
//!
//! # What an agent may see
//!
//! The user's own sessions are in these pages. Everything handed to a model goes through
//! [`mask_for_model`]: credential headers, token-like query parameters and body fields, by structure
//! rather than by a list of known values, and then the log's general scrubber.

use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};
use tauri::{AppHandle, Manager};

pub mod tools;

/// The script every page gets — see the module note.
pub const AGENT_JS: &str = include_str!("agent.js");

/// How long one call into a page may take before it is given up on: a page that navigated away
/// mid-call never answers.
const CALL_TIMEOUT: Duration = Duration::from_secs(10);

/// Requests and console lines kept per tab, across navigations.
const KEPT: usize = 1000;

// ---- calls into a page -------------------------------------------------------------------------

pub(crate) fn page(app: &AppHandle, tab: u64) -> Result<tauri::Webview, String> {
    app.get_webview(&crate::browser_window::page_label(tab))
        .ok_or_else(|| format!("tab {tab} has no page open"))
}

/// Runs `js` in the tab and answers with the raw JSON the engine gave back.
async fn eval_raw(app: &AppHandle, tab: u64, js: String) -> Result<String, String> {
    let page = page(app, tab)?;
    let (tx, rx) = tokio::sync::oneshot::channel::<String>();
    let slot = Arc::new(Mutex::new(Some(tx)));
    page.eval_with_callback(js, move |raw| {
        if let Some(tx) = slot.lock().ok().and_then(|mut held| held.take()) {
            let _ = tx.send(raw);
        }
    })
    .map_err(|e| e.to_string())?;
    match tokio::time::timeout(CALL_TIMEOUT, rx).await {
        Ok(Ok(raw)) => Ok(raw),
        Ok(Err(_)) => Err("the page did not answer".to_string()),
        Err(_) => Err("the page did not answer within 10 s (it may have navigated away or be busy)".to_string()),
    }
}

/// The script that wraps an expression: the agent installed if it is not, the value returned as a
/// JSON string, an exception returned rather than thrown (WebView2 drops thrown ones).
pub(crate) fn wrap(expression: &str) -> String {
    format!(
        "(function(){{{AGENT_JS}\ntry{{var __cf_r=(function(){{return ({expression});}})();\
         if(__cf_r&&typeof __cf_r.then==='function'){{return JSON.stringify({{parked:window.__cfAgent.park(__cf_r)}});}}\
         return JSON.stringify({{ok:__cf_r===undefined?null:__cf_r}});}}\
         catch(e){{return JSON.stringify({{error:String((e&&e.message)||e)}});}}}})()"
    )
}

/// What the engine handed back, as the value the wrapped script returned. Both engines give the
/// JSON of the string the script returned, which is itself JSON.
pub(crate) fn unwrap_answer(raw: &str) -> Result<Value, String> {
    let raw = raw.trim();
    if raw.is_empty() || raw == "null" || raw == "undefined" {
        return Err("the page did not run it — it may still be loading, or the code has a syntax error".to_string());
    }
    let outer: Value = serde_json::from_str(raw).map_err(|e| format!("unreadable answer from the page: {e}"))?;
    let inner = match outer {
        Value::String(text) => serde_json::from_str(&text).map_err(|e| format!("unreadable answer from the page: {e}"))?,
        other => other,
    };
    if let Some(error) = inner.get("error").and_then(Value::as_str) {
        return Err(error.to_string());
    }
    Ok(inner)
}

/// Runs a JavaScript expression in the tab and answers with its value. A promise is awaited (up to
/// `wait`), by parking it in the page and claiming it until it settles.
pub async fn evaluate(app: &AppHandle, tab: u64, expression: &str, wait: Duration) -> Result<Value, String> {
    let answer = unwrap_answer(&eval_raw(app, tab, wrap(expression)).await?)?;
    if let Some(id) = answer.get("parked").and_then(Value::as_u64) {
        let deadline = Instant::now() + wait;
        loop {
            let slot = unwrap_answer(&eval_raw(app, tab, wrap(&format!("window.__cfAgent.claim({id})"))).await?)?;
            let slot = slot.get("ok").cloned().unwrap_or(Value::Null);
            if slot.get("done").and_then(Value::as_bool) == Some(true) {
                if let Some(error) = slot.get("error").and_then(Value::as_str) {
                    return Err(error.to_string());
                }
                return Ok(slot.get("result").cloned().unwrap_or(Value::Null));
            }
            if Instant::now() >= deadline {
                return Err(format!("the promise had not settled after {} s", wait.as_secs()));
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    }
    Ok(answer.get("ok").cloned().unwrap_or(Value::Null))
}

/// `__cfAgent.<method>(args…)` in the tab, with the arguments passed as JSON.
pub async fn agent(app: &AppHandle, tab: u64, method: &str, args: &[Value]) -> Result<Value, String> {
    let args = args.iter().map(Value::to_string).collect::<Vec<_>>().join(",");
    evaluate(app, tab, &format!("window.__cfAgent.{method}({args})"), CALL_TIMEOUT).await
}

// ---- the log -----------------------------------------------------------------------------------

#[derive(Default)]
struct TabLog {
    /// The document the page reported last — a new one is a navigation.
    doc: String,
    /// The page's own change counter, as of the last take.
    rev: u64,
    /// This store's change counter: what the panel asks "since".
    version: u64,
    /// Bumped by a clear, so a panel holding entries knows to drop them.
    epoch: u64,
    requests: Vec<Value>,
    console: Vec<Value>,
}

static LOGS: LazyLock<Mutex<HashMap<u64, TabLog>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

fn with_log<T>(tab: u64, f: impl FnOnce(&mut TabLog) -> T) -> T {
    let mut logs = LOGS.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    f(logs.entry(tab).or_default())
}

/// A tab went away, and its log with it.
pub fn forget(tab: u64) {
    if let Ok(mut logs) = LOGS.lock() {
        logs.remove(&tab);
    }
}

fn merge(list: &mut Vec<Value>, doc: &str, entries: &[Value], version: u64) {
    for entry in entries {
        let Some(id) = entry.get("id").and_then(Value::as_u64) else { continue };
        let key = format!("{doc}:{id}");
        let mut entry = entry.clone();
        if let Some(object) = entry.as_object_mut() {
            object.insert("key".into(), Value::String(key.clone()));
            object.insert("v".into(), json!(version));
            object.remove("rev");
        }
        match list.iter_mut().find(|held| held.get("key").and_then(Value::as_str) == Some(key.as_str())) {
            Some(held) => *held = entry,
            None => list.push(entry),
        }
    }
    if list.len() > KEPT {
        let extra = list.len() - KEPT;
        list.drain(..extra);
    }
}

/// Folds one `__cfDev.take` answer into the tab's log. `asked_since` is the rev it was taken with:
/// a new document restarts the page's counter, and then everything it has is new.
fn absorb(log: &mut TabLog, taken: &Value) -> bool {
    let doc = taken.get("doc").and_then(Value::as_str).unwrap_or_default().to_string();
    let rev = taken.get("rev").and_then(Value::as_u64).unwrap_or(0);
    let navigated = !doc.is_empty() && doc != log.doc;
    log.version += 1;
    let version = log.version;
    if navigated {
        if !log.doc.is_empty() {
            let url = taken.get("url").and_then(Value::as_str).unwrap_or_default();
            let marker = json!({"id": 0, "level": "navigation", "text": format!("Navigated to {url}"), "at": chrono::Utc::now().timestamp_millis()});
            merge(&mut log.console, &format!("{doc}-nav"), &[marker], version);
        }
        log.doc = doc.clone();
    }
    let empty = Vec::new();
    merge(&mut log.requests, &doc, taken.get("requests").and_then(Value::as_array).unwrap_or(&empty), version);
    merge(&mut log.console, &doc, taken.get("console").and_then(Value::as_array).unwrap_or(&empty), version);
    log.rev = rev;
    navigated
}

/// Takes what the tab's page recorded since the last time into its log.
pub async fn collect(app: &AppHandle, tab: u64) -> Result<(), String> {
    let since = with_log(tab, |log| log.rev);
    let taken = evaluate(app, tab, &format!("window.__cfDev.take({since})"), CALL_TIMEOUT).await?;
    let needs_all = with_log(tab, |log| absorb(log, &taken)) && since > 0;
    if needs_all {
        let taken = evaluate(app, tab, "window.__cfDev.take(0)", CALL_TIMEOUT).await?;
        with_log(tab, |log| absorb(log, &taken));
    }
    Ok(())
}

/// Empties the tab's log, here and in the page.
pub async fn clear(app: &AppHandle, tab: u64) {
    let _ = evaluate(app, tab, "window.__cfDev.clear()", CALL_TIMEOUT).await;
    with_log(tab, |log| {
        log.requests.clear();
        log.console.clear();
        log.epoch += 1;
        log.version += 1;
    });
}

/// The fields of a request the panel's list shows — headers and bodies stay here until a row is
/// opened ([`request_detail`]).
const LIST_FIELDS: &[&str] = &["key", "kind", "method", "url", "status", "statusText", "state", "type", "size", "duration", "at", "error", "v"];

fn light(entry: &Value) -> Value {
    let mut out = Map::new();
    for field in LIST_FIELDS {
        if let Some(value) = entry.get(*field) {
            out.insert((*field).to_string(), value.clone());
        }
    }
    Value::Object(out)
}

/// The requests and console of a tab, as the panel reads them: what changed after `since` (a
/// version this answered before), or everything when the log was cleared in between.
pub fn snapshot_for_panel(tab: u64, since: u64, epoch: u64) -> Value {
    with_log(tab, |log| {
        let reset = epoch != log.epoch;
        let after = if reset { 0 } else { since };
        let changed = |list: &Vec<Value>| list.iter().filter(|e| e.get("v").and_then(Value::as_u64).unwrap_or(0) > after).cloned().collect::<Vec<_>>();
        json!({
            "version": log.version,
            "epoch": log.epoch,
            "reset": reset,
            "requests": changed(&log.requests).iter().map(light).collect::<Vec<_>>(),
            "console": changed(&log.console),
        })
    })
}

/// One request in full, for the panel's detail pane.
pub fn request_detail(tab: u64, key: &str) -> Option<Value> {
    with_log(tab, |log| log.requests.iter().find(|e| e.get("key").and_then(Value::as_str) == Some(key)).cloned())
}

/// The tab's requests and console, for an agent: newest last, masked.
pub fn for_model(tab: u64) -> (Vec<Value>, Vec<Value>) {
    with_log(tab, |log| {
        let mut requests = log.requests.clone();
        let mut console = log.console.clone();
        for entry in requests.iter_mut().chain(console.iter_mut()) {
            mask_for_model(entry);
        }
        (requests, console)
    })
}

// ---- what a model may read ---------------------------------------------------------------------

/// A header, parameter or field name that carries a credential.
pub fn is_secret_name(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    const WORDS: &[&str] = &[
        "authorization", "cookie", "token", "secret", "password", "passwd", "pwd", "apikey", "api_key", "api-key", "session",
        "csrf", "xsrf", "signature", "credential", "private", "otp", "refresh", "bearer", "x-amz-security", "client_secret",
    ];
    WORDS.iter().any(|word| name.contains(word)) || name == "auth" || name == "key" || name == "code" || name == "sig"
}

const MASK: &str = "•••";

fn mask_object(value: &mut Value) {
    match value {
        Value::Object(object) => {
            for (key, field) in object.iter_mut() {
                if is_secret_name(key) && !field.is_object() && !field.is_array() {
                    *field = Value::String(MASK.into());
                } else {
                    mask_object(field);
                }
            }
        }
        Value::Array(items) => items.iter_mut().for_each(mask_object),
        _ => {}
    }
}

/// `a=1&token=x` with its secret parameters masked.
fn mask_query(query: &str) -> String {
    query
        .split('&')
        .map(|pair| match pair.split_once('=') {
            Some((name, _)) if is_secret_name(&url_decode(name)) => format!("{name}={MASK}"),
            _ => pair.to_string(),
        })
        .collect::<Vec<_>>()
        .join("&")
}

fn url_decode(text: &str) -> String {
    url::form_urlencoded::parse(format!("{text}=").as_bytes()).next().map(|(k, _)| k.into_owned()).unwrap_or_else(|| text.to_string())
}

fn mask_url(url: &str) -> String {
    let Ok(mut parsed) = url::Url::parse(url) else { return url.to_string() };
    if !parsed.username().is_empty() || parsed.password().is_some() {
        let _ = parsed.set_username(MASK);
        let _ = parsed.set_password(None);
    }
    if let Some(query) = parsed.query().map(str::to_string) {
        parsed.set_query(Some(&mask_query(&query)));
    }
    parsed.to_string()
}

fn mask_body(body: &str) -> String {
    let trimmed = body.trim_start();
    if trimmed.starts_with('{') || trimmed.starts_with('[') {
        if let Ok(mut parsed) = serde_json::from_str::<Value>(body) {
            mask_object(&mut parsed);
            return parsed.to_string();
        }
    }
    if body.contains('=') && !body.contains(char::is_whitespace) {
        return mask_query(body);
    }
    body.to_string()
}

/// A value that looks like a credential on its own, whatever it is called: one long word of
/// letters and digits (a token, a session id, a JWT), not a sentence, an address or JSON.
fn token_like(value: &str) -> bool {
    let value = value.trim();
    value.len() >= 20
        && !value.starts_with("http")
        && value.chars().all(|c| c.is_ascii_alphanumeric() || "-_.=+/%:".contains(c))
        && value.chars().any(|c| c.is_ascii_digit())
        && value.chars().any(|c| c.is_ascii_alphabetic())
}

fn masked_len(value: &str) -> String {
    format!("{MASK} ({} characters)", value.chars().count())
}

/// A stored value (localStorage, sessionStorage, IndexedDB) as a model may read it: masked whole
/// when its name or its shape says credential, its secret fields masked when it is JSON or a form.
pub fn mask_value(name: &str, value: &str) -> String {
    if is_secret_name(name) || token_like(value) {
        return masked_len(value);
    }
    crate::applog::scrub(&mask_body(value))
}

/// A cookie's value as a model may read it: a short word (a language, a theme, a flag) shows; a
/// cookie named like a credential, or long enough to be a session, shows only its length.
pub fn mask_cookie(name: &str, value: &str) -> String {
    if is_secret_name(name) || value.len() >= 16 || name.to_ascii_lowercase().contains("sid") {
        return masked_len(value);
    }
    crate::applog::scrub(value)
}

/// A request or console entry as it may reach a model — see the module note.
pub fn mask_for_model(entry: &mut Value) {
    let Some(object) = entry.as_object_mut() else { return };
    for headers in ["requestHeaders", "responseHeaders"] {
        if let Some(Value::Object(map)) = object.get_mut(headers) {
            for (name, value) in map.iter_mut() {
                if is_secret_name(name) {
                    *value = Value::String(MASK.into());
                }
            }
        }
    }
    if let Some(Value::String(url)) = object.get_mut("url") {
        *url = mask_url(url);
    }
    for body in ["requestBody", "responseBody", "text"] {
        if let Some(Value::String(text)) = object.get_mut(body) {
            *text = crate::applog::scrub(&mask_body(text));
        }
    }
}

// ---- screenshots -------------------------------------------------------------------------------

/// A capture as an image, to crop or stitch.
pub(crate) fn decode_image(png: &str) -> Result<image::DynamicImage, String> {
    use base64::Engine as _;
    let bytes = base64::engine::general_purpose::STANDARD.decode(png).map_err(|_| "the capture came back unreadable".to_string())?;
    image::load_from_memory(&bytes).map_err(|e| format!("the capture came back unreadable: {e}"))
}

/// An image as base64 and its type: PNG, or JPEG for a tall one (a whole page in PNG is megabytes).
pub(crate) fn encode_image(image: &image::DynamicImage, jpeg: bool) -> Result<(String, &'static str), String> {
    use base64::Engine as _;
    let mut out = std::io::Cursor::new(Vec::new());
    if jpeg {
        let rgb = image::DynamicImage::ImageRgb8(image.to_rgb8());
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 80).encode_image(&rgb).map_err(|e| e.to_string())?;
        Ok((base64::engine::general_purpose::STANDARD.encode(out.into_inner()), "image/jpeg"))
    } else {
        image.write_to(&mut out, image::ImageFormat::Png).map_err(|e| e.to_string())?;
        Ok((base64::engine::general_purpose::STANDARD.encode(out.into_inner()), "image/png"))
    }
}

/// The part of a capture that shows `box_` (CSS pixels of a viewport `inner_width` wide), clipped to
/// the capture — the capture may be at any scale.
pub(crate) fn crop_box(image: &image::DynamicImage, inner_width: f64, box_: (f64, f64, f64, f64)) -> Option<image::DynamicImage> {
    let scale = image.width() as f64 / inner_width.max(1.0);
    let (x, y, w, h) = box_;
    let left = (x * scale).max(0.0).floor() as u32;
    let top = (y * scale).max(0.0).floor() as u32;
    let right = (((x + w) * scale).ceil() as u32).min(image.width());
    let bottom = (((y + h) * scale).ceil() as u32).min(image.height());
    (right > left && bottom > top).then(|| image.crop_imm(left, top, right - left, bottom - top))
}

/// The visible part of the tab as a PNG, base64. macOS: WebKit's own snapshot of the view, at one
/// point per pixel (a Retina capture is four times the size and no clearer to a model). Windows:
/// WebView2's DevTools protocol, `Page.captureScreenshot`.
pub async fn screenshot(app: &AppHandle, tab: u64) -> Result<String, String> {
    let page = page(app, tab)?;
    let (tx, rx) = tokio::sync::oneshot::channel::<Result<String, String>>();
    let slot = Arc::new(Mutex::new(Some(tx)));
    capture(&page, slot)?;
    match tokio::time::timeout(CALL_TIMEOUT, rx).await {
        Ok(Ok(answer)) => answer,
        _ => Err("the page did not hand over an image".to_string()),
    }
}

type ShotSlot = Arc<Mutex<Option<tokio::sync::oneshot::Sender<Result<String, String>>>>>;

fn deliver(slot: &ShotSlot, answer: Result<String, String>) {
    if let Some(tx) = slot.lock().ok().and_then(|mut held| held.take()) {
        let _ = tx.send(answer);
    }
}

#[cfg(target_os = "macos")]
fn capture(page: &tauri::Webview, slot: ShotSlot) -> Result<(), String> {
    use base64::Engine as _;
    use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImage};
    use objc2_foundation::{NSDictionary, NSError, NSNumber};
    use objc2_web_kit::{WKSnapshotConfiguration, WKWebView};

    page.with_webview(move |platform| {
        // SAFETY: `inner` is the page's WKWebView, alive for the duration of this main-thread call;
        // the completion handler owns everything it touches.
        unsafe {
            let view: &WKWebView = &*(platform.inner() as *const WKWebView);
            let Some(mtm) = objc2::MainThreadMarker::new() else {
                deliver(&slot, Err("not on the main thread".into()));
                return;
            };
            let config = WKSnapshotConfiguration::new(mtm);
            let width = view.bounds().size.width;
            if width > 0.0 {
                config.setSnapshotWidth(Some(&NSNumber::new_f64(width)));
            }
            let handler_slot = slot.clone();
            let handler = block2::RcBlock::new(move |image: *mut NSImage, error: *mut NSError| {
                if image.is_null() {
                    let message = if error.is_null() { "no image".to_string() } else { (*error).localizedDescription().to_string() };
                    deliver(&handler_slot, Err(format!("the page could not be captured: {message}")));
                    return;
                }
                let image = &*image;
                let png = image
                    .TIFFRepresentation()
                    .and_then(|tiff| NSBitmapImageRep::imageRepWithData(&tiff))
                    .and_then(|rep| rep.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new()));
                match png {
                    Some(data) => deliver(&handler_slot, Ok(base64::engine::general_purpose::STANDARD.encode(data.to_vec()))),
                    None => deliver(&handler_slot, Err("the capture could not be encoded".into())),
                }
            });
            view.takeSnapshotWithConfiguration_completionHandler(Some(&config), &handler);
        }
    })
    .map_err(|e| e.to_string())
}

#[cfg(windows)]
fn capture(page: &tauri::Webview, slot: ShotSlot) -> Result<(), String> {
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows_core::HSTRING;

    page.with_webview(move |platform| {
        // SAFETY: COM calls on the webview's own thread, which `with_webview` runs this on.
        unsafe {
            let core = match platform.controller().CoreWebView2() {
                Ok(core) => core,
                Err(error) => {
                    deliver(&slot, Err(error.to_string()));
                    return;
                }
            };
            let handler_slot = slot.clone();
            let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |result, json: String| {
                let answer = result.map_err(|e| e.to_string()).and_then(|_| {
                    serde_json::from_str::<Value>(&json)
                        .ok()
                        .and_then(|v| v.get("data").and_then(Value::as_str).map(str::to_string))
                        .ok_or_else(|| "the capture came back empty".to_string())
                });
                deliver(&handler_slot, answer);
                Ok(())
            }));
            if let Err(error) = core.CallDevToolsProtocolMethod(&HSTRING::from("Page.captureScreenshot"), &HSTRING::from("{\"format\":\"png\"}"), &handler) {
                deliver(&slot, Err(error.to_string()));
            }
        }
    })
    .map_err(|e| e.to_string())
}

#[cfg(not(any(target_os = "macos", windows)))]
fn capture(_page: &tauri::Webview, _slot: ShotSlot) -> Result<(), String> {
    Err("capturing a tab is not available on this platform".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_answer_is_the_json_the_script_returned() {
        // As both engines hand it back: the JSON of the string the wrapper returned.
        let raw = serde_json::to_string(&json!({"ok": {"a": 1}}).to_string()).unwrap();
        assert_eq!(unwrap_answer(&raw).unwrap()["ok"]["a"], 1);
        let raw = serde_json::to_string(&json!({"error": "boom"}).to_string()).unwrap();
        assert_eq!(unwrap_answer(&raw).unwrap_err(), "boom");
        assert!(unwrap_answer("").is_err());
        assert!(unwrap_answer("null").is_err());
    }

    #[test]
    fn the_log_keeps_one_row_per_request_and_marks_navigations() {
        let mut log = TabLog::default();
        let first = json!({"doc": "d1", "rev": 2, "url": "https://a.dev/", "requests": [{"id": 1, "rev": 1, "state": "pending", "url": "https://a.dev/api"}], "console": []});
        absorb(&mut log, &first);
        let done = json!({"doc": "d1", "rev": 3, "url": "https://a.dev/", "requests": [{"id": 1, "rev": 3, "state": "done", "status": 200}], "console": []});
        absorb(&mut log, &done);
        assert_eq!(log.requests.len(), 1);
        assert_eq!(log.requests[0]["state"], "done");
        let since = log.version;
        let next = json!({"doc": "d2", "rev": 1, "url": "https://a.dev/next", "requests": [{"id": 1, "rev": 1, "state": "done"}], "console": []});
        assert!(absorb(&mut log, &next));
        assert_eq!(log.requests.len(), 2, "kept across the navigation");
        assert!(log.console.iter().any(|e| e["level"] == "navigation"));
        let changed = log.requests.iter().filter(|e| e["v"].as_u64().unwrap() > since).count();
        assert_eq!(changed, 1);
    }

    #[test]
    fn credentials_never_reach_a_model() {
        let mut entry = json!({
            "url": "https://api.dev/x?page=2&access_token=abc123secret",
            "requestHeaders": {"authorization": "Bearer eyJhbGciOi.secret", "accept": "application/json", "x-api-key": "k-999"},
            "responseHeaders": {"set-cookie": "sid=s3cr3t", "content-type": "application/json"},
            "requestBody": "{\"user\":\"ana\",\"password\":\"hunter22\",\"nested\":{\"refresh_token\":\"rt-1\"}}",
            "responseBody": "grant_type=password&client_secret=cs-42&scope=read",
        });
        mask_for_model(&mut entry);
        let text = entry.to_string();
        for secret in ["abc123secret", "eyJhbGciOi.secret", "k-999", "s3cr3t", "hunter22", "rt-1", "cs-42"] {
            assert!(!text.contains(secret), "{secret} leaked: {text}");
        }
        assert!(text.contains("page=2") && text.contains("ana") && text.contains("application/json"));
    }

    #[test]
    fn the_agent_script_is_wrapped_whole() {
        let js = wrap("1 + 1");
        assert!(js.contains("__cfAgent") && js.contains("(1 + 1)"));
    }
}
