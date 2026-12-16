//! «Portapapeles»: the last things the user copied, anywhere on the computer.
//!
//! Decided with the user (2026-12-15): only the last few — one more pushes out the oldest that is
//! not pinned, so nothing piles up. How many is the one setting (2026-12-16): ten unless chosen,
//! from 3 to 100, picked on the strip's «Últimos N» (`clipboard_history_set_limit`). What is fixed:
//!
//! - **A secret is never kept.** Text that reads as a token, key or password (`flows::nodes::redact`'s
//!   `secret` detectors) is shown masked for a minute and never reaches the disk.
//! - **What a password manager copies is skipped.** On macOS the pasteboard says so
//!   (`org.nspasteboard.ConcealedType` / `TransientType`, the convention 1Password, Bitwarden and the
//!   Llavero's own copies follow); on Windows, the formats the system's own history honours.
//! - **A pinned item never leaves, and it does not count.** The limit is for the loose ones: with a
//!   limit of 5 and 6 pinned there are 11 (user, 2026-12-16).
//! - **The chat can read it** (`clipboard_history_list`), secrets masked like everywhere else.
//!
//! The watch is the system's change counter (`secret_clipboard::change_stamp`): nothing is read until
//! it moves. Linux has no counter, so there the text is compared every few seconds instead.
//! Images (macOS) are kept as PNG with a small thumbnail beside it, under `state/clipboard/`.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

/// How many loose (unpinned) ones are kept until the user picks another number.
pub const KEEP: usize = 10;
/// The range the user can pick from.
pub const KEEP_MIN: usize = 3;
pub const KEEP_MAX: usize = 100;
/// The settings row that remembers the pick.
const KEEP_KEY: &str = "clipboard.keep";
/// The limit in force: `KEEP` until the stored pick is read at start.
static LIMIT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(KEEP);

fn limit() -> usize {
    LIMIT.load(Ordering::Relaxed)
}
/// How long a secret stays on screen, masked.
const SECRET_MS: i64 = 60_000;
/// What a list shows of a long text; `clipboard_history_get` gives the whole.
const PREVIEW_CHARS: usize = 4_000;
/// Larger texts are not kept: a megabyte copied is a file, not a clip.
const MOST_TEXT_BYTES: usize = 1_000_000;
const MOST_IMAGE_BYTES: usize = 30 * 1024 * 1024;
const THUMB_EDGE: u32 = 360;
/// The event every window listens to.
pub const CHANGED: &str = "clipboard-history-changed";

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ImageInfo {
    pub width: u32,
    pub height: u32,
    pub bytes: u64,
    pub hash: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Clip {
    pub id: String,
    /// `text`, `code`, `command`, `link`, `json`, `path`, `color`, `image` or `secret`.
    pub kind: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub source: Option<String>,
    /// Unix milliseconds of the last time it was copied.
    pub at: i64,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub image: Option<ImageInfo>,
    /// A secret's: when it goes. Secrets are never written to disk.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<i64>,
}

static ITEMS: Mutex<Vec<Clip>> = Mutex::new(Vec::new());
static STARTED: AtomicBool = AtomicBool::new(false);

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn dir() -> PathBuf {
    crate::paths::state_dir().join("clipboard")
}

fn image_path(id: &str) -> PathBuf {
    dir().join(format!("{id}.png"))
}

fn thumb_path(id: &str) -> PathBuf {
    dir().join(format!("{id}.thumb.png"))
}

// ------------------------------------------------------------------------------------------ rules

/// What kind of thing a copied text is — what the card draws and the chat is told.
pub fn classify(text: &str) -> &'static str {
    let trimmed = text.trim();
    let one_line = !trimmed.contains('\n');
    if one_line && is_color(trimmed) {
        return "color";
    }
    match crate::flows::triggers::more::clip_kind(trimmed) {
        "url" => return "link",
        "json" => return "json",
        "path" => return "path",
        _ => {}
    }
    if one_line && looks_command(trimmed) {
        return "command";
    }
    if looks_code(trimmed) {
        return "code";
    }
    "text"
}

fn is_color(text: &str) -> bool {
    let hex = text.strip_prefix('#').is_some_and(|h| matches!(h.len(), 3 | 4 | 6 | 8) && h.chars().all(|c| c.is_ascii_hexdigit()));
    let functional = ["rgb(", "rgba(", "hsl(", "hsla(", "oklch(", "oklab("].iter().any(|f| text.to_ascii_lowercase().starts_with(f)) && text.ends_with(')');
    hex || functional
}

fn looks_command(text: &str) -> bool {
    const TOOLS: &[&str] = &[
        "git", "pnpm", "npm", "npx", "yarn", "bun", "docker", "kubectl", "helm", "cargo", "make", "python", "python3", "pip", "node",
        "curl", "wget", "brew", "ssh", "scp", "cd", "ls", "cat", "grep", "rg", "az", "aws", "gcloud", "terraform", "go", "dotnet", "mvn",
        "gradle", "sudo", "export", "chmod", "mkdir", "rm", "mv", "cp", "tail", "code", "claude", "codex", "uv",
    ];
    let first = text.trim_start_matches("$ ").split_whitespace().next().unwrap_or_default();
    TOOLS.contains(&first) && text.len() < 400
}

fn looks_code(text: &str) -> bool {
    let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    if lines.is_empty() {
        return false;
    }
    let marks = lines
        .iter()
        .filter(|l| {
            let t = l.trim();
            t.ends_with(';') || t.ends_with('{') || t.ends_with('}') || t.ends_with("=>") || t.ends_with(':') && t.starts_with(|c: char| c.is_ascii_lowercase()) && lines.len() > 1
                || ["fn ", "def ", "function ", "const ", "let ", "import ", "export ", "class ", "pub ", "return ", "if (", "for (", "SELECT ", "select ", "#include"]
                    .iter()
                    .any(|k| t.starts_with(k))
        })
        .count();
    marks * 2 >= lines.len().max(1) && (lines.len() > 1 || marks > 0)
}

/// The text as the chat and the screen may see it when it holds a secret, or `None` when it holds none.
fn masked_secret(text: &str) -> Option<String> {
    let detectors = crate::flows::nodes::redact::detectors(&["secret".to_string()], &[]).ok()?;
    let mut found = std::collections::BTreeMap::new();
    let masked = crate::flows::nodes::redact::redact_text(text, &detectors, crate::flows::nodes::redact::Mode::Mask, "", &mut found);
    (!found.is_empty()).then_some(masked)
}

/// The same thing copied again: it moves to the top instead of taking another place.
fn same(a: &Clip, b: &Clip) -> bool {
    if a.kind == "secret" || b.kind == "secret" {
        return false;
    }
    match (&a.image, &b.image) {
        (Some(x), Some(y)) => x.hash == y.hash,
        (None, None) => a.text == b.text,
        _ => false,
    }
}

/// What putting `clip` on top did.
#[derive(Debug, PartialEq)]
pub enum Inserted {
    /// The same thing was already there: it moved to the top (keeping its pin and id).
    Moved,
    /// Added; with the one it pushed out, if any.
    Added(Option<Clip>),
}

/// Puts `clip` on top. Past `limit` loose ones the oldest loose one leaves; pinned ones never do,
/// and never count.
pub fn insert(items: &mut Vec<Clip>, clip: Clip, limit: usize) -> Inserted {
    if let Some(at) = items.iter().position(|old| same(old, &clip)) {
        let mut old = items.remove(at);
        old.at = clip.at;
        old.source = clip.source.or(old.source);
        items.insert(0, old);
        return Inserted::Moved;
    }
    let mut out = None;
    if items.iter().filter(|c| !c.pinned).count() >= limit {
        if let Some(oldest) = items.iter().rposition(|c| !c.pinned) {
            out = Some(items.remove(oldest));
        }
    }
    items.insert(0, clip);
    Inserted::Added(out)
}

/// Takes out the loose ones past `limit`, oldest first, and gives them back. Pinned ones stay.
pub fn trim(items: &mut Vec<Clip>, limit: usize) -> Vec<Clip> {
    let mut loose = 0;
    let mut gone = Vec::new();
    items.retain(|c| {
        if c.pinned {
            return true;
        }
        loose += 1;
        if loose <= limit {
            true
        } else {
            gone.push(c.clone());
            false
        }
    });
    gone
}

/// Secrets whose minute is up, taken out. Whether any were.
fn expire(items: &mut Vec<Clip>, now: i64) -> bool {
    let before = items.len();
    items.retain(|c| c.expires_at.is_none_or(|until| until > now));
    items.len() != before
}

// ------------------------------------------------------------------------------------------ disk

fn save(items: &[Clip]) {
    let kept: Vec<&Clip> = items.iter().filter(|c| c.kind != "secret").collect();
    let Ok(text) = serde_json::to_string_pretty(&kept) else { return };
    let folder = dir();
    if std::fs::create_dir_all(&folder).is_err() {
        return;
    }
    let tmp = folder.join("history.json.tmp");
    if std::fs::write(&tmp, text).is_ok() {
        let _ = std::fs::rename(&tmp, folder.join("history.json"));
    }
}

fn load() {
    let Ok(text) = std::fs::read_to_string(dir().join("history.json")) else { return };
    let Ok(mut items) = serde_json::from_str::<Vec<Clip>>(&text) else { return };
    items.retain(|c| c.kind != "secret" && (c.image.is_none() || image_path(&c.id).exists()));
    for gone in trim(&mut items, limit()) {
        forget_files(&gone);
    }
    *ITEMS.lock().unwrap_or_else(|e| e.into_inner()) = items;
}

fn forget_files(clip: &Clip) {
    if clip.image.is_some() {
        let _ = std::fs::remove_file(image_path(&clip.id));
        let _ = std::fs::remove_file(thumb_path(&clip.id));
    }
}

// --------------------------------------------------------------------------------------- capture

enum Captured {
    Text(String),
    Image(Vec<u8>),
    File(String),
    Skip,
}

fn new_id() -> String {
    uuid::Uuid::new_v4().simple().to_string()[..12].to_string()
}

/// Whatever is on the clipboard now, made into a clip and put on top. Whether the list changed.
fn take(captured: Captured, source: Option<String>) -> bool {
    let now = now_ms();
    let clip = match captured {
        Captured::Skip => return false,
        Captured::Text(text) => {
            if text.trim().is_empty() || text.len() > MOST_TEXT_BYTES {
                return false;
            }
            match masked_secret(&text) {
                Some(masked) => Clip { id: new_id(), kind: "secret".into(), text: masked, source, at: now, pinned: false, image: None, expires_at: Some(now + SECRET_MS) },
                None => Clip { id: new_id(), kind: classify(&text).into(), text, source, at: now, pinned: false, image: None, expires_at: None },
            }
        }
        Captured::File(path) => Clip { id: new_id(), kind: "path".into(), text: path, source, at: now, pinned: false, image: None, expires_at: None },
        Captured::Image(png) => {
            if png.len() > MOST_IMAGE_BYTES {
                return false;
            }
            let Ok(decoded) = image::load_from_memory(&png) else { return false };
            let id = new_id();
            let hash = {
                use sha2::Digest as _;
                format!("{:x}", sha2::Sha256::digest(&png))
            };
            let info = ImageInfo { width: decoded.width(), height: decoded.height(), bytes: png.len() as u64, hash };
            // The same picture copied again is a move, not a second file.
            let probe = Clip { id: id.clone(), kind: "image".into(), text: String::new(), source: source.clone(), at: now, pinned: false, image: Some(info.clone()), expires_at: None };
            {
                let mut items = ITEMS.lock().unwrap_or_else(|e| e.into_inner());
                if items.iter().any(|c| same(c, &probe)) {
                    let moved = insert(&mut items, probe, limit());
                    save(&items);
                    return moved == Inserted::Moved;
                }
            }
            if std::fs::create_dir_all(dir()).is_err() || std::fs::write(image_path(&id), &png).is_err() {
                return false;
            }
            let _ = decoded.thumbnail(THUMB_EDGE, THUMB_EDGE).save_with_format(thumb_path(&id), image::ImageFormat::Png);
            probe
        }
    };
    let mut items = ITEMS.lock().unwrap_or_else(|e| e.into_inner());
    if let Inserted::Added(Some(out)) = insert(&mut items, clip, limit()) {
        forget_files(&out);
    }
    save(&items);
    true
}

#[cfg(target_os = "macos")]
fn capture() -> (Captured, Option<String>) {
    let types = mac::types();
    let has = |t: &str| types.iter().any(|x| x == t);
    // A password manager's copy (and the Llavero's own, `secret_clipboard`): not ours to keep.
    if has("org.nspasteboard.ConcealedType") || has("org.nspasteboard.TransientType") || has("com.agilebits.onepassword") {
        return (Captured::Skip, None);
    }
    let source = mac::frontmost();
    if has("public.file-url") {
        if let Some(url) = mac::string("public.file-url") {
            if let Ok(parsed) = url::Url::parse(&url) {
                if let Ok(path) = parsed.to_file_path() {
                    return (Captured::File(path.to_string_lossy().into_owned()), source);
                }
            }
        }
    }
    if let Some(text) = mac::string("public.utf8-plain-text").filter(|t| !t.trim().is_empty()) {
        return (Captured::Text(text), source);
    }
    if has("public.png") {
        if let Some(png) = mac::data("public.png") {
            return (Captured::Image(png), source);
        }
    }
    if has("public.tiff") {
        if let Some(png) = mac::data("public.tiff").and_then(|tiff| mac::tiff_to_png(&tiff)) {
            return (Captured::Image(png), source);
        }
    }
    (Captured::Skip, source)
}

#[cfg(windows)]
fn capture() -> (Captured, Option<String>) {
    if win::excluded() {
        return (Captured::Skip, None);
    }
    match crate::clipboard_text::read_clipboard() {
        Some(text) => (Captured::Text(text), None),
        None => (Captured::Skip, None),
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
fn capture() -> (Captured, Option<String>) {
    match crate::clipboard_text::read_clipboard() {
        Some(text) => (Captured::Text(text), None),
        None => (Captured::Skip, None),
    }
}

/// The number the user picked, from the settings table.
fn stored_limit(app: &AppHandle) -> Option<usize> {
    use tauri::Manager as _;
    let db = app.try_state::<crate::db::Db>()?;
    let conn = db.0.lock().ok()?;
    let text = crate::db::queries::get_setting(&conn, KEEP_KEY).ok().flatten()?;
    text.trim().parse::<usize>().ok().map(|n| n.clamp(KEEP_MIN, KEEP_MAX))
}

/// Starts the watch, once, for the life of the app.
pub fn start(app: AppHandle) {
    if STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    if let Some(picked) = stored_limit(&app) {
        LIMIT.store(picked, Ordering::Relaxed);
    }
    load();
    let _ = std::thread::Builder::new().name("clipboard-history".into()).spawn(move || {
        // What was there before the app opened is not something copied now.
        let mut stamp = crate::secret_clipboard::change_stamp();
        let mut last_text = if stamp.is_none() { crate::clipboard_text::read_clipboard() } else { None };
        loop {
            std::thread::sleep(Duration::from_millis(if stamp.is_some() { 700 } else { 2_500 }));
            let mut changed = {
                let mut items = ITEMS.lock().unwrap_or_else(|e| e.into_inner());
                expire(&mut items, now_ms())
            };
            match crate::secret_clipboard::change_stamp() {
                Some(now) => {
                    if Some(now) != stamp {
                        stamp = Some(now);
                        let (captured, source) = capture();
                        changed |= take(captured, source);
                    }
                }
                None => {
                    let now = crate::clipboard_text::read_clipboard();
                    if now != last_text {
                        last_text = now.clone();
                        if let Some(text) = now {
                            changed |= take(Captured::Text(text), None);
                        }
                    }
                }
            }
            if changed {
                let _ = app.emit(CHANGED, ());
            }
        }
    });
}

// -------------------------------------------------------------------------------------- commands

fn view(clip: &Clip, with_images: bool) -> Value {
    let chars = clip.text.chars().count();
    let preview: String = clip.text.chars().take(PREVIEW_CHARS).collect();
    let image = clip.image.as_ref().map(|info| {
        let mut shown = json!({ "width": info.width, "height": info.height, "bytes": info.bytes, "file": image_path(&clip.id).to_string_lossy() });
        if with_images {
            if let Ok(bytes) = std::fs::read(thumb_path(&clip.id)) {
                use base64::Engine as _;
                shown["thumb"] = Value::String(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)));
            }
        }
        shown
    });
    json!({
        "id": clip.id,
        "kind": clip.kind,
        "text": preview,
        "truncated": chars > PREVIEW_CHARS,
        "chars": chars,
        "source": clip.source,
        "at": clip.at,
        "pinned": clip.pinned,
        "image": image,
        "expiresAt": clip.expires_at,
    })
}

fn changed(app: &AppHandle, items: &[Clip]) {
    save(items);
    let _ = app.emit(CHANGED, ());
}

/// The last things the user copied on this computer (how many: `clipboard_history_limit`), newest first: text, code, commands, links,
/// JSON, file paths, colours and pictures (`kind`). A secret shows masked and leaves within a minute;
/// what a password manager copies is never here. Use it when the user says "lo que copié", "lo último
/// que copié", "pega lo del portapapeles". A long text comes cut (`truncated`): `clipboard_history_get`
/// gives the whole. `withImages` adds each picture's thumbnail as a data URL (the app's own view).
#[tauri::command]
pub fn clipboard_history_list(with_images: Option<bool>) -> Vec<Value> {
    let items = ITEMS.lock().unwrap_or_else(|e| e.into_inner());
    items.iter().map(|clip| view(clip, with_images.unwrap_or(false))).collect()
}

/// One copied text, whole (`clipboard_history_list` cuts long ones). A secret answers masked.
#[tauri::command]
pub fn clipboard_history_get(id: String) -> Result<String, String> {
    let items = ITEMS.lock().unwrap_or_else(|e| e.into_inner());
    items.iter().find(|c| c.id == id).map(|c| c.text.clone()).ok_or_else(|| "That is no longer in the clipboard history".to_string())
}

/// Puts one of them back on the system clipboard, ready for ⌘V, and moves it to the top.
#[tauri::command]
pub fn clipboard_history_copy(app: AppHandle, id: String) -> Result<(), String> {
    let clip = {
        let items = ITEMS.lock().unwrap_or_else(|e| e.into_inner());
        items.iter().find(|c| c.id == id).cloned().ok_or("That is no longer in the clipboard history")?
    };
    if clip.kind == "secret" {
        return Err("A secret is not kept, so it cannot be copied again".into());
    }
    if clip.image.is_some() {
        let png = std::fs::read(image_path(&clip.id)).map_err(|e| e.to_string())?;
        write_image(&png)?;
    } else {
        crate::clipboard_text::copy_to_clipboard(&clip.text)?;
    }
    let mut items = ITEMS.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(at) = items.iter().position(|c| c.id == id) {
        let mut moved = items.remove(at);
        moved.at = now_ms();
        items.insert(0, moved);
    }
    changed(&app, &items);
    Ok(())
}

#[cfg(target_os = "macos")]
fn write_image(png: &[u8]) -> Result<(), String> {
    mac::write_png(png)
}

#[cfg(not(target_os = "macos"))]
fn write_image(_png: &[u8]) -> Result<(), String> {
    Err("Copying a picture back is only on macOS for now".into())
}

/// Pins one (it never leaves and does not count for the limit) or lets it go.
#[tauri::command]
pub fn clipboard_history_pin(app: AppHandle, id: String, pinned: bool) -> Result<(), String> {
    let mut items = ITEMS.lock().unwrap_or_else(|e| e.into_inner());
    let clip = items.iter_mut().find(|c| c.id == id).ok_or("That is no longer in the clipboard history")?;
    if clip.kind == "secret" {
        return Err("A secret is not kept, so it cannot be pinned".into());
    }
    clip.pinned = pinned;
    changed(&app, &items);
    Ok(())
}

/// Takes one out of the history.
#[tauri::command]
pub fn clipboard_history_remove(app: AppHandle, id: String) -> Result<(), String> {
    let mut items = ITEMS.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(at) = items.iter().position(|c| c.id == id) {
        let gone = items.remove(at);
        forget_files(&gone);
    }
    changed(&app, &items);
    Ok(())
}

/// How many loose (unpinned) copies the history keeps; pinned ones come on top of that.
#[tauri::command]
pub fn clipboard_history_limit() -> usize {
    limit()
}

/// Sets how many loose (unpinned) copies the history keeps, from 3 to 100 (10 unless changed).
/// Lowering it takes out the oldest loose ones at once; pinned ones never leave and do not count.
/// Use it when the user asks to keep more or fewer things in the clipboard history. Answers the
/// number in force, after the 3–100 clamp.
#[tauri::command]
pub fn clipboard_history_set_limit(app: AppHandle, db: tauri::State<crate::db::Db>, limit: usize) -> Result<usize, String> {
    let picked = limit.clamp(KEEP_MIN, KEEP_MAX);
    {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        crate::db::queries::set_setting(&conn, KEEP_KEY, &picked.to_string()).map_err(|e| e.to_string())?;
    }
    LIMIT.store(picked, Ordering::Relaxed);
    let mut items = ITEMS.lock().unwrap_or_else(|e| e.into_inner());
    for gone in trim(&mut items, picked) {
        forget_files(&gone);
    }
    changed(&app, &items);
    Ok(picked)
}

/// Empties the history — all but what is pinned.
#[tauri::command]
pub fn clipboard_history_clear(app: AppHandle) -> Result<(), String> {
    let mut items = ITEMS.lock().unwrap_or_else(|e| e.into_inner());
    for gone in items.iter().filter(|c| !c.pinned) {
        forget_files(gone);
    }
    items.retain(|c| c.pinned);
    changed(&app, &items);
    Ok(())
}

// -------------------------------------------------------------------------------------- platform

#[cfg(target_os = "macos")]
mod mac {
    use std::ffi::{c_char, c_void, CStr};

    use objc2::msg_send;
    use objc2::rc::autoreleasepool;
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use objc2_foundation::NSString;

    fn board() -> Option<*mut AnyObject> {
        let class = AnyClass::get(c"NSPasteboard")?;
        // SAFETY: a class method returning the shared general pasteboard (never released).
        let board: *mut AnyObject = unsafe { msg_send![class, generalPasteboard] };
        (!board.is_null()).then_some(board)
    }

    /// SAFETY: `s` is null or an NSString.
    unsafe fn rust_string(s: *mut AnyObject) -> Option<String> {
        if s.is_null() {
            return None;
        }
        let p: *const c_char = msg_send![s, UTF8String];
        (!p.is_null()).then(|| CStr::from_ptr(p).to_string_lossy().into_owned())
    }

    /// SAFETY: `d` is null or an NSData.
    unsafe fn rust_bytes(d: *mut AnyObject) -> Option<Vec<u8>> {
        if d.is_null() {
            return None;
        }
        let length: usize = msg_send![d, length];
        let bytes: *const u8 = msg_send![d, bytes];
        (!bytes.is_null() && length > 0).then(|| std::slice::from_raw_parts(bytes, length).to_vec())
    }

    /// SAFETY: makes an autoreleased NSData copying `bytes`.
    unsafe fn ns_data(bytes: &[u8]) -> *mut AnyObject {
        let Some(class) = AnyClass::get(c"NSData") else { return std::ptr::null_mut() };
        msg_send![class, dataWithBytes: bytes.as_ptr() as *const c_void, length: bytes.len()]
    }

    pub fn types() -> Vec<String> {
        let Some(board) = board() else { return Vec::new() };
        autoreleasepool(|_| {
            // SAFETY: `types` is an NSArray of NSString (or nil).
            unsafe {
                let list: *mut AnyObject = msg_send![board, types];
                if list.is_null() {
                    return Vec::new();
                }
                let count: usize = msg_send![list, count];
                (0..count)
                    .filter_map(|i| {
                        let item: *mut AnyObject = msg_send![list, objectAtIndex: i];
                        rust_string(item)
                    })
                    .collect()
            }
        })
    }

    pub fn string(kind: &str) -> Option<String> {
        let board = board()?;
        autoreleasepool(|_| {
            let kind = NSString::from_str(kind);
            // SAFETY: documented NSPasteboard message; the argument outlives the call.
            unsafe {
                let value: *mut AnyObject = msg_send![board, stringForType: &*kind];
                rust_string(value)
            }
        })
    }

    pub fn data(kind: &str) -> Option<Vec<u8>> {
        let board = board()?;
        autoreleasepool(|_| {
            let kind = NSString::from_str(kind);
            // SAFETY: documented NSPasteboard message; the argument outlives the call.
            unsafe {
                let value: *mut AnyObject = msg_send![board, dataForType: &*kind];
                rust_bytes(value)
            }
        })
    }

    /// A screenshot copied with ⌃⇧⌘4 comes as TIFF; kept as PNG.
    pub fn tiff_to_png(tiff: &[u8]) -> Option<Vec<u8>> {
        let rep_class = AnyClass::get(c"NSBitmapImageRep")?;
        let dict_class = AnyClass::get(c"NSDictionary")?;
        autoreleasepool(|_| {
            // SAFETY: documented AppKit messages; NSBitmapImageFileTypePNG is 4.
            unsafe {
                let data = ns_data(tiff);
                if data.is_null() {
                    return None;
                }
                let rep: *mut AnyObject = msg_send![rep_class, imageRepWithData: data];
                if rep.is_null() {
                    return None;
                }
                let empty: *mut AnyObject = msg_send![dict_class, dictionary];
                let png: *mut AnyObject = msg_send![rep, representationUsingType: 4usize, properties: empty];
                rust_bytes(png)
            }
        })
    }

    pub fn write_png(png: &[u8]) -> Result<(), String> {
        let board = board().ok_or("the clipboard is not available")?;
        autoreleasepool(|_| {
            let kind = NSString::from_str("public.png");
            // SAFETY: documented NSPasteboard messages; the arguments outlive the calls.
            unsafe {
                let data = ns_data(png);
                if data.is_null() {
                    return Err("couldn't read the picture".to_string());
                }
                let _: isize = msg_send![board, clearContents];
                let ok: Bool = msg_send![board, setData: data, forType: &*kind];
                if ok.as_bool() {
                    Ok(())
                } else {
                    Err("couldn't write to the clipboard".to_string())
                }
            }
        })
    }

    /// The app in front when something was copied — "Slack", "Terminal", "CodeFlow".
    pub fn frontmost() -> Option<String> {
        let class = AnyClass::get(c"NSWorkspace")?;
        autoreleasepool(|_| {
            // SAFETY: documented AppKit messages returning objects or nil.
            unsafe {
                let workspace: *mut AnyObject = msg_send![class, sharedWorkspace];
                if workspace.is_null() {
                    return None;
                }
                let app: *mut AnyObject = msg_send![workspace, frontmostApplication];
                if app.is_null() {
                    return None;
                }
                let name: *mut AnyObject = msg_send![app, localizedName];
                rust_string(name)
            }
        })
    }
}

#[cfg(windows)]
mod win {
    use windows_sys::Win32::System::DataExchange::{IsClipboardFormatAvailable, RegisterClipboardFormatW};

    /// What Windows' own history skips (a password manager's copy) is skipped here too.
    pub fn excluded() -> bool {
        let wide: Vec<u16> = "ExcludeClipboardContentFromMonitorProcessing".encode_utf16().chain(std::iter::once(0)).collect();
        // SAFETY: a NUL-terminated UTF-16 name; both calls take plain values.
        unsafe {
            let format = RegisterClipboardFormatW(wide.as_ptr());
            format != 0 && IsClipboardFormatAvailable(format) != 0
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(id: &str, body: &str) -> Clip {
        Clip { id: id.into(), kind: classify(body).into(), text: body.into(), source: None, at: 0, pinned: false, image: None, expires_at: None }
    }

    #[test]
    fn the_eleventh_pushes_out_the_oldest_unpinned() {
        let mut items: Vec<Clip> = (0..10).map(|i| text(&format!("c{i}"), &format!("texto {i}"))).collect();
        items[9].pinned = true; // the oldest is pinned: the one before it goes
        let result = insert(&mut items, text("new", "otra cosa"), 9);
        assert_eq!(items.len(), 10, "nine loose and the pinned one");
        assert_eq!(items[0].id, "new");
        match result {
            Inserted::Added(Some(out)) => assert_eq!(out.id, "c8"),
            other => panic!("{other:?}"),
        }
        assert!(items.iter().any(|c| c.id == "c9"), "a pinned one never leaves");
    }

    #[test]
    fn copying_the_same_again_moves_it_up() {
        let mut items = vec![text("a", "uno"), text("b", "dos")];
        items[1].pinned = true;
        assert_eq!(insert(&mut items, text("x", "dos"), KEEP), Inserted::Moved);
        assert_eq!(items.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), ["b", "a"]);
        assert!(items[0].pinned);
    }

    #[test]
    fn pinned_ones_do_not_count_for_the_limit() {
        // A limit of 5 with 6 pinned: 11 in all, and a new copy still finds room.
        let mut items: Vec<Clip> = (0..6).map(|i| Clip { pinned: true, ..text(&format!("p{i}"), &format!("fijo {i}")) }).collect();
        items.extend((0..5).map(|i| text(&format!("c{i}"), &format!("suelto {i}"))));
        match insert(&mut items, text("new", "otra"), 5) {
            Inserted::Added(Some(out)) => assert_eq!(out.id, "c4"),
            other => panic!("{other:?}"),
        }
        assert_eq!(items.len(), 11);
        assert_eq!(items.iter().filter(|c| c.pinned).count(), 6);
    }

    #[test]
    fn lowering_the_limit_takes_out_the_oldest_loose_ones() {
        let mut items: Vec<Clip> = (0..8).map(|i| text(&format!("c{i}"), &format!("t{i}"))).collect();
        items[7].pinned = true;
        let gone = trim(&mut items, 3);
        assert_eq!(gone.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), ["c3", "c4", "c5", "c6"]);
        assert_eq!(items.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), ["c0", "c1", "c2", "c7"]);
    }

    #[test]
    fn secrets_expire_and_never_match() {
        let mut items = vec![Clip { kind: "secret".into(), expires_at: Some(10), ..text("s", "x") }, text("a", "y")];
        assert!(expire(&mut items, 11));
        assert_eq!(items.len(), 1);
        assert!(masked_secret("token ghp_0123456789abcdefghijABCDEFGHIJ012345 aquí").is_some());
        assert!(masked_secret("hola mundo").is_none());
    }

    #[test]
    fn kinds() {
        assert_eq!(classify("#818CF8"), "color");
        assert_eq!(classify("https://example.com/a"), "link");
        assert_eq!(classify("{\"a\": 1}"), "json");
        assert_eq!(classify("pnpm test --filter api"), "command");
        assert_eq!(classify("const a = 1;\nconsole.log(a);"), "code");
        assert_eq!(classify("Revisar el timeout del pago"), "text");
    }

    #[test]
    fn a_secret_is_not_saved() {
        let items = [Clip { kind: "secret".into(), ..text("s", "x") }, text("a", "y")];
        let kept: Vec<&Clip> = items.iter().filter(|c| c.kind != "secret").collect();
        assert_eq!(kept.len(), 1);
    }
}
