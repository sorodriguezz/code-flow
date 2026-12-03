//! The agents' tools on the user's own «Navegador» tabs — the visible window, with the user's
//! sessions in it — as opposed to `browser_read`, which renders a URL in a separate, signed-out
//! headless browser.
//!
//! Looking (every run): `browser_snapshot`, `browser_screenshot` (the screen, the whole page or one
//! element), `browser_network`, `browser_console`, `browser_inspect`, `browser_storage` (reading),
//! `browser_performance`. Acting (a run that may act): `browser_navigate`, `browser_tabs`,
//! `browser_click`, `browser_hover`, `browser_drag`, `browser_type`, `browser_key`,
//! `browser_scroll`, `browser_upload`, `browser_wait`, `browser_eval`, `browser_viewport`,
//! `browser_mock`, `browser_dialogs`, and `browser_storage`'s writes — what a developer does with a
//! browser and its DevTools.
//!
//! An action puts its tab on screen and says in the bar what was done, and the element it touched
//! is outlined for a moment in the page — the user watches the agent work rather than finding the
//! page changed. Everything read back goes through `browser_page::mask_for_model` or the log
//! scrubber: these pages carry the user's credentials.

use std::time::Duration;

use base64::Engine as _;
use serde_json::{json, Value};

use super::{agent, collect, crop_box, decode_image, encode_image, evaluate, for_model, mask_cookie, mask_value, screenshot};
use crate::browser_window::{announce_agent, go_tab, navigate_tab, resolve_tab, select_tab, tab_info};

pub const LOOK: &[&str] = &["browser_snapshot", "browser_screenshot", "browser_network", "browser_console", "browser_inspect", "browser_storage", "browser_performance"];
pub const ACT: &[&str] = &[
    "browser_navigate",
    "browser_tabs",
    "browser_click",
    "browser_hover",
    "browser_drag",
    "browser_type",
    "browser_key",
    "browser_scroll",
    "browser_upload",
    "browser_wait",
    "browser_eval",
    "browser_viewport",
    "browser_mock",
    "browser_dialogs",
];

/// Screen sizes `browser_viewport` knows by name, in CSS pixels.
const VIEWPORTS: &[(&str, u32, u32)] = &[
    ("phone", 390, 844),
    ("phone_small", 375, 667),
    ("phone_large", 430, 932),
    ("tablet", 820, 1180),
    ("tablet_landscape", 1180, 820),
    ("laptop", 1366, 768),
    ("desktop", 1440, 900),
    ("desktop_large", 1920, 1080),
];

/// The tallest whole-page capture, in pixels of the image: models take images up to 8000 a side.
const MAX_FULL_HEIGHT: f64 = 8000.0;

/// What `browser_upload` hands a page at most, all files together.
const MAX_UPLOAD: u64 = 10 * 1024 * 1024;

/// Characters of an answer — a snapshot's text, an expression's value, a request's body.
const MAX_ANSWER: usize = 30_000;

pub fn is_tool(name: &str) -> bool {
    LOOK.contains(&name) || ACT.contains(&name)
}

fn tab_prop() -> Value {
    json!({"type": "integer", "description": "The tab's number, from browser_current. Default: the one on screen."})
}

fn target_props(mut props: serde_json::Map<String, Value>) -> Value {
    props.insert("tab".into(), tab_prop());
    props.insert("ref".into(), json!({"type": "integer", "description": "The element's number from browser_snapshot — the surest way to name one."}));
    props.insert("selector".into(), json!({"type": "string", "description": "A CSS selector, instead of ref."}));
    props.insert("text".into(), json!({"type": "string", "description": "The element's visible text or label, instead of ref (a control saying it first, then any element)."}));
    Value::Object(props)
}

fn with_point(mut props: serde_json::Map<String, Value>) -> Value {
    props.insert("x".into(), json!({"type": "number", "description": "With y: a point of the viewport, in CSS pixels, instead of an element (a canvas, a map)."}));
    props.insert("y".into(), json!({"type": "number"}));
    target_props(props)
}

fn props(entries: &[(&str, Value)]) -> serde_json::Map<String, Value> {
    entries.iter().map(|(key, value)| (key.to_string(), value.clone())).collect()
}

fn look_annotations() -> Value {
    json!({"readOnlyHint": true, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false})
}

fn act_annotations() -> Value {
    json!({"readOnlyHint": false, "destructiveHint": false, "idempotentHint": false, "openWorldHint": true})
}

pub fn schemas(acts: bool) -> Vec<Value> {
    let mut tools = vec![
        json!({
            "name": "browser_snapshot",
            "description": "What a tab of CodeFlow's browser shows now — the user's own page, signed in as they are: its address and title, how far it scrolls (the window and any inner panel that scrolls), open dialogs, every visible control with a number to act on it by (button, link, field with its value, checkbox…), and the page's text. Take one before acting, and again after a click that changes the page: numbers stay valid while the element exists.",
            "inputSchema": {"type": "object", "properties": {
                "tab": tab_prop(),
                "max_text": {"type": "integer", "description": "Characters of page text to return (default 12000)."}
            }},
            "annotations": look_annotations(),
        }),
        json!({
            "name": "browser_screenshot",
            "description": "An image of a tab of CodeFlow's browser: what is on screen now, the whole page (full_page: scrolled and stitched, the window or the page's own scrolling panel; fixed headers may repeat), or one element (ref, selector or text). Use it to check a layout, a chart or anything the text does not say.",
            "inputSchema": {"type": "object", "properties": target_props(props(&[
                ("full_page", json!({"type": "boolean", "description": "The whole page, top to bottom (up to 8000 px tall), instead of the screen."}))
            ]))},
            "annotations": look_annotations(),
        }),
        json!({
            "name": "browser_network",
            "description": "The requests a tab of CodeFlow's browser made, as a browser's Network panel lists them: fetch/XHR calls with method, status, type, size and time, and the documents, scripts, styles and images it loaded. Kept across navigations. Give `request` (a key from the list) for one call in full: request and response headers and bodies. Credentials are masked.",
            "inputSchema": {"type": "object", "properties": {
                "tab": tab_prop(),
                "filter": {"type": "string", "description": "Only addresses containing this text."},
                "failed_only": {"type": "boolean", "description": "Only failed calls and statuses of 400 and up."},
                "api_only": {"type": "boolean", "description": "Only fetch/XHR calls, not documents and assets."},
                "request": {"type": "string", "description": "A request's key, for that one in full."},
                "limit": {"type": "integer", "description": "The newest this many (default 80)."}
            }},
            "annotations": look_annotations(),
        }),
        json!({
            "name": "browser_console",
            "description": "What a tab of CodeFlow's browser logged: console messages of every level, uncaught errors with their stack, rejected promises, files that failed to load, and navigations. Kept across navigations.",
            "inputSchema": {"type": "object", "properties": {
                "tab": tab_prop(),
                "level": {"type": "string", "enum": ["all", "warn", "error"], "description": "error: errors only; warn: warnings and errors; all (default)."},
                "limit": {"type": "integer", "description": "The newest this many (default 100)."}
            }},
            "annotations": look_annotations(),
        }),
        json!({
            "name": "browser_inspect",
            "description": "An element of a page in CodeFlow's browser as the Elements panel shows it: its box (position and size), computed styles, attributes, state (value, checked, disabled, validity), whether something covers it (why a click lands elsewhere), its ancestors, a unique CSS selector and its HTML. With all: every element matching selector (or saying text), each with a number, box and selector.",
            "inputSchema": {"type": "object", "properties": target_props(props(&[
                ("all", json!({"type": "boolean", "description": "List every match of selector/text instead of inspecting one."})),
                ("styles", json!({"type": "array", "items": {"type": "string"}, "description": "CSS properties to read (default: layout, box, type and colour ones)."})),
                ("limit", json!({"type": "integer", "description": "With all: at most this many (default 50)."}))
            ]))},
            "annotations": look_annotations(),
        }),
        json!({
            "name": "browser_storage",
            "description": if acts {
                "What a page in CodeFlow's browser keeps, as the Application panel shows it — and changes to it. area: cookies (all of the site's, HttpOnly ones included), local, session, indexeddb (databases; a database's stores with counts; a store's first records), cache (Cache Storage), service_workers. op: list (default), get, set, remove, clear (cookies: this site's only; service_workers: unregisters them). Values that look like credentials are masked to you; write them all the same."
            } else {
                "What a page in CodeFlow's browser keeps, as the Application panel shows it: area cookies (all of the site's, HttpOnly ones included), local, session, indexeddb (databases; a database's stores with counts; a store's first records), cache (Cache Storage), service_workers. op: list (default) or get. Values that look like credentials are masked."
            },
            "inputSchema": {"type": "object", "properties": {
                "tab": tab_prop(),
                "area": {"type": "string", "enum": ["cookies", "local", "session", "indexeddb", "cache", "service_workers"]},
                "op": {"type": "string", "enum": if acts { json!(["list", "get", "set", "remove", "clear"]) } else { json!(["list", "get"]) }},
                "key": {"type": "string", "description": "The item, cookie name, IndexedDB database or cache to work on."},
                "value": {"type": "string", "description": "set: the value to store."},
                "store": {"type": "string", "description": "indexeddb: the object store, for its records (or clear)."},
                "limit": {"type": "integer", "description": "indexeddb: records to read (default 20)."},
                "domain": {"type": "string", "description": "cookies set: its domain (default the page's host)."},
                "path": {"type": "string", "description": "cookies set: its path (default /)."},
                "secure": {"type": "boolean"}, "http_only": {"type": "boolean"},
                "same_site": {"type": "string", "enum": ["lax", "strict", "none"]},
                "max_age_seconds": {"type": "integer", "description": "cookies set: how long it lasts (default: the session)."}
            }, "required": ["area"]},
            "annotations": if acts { act_annotations() } else { look_annotations() },
        }),
        json!({
            "name": "browser_performance",
            "description": "How a page in CodeFlow's browser performs, as the Performance and Lighthouse panels measure it: navigation timing (DNS, connection, time to first byte, DOMContentLoaded, load), first paint and contentful paint, largest contentful paint, layout shift (CLS), long tasks, DOM size, JS heap (where the engine tells it), and the slowest and largest resources. sample_ms also watches the page that long: frames per second, the worst frame, long tasks — for an animation or a scroll that stutters.",
            "inputSchema": {"type": "object", "properties": {
                "tab": tab_prop(),
                "sample_ms": {"type": "integer", "description": "Watch this long (up to 15000), e.g. while something animates."}
            }},
            "annotations": look_annotations(),
        }),
    ];
    if acts {
        tools.extend([
            json!({
                "name": "browser_navigate",
                "description": "Loads an address in CodeFlow's browser, where the user sees it — in the tab on screen, or a new one — or goes back, forward or reloads. Opens the window if it is closed. Answers once the page has loaded (up to 20 s).",
                "inputSchema": {"type": "object", "properties": {
                    "url": {"type": "string", "description": "The address: http(s)://…, or localhost:PORT."},
                    "action": {"type": "string", "enum": ["back", "forward", "reload"], "description": "Instead of url."},
                    "tab": tab_prop(),
                    "new_tab": {"type": "boolean", "description": "In a tab of its own (default false: the tab on screen)."}
                }},
                "annotations": act_annotations(),
            }),
            json!({
                "name": "browser_tabs",
                "description": "The tabs of CodeFlow's browser: list them, open a new one (with url, or empty), put one on screen, or close one. They are the user's tabs: close only the ones you opened, unless asked.",
                "inputSchema": {"type": "object", "properties": {
                    "action": {"type": "string", "enum": ["list", "new", "select", "close"]},
                    "tab": {"type": "integer", "description": "select, close: the tab's number."},
                    "url": {"type": "string", "description": "new: what to load in it."}
                }, "required": ["action"]},
                "annotations": act_annotations(),
            }),
            json!({
                "name": "browser_hover",
                "description": "Moves the pointer over an element of a page in CodeFlow's browser: the page's mouseover/mouseenter handlers run (menus, tooltips that JavaScript opens). A CSS :hover rule does not apply to a synthetic pointer — read it with browser_inspect instead.",
                "inputSchema": {"type": "object", "properties": with_point(serde_json::Map::new())},
                "annotations": act_annotations(),
            }),
            json!({
                "name": "browser_drag",
                "description": "Drags an element of a page in CodeFlow's browser onto another, or by an offset: pointer and mouse events along the way, and HTML5 drag-and-drop events when the element is draggable — sortable lists, kanban boards, sliders, resizers.",
                "inputSchema": {"type": "object", "properties": {
                    "tab": tab_prop(),
                    "from": {"type": "object", "description": "The element dragged: {ref} | {selector} | {text} | {x, y}."},
                    "to": {"type": "object", "description": "Where it goes: {ref} | {selector} | {text} | {x, y}, or {dx, dy} pixels from where it starts."},
                    "steps": {"type": "integer", "description": "Pointer moves along the way (default 12)."}
                }, "required": ["from", "to"]},
                "annotations": act_annotations(),
            }),
            json!({
                "name": "browser_click",
                "description": "Clicks an element of a page in CodeFlow's browser — scrolled into view and outlined so the user sees it. Name it by ref (from browser_snapshot), selector, text, or a point (x, y). Right button opens the page's own context menu; double for a double click. A dialog (alert, confirm) it opens is accepted — see browser_dialogs. Answers with where the page is after.",
                "inputSchema": {"type": "object", "properties": with_point(props(&[
                    ("button", json!({"type": "string", "enum": ["left", "right", "middle"], "description": "Default left."})),
                    ("double", json!({"type": "boolean", "description": "A double click."}))
                ]))},
                "annotations": act_annotations(),
            }),
            json!({
                "name": "browser_type",
                "description": "Writes into a field of a page in CodeFlow's browser (input, textarea, an editable area), or picks an option of a list by its value or text. Replaces what is there unless clear is false; submit presses Enter after. Works with React and other frameworks' controlled fields.",
                "inputSchema": {"type": "object", "properties": target_props({
                    let mut props = serde_json::Map::new();
                    props.insert("value".into(), json!({"type": "string", "description": "What to write, or the option to pick."}));
                    props.insert("clear".into(), json!({"type": "boolean", "description": "Replace the current value (default true)."}));
                    props.insert("submit".into(), json!({"type": "boolean", "description": "Press Enter after (default false)."}));
                    props
                }), "required": ["value"]},
                "annotations": act_annotations(),
            }),
            json!({
                "name": "browser_key",
                "description": "Presses a key on the focused element of a page in CodeFlow's browser: Enter, Escape, Tab, ArrowDown, a letter… with modifiers.",
                "inputSchema": {"type": "object", "properties": {
                    "tab": tab_prop(),
                    "key": {"type": "string", "description": "The key, as KeyboardEvent.key names it."},
                    "shift": {"type": "boolean"}, "ctrl": {"type": "boolean"}, "alt": {"type": "boolean"}, "meta": {"type": "boolean"}
                }, "required": ["key"]},
                "annotations": act_annotations(),
            }),
            json!({
                "name": "browser_scroll",
                "description": "Scrolls a page in CodeFlow's browser and answers with the scroll position, the scrollable height and the viewport — the window, or the page's own scrolling panel when the window does not scroll. By default a screen down; or to top/bottom, by pixels, to a y, or an element into view (ref/selector) — an element that scrolls itself is scrolled instead.",
                "inputSchema": {"type": "object", "properties": target_props({
                    let mut props = serde_json::Map::new();
                    props.insert("to".into(), json!({"type": "string", "enum": ["top", "bottom"]}));
                    props.insert("by".into(), json!({"type": "number", "description": "Pixels: positive down, negative up."}));
                    props.insert("y".into(), json!({"type": "number", "description": "An absolute position."}));
                    props
                })},
                "annotations": act_annotations(),
            }),
            json!({
                "name": "browser_upload",
                "description": "Gives files of this repository to a page in CodeFlow's browser, as choosing them in the file dialog does: into a file field (the page's first one by default, or the one named — a button or label that opens one also works), or dropped on an element that takes drops. 10 MB at most; secrets (.env, keys) are refused.",
                "inputSchema": {"type": "object", "properties": target_props(props(&[
                    ("files", json!({"type": "array", "items": {"type": "string"}, "description": "Paths relative to the repository's root."}))
                ])), "required": ["files"]},
                "annotations": act_annotations(),
            }),
            json!({
                "name": "browser_wait",
                "description": "Waits on a page in CodeFlow's browser until everything given holds: an element is visible (ref, selector or text) — or gone (gone: true); the address contains url_contains; the page's own calls are done (network_idle: no fetch/XHR pending for half a second); the page has loaded.",
                "inputSchema": {"type": "object", "properties": target_props(props(&[
                    ("gone", json!({"type": "boolean", "description": "Wait for the element to disappear instead (a spinner, a dialog)."})),
                    ("url_contains", json!({"type": "string"})),
                    ("network_idle", json!({"type": "boolean"})),
                    ("loaded", json!({"type": "boolean", "description": "The document has finished loading."})),
                    ("timeout_ms", json!({"type": "integer", "description": "Default 10000, at most 60000."}))
                ]))},
                "annotations": look_annotations(),
            }),
            json!({
                "name": "browser_eval",
                "description": "Runs a JavaScript expression in a page of CodeFlow's browser — the user's page, signed in — and answers with its value as JSON (a promise is awaited). For several statements, an IIFE: (() => { …; return x })(). Use it to measure (getBoundingClientRect, computed styles), read app state or check a fix; prefer the other tools to act.",
                "inputSchema": {"type": "object", "properties": {
                    "tab": tab_prop(),
                    "expression": {"type": "string"},
                    "timeout_ms": {"type": "integer", "description": "For a promise: default 10000, at most 60000."}
                }, "required": ["expression"]},
                "annotations": act_annotations(),
            }),
            json!({
                "name": "browser_viewport",
                "description": "Gives the pages of CodeFlow's browser a screen size, as device mode does — to see a layout on a phone or a tablet: a size by name, or width and height; reset fills the window again. The user sees the page at that size and the bar offers to undo it. Only the size changes (not the user agent, touch or pixel ratio); a window smaller than asked shows as much as fits, and the answer says what the page got.",
                "inputSchema": {"type": "object", "properties": {
                    "size": {"type": "string", "enum": ["phone", "phone_small", "phone_large", "tablet", "tablet_landscape", "laptop", "desktop", "desktop_large", "reset"]},
                    "width": {"type": "integer"}, "height": {"type": "integer"},
                    "tab": tab_prop()
                }},
                "annotations": act_annotations(),
            }),
            json!({
                "name": "browser_mock",
                "description": "Changes what a page in CodeFlow's browser gets back from its own calls (fetch and XHR), as request overrides and blocking do in DevTools: answer them with a status, headers and a body of your own (respond), make them fail as a network error does (fail), or hold them back (delay) — to try an error state, an empty list, a slow API. Rules hold in this tab until removed, across reloads; a reload is needed for calls the page makes while loading. They do not touch documents, images, scripts or calls from workers.",
                "inputSchema": {"type": "object", "properties": {
                    "tab": tab_prop(),
                    "action": {"type": "string", "enum": ["add", "list", "remove", "clear"]},
                    "match": {"type": "string", "description": "add: a part of the address, or /a regex/flags."},
                    "method": {"type": "string", "description": "add: only this method (default any)."},
                    "mode": {"type": "string", "enum": ["respond", "fail", "delay"], "description": "add: default respond."},
                    "status": {"type": "integer", "description": "respond: default 200."},
                    "headers": {"type": "object", "description": "respond: response headers."},
                    "body": {"type": "string", "description": "respond: the body, as text."},
                    "json": {"description": "respond: a JSON body instead of body (content-type set for you)."},
                    "delay_ms": {"type": "integer", "description": "How long to wait first (delay: required)."},
                    "times": {"type": "integer", "description": "Only the next this many calls (default every one)."},
                    "id": {"type": "integer", "description": "remove: the rule's number."}
                }, "required": ["action"]},
                "annotations": act_annotations(),
            }),
            json!({
                "name": "browser_dialogs",
                "description": "How a page in CodeFlow's browser gets answers to alert, confirm and prompt — and the ones it showed. By default the user answers them, except while you act, when they are accepted for you (a modal dialog would stop the page). accept: always OK (prompt answered with prompt_text); dismiss: always Cancel; user: back to the default.",
                "inputSchema": {"type": "object", "properties": {
                    "tab": tab_prop(),
                    "mode": {"type": "string", "enum": ["accept", "dismiss", "user"], "description": "Leave out to only list the dialogs seen."},
                    "prompt_text": {"type": "string"}
                }},
                "annotations": act_annotations(),
            }),
        ]);
    }
    tools
}

fn text(args: &Value, key: &str) -> String {
    args.get(key).and_then(Value::as_str).unwrap_or_default().trim().to_string()
}

fn flag(args: &Value, key: &str) -> bool {
    args.get(key).and_then(Value::as_bool).unwrap_or(false)
}

fn clip(text: &str, max: usize) -> String {
    if text.len() <= max {
        return text.to_string();
    }
    let mut cut = max;
    while !text.is_char_boundary(cut) {
        cut -= 1;
    }
    format!("{}\n[… {} more characters]", &text[..cut], text.len() - cut)
}

fn target(args: &Value) -> Value {
    let mut out = serde_json::Map::new();
    if let Some(r) = args.get("ref").and_then(Value::as_u64) {
        out.insert("ref".into(), json!(r));
    }
    if let (Some(x), Some(y)) = (args.get("x").and_then(Value::as_f64), args.get("y").and_then(Value::as_f64)) {
        out.insert("x".into(), json!(x));
        out.insert("y".into(), json!(y));
    }
    for key in ["selector", "text"] {
        let value = text(args, key);
        if !value.is_empty() {
            out.insert(key.into(), Value::String(value));
        }
    }
    Value::Object(out)
}

fn says(target: &Value) -> String {
    if let Some(r) = target.get("ref") {
        return format!("[{r}]");
    }
    if let (Some(x), Some(y)) = (target.get("x"), target.get("y")) {
        return format!("el punto {x},{y}");
    }
    if let Some(s) = target.get("selector").and_then(Value::as_str) {
        return s.to_string();
    }
    target.get("text").and_then(Value::as_str).map(|t| format!("«{t}»")).unwrap_or_default()
}

fn scroll_line(scroll: &Value) -> String {
    let n = |k: &str| scroll.get(k).and_then(Value::as_f64).unwrap_or(0.0) as i64;
    let at = if scroll.get("atTop").and_then(Value::as_bool) == Some(true) {
        " — at the top"
    } else if scroll.get("atBottom").and_then(Value::as_bool) == Some(true) {
        " — at the bottom"
    } else {
        ""
    };
    format!(
        "{}: y={} of {} (viewport {}){at}",
        scroll.get("container").and_then(Value::as_str).unwrap_or("window"),
        n("y"),
        n("height"),
        n("viewport")
    )
}

fn control_line(c: &Value) -> String {
    let mut line = format!(
        "[{}] {} \"{}\"",
        c.get("ref").and_then(Value::as_u64).unwrap_or(0),
        c.get("role").and_then(Value::as_str).unwrap_or("?"),
        c.get("name").and_then(Value::as_str).unwrap_or("")
    );
    for key in ["value", "placeholder", "href"] {
        if let Some(v) = c.get(key).and_then(Value::as_str) {
            line.push_str(&format!(" {key}=\"{v}\""));
        }
    }
    for key in ["disabled", "checked"] {
        if c.get(key).and_then(Value::as_bool) == Some(true) {
            line.push_str(&format!(" {key}"));
        }
    }
    if let Some(expanded) = c.get("expanded").and_then(Value::as_bool) {
        line.push_str(if expanded { " expanded" } else { " collapsed" });
    }
    let where_ = c.get("where").and_then(Value::as_str).unwrap_or("");
    if where_ != "on screen" && !where_.is_empty() {
        line.push_str(&format!(" ({where_})"));
    }
    line
}

/// A page's state after an action: where it is, what has the focus, how it scrolls.
fn after_line(tab: u64, state: &Value) -> String {
    let mut out = format!(
        "Tab {tab} now: {} — {}",
        state.get("url").and_then(Value::as_str).unwrap_or(""),
        state.get("title").and_then(Value::as_str).unwrap_or("")
    );
    if let Some(focused) = state.get("focused").filter(|f| !f.is_null()) {
        out.push_str(&format!("\nFocus: [{}] {} \"{}\"", focused["ref"], focused["role"].as_str().unwrap_or(""), focused["name"].as_str().unwrap_or("")));
    }
    if let Some(scroll) = state.get("scroll") {
        out.push_str(&format!("\nScroll — {}", scroll_line(scroll)));
    }
    out
}

fn format_snapshot(tab: u64, snap: &Value) -> String {
    let mut out = format!(
        "# {}\n{} · tab {tab}\n",
        snap.get("title").and_then(Value::as_str).filter(|t| !t.is_empty()).unwrap_or("(no title)"),
        snap.get("url").and_then(Value::as_str).unwrap_or("")
    );
    let scrollers = snap.get("scrollers").and_then(Value::as_array).cloned().unwrap_or_default();
    if scrollers.is_empty() {
        out.push_str("Scroll: nothing scrolls — the whole page is on screen.\n");
    } else {
        for scroller in &scrollers {
            out.push_str(&format!("Scroll — {}\n", scroll_line(scroller)));
        }
    }
    if let Some(dialogs) = snap.get("dialogs").and_then(Value::as_array).filter(|d| !d.is_empty()) {
        out.push_str(&format!("Open dialogs: {}\n", dialogs.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" · ")));
    }
    let controls = snap.get("controls").and_then(Value::as_array).cloned().unwrap_or_default();
    let total = snap.get("controlsTotal").and_then(Value::as_u64).unwrap_or(controls.len() as u64);
    out.push_str(&format!("\n## Controls ({} of {total})\n", controls.len()));
    for control in &controls {
        out.push_str(&control_line(control));
        out.push('\n');
    }
    out.push_str("\n## Text\n\n");
    out.push_str(snap.get("text").and_then(Value::as_str).unwrap_or(""));
    crate::applog::scrub(&out)
}

fn size(bytes: f64) -> String {
    if bytes <= 0.0 {
        "—".into()
    } else if bytes < 1024.0 {
        format!("{bytes:.0} B")
    } else if bytes < 1024.0 * 1024.0 {
        format!("{:.1} KB", bytes / 1024.0)
    } else {
        format!("{:.1} MB", bytes / 1024.0 / 1024.0)
    }
}

fn request_line(r: &Value) -> String {
    let status = match r.get("state").and_then(Value::as_str) {
        Some("pending") => "…".to_string(),
        Some("failed") => format!("FAILED ({})", r.get("error").and_then(Value::as_str).unwrap_or("")),
        _ => r.get("status").and_then(Value::as_u64).filter(|s| *s > 0).map(|s| s.to_string()).unwrap_or_else(|| "—".into()),
    };
    format!(
        "{}  {} {}  {}  {}  {}  {} ms",
        r.get("key").and_then(Value::as_str).unwrap_or(""),
        r.get("method").and_then(Value::as_str).unwrap_or("GET"),
        status,
        r.get("kind").and_then(Value::as_str).unwrap_or(""),
        r.get("url").and_then(Value::as_str).unwrap_or(""),
        size(r.get("size").and_then(Value::as_f64).unwrap_or(0.0)),
        r.get("duration").and_then(Value::as_f64).unwrap_or(0.0) as i64,
    )
}

fn failed(r: &Value) -> bool {
    r.get("state").and_then(Value::as_str) == Some("failed") || r.get("status").and_then(Value::as_u64).is_some_and(|s| s >= 400)
}

fn api(r: &Value) -> bool {
    matches!(r.get("kind").and_then(Value::as_str), Some("fetch" | "xhr"))
}

/// Settles after an action: the page gets a moment to react, then a load it started is waited for.
async fn settle(app: &tauri::AppHandle, tab: u64) {
    tokio::time::sleep(Duration::from_millis(350)).await;
    for _ in 0..40 {
        if !tab_info(tab).is_some_and(|t| t.loading) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    let _ = app;
}

fn empty(target: &Value) -> bool {
    target.as_object().is_none_or(|o| o.is_empty())
}

fn named(element: &Value, fallback: &str) -> String {
    element["name"].as_str().filter(|n| !n.is_empty()).map(str::to_string).unwrap_or_else(|| fallback.to_string())
}

fn pretty(value: &Value) -> String {
    serde_json::to_string_pretty(value).unwrap_or_else(|_| value.to_string())
}

fn ms(args: &Value, key: &str, default: u64) -> Duration {
    Duration::from_millis(args.get(key).and_then(Value::as_u64).unwrap_or(default).clamp(100, 60_000))
}

/// One call, answered as MCP content blocks. `root`: the repository the run works in — the only
/// place `browser_upload` takes files from.
pub async fn call(root: &str, acts: bool, name: &str, args: &Value) -> Result<Vec<Value>, String> {
    if ACT.contains(&name) && !acts {
        return Err(format!("{name} is not available to a read-only run"));
    }
    let app = crate::ai_usage::app().ok_or("CodeFlow is not ready yet")?.clone();
    let wanted = args.get("tab").and_then(Value::as_u64);
    let say = |text: String| Ok(vec![json!({"type": "text", "text": text})]);

    if name == "browser_tabs" {
        return tabs_call(&app, args).await;
    }
    if name == "browser_viewport" {
        return viewport_call(&app, wanted, args).await;
    }

    if name == "browser_navigate" {
        let action = text(args, "action");
        let url = text(args, "url");
        let tab = if !action.is_empty() {
            let tab = resolve_tab(&app, wanted)?;
            select_tab(&app, tab);
            go_tab(&app, tab, &action)?;
            let said = match action.as_str() {
                "back" => "volvió a la página anterior",
                "forward" => "avanzó a la página siguiente",
                _ => "recargó la página",
            };
            announce_agent(&app, said);
            tab
        } else {
            if url.is_empty() {
                return Err("give url or action".into());
            }
            let existing = if flag(args, "new_tab") { None } else { resolve_tab(&app, wanted).ok() };
            match existing {
                Some(tab) => {
                    select_tab(&app, tab);
                    navigate_tab(&app, tab, &url)?;
                    tab
                }
                None => {
                    crate::browser_window::open(&app, &url, true).await?;
                    resolve_tab(&app, None)?
                }
            }
        };
        if let Some(window) = tauri::Manager::get_window(&app, &crate::windows::browser_label()) {
            let _ = window.show();
        }
        if !url.is_empty() {
            announce_agent(&app, &format!("abrió {url}"));
        }
        settle(&app, tab).await;
        let info = tab_info(tab).unwrap_or_default();
        let note = if info.loading { " (still loading)" } else { "" };
        return say(format!("Tab {tab}: {} — {}{note}\nTake a browser_snapshot to see it.", info.url, info.title));
    }

    let tab = resolve_tab(&app, wanted)?;
    if ACT.contains(&name) {
        select_tab(&app, tab);
    }
    match name {
        "browser_snapshot" => {
            let max = args.get("max_text").and_then(Value::as_u64).unwrap_or(12_000).clamp(500, 60_000);
            let snap = agent(&app, tab, "snapshot", &[json!(max), json!(250)]).await?;
            say(format_snapshot(tab, &snap))
        }
        "browser_screenshot" => {
            let target = target(args);
            let info = tab_info(tab).unwrap_or_default();
            let (data, mime, note) = if flag(args, "full_page") {
                full_page(&app, tab).await?
            } else if !empty(&target) {
                let frame = agent(&app, tab, "frame", std::slice::from_ref(&target)).await?;
                tokio::time::sleep(Duration::from_millis(150)).await;
                let shot = decode_image(&screenshot(&app, tab).await?)?;
                let b = &frame["box"];
                let n = |k: &str| b[k].as_f64().unwrap_or(0.0);
                let inner = frame["innerWidth"].as_f64().unwrap_or(shot.width() as f64);
                let piece = crop_box(&shot, inner, (n("x"), n("y"), n("width"), n("height"))).ok_or("the element is not on screen (zero size, or hidden)")?;
                let clipped = n("y") < 0.0 || n("y") + n("height") > frame["innerHeight"].as_f64().unwrap_or(f64::MAX);
                let (data, mime) = encode_image(&piece, false)?;
                let note = format!(
                    "[{}] {} \"{}\" — {}×{} px{}",
                    frame["ref"],
                    frame["role"].as_str().unwrap_or(""),
                    frame["name"].as_str().unwrap_or(""),
                    n("width") as i64,
                    n("height") as i64,
                    if clipped { " (taller than the screen: only the part on screen)" } else { "" }
                );
                (data, mime, note)
            } else {
                let png = screenshot(&app, tab).await?;
                if base64::engine::general_purpose::STANDARD.decode(&png).is_err() {
                    return Err("the capture came back unreadable".into());
                }
                (png, "image/png", "the screen".to_string())
            };
            Ok(vec![
                json!({"type": "text", "text": format!("Tab {tab}: {} — {} · {note}", info.url, info.title)}),
                json!({"type": "image", "data": data, "mimeType": mime}),
            ])
        }
        "browser_inspect" => {
            let target = target(args);
            if flag(args, "all") {
                let selector = text(args, "selector");
                let words = text(args, "text");
                let found = agent(&app, tab, "query", &[json!(selector), json!(words), json!(args.get("limit").and_then(Value::as_u64).unwrap_or(50))]).await?;
                let items = found["items"].as_array().cloned().unwrap_or_default();
                let mut out = format!("{} match(es){}:\n", found["total"], if items.len() < found["total"].as_u64().unwrap_or(0) as usize { format!(", the first {}", items.len()) } else { String::new() });
                for item in &items {
                    let b = &item["box"];
                    out.push_str(&format!(
                        "[{}] {} {} \"{}\" at {},{} {}×{}{}{} — {}\n",
                        item["ref"],
                        item["element"].as_str().unwrap_or(""),
                        item["role"].as_str().unwrap_or(""),
                        item["text"].as_str().unwrap_or(""),
                        b["x"], b["y"], b["width"], b["height"],
                        if item["visible"] == true { "" } else { " hidden" },
                        match item["where"].as_str() { Some("on screen") | None => String::new(), Some(w) => format!(" ({w})") },
                        item["selector"].as_str().unwrap_or("")
                    ));
                }
                return say(clip(&crate::applog::scrub(&out), MAX_ANSWER));
            }
            if empty(&target) {
                return Err("say which element: ref, selector, text or x/y — or all: true with a selector".into());
            }
            let styles = args.get("styles").cloned().unwrap_or(Value::Null);
            let found = agent(&app, tab, "inspect", &[target, styles, json!(6000)]).await?;
            say(clip(&crate::applog::scrub(&pretty(&found)), MAX_ANSWER))
        }
        "browser_storage" => storage_call(&app, tab, acts, args).await,
        "browser_performance" => {
            let sample = args.get("sample_ms").and_then(Value::as_u64).unwrap_or(0).min(15_000);
            let report = evaluate(&app, tab, &format!("window.__cfAgent.performance({sample})"), Duration::from_millis(sample + 10_000)).await?;
            say(clip(&crate::applog::scrub(&pretty(&report)), MAX_ANSWER))
        }
        "browser_network" => {
            let _ = collect(&app, tab).await;
            let (requests, _) = for_model(tab);
            let key = text(args, "request");
            if !key.is_empty() {
                let entry = requests.iter().find(|r| r.get("key").and_then(Value::as_str) == Some(key.as_str())).ok_or_else(|| format!("no request {key} — list them first"))?;
                return say(clip(&serde_json::to_string_pretty(entry).unwrap_or_default(), MAX_ANSWER));
            }
            let filter = text(args, "filter").to_lowercase();
            let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(80).clamp(1, 500) as usize;
            let shown: Vec<&Value> = requests
                .iter()
                .filter(|r| filter.is_empty() || r.get("url").and_then(Value::as_str).unwrap_or("").to_lowercase().contains(&filter))
                .filter(|r| !flag(args, "failed_only") || failed(r))
                .filter(|r| !flag(args, "api_only") || api(r))
                .collect();
            let failures = shown.iter().filter(|r| failed(r)).count();
            let start = shown.len().saturating_sub(limit);
            let mut out = format!("{} requests ({} failed), newest last — key, method, status, kind, address, size, time:\n", shown.len(), failures);
            for r in &shown[start..] {
                out.push_str(&request_line(r));
                out.push('\n');
            }
            if shown.is_empty() {
                out.push_str("(none yet — this records from the moment the page loaded in CodeFlow's browser)\n");
            }
            out.push_str("\nbrowser_network with request: <key> shows one in full.");
            say(clip(&out, MAX_ANSWER))
        }
        "browser_console" => {
            let _ = collect(&app, tab).await;
            let (_, console) = for_model(tab);
            let level = text(args, "level");
            let keep = |l: &str| match level.as_str() {
                "error" => l == "error",
                "warn" => l == "error" || l == "warn",
                _ => true,
            };
            let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(100).clamp(1, 500) as usize;
            let shown: Vec<&Value> = console.iter().filter(|c| keep(c.get("level").and_then(Value::as_str).unwrap_or("log"))).collect();
            let start = shown.len().saturating_sub(limit);
            let mut out = format!("{} console entries, newest last:\n", shown.len());
            for c in &shown[start..] {
                out.push_str(&format!("[{}] {}\n", c.get("level").and_then(Value::as_str).unwrap_or("log"), c.get("text").and_then(Value::as_str).unwrap_or("")));
            }
            say(clip(&out, MAX_ANSWER))
        }
        "browser_click" => {
            let target = target(args);
            let options = json!({"button": text(args, "button"), "double": flag(args, "double")});
            let done = agent(&app, tab, "click", &[target.clone(), options]).await?;
            let clicked = done.get("clicked").cloned().unwrap_or(Value::Null);
            let how = match (text(args, "button").as_str(), flag(args, "double")) {
                ("right", _) => "hizo clic derecho en",
                ("middle", _) => "hizo clic con la rueda en",
                (_, true) => "hizo doble clic en",
                _ => "hizo clic en",
            };
            announce_agent(&app, &format!("{how} «{}»", named(&clicked, &says(&target))));
            settle(&app, tab).await;
            let state = agent(&app, tab, "snapshot", &[json!(0), json!(0)]).await.unwrap_or(done);
            say(format!("Clicked [{}] {} \"{}\".\n{}", clicked["ref"], clicked["role"].as_str().unwrap_or(""), clicked["name"].as_str().unwrap_or(""), after_line(tab, &state)))
        }
        "browser_type" => {
            let target = target(args);
            let value = args.get("value").and_then(Value::as_str).unwrap_or_default().to_string();
            let clear = args.get("clear").and_then(Value::as_bool).unwrap_or(true);
            let named = if target.as_object().is_some_and(|o| o.is_empty()) { Value::Null } else { target.clone() };
            let done = agent(&app, tab, "type", &[named, json!(value), json!(clear), json!(flag(args, "submit"))]).await?;
            let typed = done.get("typed").cloned().unwrap_or(Value::Null);
            announce_agent(&app, &format!("escribió en «{}»", typed["name"].as_str().filter(|n| !n.is_empty()).unwrap_or(&says(&target))));
            if flag(args, "submit") {
                settle(&app, tab).await;
            }
            say(format!("Wrote into [{}] {} \"{}\".\n{}", typed["ref"], typed["role"].as_str().unwrap_or(""), typed["name"].as_str().unwrap_or(""), after_line(tab, &done)))
        }
        "browser_key" => {
            let key = text(args, "key");
            if key.is_empty() {
                return Err("give a key".into());
            }
            let modifiers = json!({"shiftKey": flag(args, "shift"), "ctrlKey": flag(args, "ctrl"), "altKey": flag(args, "alt"), "metaKey": flag(args, "meta")});
            let done = agent(&app, tab, "key", &[json!(key), modifiers]).await?;
            announce_agent(&app, &format!("pulsó {key}"));
            settle(&app, tab).await;
            say(format!("Pressed {key}.\n{}", after_line(tab, &done)))
        }
        "browser_scroll" => {
            let mut options = target(args).as_object().cloned().unwrap_or_default();
            if let Some(to) = args.get("to").and_then(Value::as_str) {
                options.insert("to".into(), json!(to));
            }
            for key in ["by", "y"] {
                if let Some(n) = args.get(key).and_then(Value::as_f64) {
                    options.insert(key.into(), json!(n));
                }
            }
            if !text(args, "text").is_empty() {
                // An element named by its words is brought into view, never scrolled itself.
                options.insert("into".into(), json!(true));
            }
            let done = agent(&app, tab, "scroll", &[Value::Object(options)]).await?;
            announce_agent(&app, "desplazó la página");
            say(after_line(tab, &done))
        }
        "browser_hover" => {
            let target = target(args);
            let done = agent(&app, tab, "hover", std::slice::from_ref(&target)).await?;
            let hovered = done.get("hovered").cloned().unwrap_or(Value::Null);
            announce_agent(&app, &format!("pasó el puntero sobre «{}»", named(&hovered, &says(&target))));
            tokio::time::sleep(Duration::from_millis(250)).await;
            say(format!("Hovering [{}] {} \"{}\".\n{}", hovered["ref"], hovered["role"].as_str().unwrap_or(""), hovered["name"].as_str().unwrap_or(""), after_line(tab, &done)))
        }
        "browser_drag" => {
            let from = args.get("from").cloned().filter(Value::is_object).ok_or("give from: {ref} | {selector} | {text} | {x, y}")?;
            let to = args.get("to").cloned().filter(Value::is_object).ok_or("give to: {ref} | {selector} | {text} | {x, y} | {dx, dy}")?;
            let steps = args.get("steps").and_then(Value::as_u64).unwrap_or(12);
            let done = agent(&app, tab, "drag", &[from.clone(), to, json!(steps)]).await?;
            announce_agent(&app, &format!("arrastró «{}» hasta «{}»", named(&done["dragged"], &says(&from)), named(&done["onto"], "su destino")));
            settle(&app, tab).await;
            say(format!(
                "Dragged [{}] \"{}\" from {},{} to {},{} onto [{}] \"{}\"{}.\n{}",
                done["dragged"]["ref"],
                done["dragged"]["name"].as_str().unwrap_or(""),
                done["from"]["x"].as_f64().unwrap_or(0.0) as i64,
                done["from"]["y"].as_f64().unwrap_or(0.0) as i64,
                done["to"]["x"].as_f64().unwrap_or(0.0) as i64,
                done["to"]["y"].as_f64().unwrap_or(0.0) as i64,
                done["onto"]["ref"],
                done["onto"]["name"].as_str().unwrap_or(""),
                if done["html5"] == true { ", with HTML5 drag-and-drop events" } else { "" },
                after_line(tab, &done)
            ))
        }
        "browser_upload" => {
            let paths: Vec<String> = args.get("files").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect()).unwrap_or_default();
            if paths.is_empty() {
                return Err("give files: paths relative to the repository's root".into());
            }
            let mut files = Vec::new();
            let mut total = 0u64;
            for path in &paths {
                let file = crate::browser_tools::file_in(root, path)?;
                let file_name = file.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
                if looks_secret(&file_name) {
                    return Err(format!("{path} looks like a secret (keys, .env, credentials): it is not handed to a page"));
                }
                total += std::fs::metadata(&file).map(|m| m.len()).unwrap_or(0);
                if total > MAX_UPLOAD {
                    return Err("more than 10 MB of files: a page gets at most that much at once".into());
                }
                let bytes = std::fs::read(&file).map_err(|e| format!("{path}: {e}"))?;
                files.push(json!({"name": file_name, "type": mime_of(&file_name), "data": base64::engine::general_purpose::STANDARD.encode(bytes)}));
            }
            let target = target(args);
            let named_target = if empty(&target) { Value::Null } else { target.clone() };
            let done = agent(&app, tab, "upload", &[named_target, Value::Array(files)]).await?;
            let names = paths.iter().map(|p| p.rsplit('/').next().unwrap_or(p)).collect::<Vec<_>>().join(", ");
            announce_agent(&app, &format!("subió {names}"));
            settle(&app, tab).await;
            say(format!(
                "Gave {} to [{}] {} \"{}\" ({}).\n{}",
                names,
                done["into"]["ref"],
                done["into"]["role"].as_str().unwrap_or(""),
                done["into"]["name"].as_str().unwrap_or(""),
                if done["how"] == "drop" { "dropped on it" } else { "as the field's files" },
                after_line(tab, &done)
            ))
        }
        "browser_wait" => {
            let target = target(args);
            let mut cond = serde_json::Map::new();
            if !empty(&target) {
                cond.insert("target".into(), target.clone());
                cond.insert("gone".into(), json!(flag(args, "gone")));
            }
            let url = text(args, "url_contains");
            if !url.is_empty() {
                cond.insert("url_contains".into(), json!(url));
            }
            if flag(args, "network_idle") {
                cond.insert("network_idle_ms".into(), json!(500));
            }
            if flag(args, "loaded") {
                cond.insert("page_loaded".into(), json!(true));
            }
            if cond.is_empty() {
                return Err("say what to wait for: an element (ref, selector, text), gone, url_contains, network_idle or loaded".into());
            }
            let timeout = ms(args, "timeout_ms", 10_000);
            let deadline = std::time::Instant::now() + timeout;
            let cond = Value::Object(cond);
            loop {
                // A navigation in between leaves the page without an answer for a moment: asked again.
                if agent(&app, tab, "ready", std::slice::from_ref(&cond)).await.ok().and_then(|v| v.as_bool()) == Some(true) {
                    let state = agent(&app, tab, "snapshot", &[json!(0), json!(0)]).await.unwrap_or(Value::Null);
                    return say(format!("Done waiting.\n{}", after_line(tab, &state)));
                }
                if std::time::Instant::now() >= deadline {
                    return Err(format!("still not so after {} ms", timeout.as_millis()));
                }
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
        }
        "browser_mock" => {
            let action = text(args, "action");
            let rule = match action.as_str() {
                "add" => {
                    let mode = Some(text(args, "mode")).filter(|m| !m.is_empty()).unwrap_or_else(|| "respond".into());
                    let mut headers = args.get("headers").cloned().filter(Value::is_object).unwrap_or_else(|| json!({}));
                    let body = match args.get("json") {
                        Some(value) if !value.is_null() => {
                            if !headers.as_object().is_some_and(|h| h.keys().any(|k| k.eq_ignore_ascii_case("content-type"))) {
                                headers["content-type"] = json!("application/json");
                            }
                            json!(value.to_string())
                        }
                        _ => args.get("body").cloned().unwrap_or(Value::Null),
                    };
                    if mode == "delay" && args.get("delay_ms").and_then(Value::as_u64).unwrap_or(0) == 0 {
                        return Err("delay needs delay_ms".into());
                    }
                    json!({
                        "match": text(args, "match"), "method": text(args, "method"), "action": mode,
                        "status": args.get("status").cloned().unwrap_or(json!(200)), "headers": headers, "body": body,
                        "delay_ms": args.get("delay_ms").cloned().unwrap_or(json!(0)), "times": args.get("times").cloned().unwrap_or(json!(0))
                    })
                }
                "remove" => json!({"id": args.get("id").and_then(Value::as_u64).ok_or("remove needs id — list the rules first")?}),
                "list" | "clear" => Value::Null,
                _ => return Err("action: add, list, remove or clear".into()),
            };
            let done = agent(&app, tab, "mock", &[json!(action), rule]).await?;
            match action.as_str() {
                "add" => announce_agent(&app, &format!("simuló las respuestas de «{}»", text(args, "match"))),
                "remove" | "clear" => announce_agent(&app, "quitó respuestas simuladas"),
                _ => {}
            }
            let rules = done["rules"].as_array().cloned().unwrap_or_default();
            let mut out = format!("{} rule(s) in this tab ({}):\n", rules.len(), done["origin"].as_str().unwrap_or(""));
            for rule in &rules {
                out.push_str(&format!(
                    "#{} {} {} → {}{}{}{} · used {}×\n",
                    rule["id"],
                    rule["method"].as_str().filter(|m| !m.is_empty()).unwrap_or("any"),
                    rule["match"].as_str().unwrap_or(""),
                    rule["action"].as_str().unwrap_or(""),
                    if rule["action"] == "respond" { format!(" {}", rule["status"]) } else { String::new() },
                    rule["delay_ms"].as_u64().filter(|d| *d > 0).map(|d| format!(" after {d} ms")).unwrap_or_default(),
                    rule["times"].as_u64().filter(|t| *t > 0).map(|t| format!(", {t} time(s)")).unwrap_or_default(),
                    rule["hits"].as_u64().unwrap_or(0)
                ));
            }
            if action == "add" {
                out.push_str("Calls made from now on are answered so; reload (browser_navigate action: reload) for the ones the page makes while loading.");
            }
            say(out)
        }
        "browser_dialogs" => {
            let mode = text(args, "mode");
            let policy = if mode.is_empty() { Value::Null } else { json!({"mode": mode, "prompt_text": args.get("prompt_text").cloned().unwrap_or(Value::Null)}) };
            let done = agent(&app, tab, "dialogs", &[policy]).await?;
            if !mode.is_empty() {
                announce_agent(&app, match mode.as_str() {
                    "accept" => "aceptará los avisos de la página",
                    "dismiss" => "cancelará los avisos de la página",
                    _ => "dejó los avisos de la página para ti",
                });
            }
            say(clip(&crate::applog::scrub(&pretty(&done)), MAX_ANSWER))
        }
        "browser_eval" => {
            let expression = text(args, "expression");
            if expression.is_empty() {
                return Err("give an expression".into());
            }
            announce_agent(&app, "ejecutó JavaScript en la página");
            let value = evaluate(&app, tab, &expression, ms(args, "timeout_ms", 10_000)).await?;
            let shown = serde_json::to_string_pretty(&value).unwrap_or_else(|_| value.to_string());
            say(clip(&crate::applog::scrub(&shown), MAX_ANSWER))
        }
        other => Err(format!("unknown tool {other}")),
    }
}

fn looks_secret(file_name: &str) -> bool {
    let name = file_name.to_ascii_lowercase();
    name.starts_with(".env")
        || name.starts_with("id_rsa")
        || name.starts_with("id_ed25519")
        || name.starts_with("id_ecdsa")
        || name.contains("credential")
        || name.contains("secret")
        || [".pem", ".key", ".p12", ".pfx", ".keystore", ".jks", ".kdbx"].iter().any(|ext| name.ends_with(ext))
}

fn mime_of(file_name: &str) -> &'static str {
    let ext = file_name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "avif" => "image/avif",
        "pdf" => "application/pdf",
        "json" => "application/json",
        "csv" => "text/csv",
        "txt" | "md" | "log" => "text/plain",
        "html" | "htm" => "text/html",
        "xml" => "application/xml",
        "zip" => "application/zip",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        _ => "application/octet-stream",
    }
}

async fn tabs_call(app: &tauri::AppHandle, args: &Value) -> Result<Vec<Value>, String> {
    let say = |text: String| Ok(vec![json!({"type": "text", "text": text})]);
    let tab = args.get("tab").and_then(Value::as_u64);
    match text(args, "action").as_str() {
        "list" => say(crate::browser_window::current()),
        "new" => {
            let url = text(args, "url");
            if url.is_empty() {
                crate::windows::open_browser_window(app).await?;
                crate::browser_window::new_tab(app)?;
                announce_agent(app, "abrió una pestaña nueva");
                return say("A new, empty tab is on screen: load something in it with browser_navigate.".into());
            }
            crate::browser_window::open(app, &url, true).await?;
            announce_agent(app, &format!("abrió {url} en una pestaña nueva"));
            let id = resolve_tab(app, None)?;
            settle(app, id).await;
            let info = tab_info(id).unwrap_or_default();
            say(format!("Tab {id}: {} — {}", info.url, info.title))
        }
        "select" => {
            let id = tab.ok_or("select needs tab")?;
            if tab_info(id).is_none() {
                return Err(format!("there is no tab {id} — list them first"));
            }
            select_tab(app, id);
            say(format!("Tab {id} is on screen."))
        }
        "close" => {
            let id = tab.ok_or("close needs tab")?;
            if tab_info(id).is_none() {
                return Err(format!("there is no tab {id} — list them first"));
            }
            crate::browser_window::close_tab(app, id);
            announce_agent(app, &format!("cerró la pestaña {id}"));
            say(format!("Closed tab {id}.\n{}", crate::browser_window::current()))
        }
        _ => Err("action: list, new, select or close".into()),
    }
}

async fn viewport_call(app: &tauri::AppHandle, wanted: Option<u64>, args: &Value) -> Result<Vec<Value>, String> {
    let size = text(args, "size");
    let width = args.get("width").and_then(Value::as_u64);
    let height = args.get("height").and_then(Value::as_u64);
    let asked = if size == "reset" {
        None
    } else if let Some(&(_, w, h)) = VIEWPORTS.iter().find(|(name, _, _)| *name == size) {
        Some((width.map(|w| w as u32).unwrap_or(w), height.map(|h| h as u32).unwrap_or(h)))
    } else if let (Some(w), Some(h)) = (width, height) {
        Some((w as u32, h as u32))
    } else {
        return Err("give size (phone, tablet, laptop, desktop… or reset), or width and height".into());
    };
    let asked = asked.map(|(w, h)| (w.clamp(200, 4000), h.clamp(200, 4000)));
    let tab = resolve_tab(app, wanted)?;
    let got = crate::browser_window::set_viewport(app, asked);
    announce_agent(app, &match asked {
        Some((w, h)) => format!("puso la página a {w} × {h}"),
        None => "devolvió la página al tamaño de la ventana".to_string(),
    });
    tokio::time::sleep(Duration::from_millis(300)).await;
    let page = evaluate(app, tab, "({width: innerWidth, height: innerHeight, ratio: devicePixelRatio, mobile: matchMedia('(max-width: 768px)').matches})", Duration::from_secs(5))
        .await
        .unwrap_or(Value::Null);
    let mut out = match asked {
        Some((w, h)) => format!("Asked for {w} × {h}."),
        None => "Back to filling the window.".to_string(),
    };
    if let Some((w, h)) = got {
        out.push_str(&format!(" The page has {} × {} of the window", w as i64, h as i64));
        if asked.is_some_and(|(aw, ah)| (aw as f64) > w + 0.5 || (ah as f64) > h + 0.5) {
            out.push_str(" — the window is smaller than that: as much as fits");
        }
        out.push('.');
    }
    if !page.is_null() {
        out.push_str(&format!("\nThe page sees innerWidth {} × innerHeight {}, devicePixelRatio {}; (max-width: 768px) {}.", page["width"], page["height"], page["ratio"], if page["mobile"] == true { "matches" } else { "does not match" }));
    }
    Ok(vec![json!({"type": "text", "text": out})])
}

/// The tab's page, scrolled from top to bottom and its captures stitched — the window, or the
/// page's own scrolling panel when the window does not scroll. Puts the scroll back after.
async fn full_page(app: &tauri::AppHandle, tab: u64) -> Result<(String, &'static str, String), String> {
    let area = agent(app, tab, "pageArea", &[]).await?;
    let container = area["container"].as_str().unwrap_or("window").to_string();
    let n = |v: &Value| v.as_f64().unwrap_or(0.0);
    let (bx, by, bw, bh) = (n(&area["box"]["x"]), n(&area["box"]["y"]), n(&area["box"]["width"]), n(&area["box"]["height"]));
    let inner = n(&area["innerWidth"]).max(1.0);
    let total = n(&area["height"]).max(bh);
    let start_y = n(&area["y"]);
    if bw < 1.0 || bh < 1.0 {
        return Err("the page has no area to capture".into());
    }
    let mut canvas: Option<image::RgbaImage> = None;
    let mut scale = 1.0;
    let mut cut = false;
    let mut pos = 0.0;
    for _ in 0..40 {
        let at = n(&agent(app, tab, "scrollArea", &[json!(container), json!(pos)]).await?);
        tokio::time::sleep(Duration::from_millis(220)).await;
        let shot = decode_image(&screenshot(app, tab).await?)?;
        let piece = crop_box(&shot, inner, (bx, by, bw, bh)).ok_or("the page's area is off screen")?;
        if canvas.is_none() {
            scale = shot.width() as f64 / inner;
            let mut height = total * scale;
            if height > MAX_FULL_HEIGHT {
                height = MAX_FULL_HEIGHT;
                cut = true;
            }
            canvas = Some(image::RgbaImage::new(piece.width(), height.round() as u32));
        }
        let Some(board) = canvas.as_mut() else { break };
        let offset = (at * scale).round() as i64;
        image::imageops::replace(board, &piece.to_rgba8(), 0, offset);
        let shown_to = at + bh;
        if shown_to >= total - 1.0 || shown_to * scale >= board.height() as f64 {
            break;
        }
        let next = at + bh;
        if next <= pos - 1.0 {
            break;
        }
        pos = next;
    }
    let _ = agent(app, tab, "scrollArea", &[json!(container), json!(start_y)]).await;
    let board = canvas.ok_or("nothing was captured")?;
    let height_css = (board.height() as f64 / scale).round() as i64;
    let image = image::DynamicImage::ImageRgba8(board);
    let tall = height_css as f64 > bh * 2.0;
    let (data, mime) = encode_image(&image, tall)?;
    let what = if container == "window" { "the whole page".to_string() } else { format!("the page's scrolling panel [{container}]") };
    let note = format!(
        "{what}, {} × {} px{}",
        bw as i64,
        height_css,
        if cut { format!(" — the first {height_css} of {} px (the most one image holds)", total as i64) } else { String::new() }
    );
    Ok((data, mime, note))
}

async fn cookies_of(app: &tauri::AppHandle, tab: u64) -> Result<(Vec<tauri::webview::Cookie<'static>>, url::Url), String> {
    let page = super::page(app, tab)?;
    let url = url::Url::parse(&tab_info(tab).unwrap_or_default().url).map_err(|_| "the tab's address is not a web page".to_string())?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("cookies are kept only for http and https pages".into());
    }
    let asked = url.clone();
    // Off the async threads: WebView2 deadlocks when cookies are read where it handles its events.
    let cookies = tokio::task::spawn_blocking(move || page.cookies_for_url(asked)).await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
    Ok((cookies, url))
}

fn cookie_line(cookie: &tauri::webview::Cookie<'_>) -> String {
    let mut flags = Vec::new();
    if cookie.http_only() == Some(true) {
        flags.push("HttpOnly".to_string());
    }
    if cookie.secure() == Some(true) {
        flags.push("Secure".to_string());
    }
    if let Some(same) = cookie.same_site() {
        flags.push(format!("SameSite={same}"));
    }
    let expires = match cookie.expires_datetime() {
        Some(at) => chrono::DateTime::from_timestamp(at.unix_timestamp(), 0).map(|d| d.format("%Y-%m-%d %H:%M UTC").to_string()).unwrap_or_default(),
        None => "session".to_string(),
    };
    format!(
        "{} = {}  · domain {} · path {} · expires {expires}{}",
        cookie.name(),
        mask_cookie(cookie.name(), cookie.value()),
        cookie.domain().unwrap_or("(host only)"),
        cookie.path().unwrap_or("/"),
        if flags.is_empty() { String::new() } else { format!(" · {}", flags.join(" ")) }
    )
}

async fn storage_call(app: &tauri::AppHandle, tab: u64, acts: bool, args: &Value) -> Result<Vec<Value>, String> {
    let say = |text: String| Ok(vec![json!({"type": "text", "text": clip(&text, MAX_ANSWER)})]);
    let area = text(args, "area");
    let op = Some(text(args, "op")).filter(|o| !o.is_empty()).unwrap_or_else(|| "list".into());
    let key = text(args, "key");
    let writes = !matches!(op.as_str(), "list" | "get");
    if writes && !acts {
        return Err("a read-only run can list and get, not change, what a page keeps".into());
    }
    if writes {
        select_tab(app, tab);
    }
    if area == "cookies" {
        let (cookies, url) = cookies_of(app, tab).await?;
        let page = super::page(app, tab)?;
        return match op.as_str() {
            "list" | "get" => {
                let shown: Vec<_> = cookies.iter().filter(|c| key.is_empty() || c.name() == key).collect();
                let mut out = format!("{} cookie(s) for {} (values that may be credentials are masked):\n", shown.len(), url.origin().ascii_serialization());
                for cookie in shown {
                    out.push_str(&cookie_line(cookie));
                    out.push('\n');
                }
                say(out)
            }
            "set" => {
                if key.is_empty() {
                    return Err("set needs key (the cookie's name) and value".into());
                }
                let value = args.get("value").and_then(Value::as_str).unwrap_or_default().to_string();
                let domain = Some(text(args, "domain")).filter(|d| !d.is_empty()).or_else(|| url.host_str().map(str::to_string)).unwrap_or_default();
                let path = Some(text(args, "path")).filter(|p| !p.is_empty()).unwrap_or_else(|| "/".into());
                let mut cookie = tauri::webview::Cookie::build((key.clone(), value)).domain(domain).path(path).secure(flag(args, "secure")).http_only(flag(args, "http_only"));
                cookie = match text(args, "same_site").as_str() {
                    "strict" => cookie.same_site(tauri::webview::cookie::SameSite::Strict),
                    "none" => cookie.same_site(tauri::webview::cookie::SameSite::None).secure(true),
                    "lax" => cookie.same_site(tauri::webview::cookie::SameSite::Lax),
                    _ => cookie,
                };
                if let Some(seconds) = args.get("max_age_seconds").and_then(Value::as_i64) {
                    cookie = cookie.max_age(tauri::webview::cookie::time::Duration::seconds(seconds));
                }
                let built = cookie.build();
                tokio::task::spawn_blocking(move || page.set_cookie(built)).await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
                announce_agent(app, &format!("guardó la cookie «{key}»"));
                say(format!("Set cookie {key}. Reload for the page to read it."))
            }
            "remove" | "clear" => {
                if op == "remove" && key.is_empty() {
                    return Err("remove needs key (the cookie's name)".into());
                }
                let gone: Vec<_> = cookies.into_iter().filter(|c| op == "clear" || c.name() == key).collect();
                let count = gone.len();
                tokio::task::spawn_blocking(move || {
                    for cookie in gone {
                        page.delete_cookie(cookie).map_err(|e| e.to_string())?;
                    }
                    Ok::<_, String>(())
                })
                .await
                .map_err(|e| e.to_string())??;
                announce_agent(app, &if op == "clear" { format!("borró las cookies de {}", url.host_str().unwrap_or("")) } else { format!("borró la cookie «{key}»") });
                say(format!("Deleted {count} cookie(s). Reload for the page to notice."))
            }
            _ => Err("op: list, get, set, remove or clear".into()),
        };
    }
    if !matches!(area.as_str(), "local" | "session" | "indexeddb" | "cache" | "service_workers") {
        return Err("area: cookies, local, session, indexeddb, cache or service_workers".into());
    }
    let (js_key, js_value, extra) = if area == "indexeddb" {
        (json!(key), json!(text(args, "store")), json!(args.get("limit").and_then(Value::as_u64).unwrap_or(20)))
    } else {
        (json!(key), args.get("value").cloned().unwrap_or(Value::Null), Value::Null)
    };
    let mut answer = agent(app, tab, "storage", &[json!(op), json!(area), js_key, js_value, extra]).await?;
    if writes {
        announce_agent(app, &format!("cambió el almacenamiento de la página ({area}: {op})"));
    }
    // Masked here, by structure, before a model reads any of it.
    if let Some(items) = answer.get_mut("items").and_then(Value::as_array_mut) {
        for item in items {
            let name = item["key"].as_str().unwrap_or("").to_string();
            if let Some(value) = item.get("value").and_then(Value::as_str).map(str::to_string) {
                item["value"] = json!(clip(&mask_value(&name, &value), 3000));
            }
        }
    }
    if area != "indexeddb" || op == "get" {
        if let Some(value) = answer.get("value").and_then(Value::as_str).map(str::to_string) {
            answer["value"] = json!(clip(&mask_value(&key, &value), 20_000));
        }
    }
    if let Some(records) = answer.get_mut("records").and_then(Value::as_array_mut) {
        for record in records {
            if let Some(value) = record.get("value").and_then(Value::as_str).map(str::to_string) {
                record["value"] = json!(clip(&mask_value("", &value), 3000));
            }
        }
    }
    say(crate::applog::scrub(&pretty(&answer)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn acting_is_only_offered_to_a_run_that_may_act() {
        let names = |acts| schemas(acts).iter().map(|t| t["name"].as_str().unwrap().to_string()).collect::<Vec<_>>();
        assert_eq!(names(false), LOOK.iter().map(|s| s.to_string()).collect::<Vec<_>>());
        for name in ACT {
            assert!(names(true).contains(&name.to_string()), "{name}");
        }
        for tool in schemas(false) {
            assert_eq!(tool["annotations"]["readOnlyHint"], true);
        }
    }

    #[test]
    fn a_snapshot_reads_as_a_list_of_numbered_controls() {
        let snap = json!({
            "url": "http://localhost:5173/rules", "title": "Reglas",
            "scrollers": [{"container": "window", "y": 0, "height": 3400, "viewport": 800, "atTop": true}],
            "controls": [{"ref": 3, "role": "button", "name": "Guardar", "where": "on screen"}, {"ref": 4, "role": "input:text", "name": "Nombre", "value": "x", "where": "below"}],
            "controlsTotal": 2, "text": "Hola", "dialogs": []
        });
        let text = format_snapshot(1, &snap);
        assert!(text.contains("[3] button \"Guardar\""));
        assert!(text.contains("[4] input:text \"Nombre\" value=\"x\" (below)"));
        assert!(text.contains("window: y=0 of 3400 (viewport 800) — at the top"));
    }

    #[test]
    fn writes_to_what_a_page_keeps_need_a_run_that_acts() {
        let storage = schemas(false).into_iter().find(|t| t["name"] == "browser_storage").unwrap();
        assert_eq!(storage["inputSchema"]["properties"]["op"]["enum"], json!(["list", "get"]));
    }

    #[test]
    fn secrets_are_not_handed_to_a_page() {
        for name in [".env", ".env.local", "id_rsa", "server.pem", "client.key", "aws-credentials.json", "app_secrets.yaml"] {
            assert!(looks_secret(name), "{name}");
        }
        for name in ["logo.png", "report.pdf", "data.csv", "keyboard.svg"] {
            assert!(!looks_secret(name), "{name}");
        }
        assert_eq!(mime_of("Foto.JPG"), "image/jpeg");
        assert_eq!(mime_of("x.unknown"), "application/octet-stream");
    }

    #[test]
    fn a_target_can_be_a_point() {
        let t = target(&json!({"x": 10.5, "y": 20}));
        assert_eq!(t, json!({"x": 10.5, "y": 20.0}));
        assert_eq!(says(&t), "el punto 10.5,20.0");
    }
}
