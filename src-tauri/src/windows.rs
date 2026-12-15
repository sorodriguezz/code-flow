//! The satellite windows, and the rules that keep exactly one of anything on screen.
//!
//! # What a satellite is
//!
//! A second, third or fourth window holding **one thing**: one app from the rail (the API client,
//! the database client, the agent console…) or one repository. It has a title bar and that thing,
//! and nothing else — no sidebar, no rail, no settings. It is a view, not a session: everything it
//! shows already lives in this process or in SQLite, so closing one loses nothing.
//!
//! # Why the registry is here and not in the frontend
//!
//! Because "is this app already open somewhere?" has to be answerable from *any* window, and each
//! webview only knows its own state. The main window asks this to decide whether its rail icon
//! opens a tab or focuses a window; a satellite asks it to know what it is. One map in the process
//! everybody can see beats four copies gossiping over events.
//!
//! # Detaching moves, it never duplicates
//!
//! [`open_satellite`] is idempotent on `(kind, ref_id)`: asking for one that already exists focuses
//! it instead of building a second. That single property is what removes the whole class of
//! two-editors-on-one-file, two-live-sockets and two-filesystem-watchers problems, and it is why
//! the label is *derived* from what the window holds rather than minted fresh each time.
//!
//! # No limit, and a guard against a loop
//!
//! How many windows a person keeps open is theirs to decide: it is a matter of the machine's
//! memory, which the status bar's panel shows window by window (`sysload.rs`), and there is no
//! setting for it any more. What is left is [`MAX_SATELLITES`] and its two siblings — far past
//! anything a person opens by hand, and there only so a frontend bug or a key held down cannot
//! build windows without end.

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewUrl, WebviewWindowBuilder};

/// A guard against a runaway loop, not a limit on the user. See the module note.
const MAX_SATELLITES: usize = 64;

/// Prefix every satellite label carries.
///
/// Load-bearing in two places outside this file: `capabilities/default.json` grants window
/// permissions to `sat-*`, and the frontend tells a satellite apart from the main window by
/// looking at its own label. Changing it means changing all three.
const LABEL_PREFIX: &str = "sat-";

/// What a satellite holds.
///
/// Four kinds, because they scope differently and the difference is visible to the user. An `App`
/// belongs to a **workspace** — its own: every window holds the workspace it was opened on or
/// switched to from its own title bar, and follows no other window. A `Repo` belongs to one
/// repository, which lives in exactly one workspace, so its workspace is derived from the
/// repository rather than chosen — and a repository that is removed leaves the window saying so
/// rather than showing somebody else's.
///
/// `Quick` belongs to **nothing**, and that is its entire design. It is the global-hotkey ask box:
/// one composer, one answer, no sidebar and no workspace, raised over whatever the user was doing
/// in whatever application. It is a satellite only in the mechanical sense — it is built by this
/// module, it carries the `sat-` prefix so `capabilities/default.json` covers it, and it appears in
/// the registry so `forget` reaps it — but it is **not** counted against the ceiling, the user's or
/// [`MAX_SATELLITES`]: it is hidden, not closed, between uses, so it is "open" all day.
/// Everywhere the main window's desk is put away, this one deliberately stays; see [`close_all`].
///
/// `File` is one editor tab of one repository, torn out of the main window's editor into a window of
/// its own — VS Code's floating editor window, and an island like `App` and `Repo`. Its `ref_id` is
/// `"<project id>:<path in the repository>"`. Detaching *moves* the file there, by the rule in the
/// module note: the main window hands its buffer over and stops showing it, so one file never has
/// two editors, and closing the window gives it back. Smaller than the others when it is built and
/// placed where the tab was dropped (see [`open_satellite`]); it counts against the ceilings like any
/// other window, because it is a whole webview like any other.
#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Debug)]
#[serde(rename_all = "lowercase")]
pub enum SatelliteKind {
    App,
    Repo,
    Quick,
    File,
    /// «Codi»'s window (`crate::codi`): its face, its two switches and what it heard and did. One
    /// window, not counted against the ceilings (like `Quick`), but put away with the desk — and
    /// closing it closes the microphone: nothing listens unseen.
    Codi,
    /// «Te necesitan»: a small window that stays on top and lists what is waiting for a person — a plan
    /// parked at a gate, a spent quota, a reviewer that stopped — with the buttons to answer it, so an
    /// agent is not blocked until somebody finds the main window. One window, not counted against the
    /// ceilings (like `Quick` and `Codi`), and put away with the desk.
    Attention,
    /// One assistant conversation torn out of the side panel — a repository chat or a workspace
    /// chat. `ref_id` is `"panel:<project id>:<conversation id>"` or `"ws:<workspace id>:<conversation
    /// id>"`. Part of the desk (put away and restored with it), with a runaway guard of its own,
    /// [`MAX_CHAT_SATELLITES`].
    Chat,
    /// «Navegador»: the in-app browser for pages that are not the user's own — a site on the internet,
    /// opened from a link, the command palette or an agent (`crate::browser_window`). One window,
    /// built by its own command, holding two webviews: the app's bar on top, the page under it.
    /// Not counted against the ceilings and never parked with the desk — a page is not a screen of
    /// the app to restore — but closed with it.
    Browser,
    /// A conversation with a team or with one agent, or the call with a team, in a window of its
    /// own (the user, 2026-11-26: «ventanas flotantes independientes»). Built by [`float_open`],
    /// frameless: its own bar carries it and folds it — **hidden, not minimised**, to a chip on the
    /// main window's shelf, where it shows what the team is doing and comes back from. `ref_id` is
    /// `"<key>|<conversation>|<workspace>|<owner>"`; the label is derived from the key alone, so
    /// one team, one agent and the call each have one window whichever conversation it shows.
    /// Not counted against the ceilings and not put away with the desk: a call goes on while the
    /// main window is in the tray.
    Float,
}

/// The chat islands' own runaway guard: they do not count against [`MAX_SATELLITES`] (see
/// [`SatelliteKind::Chat`]), so without this a bug could open them without end.
const MAX_CHAT_SATELLITES: usize = 64;

impl SatelliteKind {
    /// Whether it counts as part of the desk — the screens the person arranged — rather than a
    /// summoned utility. The ask box, Codi and this one outlive the desk and are never counted.
    fn is_utility(self) -> bool {
        matches!(self, SatelliteKind::Quick | SatelliteKind::Codi | SatelliteKind::Attention | SatelliteKind::Browser | SatelliteKind::Float)
    }

    /// Whether it spends one of the islands the ceilings allow: everything on the desk but chats.
    fn counts_against_ceiling(self) -> bool {
        !self.is_utility() && self != SatelliteKind::Chat
    }

    fn slug(self) -> &'static str {
        match self {
            SatelliteKind::App => "app",
            SatelliteKind::Repo => "repo",
            SatelliteKind::Quick => "quick",
            SatelliteKind::File => "file",
            SatelliteKind::Codi => "codi",
            SatelliteKind::Attention => "attention",
            SatelliteKind::Chat => "chat",
            SatelliteKind::Browser => "browser",
            SatelliteKind::Float => "float",
        }
    }
}

/// One open satellite, as everything outside this module sees it.
#[derive(Clone, Serialize, Deserialize)]
pub struct SatelliteInfo {
    pub label: String,
    pub kind: SatelliteKind,
    /// Which app or which repository. For an app this is the rail's own id — `"api:requests"`,
    /// `"notes"` — and for a repository it is the project id.
    pub ref_id: String,
    /// What the OS calls the window. Carried here as well as passed to the builder so a restored
    /// window has a title before the frontend has loaded — the alternative is a task bar entry
    /// called "CodeFlow" for the second it takes, on every window, on every launch.
    #[serde(default)]
    pub title: String,
}

/// The `app_settings` row a previous build wrote the desk into. Deleted on startup; see
/// [`forget_persisted_desk`].
const LEGACY_REMEMBERED_KEY: &str = "open_satellites";

/// The open satellites, keyed by label.
///
/// A `Mutex<HashMap>` rather than a walk of `app.webview_windows()` because the label is a
/// *sanitised* derivation of `ref_id` (see [`label_for`]) and sanitising is not reversible: two
/// different ids could produce the same label, and no id can be read back out of one. The map
/// keeps the real values.
#[derive(Default)]
pub struct SatelliteRegistry {
    open: Mutex<HashMap<String, SatelliteInfo>>,
    /// The desk, put away.
    ///
    /// Filled by [`close_all`] — the one path where windows go because the *app* is going, not
    /// because anybody closed them — and drained by [`restore_satellites`] when the main window
    /// comes back from the tray. In memory, so it dies with the process.
    ///
    /// It was declared and never written: `close_all` closed the windows and parked nothing, so the
    /// tray restore always found an empty list and the only test filled it by hand. Parking now
    /// happens in [`SatelliteRegistry::put_away`], which `close_all` calls and the tests go through.
    ///
    /// # Why this is not a settings row any more
    ///
    /// It was, and the feature that built on it was wrong twice over. The small wrong: a satellite
    /// closed with its own ✕ goes to the platform, lands on `Destroyed`, and never passes through
    /// the command that would have taken it out of the row — so the row only ever grew, and every
    /// window ever detached came back on every launch. The large wrong is the one that survived
    /// fixing that: opening three windows nobody asked for, before the user has done anything, is
    /// not a service. Putting the app away for a moment and bringing it back should look the same;
    /// *starting* it should start with one window.
    parked: Mutex<Vec<Parked>>,
    /// The satellites that hold work nothing else has — an editor buffer typed into and not saved.
    /// Reported by each window itself through [`set_window_unsaved`], because the webview is the
    /// only place that knows; read by [`close_all`], which hides these instead of closing them.
    unsaved: Mutex<HashSet<String>>,
}

/// One window put away by [`close_all`].
#[derive(Clone)]
struct Parked {
    info: SatelliteInfo,
    /// Hidden rather than closed, because closing it would have destroyed unsaved work — so the
    /// restore shows the same window again instead of building a new one.
    hidden: bool,
}

/// What [`SatelliteRegistry::put_away`] decided: which windows to close and which to hide.
#[derive(Debug, Default, PartialEq, Eq)]
struct PutAway {
    close: Vec<String>,
    hide: Vec<String>,
}

impl SatelliteRegistry {
    /// The satellites that count against the ceilings — every one but the ask box. See
    /// [`SatelliteKind::Quick`].
    fn counted(held: &HashMap<String, SatelliteInfo>) -> usize {
        held.values().filter(|info| info.kind.counts_against_ceiling()).count()
    }

    /// The chat islands open — what [`MAX_CHAT_SATELLITES`] is measured against.
    fn chats(held: &HashMap<String, SatelliteInfo>) -> usize {
        held.values().filter(|info| info.kind == SatelliteKind::Chat).count()
    }

    /// The window showing `(kind, ref_id)`, found by what it holds rather than by [`label_for`]: a
    /// chat island turned to another conversation keeps the label it was built with.
    fn holding(held: &HashMap<String, SatelliteInfo>, kind: SatelliteKind, ref_id: &str) -> Option<String> {
        held.values().find(|info| info.kind == kind && info.ref_id == ref_id).map(|info| info.label.clone())
    }

    /// Turns the chat island `label` to `ref_id`, in the registry only. Refused when `label` is not a
    /// chat island, or when another window already holds `ref_id` — detaching moves, never duplicates.
    fn retarget_chat(
        held: &mut HashMap<String, SatelliteInfo>,
        label: &str,
        ref_id: &str,
        title: &str,
    ) -> Result<(), String> {
        if let Some(other) = Self::holding(held, SatelliteKind::Chat, ref_id).filter(|other| other != label) {
            return Err(format!("that conversation is already open in {other}"));
        }
        let info = held
            .get_mut(label)
            .filter(|info| info.kind == SatelliteKind::Chat)
            .ok_or_else(|| "that window is not a chat window".to_string())?;
        info.ref_id = ref_id.to_string();
        info.title = title.to_string();
        Ok(())
    }

    /// Parks the desk and says what to do with each window: the half of [`close_all`] that needs no
    /// window system, and the half the tests exercise.
    ///
    /// Replaces whatever was parked before rather than adding to it: this runs once per trip to the
    /// tray and the restore drains it on the way back, so an older list can only be one the user has
    /// already been handed back.
    fn put_away(&self) -> PutAway {
        let unsaved = self.unsaved.lock().map(|set| set.clone()).unwrap_or_default();
        let mut parked = Vec::new();
        let mut plan = PutAway::default();
        if let Ok(held) = self.open.lock() {
            let mut desk: Vec<&SatelliteInfo> =
                held.values().filter(|info| !info.kind.is_utility()).collect();
            // A stable order, so the windows come back in the same one every time.
            desk.sort_by(|a, b| a.label.cmp(&b.label));
            for info in desk {
                let hidden = unsaved.contains(&info.label);
                if hidden {
                    plan.hide.push(info.label.clone());
                } else {
                    plan.close.push(info.label.clone());
                }
                parked.push(Parked { info: info.clone(), hidden });
            }
        }
        if let Ok(mut slot) = self.parked.lock() {
            *slot = parked;
        }
        plan
    }

    /// Takes the parked desk, once. See [`restore_satellites`].
    fn take_parked(&self) -> Vec<Parked> {
        self.parked.lock().map(|mut held| std::mem::take(&mut *held)).unwrap_or_default()
    }
}

/// The label for a given satellite, derived so that opening the same thing twice is the same
/// window.
///
/// Tauri labels accept `[a-zA-Z0-9-/:_]`, which the two id shapes in play here already satisfy —
/// project ids are UUIDs, rail ids are lowercase words with at most a colon. Anything else is
/// folded to `_` regardless, because a label the platform rejects is a window that never opens and
/// an error the user cannot act on.
fn label_for(kind: SatelliteKind, ref_id: &str) -> String {
    // A file's id is a path, and paths are exactly the ids the folding below would merge:
    // `src/a-b.ts` and `src/a_b.ts` fold to the same label, and the second window would "already
    // exist" — the first one would come forward instead. So a file's label is a digest of its id
    // rather than a spelling of it. Stable across runs (no random seed), which the restore needs.
    if kind == SatelliteKind::File || kind == SatelliteKind::Chat || kind == SatelliteKind::Float {
        return format!("{LABEL_PREFIX}{}-{:016x}", kind.slug(), fnv1a64(ref_id));
    }
    let safe: String = ref_id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect();
    format!("{LABEL_PREFIX}{}-{}", kind.slug(), safe)
}

/// FNV-1a, 64 bits — a digest for [`label_for`], where all that matters is that two paths a person
/// has open at once never share one. Not a security property, so no crate for it.
fn fnv1a64(text: &str) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in text.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

/// Whether a window label belongs to a satellite. The main window is `"main"`; nothing else here
/// is.
pub fn is_satellite(label: &str) -> bool {
    label.starts_with(LABEL_PREFIX)
}

/// The island holding rail app `key` (`notes`, `api:requests`…), when one is open — where an action
/// on that app has to run (`crate::codi::ui`).
pub fn satellite_for_app(registry: &SatelliteRegistry, key: &str) -> Option<String> {
    let held = registry.open.lock().ok()?;
    held.values().find(|info| info.kind == SatelliteKind::App && info.ref_id == key).map(|info| info.label.clone())
}

/// The labels of every island open — `ui.state` asks each of them.
pub fn satellite_labels(registry: &SatelliteRegistry) -> Vec<String> {
    registry
        .open
        .lock()
        .map(|held| held.values().filter(|info| !info.kind.is_utility()).map(|info| info.label.clone()).collect())
        .unwrap_or_default()
}

/// Every satellite currently open.
#[tauri::command]
pub fn list_satellites(registry: tauri::State<SatelliteRegistry>) -> Vec<SatelliteInfo> {
    registry
        .open
        .lock()
        .map(|held| held.values().cloned().collect())
        .unwrap_or_default()
}

/// Opens the window for one app or one repository, or focuses the one already showing it.
///
/// `title` is what the OS window is called — the task bar, the window menu, ⌘` — so it is passed in
/// rather than derived here: the name of an app is a translated string and the name of a repository
/// is user data, and neither belongs in Rust.
///
/// `workspace_id` is the workspace of the window it was opened from, and the window opens on it.
/// `None` is a restore from the tray, where the window goes back to the workspace it recorded for
/// itself. A window that is already open ignores it: it keeps the workspace it was switched to.
///
/// Returns the label either way, so the caller can go straight on to focusing it.
///
/// `x`/`y` place the window's top-left corner, in logical screen pixels — where a tab dragged out of
/// the editor was let go. Absent, the window cascades off the others as it always has.
#[tauri::command]
pub async fn open_satellite(
    app: AppHandle,
    kind: SatelliteKind,
    ref_id: String,
    title: String,
    workspace_id: Option<String>,
    x: Option<f64>,
    y: Option<f64>,
) -> Result<String, String> {
    let label = label_for(kind, &ref_id);

    // Worth a line in the log, permanently. A window appearing is the most visible thing this
    // module does and the least self-explanatory: "why did that open?" is answerable from here and
    // nowhere else, because the two callers — a click on ↗, and the tray restore — leave no other
    // trace. It is one line per window, not per frame.
    crate::applog::info(&format!("window: open_satellite {label}"));

    // Already open: this is the "detaching moves, never duplicates" rule in its most literal form.
    // Looked up by what each window holds first: a chat island turned to this conversation
    // (`retarget_chat_satellite`) has another conversation's label.
    let holder = app
        .state::<SatelliteRegistry>()
        .open
        .lock()
        .ok()
        .and_then(|held| SatelliteRegistry::holding(&held, kind, &ref_id));
    let existing = holder.and_then(|held| app.get_webview_window(&held)).or_else(|| app.get_webview_window(&label));
    if let Some(existing) = existing {
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(existing.label().to_string());
    }

    let registry = app.state::<SatelliteRegistry>();
    {
        let held = registry.open.lock().map_err(|e| e.to_string())?;
        if kind == SatelliteKind::Chat {
            if SatelliteRegistry::chats(&held) >= MAX_CHAT_SATELLITES {
                return Err(format!("too many chat windows are open (limit {MAX_CHAT_SATELLITES})"));
            }
        } else if SatelliteRegistry::counted(&held) >= MAX_SATELLITES {
            return Err(format!("too many windows are open (limit {MAX_SATELLITES})"));
        }
    }

    // The satellite's own HTML entry, not `index.html` with a flag. The whole point of the second
    // entry is that the shell — sidebar, rail, command palette, settings, the guided tour — is not
    // in this window's bundle at all, so it cannot be loaded by accident and cannot cost anything.
    //
    // The identity travels in the query string because it is needed to paint the first frame, and a
    // command round-trip before the first frame is a window that opens empty and then fills in.
    let mut url = format!(
        "window.html?kind={}&ref={}",
        kind.slug(),
        urlencode(&ref_id)
    );
    // In the query string for the same reason as the identity: the window picks its workspace
    // while it boots, before any command could answer. Recording it in a setting for the window to
    // read instead would race the window's own first read.
    if let Some(workspace) = workspace_id.as_deref().filter(|w| !w.is_empty()) {
        url.push_str(&format!("&ws={}", urlencode(workspace)));
    }

    let look = crate::glass::stored(&app);
    // A floating editor is one file, not a screen of the app: it opens at the size of a reference
    // window you keep beside your work, and may be made much smaller than a screen would tolerate.
    let ((width, height), (min_width, min_height)) = match kind {
        SatelliteKind::File => ((820.0, 600.0), (360.0, 240.0)),
        // A conversation is a column, not a screen.
        SatelliteKind::Chat => ((560.0, 760.0), (340.0, 320.0)),
        _ => ((1100.0, 760.0), (560.0, 420.0)),
    };
    // Where the tab was dropped, when it was dropped; cascaded off the main window otherwise rather
    // than centred: four centred windows land on top of each other, which looks exactly like
    // nothing happening.
    let (left, top) = match (x, y) {
        (Some(x), Some(y)) if x.is_finite() && y.is_finite() => (x, y),
        _ => (cascade_offset(&app), cascade_offset(&app) + 24.0),
    };
    let mut builder = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(url.into()))
        // The app's own pages: no inspector outside debug builds (Tauri's `devtools` feature is for
        // «Navegador»'s pages, `browser_window::open_in`).
        .devtools(cfg!(debug_assertions))
        // As the main window (see `lib.rs`): without it WebView2 refuses every clipboard read.
        .enable_clipboard_access()
        // WebView2's own keys off (Windows only; a no-op elsewhere): F5 and Ctrl+R reloaded the whole app,
        // Ctrl+F opened the browser's find bar and Ctrl+P its print dialog, ahead of the app's own shortcuts.
        .browser_accelerator_keys(false)
        // Always, as the main window is (`tauri.conf.json`): the see-through setting can only be
        // switched live on a window that was built able to show it. See `glass`.
        .transparent(true)
        .title(&title)
        .inner_size(width, height)
        .min_inner_size(min_width, min_height)
        .position(left, top);
    if let Some(script) = crate::glass::init_script(&look) {
        builder = builder.initialization_script(script);
    }

    builder = with_satellite_chrome(&app, builder);

    let window = builder.build().map_err(|e| e.to_string())?;
    crate::glass::on_create(&window, &look);

    if let Ok(mut held) = registry.open.lock() {
        held.insert(
            label.clone(),
            SatelliteInfo { label: label.clone(), kind, ref_id, title: title.clone() },
        );
    }
    announce(&app);
    Ok(label)
}

/// The frame every satellite that holds a screen is built with — see the note inside.
fn with_satellite_chrome<'a>(
    app: &'a AppHandle,
    mut builder: WebviewWindowBuilder<'a, tauri::Wry, AppHandle>,
) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    // Same chrome as the main window, because a satellite draws the same title bar. On macOS that
    // means keeping the real decorations (and with them the rounded corners and a working green
    // button) while the webview paints under them; everywhere else it means no frame at all so the
    // bar can be ours. See `tauri.conf.json` and `tauri.macos.conf.json`, which say this for the
    // main window — this is the same statement for windows that have no entry there.
    #[cfg(target_os = "macos")]
    {
        builder = builder
            .decorations(true)
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true);
        // The traffic lights where the main window has them — `trafficLightPosition` in
        // `tauri.macos.conf.json`, read from there so the two cannot drift. A satellite draws the
        // same 44px title row as the main window now, and at AppKit's default spot the lights sat
        // above the row's middle and ran straight into the title that followed them.
        if let Some(position) = app
            .config()
            .app
            .windows
            .iter()
            .find(|window| window.label == "main")
            .and_then(|window| window.traffic_light_position.as_ref())
        {
            builder = builder.traffic_light_position(tauri::LogicalPosition::new(position.x, position.y));
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        builder = builder.decorations(false);
    }
    builder
}

/// Where the next satellite lands, so a second one does not open exactly on top of the first.
///
/// Counts what is already open rather than keeping a cursor: closing three windows and opening one
/// should put it back near the top left, not continue marching off the screen.
fn cascade_offset(app: &AppHandle) -> f64 {
    let open = app
        .state::<SatelliteRegistry>()
        .open
        .lock()
        .map(|held| held.len())
        .unwrap_or(0);
    120.0 + (open % 5) as f64 * 32.0
}

/// Percent-encoding for a query value: everything but the unreserved characters (and `/`, kept so
/// a floating editor's path stays readable in the log) goes as `%XX` of its UTF-8 bytes.
///
/// It used to escape only what a query would read as structure (`:`, `&`, `=`, `#`, space, `%`,
/// `+`) and pass the rest through. A floating chat's ref is `key|chat|workspace|owner`, and older
/// macOS — what an Intel Mac usually runs — refuses a URL with a literal `|` (or an accented letter
/// in a path): the window loaded with no query and said «Esta ventana no tiene nada que mostrar»
/// (2026-11-30). `URLSearchParams` decodes every escape, so the window reads back exactly what was put in.
fn urlencode(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' | b'/' => out.push(byte as char),
            other => out.push_str(&format!("%{other:02X}")),
        }
    }
    out
}

/// Turns the chat island `label` to another conversation, in the same window: what a pick from its
/// history asks for. The main window decides it may (the conversation is not running there) and
/// calls this; the island follows its own entry in the `windows:satellites` push.
#[tauri::command]
pub fn retarget_chat_satellite(app: AppHandle, label: String, ref_id: String, title: String) -> Result<(), String> {
    {
        let registry = app.state::<SatelliteRegistry>();
        let mut held = registry.open.lock().map_err(|e| e.to_string())?;
        SatelliteRegistry::retarget_chat(&mut held, &label, &ref_id, &title)?;
    }
    if let Some(window) = app.get_webview_window(&label) {
        let _ = window.set_title(&title);
    }
    announce(&app);
    Ok(())
}

/// Brings one to the front. What the main window's rail does when its icon is already marked.
#[tauri::command]
pub fn focus_satellite(app: AppHandle, label: String) -> Result<(), String> {
    let window = app
        .get_webview_window(&label)
        .ok_or_else(|| "that window is not open".to_string())?;
    let _ = window.unminimize();
    let _ = window.show();
    window.set_focus().map_err(|e| e.to_string())
}

/// Puts every satellite away. Called when the main window goes to the tray.
///
/// A satellite cannot stay on screen without the window it was detached from: it has no rail to
/// reattach itself to and no settings — so a satellite alone on screen is an app the user cannot
/// navigate. The main window hiding to the tray is the same event as the main window closing, and
/// it is treated the same way here.
///
/// **The desk is parked, not dismissed.** What was open is recorded in
/// [`SatelliteRegistry::parked`] and the tray restore ([`restore_satellites`]) puts it back — only
/// that restore: a launch starts with one window. Closing one satellite by hand is the gesture that
/// means "not this one any more", and it never passes through here.
///
/// **A satellite holding unsaved work is hidden, not closed.** Closing destroys its webview, and an
/// editor buffer nobody saved exists only there — so the close button of the *main* window used to
/// throw away the unsaved tabs of every detached editor, silently. Asking first was the
/// alternative, and the worse one: the user pressed the button that means "put the app away", and
/// a question about another window's files is not what that gesture asks for. Hidden, the window
/// keeps its buffers exactly as the hidden main window keeps its own, and the restore shows it
/// again. A real quit still asks about all of it (`quit_guard`). Which windows those are, each
/// window says for itself — see [`set_window_unsaved`].
///
/// # The one exception: [`SatelliteKind::Quick`]
///
/// The rule above rests on a premise — "a satellite alone on screen is an app the user cannot
/// navigate" — and the quick-ask window is the one satellite the premise is false for. It has no
/// sidebar and no rail *by design*: it is a composer and an answer, reachable from a global hotkey
/// while the user is in another application entirely, and it needs nothing from the main window to
/// be usable.
///
/// Sweeping it up here would make it worse than not shipping it. The main window hides to the tray
/// on its close button, on ⌘W and on Alt+F4 — gestures a user performs precisely *because* they are
/// done with the desk and are going back to their editor, which is exactly the moment the ask box
/// becomes the only reason the app is still running. A hotkey that works until you put the window
/// away, and then silently opens nothing, is a feature that trains people not to use it.
///
/// It is still closed on quit: the process going takes every window with it, which is the real
/// lifetime this window is scoped to.
///
/// Codi's window stays for the same reason (the user, 2026-10-22: «que Codi se pueda seguir ocupando
/// a pesar que la app principal se haya cerrado»): it is driven by voice from wherever the user is,
/// and the main window it drives keeps running hidden — what it opens brings the window back
/// (`codi::ui::act`).
pub fn close_all<R: Runtime>(app: &AppHandle<R>) {
    let plan = app.state::<SatelliteRegistry>().put_away();
    if !plan.close.is_empty() || !plan.hide.is_empty() {
        crate::applog::info(&format!(
            "window: putting the desk away — {} closed, {} hidden (unsaved work)",
            plan.close.len(),
            plan.hide.len()
        ));
    }
    for label in plan.close {
        if let Some(window) = app.get_webview_window(&label) {
            let _ = window.close();
        }
    }
    for label in plan.hide {
        if let Some(window) = app.get_webview_window(&label) {
            let _ = window.hide();
        }
    }
    // The browser is not parked (see `SatelliteKind::Browser`), but it does not outlive the desk.
    if let Some(window) = app.get_window(&browser_label()) {
        let _ = window.close();
    }
}

/// A window saying whether it holds unsaved work — the satellites' half of [`close_all`]'s rule.
///
/// Called by `lib/unsavedWork.ts` whenever the set of unsaved things in that window changes. The
/// caller is the window itself, so the label comes from the webview rather than from an argument
/// any window could fill in for another. The main window's answer is ignored: it is never closed
/// by [`close_all`], only hidden, so there is nothing to protect.
#[tauri::command]
pub fn set_window_unsaved(
    webview: tauri::Webview,
    registry: tauri::State<SatelliteRegistry>,
    unsaved: bool,
) {
    let label = webview.label();
    if !is_satellite(label) {
        return;
    }
    if let Ok(mut set) = registry.unsaved.lock() {
        if unsaved {
            set.insert(label.to_string());
        } else {
            set.remove(label);
        }
    }
}

/// How long a closing satellite stays hidden before it is destroyed. See [`retire`].
const RETIRE_DELAY: std::time::Duration = std::time::Duration::from_millis(150);

/// Closes a window the way WebKit survives: hidden first, destroyed a moment later.
///
/// Destroying a webview at once can crash the whole process on macOS: if the page still has a
/// scroll update queued (a grid coasting under the trackpad, a click that scrolled something), the
/// next display refresh hands it to a scrolling tree that is already gone — a null read on the main
/// thread inside `WebCore::ScrollingTree::takePendingScrollUpdates` (crash report of 2026-12-03,
/// macOS 27.2.1, «Devolver a la ventana principal» on the database island). Hidden, the window stops
/// being drawn; by the time it is destroyed, whatever refresh was already scheduled for it has run.
///
/// The user sees no difference: the window leaves the screen at once either way.
pub fn retire<R: Runtime>(window: tauri::Window<R>) {
    let _ = window.hide();
    std::thread::spawn(move || {
        std::thread::sleep(RETIRE_DELAY);
        let _ = window.destroy();
    });
}

/// The same, for one webview inside a window that stays — a browser tab.
pub fn retire_webview<R: Runtime>(webview: tauri::Webview<R>) {
    let _ = webview.hide();
    std::thread::spawn(move || {
        std::thread::sleep(RETIRE_DELAY);
        let _ = webview.close();
    });
}

/// A satellite's last word once it has agreed to close (`lib/windowClose.ts`): every way out — its
/// ✕, the red button, ⌘W, the desk going to the tray, «Devolver» — ends here, so every one of them
/// goes through [`retire`]. The window is the caller's own, from its webview, never an argument.
/// The main window is never destroyed this way: it hides to the tray.
#[tauri::command]
pub fn window_retire(webview: tauri::Webview) {
    let window = webview.window();
    if is_satellite(window.label()) {
        retire(window);
    }
}

/// Takes a window out of the registry once the platform says it is gone.
///
/// Hooked to `Destroyed` rather than to `CloseRequested`, which is the difference between "the user
/// asked" and "it actually went": a close that something prevents must not leave the registry
/// claiming the window is closed while it is still on screen.
pub fn forget(app: &AppHandle, label: &str) {
    if !is_satellite(label) {
        return;
    }
    // Whatever it could run goes with it; and Codi's own window takes the microphone with it.
    crate::codi::ui::forget(label);
    if label == label_for(SatelliteKind::Codi, CODI_REF_ID) {
        crate::codi::window_closed(app);
    }
    if label == browser_label() {
        crate::browser_window::closed();
    }
    let registry = app.state::<SatelliteRegistry>();
    let removed = registry
        .open
        .lock()
        .map(|mut held| held.remove(label).is_some())
        .unwrap_or(false);
    if let Ok(mut unsaved) = registry.unsaved.lock() {
        unsaved.remove(label);
    }
    // The repository this window was watching. Its own teardown releases the claim when the page
    // unloads cleanly, but a window the platform destroys runs no JavaScript on the way out, and a
    // claim left behind is a native watcher running for nobody until the app quits.
    crate::watcher::release_holder(
        &app.state::<crate::watcher::WatcherRegistry>(),
        &crate::watcher::window_holder(label),
    );
    if removed {
        announce(app);
    }
}

/// Drops the settings row an earlier build kept the desk in.
///
/// Called once at startup. Not a schema migration, so it does not live in `migrations.rs`: it is a
/// single value that stopped meaning anything, and leaving it would have an install that upgrades
/// carrying a list of windows nothing will ever read again.
pub fn forget_persisted_desk(app: &AppHandle) {
    if let Ok(conn) = app.state::<crate::db::Db>().0.lock() {
        let _ = conn.execute("DELETE FROM app_settings WHERE key = ?1", [LEGACY_REMEMBERED_KEY]);
    }
}

/// Puts back the desk [`close_all`] parked, and answers with how many windows came back.
///
/// Called when the **main window returns from the tray**, and only then. Not at launch: a fresh
/// start opens one window, because three appearing before the user has done anything is not a
/// service — it is the app deciding what they are working on. Putting it away for a moment and
/// bringing it back is the other case, and there the desk should look the way it was left.
///
/// Draining, so a second foreground event cannot reopen what the user has closed since. Failures
/// are silent per window: a repository deleted in the meantime simply does not come back.
///
/// A window [`close_all`] hid — the ones holding unsaved work — is shown again rather than rebuilt:
/// it never went away, and its buffers are still in it.
#[tauri::command]
pub async fn restore_satellites(app: AppHandle) -> usize {
    let parked = app.state::<SatelliteRegistry>().take_parked();

    if !parked.is_empty() {
        crate::applog::info(&format!("window: restoring {} parked satellite(s)", parked.len()));
    }
    let mut opened = 0;
    for Parked { info, hidden } in parked {
        if let Some(window) = app.get_webview_window(&info.label) {
            // Hidden with its work in it: bring it back. Anything else already on screen was never
            // put away, or this ran twice.
            if hidden {
                let _ = window.show();
                opened += 1;
            }
            continue;
        }
        // No workspace: a restored window goes back to the one it recorded, not to the main
        // window's.
        if open_satellite(app.clone(), info.kind, info.ref_id, info.title, None, None, None).await.is_ok() {
            opened += 1;
        }
    }
    opened
}

// ===================== the quick-ask window =====================

/// The one quick-ask window's `ref_id`, and therefore its label: `sat-quick-ask`.
///
/// A constant rather than a parameter because there is exactly one, always. The satellite registry
/// is keyed by label and [`open_satellite`]'s "asking for one that already exists focuses it" rule
/// is what makes the hotkey idempotent — pressing the chord twice raises the box, it does not build
/// a second one. Giving each press its own id would trade that for a screenful of ask boxes and
/// would hit [`MAX_SATELLITES`] in eight presses.
const QUICK_REF_ID: &str = "ask";

/// The accelerator the ask box is bound to when the user has expressed no preference.
///
/// ⌥Space on macOS is what ChatGPT's own desktop app uses there, which is the whole argument: a
/// chord people already have in their fingers for "ask something" beats one this app picked for
/// being free.
///
/// **Not on Windows.** Alt+Space is the system's own window menu there — restore, move, size,
/// close — in every application, and a global hotkey on it took that menu away from all of them for
/// as long as CodeFlow ran. Ctrl+Alt+Space is free on a stock install and one finger from the old
/// chord. Linux follows Windows: its desktops put the window menu on Alt+Space too.
///
/// Rebindable, and switchable off, precisely because it is a claim on the whole machine — see
/// [`register_quick_ask_shortcut`] and [`QUICK_ASK_OFF`].
#[cfg(target_os = "macos")]
pub const DEFAULT_QUICK_ASK_ACCELERATOR: &str = "Alt+Space";
#[cfg(not(target_os = "macos"))]
pub const DEFAULT_QUICK_ASK_ACCELERATOR: &str = "Ctrl+Alt+Space";

/// The `app_settings` key holding the user's accelerator, read at startup by `lib.rs`.
pub const QUICK_ASK_ACCELERATOR_KEY: &str = "quick_ask_accelerator";

/// The stored value that means "no global hotkey at all".
///
/// A value of its own rather than an empty row, because empty already has a meaning: "never
/// chosen", which gets the default. Folding "off" into it is how switching the hotkey off came back
/// on at the next launch.
pub const QUICK_ASK_OFF: &str = "off";

/// The chord to bind, from what is stored: `None` when the user switched it off.
pub fn resolve_quick_ask_accelerator(stored: Option<&str>) -> Option<String> {
    match stored.map(str::trim) {
        None | Some("") => Some(DEFAULT_QUICK_ASK_ACCELERATOR.to_string()),
        Some(value) if value.eq_ignore_ascii_case(QUICK_ASK_OFF) => None,
        Some(value) => Some(value.to_string()),
    }
}

/// What the settings screen shows for the hotkey.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickAskShortcut {
    /// The chord bound right now from the stored preference — `None` when switched off.
    pub accelerator: Option<String>,
    /// This platform's default, for the "reset" control.
    pub default_accelerator: String,
}

/// The stored preference, resolved. Read-only: binding is [`register_quick_ask_shortcut`]'s.
#[tauri::command]
pub fn get_quick_ask_shortcut(db: tauri::State<crate::db::Db>) -> QuickAskShortcut {
    let stored = db
        .0
        .lock()
        .ok()
        .and_then(|conn| crate::db::queries::get_setting(&conn, QUICK_ASK_ACCELERATOR_KEY).ok().flatten());
    QuickAskShortcut {
        accelerator: resolve_quick_ask_accelerator(stored.as_deref()),
        default_accelerator: DEFAULT_QUICK_ASK_ACCELERATOR.to_string(),
    }
}

/// Drops the system-wide chord, leaving the ask box reachable from the tray and the palette only.
#[tauri::command]
pub fn unregister_quick_ask_shortcut(app: AppHandle) -> Result<(), String> {
    use tauri_plugin_global_shortcut::GlobalShortcutExt;
    app.global_shortcut().unregister_all().map_err(|e| e.to_string())?;
    // `unregister_all` takes the chords active flows listen for too; they go straight back.
    crate::flows::triggers::rebind_hotkeys(&app);
    crate::codi::hotkey::rebind(&app);
    crate::applog::info("window: quick-ask shortcut switched off");
    Ok(())
}

/// Raises the ask box, building it if it is not there.
///
/// Its own builder rather than a branch inside [`open_satellite`], because almost nothing about the
/// geometry is shared: this window is small, centred, resizable only within a narrow band, has no
/// task-bar entry to alt-tab to, and floats above other applications — which is the only way a box
/// summoned by a global hotkey can work at all, since the application the user was in keeps the
/// focus the moment it is drawn behind it.
///
/// It is still registered in [`SatelliteRegistry`], and that is deliberate: `forget` must reap it
/// on `Destroyed`, the claim on its label is what keeps it to one window, and [`close_all`] has to
/// be able to *see* it in order to skip it. It is the one entry the ceilings do not count.
pub async fn open_quick_ask(app: AppHandle) -> Result<String, String> {
    let label = label_for(SatelliteKind::Quick, QUICK_REF_ID);
    crate::applog::info(&format!("window: open_quick_ask {label}"));

    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(label);
    }

    let registry = app.state::<SatelliteRegistry>();
    {
        let mut held = registry.open.lock().map_err(|e| e.to_string())?;
        /*
         * The slot is **claimed here, before the build**, and that ordering is the whole point.
         *
         * `get_webview_window` above answers "is it already on screen?", and between that question
         * and the window existing there is a window of time this function is not alone in: it is
         * `async`, it is reached from a hotkey that can be tapped twice, and it was until recently
         * reached twice for a single press (see `register_quick_ask_shortcut`). Two calls that both
         * found nothing both went on to build, and the result was two identical undecorated windows
         * centred on top of each other — an ask box that survived its own close button and looked
         * like it was refusing to be dragged, because the one underneath was not moving.
         *
         * Claiming the label under the same lock that checks it makes the second call a no-op. It
         * is released again if the build fails, so a refusal does not leave a slot claimed for a
         * window that never existed.
         */
        if held.contains_key(&label) {
            return Ok(label);
        }
        // No ceiling check: the ask box is one window, never counted against either limit (see
        // `SatelliteKind::Quick`), and the label claim above is what keeps it to one.
        held.insert(
            label.clone(),
            SatelliteInfo {
                label: label.clone(),
                kind: SatelliteKind::Quick,
                ref_id: QUICK_REF_ID.to_string(),
                title: "CodeFlow".to_string(),
            },
        );
    }

    let url = format!("window.html?kind={}&ref={}", SatelliteKind::Quick.slug(), QUICK_REF_ID);

    let look = crate::glass::stored(&app);
    let mut builder = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(url.into()))
        // The app's own pages: no inspector outside debug builds (Tauri's `devtools` feature is for
        // «Navegador»'s pages, `browser_window::open_in`).
        .devtools(cfg!(debug_assertions))
        // As the main window (see `lib.rs`): without it WebView2 refuses every clipboard read.
        .enable_clipboard_access()
        // WebView2's own keys off (Windows only; a no-op elsewhere): F5 and Ctrl+R reloaded the whole app,
        // Ctrl+F opened the browser's find bar and Ctrl+P its print dialog, ahead of the app's own shortcuts.
        .browser_accelerator_keys(false)
        // As every other window — see `open_satellite`.
        .transparent(true)
        .title("CodeFlow")
        .inner_size(720.0, 420.0)
        .min_inner_size(520.0, 220.0)
        .center()
        // Above the application the user was working in, because that application still has the
        // focus when this appears and a box that opens behind it is a chord that did nothing.
        .always_on_top(true)
        // Not a destination to alt-tab into. It is summoned and dismissed; leaving a task-bar entry
        // behind would make it a fourth CodeFlow window in the switcher that nobody put there.
        .skip_taskbar(true)
        // No frame on any platform, unlike the other satellites: there is no title bar to draw,
        // because there is nothing in this window a title bar would be about.
        .decorations(false)
        .resizable(true);

    // A resized ask box should not be remembered anywhere or restored by `window_state` — it is
    // summoned at a size, used, and dismissed. Nothing here opts it in, which is the point of
    // saying so: `window_state` tracks the main window by label.
    #[cfg(target_os = "macos")]
    {
        // Follows the user onto whichever desktop/space they are on. Without it the chord switches
        // spaces out from under them to show a window that was opened on another one — the single
        // most disorienting thing a global hotkey can do.
        builder = builder.visible_on_all_workspaces(true);
    }
    if let Some(script) = crate::glass::init_script(&look) {
        builder = builder.initialization_script(script);
    }

    match builder.build() {
        Ok(window) => {
            // Rounded like CodeFlow's own window and Codi's: frameless, it would otherwise be the
            // one square box on screen (user ask, 2026-11-23). The page rounds its sheet to match
            // (`.cf-round-shell`).
            crate::glass::round_corners(&window, CODI_CORNER_RADIUS);
            crate::glass::on_create(&window, &look);
        }
        Err(e) => {
            // Hands the claim back. A slot held for a window that failed to open would count against
            // `MAX_SATELLITES` for the life of the process, and — worse here — the guard above would
            // read it as "already open" and answer every future press of the chord with a no-op.
            if let Ok(mut held) = registry.open.lock() {
                held.remove(&label);
            }
            return Err(e.to_string());
        }
    }

    announce(&app);
    Ok(label)
}

/// The one «Codi» window's id.
pub const CODI_REF_ID: &str = "codi";

/// The label of Codi's window.
pub fn codi_label() -> String {
    label_for(SatelliteKind::Codi, CODI_REF_ID)
}

/// Codi's window size, in points.
const CODI_SIZE: (f64, f64) = (380.0, 560.0);
/// How far from the screen's edges it opens in its corner, in points.
const CODI_MARGIN: f64 = 16.0;
/// Where Codi's window was last left, `x,y` in points — so it opens there again.
pub const CODI_POSITION_KEY: &str = "codi_window_position";

/// Where Codi's window opens: where the user last left it, while that is still on a screen; else
/// the top-right corner of the screen under the pointer (the user, 2026-10-22: «apareciendo en la
/// esquina superior derecha»), clear of the menu bar and the taskbar.
fn codi_spot<R: Runtime>(app: &AppHandle<R>) -> Option<(f64, f64)> {
    let stored = app
        .try_state::<crate::db::Db>()
        .and_then(|db| db.0.lock().ok().and_then(|conn| crate::db::queries::get_setting(&conn, CODI_POSITION_KEY).ok().flatten()));
    let monitors = app.available_monitors().unwrap_or_default();
    if let Some((x, y)) = stored.as_deref().and_then(parse_spot) {
        let on_a_screen = monitors.iter().any(|monitor| {
            let scale = monitor.scale_factor();
            let area = monitor.work_area();
            let (left, top) = (area.position.x as f64 / scale, area.position.y as f64 / scale);
            let (width, height) = (area.size.width as f64 / scale, area.size.height as f64 / scale);
            // Its top strip (what drags it) has to be reachable.
            x + 80.0 <= left + width && x + CODI_SIZE.0 - 80.0 >= left && y >= top - 4.0 && y + 40.0 <= top + height
        });
        if on_a_screen {
            return Some((x, y));
        }
    }
    let monitor = app
        .cursor_position()
        .ok()
        .and_then(|at| app.monitor_from_point(at.x, at.y).ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten())?;
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    let right = (area.position.x as f64 + area.size.width as f64) / scale;
    let top = area.position.y as f64 / scale;
    Some(corner(right, top))
}

/// Forgets where Codi's window was left and puts it back in its corner, if it is open.
pub fn codi_to_corner(app: &AppHandle) {
    if let Some(db) = app.try_state::<crate::db::Db>() {
        if let Ok(conn) = db.0.lock() {
            let _ = crate::db::queries::set_setting(&conn, CODI_POSITION_KEY, "");
        }
    }
    if let (Some(window), Some((x, y))) = (app.get_webview_window(&codi_label()), codi_spot(app)) {
        let _ = window.set_position(tauri::LogicalPosition::new(x, y));
    }
}

/// The top-right corner of a work area whose right edge and top are given, in points.
fn corner(right: f64, top: f64) -> (f64, f64) {
    (right - CODI_SIZE.0 - CODI_MARGIN, top + CODI_MARGIN)
}

fn parse_spot(raw: &str) -> Option<(f64, f64)> {
    let (x, y) = raw.split_once(',')?;
    let (x, y) = (x.trim().parse::<f64>().ok()?, y.trim().parse::<f64>().ok()?);
    (x.is_finite() && y.is_finite()).then_some((x, y))
}

/// Notes where Codi's window was moved to. Every move of a drag arrives here, so nothing is written
/// until it has been still for a second: one writer thread at a time, which writes the last spot.
pub fn remember_codi_spot(window: &tauri::Window) {
    use std::sync::atomic::{AtomicBool, Ordering};
    static PENDING: Mutex<Option<(String, std::time::Instant)>> = Mutex::new(None);
    static WRITER: AtomicBool = AtomicBool::new(false);
    if !window.is_visible().unwrap_or(false) || window.is_minimized().unwrap_or(false) {
        return;
    }
    let (Ok(position), Ok(scale)) = (window.outer_position(), window.scale_factor()) else { return };
    if let Ok(mut pending) = PENDING.lock() {
        *pending = Some((format!("{:.0},{:.0}", position.x as f64 / scale, position.y as f64 / scale), std::time::Instant::now()));
    }
    if WRITER.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = window.app_handle().clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_millis(300));
        let settled = PENDING.lock().ok().and_then(|mut pending| match pending.as_ref() {
            Some((_, at)) if at.elapsed() >= std::time::Duration::from_secs(1) => pending.take().map(|(spot, _)| spot),
            _ => None,
        });
        if let Some(spot) = settled {
            if let Some(db) = app.try_state::<crate::db::Db>() {
                if let Ok(conn) = db.0.lock() {
                    let _ = crate::db::queries::set_setting(&conn, CODI_POSITION_KEY, &spot);
                }
            }
            WRITER.store(false, Ordering::SeqCst);
            return;
        }
    });
}

/// How round Codi's window is, in points. A frameless window has square corners of its own; the
/// page rounds its sheet by the same amount (`.cf-round-shell`), the platform clips the rest. The
/// quick-ask box uses it too.
pub const CODI_CORNER_RADIUS: f64 = 16.0;

/// Opens Codi's window, or brings it forward: small, on top of whatever the user is working in, on
/// every desktop. Built like the ask box ([`open_quick_ask`]), claimed before it is built for the
/// same reason; like it, it outlives the desk (`close_all`), and closing it stops Codi.
pub async fn open_codi(app: AppHandle) -> Result<String, String> {
    let label = label_for(SatelliteKind::Codi, CODI_REF_ID);
    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(label);
    }
    let registry = app.state::<SatelliteRegistry>();
    {
        let mut held = registry.open.lock().map_err(|e| e.to_string())?;
        if held.contains_key(&label) {
            return Ok(label);
        }
        held.insert(label.clone(), SatelliteInfo { label: label.clone(), kind: SatelliteKind::Codi, ref_id: CODI_REF_ID.to_string(), title: "Codi".to_string() });
    }
    let url = format!("window.html?kind={}&ref={}", SatelliteKind::Codi.slug(), CODI_REF_ID);
    let look = crate::glass::stored(&app);
    let mut builder = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(url.into()))
        // The app's own pages: no inspector outside debug builds (Tauri's `devtools` feature is for
        // «Navegador»'s pages, `browser_window::open_in`).
        .devtools(cfg!(debug_assertions))
        .enable_clipboard_access()
        // WebView2's own keys off (Windows only; a no-op elsewhere): F5 and Ctrl+R reloaded the whole app,
        // Ctrl+F opened the browser's find bar and Ctrl+P its print dialog, ahead of the app's own shortcuts.
        .browser_accelerator_keys(false)
        .transparent(true)
        .title("Codi")
        .inner_size(CODI_SIZE.0, CODI_SIZE.1)
        .min_inner_size(300.0, 300.0)
        .always_on_top(true)
        .decorations(false)
        .resizable(true);
    #[cfg(target_os = "macos")]
    {
        builder = builder.visible_on_all_workspaces(true);
    }
    builder = match codi_spot(&app) {
        Some((x, y)) => builder.position(x, y),
        None => builder.center(),
    };
    if let Some(script) = crate::glass::init_script(&look) {
        builder = builder.initialization_script(script);
    }
    match builder.build() {
        Ok(window) => {
            crate::glass::round_corners(&window, CODI_CORNER_RADIUS);
            crate::glass::on_create(&window, &look);
        }
        Err(e) => {
            if let Ok(mut held) = registry.open.lock() {
                held.remove(&label);
            }
            return Err(e.to_string());
        }
    }
    announce(&app);
    Ok(label)
}

// ===================== the floating conversations and the call =====================

/// The floating windows' runaway guard, like [`MAX_CHAT_SATELLITES`]: not a limit a person meets.
const MAX_FLOATS: usize = 64;

/// What a floating window's key says it holds: `call`, `team` or `agent` (`"team:<id>"`).
fn float_family(key: &str) -> &'static str {
    match key.split(':').next().unwrap_or_default() {
        "call" => "call",
        "agent" => "agent",
        _ => "team",
    }
}

/// The key of the floating window a `ref_id` is of — its first field.
fn float_key(ref_id: &str) -> &str {
    ref_id.split('|').next().unwrap_or_default()
}

/// Where a family of floating windows was last left, `x,y,w,h` in points.
fn float_frame_key(family: &str) -> String {
    format!("float_window_frame_{family}")
}

fn parse_frame(raw: &str) -> Option<(f64, f64, f64, f64)> {
    let numbers: Vec<f64> = raw.split(',').filter_map(|n| n.trim().parse::<f64>().ok()).filter(|n| n.is_finite()).collect();
    match numbers.as_slice() {
        [x, y, w, h] if *w >= 200.0 && *h >= 200.0 => Some((*x, *y, *w, *h)),
        _ => None,
    }
}

/// `frame` when its bar — what it is carried by — is still on a screen.
fn on_a_screen<R: Runtime>(app: &AppHandle<R>, frame: (f64, f64, f64, f64)) -> bool {
    let (x, y, w, _) = frame;
    app.available_monitors().unwrap_or_default().iter().any(|monitor| {
        let scale = monitor.scale_factor();
        let area = monitor.work_area();
        let (left, top) = (area.position.x as f64 / scale, area.position.y as f64 / scale);
        let (width, height) = (area.size.width as f64 / scale, area.size.height as f64 / scale);
        x + 120.0 <= left + width && x + w - 120.0 >= left && y >= top - 4.0 && y + 48.0 <= top + height
    })
}

/// Opens the floating window `key` (`call`, `team:<id>`, `agent:<id>`) on `ref_id`, or brings the
/// one it has back — unhidden, forward, and told which conversation to show, since a team's window
/// turns to another of its conversations without becoming another window.
#[tauri::command]
pub async fn float_open(app: AppHandle, key: String, ref_id: String, title: String, workspace_id: Option<String>) -> Result<String, String> {
    let label = label_for(SatelliteKind::Float, &key);
    let registry = app.state::<SatelliteRegistry>();
    if let Some(existing) = app.get_webview_window(&label) {
        if let Ok(mut held) = registry.open.lock() {
            held.insert(label.clone(), SatelliteInfo { label: label.clone(), kind: SatelliteKind::Float, ref_id: ref_id.clone(), title: title.clone() });
        }
        let _ = existing.set_title(&title);
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        announce(&app);
        return Ok(label);
    }
    let family = float_family(&key);
    let behind = {
        let mut held = registry.open.lock().map_err(|e| e.to_string())?;
        if held.contains_key(&label) {
            return Ok(label);
        }
        let floats: Vec<&SatelliteInfo> = held.values().filter(|info| info.kind == SatelliteKind::Float).collect();
        if floats.len() >= MAX_FLOATS {
            return Err(format!("too many floating windows are open (limit {MAX_FLOATS})"));
        }
        // How many of its family are already open: the new one opens a step off them, not on top.
        let behind = floats.iter().filter(|info| float_family(float_key(&info.ref_id)) == family).count();
        held.insert(label.clone(), SatelliteInfo { label: label.clone(), kind: SatelliteKind::Float, ref_id: ref_id.clone(), title: title.clone() });
        behind
    };
    crate::applog::info(&format!("window: float_open {label} ({family})"));
    let mut url = format!("window.html?kind={}&ref={}", SatelliteKind::Float.slug(), urlencode(&ref_id));
    if let Some(workspace) = workspace_id.as_deref().filter(|w| !w.is_empty()) {
        url.push_str(&format!("&ws={}", urlencode(workspace)));
    }
    // A call is a room: wide enough for a row of participants beside whoever leads. A conversation
    // is a column.
    let ((width, height), (min_width, min_height)) = if family == "call" { ((1020.0, 780.0), (560.0, 480.0)) } else { ((580.0, 740.0), (380.0, 340.0)) };
    let stored = app
        .try_state::<crate::db::Db>()
        .and_then(|db| db.0.lock().ok().and_then(|conn| crate::db::queries::get_setting(&conn, &float_frame_key(family)).ok().flatten()))
        .as_deref()
        .and_then(parse_frame)
        .filter(|frame| on_a_screen(&app, *frame));
    let look = crate::glass::stored(&app);
    let mut builder = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(url.into()))
        // The app's own pages: no inspector outside debug builds (Tauri's `devtools` feature is for
        // «Navegador»'s pages, `browser_window::open_in`).
        .devtools(cfg!(debug_assertions))
        .enable_clipboard_access()
        // WebView2's own keys off (Windows only; a no-op elsewhere): F5 and Ctrl+R reloaded the whole app,
        // Ctrl+F opened the browser's find bar and Ctrl+P its print dialog, ahead of the app's own shortcuts.
        .browser_accelerator_keys(false)
        .transparent(true)
        .title(&title)
        .min_inner_size(min_width, min_height)
        .decorations(false)
        .resizable(true);
    let step = behind as f64 * 28.0;
    builder = match stored {
        Some((x, y, w, h)) => builder.inner_size(w.max(min_width), h.max(min_height)).position(x + step, y + step),
        None if behind == 0 => builder.inner_size(width, height).center(),
        None => builder.inner_size(width, height).position(cascade_offset(&app) + step, cascade_offset(&app) + step),
    };
    if let Some(script) = crate::glass::init_script(&look) {
        builder = builder.initialization_script(script);
    }
    match builder.build() {
        Ok(window) => {
            crate::glass::round_corners(&window, CODI_CORNER_RADIUS);
            crate::glass::on_create(&window, &look);
        }
        Err(e) => {
            if let Ok(mut held) = registry.open.lock() {
                held.remove(&label);
            }
            return Err(e.to_string());
        }
    }
    announce(&app);
    Ok(label)
}

/// Folds the floating window `key` away: hidden with everything in it — a draft, the scroll, a
/// turn in progress — while its chip on the main window's shelf stands for it.
#[tauri::command]
pub fn float_hide(app: AppHandle, key: String) {
    if let Some(window) = app.get_webview_window(&label_for(SatelliteKind::Float, &key)) {
        let _ = window.hide();
    }
}

/// Closes the floating window `key` for good.
#[tauri::command]
pub fn float_close(app: AppHandle, key: String) {
    if let Some(window) = app.get_webview_window(&label_for(SatelliteKind::Float, &key)) {
        let _ = window.close();
    }
}

/// One floating window, as the main window reads them back after a reload of its own.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FloatInfo {
    pub ref_id: String,
    /// False while it is folded to its chip.
    pub visible: bool,
}

/// The floating windows there are, shown or folded.
#[tauri::command]
pub fn float_list(app: AppHandle, registry: tauri::State<SatelliteRegistry>) -> Vec<FloatInfo> {
    let held: Vec<SatelliteInfo> = registry.open.lock().map(|held| held.values().filter(|info| info.kind == SatelliteKind::Float).cloned().collect()).unwrap_or_default();
    held.into_iter()
        .filter_map(|info| {
            let window = app.get_webview_window(&info.label)?;
            Some(FloatInfo { ref_id: info.ref_id, visible: window.is_visible().unwrap_or(true) })
        })
        .collect()
}

/// Whether `label` is a floating conversation or the call.
pub fn is_float(label: &str) -> bool {
    label.starts_with(&format!("{LABEL_PREFIX}{}-", SatelliteKind::Float.slug()))
}

/// Which edges of a window a press on its border carries: one for a side, two for a corner.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Edges {
    pub north: bool,
    pub south: bool,
    pub east: bool,
    pub west: bool,
}

impl Edges {
    /// From the compass name the page sends: `n`, `se`, `w`…
    pub fn parse(name: &str) -> Option<Edges> {
        let edges = Edges { north: name.contains('n'), south: name.contains('s'), east: name.contains('e'), west: name.contains('w') };
        let known = !name.is_empty() && name.len() <= 2 && name.chars().all(|c| "nsew".contains(c));
        (known && !(edges.north && edges.south) && !(edges.east && edges.west)).then_some(edges)
    }
}

/// The frame a window has once the pointer has gone `(dx, dy)` from where its border was pressed —
/// in the system's own terms on macOS: the origin is the bottom left corner and `y` grows upwards.
/// No smaller than `min`, with the opposite side where it was; and no taller than `top`, where the
/// menu bar begins, so its header stays in reach.
// Only `macos_resize` calls it; elsewhere it is kept for its tests, which run on every platform.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn resized_frame(start: (f64, f64, f64, f64), (dx, dy): (f64, f64), edges: Edges, min: (f64, f64), top: Option<f64>) -> (f64, f64, f64, f64) {
    let (mut x, mut y, mut width, mut height) = start;
    if edges.east {
        width = (start.2 + dx).max(min.0);
    } else if edges.west {
        width = (start.2 - dx).max(min.0);
        x = start.0 + start.2 - width;
    }
    if edges.north {
        height = (start.3 + dy).max(min.1);
        if let Some(top) = top.filter(|top| start.1 + start.3 <= *top) {
            height = height.min((top - y).max(min.1));
        }
    } else if edges.south {
        height = (start.3 - dy).max(min.1);
        y = start.1 + start.3 - height;
    }
    (x, y, width, height)
}

/// Carries a floating window's border with the pointer until the button is let go.
///
/// A window without a frame has nothing of the system's to be resized by: what macOS leaves it is
/// a hairline at the edge, under a page that sets its own pointer over it — and the windowing
/// library's own «start resizing» is not there on macOS. So the page draws the borders
/// (`ResizeHandles`), and a press on one arrives here: the pointer is read where the system has it
/// and the frame is set whole, place and size in one step, so the opposite side does not shake.
#[tauri::command]
pub fn float_resize(window: tauri::WebviewWindow, edge: String) -> Result<(), String> {
    if !is_float(window.label()) {
        return Err("only a floating window is resized this way".into());
    }
    let edges = Edges::parse(&edge).ok_or_else(|| format!("unknown edge: {edge}"))?;
    #[cfg(target_os = "macos")]
    macos_resize::follow(window, edges);
    #[cfg(not(target_os = "macos"))]
    let _ = (window, edges);
    Ok(())
}

#[cfg(target_os = "macos")]
mod macos_resize {
    use super::{resized_frame, Edges};
    use objc2::encode::{Encode, Encoding};
    use objc2::runtime::AnyObject;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{mpsc, Arc, Mutex};
    use std::time::Duration;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Point {
        x: f64,
        y: f64,
    }
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Size {
        width: f64,
        height: f64,
    }
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Rect {
        origin: Point,
        size: Size,
    }
    // SAFETY: the three are laid out as, and named for, the system's `CGPoint`, `CGSize` and
    // `CGRect` — two doubles, two doubles, and one of each.
    unsafe impl Encode for Point {
        const ENCODING: Encoding = Encoding::Struct("CGPoint", &[f64::ENCODING, f64::ENCODING]);
    }
    unsafe impl Encode for Size {
        const ENCODING: Encoding = Encoding::Struct("CGSize", &[f64::ENCODING, f64::ENCODING]);
    }
    unsafe impl Encode for Rect {
        const ENCODING: Encoding = Encoding::Struct("CGRect", &[Point::ENCODING, Size::ENCODING]);
    }

    /// One pointer, so one border carried at a time.
    static CARRYING: AtomicBool = AtomicBool::new(false);

    /// Where the pointer and the window were when the border was pressed.
    type Start = Arc<Mutex<Option<(Point, Rect)>>>;

    /// One step, on the main thread: whether the button is still down.
    fn step(window: &tauri::WebviewWindow, edges: Edges, start: &Start) -> bool {
        let Ok(ns_window) = window.ns_window() else { return false };
        let ns_window = ns_window.cast::<AnyObject>();
        // SAFETY: `ns_window` is this window's live `NSWindow`, used on the main thread. Every call
        // is a plain getter or setter of AppKit's with the argument and return types it declares:
        // `+[NSEvent pressedMouseButtons]` an `NSUInteger`, `+[NSEvent mouseLocation]` an `NSPoint`,
        // `frame` and `visibleFrame` an `NSRect`, `contentMinSize` an `NSSize`.
        unsafe {
            let events = objc2::class!(NSEvent);
            let buttons: usize = objc2::msg_send![events, pressedMouseButtons];
            if buttons & 1 == 0 {
                return false;
            }
            let pointer: Point = objc2::msg_send![events, mouseLocation];
            let Ok(mut start) = start.lock() else { return false };
            let (from, frame) = match *start {
                Some(held) => held,
                None => {
                    let frame: Rect = objc2::msg_send![ns_window, frame];
                    *start = Some((pointer, frame));
                    return true;
                }
            };
            let min: Size = objc2::msg_send![ns_window, contentMinSize];
            let screen: *mut AnyObject = objc2::msg_send![ns_window, screen];
            let top = if screen.is_null() {
                None
            } else {
                let visible: Rect = objc2::msg_send![screen, visibleFrame];
                Some(visible.origin.y + visible.size.height)
            };
            let (x, y, width, height) = resized_frame(
                (frame.origin.x, frame.origin.y, frame.size.width, frame.size.height),
                (pointer.x - from.x, pointer.y - from.y),
                edges,
                (min.width.max(240.0), min.height.max(200.0)),
                top,
            );
            let next = Rect { origin: Point { x, y }, size: Size { width, height } };
            let _: () = objc2::msg_send![ns_window, setFrame: next, display: true];
        }
        true
    }

    pub fn follow(window: tauri::WebviewWindow, edges: Edges) {
        if CARRYING.swap(true, Ordering::SeqCst) {
            return;
        }
        std::thread::spawn(move || {
            let start: Start = Arc::new(Mutex::new(None));
            loop {
                let (done, went) = mpsc::channel();
                let (target, held) = (window.clone(), start.clone());
                let asked = window.run_on_main_thread(move || {
                    let _ = done.send(step(&target, edges, &held));
                });
                // The main thread answers each step before the next is asked: none pile up.
                if asked.is_err() || !matches!(went.recv_timeout(Duration::from_secs(2)), Ok(true)) {
                    break;
                }
                std::thread::sleep(Duration::from_millis(8));
            }
            CARRYING.store(false, Ordering::SeqCst);
        });
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        /// The two questions asked of the system on every step are asked with the types it
        /// declares — a mismatch is refused by the runtime here, not in someone's window.
        #[test]
        fn the_system_says_where_the_pointer_is_and_which_buttons_are_down() {
            // SAFETY: two class methods of AppKit's that take no arguments and may be called from
            // any thread: `+[NSEvent mouseLocation]` an `NSPoint`, `+[NSEvent pressedMouseButtons]`
            // an `NSUInteger`.
            let (pointer, buttons): (Point, usize) = unsafe {
                let events = objc2::class!(NSEvent);
                (objc2::msg_send![events, mouseLocation], objc2::msg_send![events, pressedMouseButtons])
            };
            assert!(pointer.x.is_finite() && pointer.y.is_finite());
            assert!(buttons < 1 << 16);
        }
    }
}

/// Notes where a floating window was left — its place and its size — so the next of its family
/// opens there. Every step of a drag arrives here; nothing is written until it has been still for
/// a second, by one writer at a time (as [`remember_codi_spot`]).
pub fn remember_float_frame(window: &tauri::Window) {
    use std::sync::atomic::{AtomicBool, Ordering};
    static PENDING: Mutex<Option<(String, String, std::time::Instant)>> = Mutex::new(None);
    static WRITER: AtomicBool = AtomicBool::new(false);
    if !window.is_visible().unwrap_or(false) || window.is_minimized().unwrap_or(false) || window.is_maximized().unwrap_or(false) || window.is_fullscreen().unwrap_or(false) {
        return;
    }
    let app = window.app_handle().clone();
    let family = {
        let registry = app.state::<SatelliteRegistry>();
        let Ok(held) = registry.open.lock() else { return };
        let Some(info) = held.get(window.label()) else { return };
        float_family(float_key(&info.ref_id))
    };
    let (Ok(position), Ok(size), Ok(scale)) = (window.outer_position(), window.inner_size(), window.scale_factor()) else { return };
    let frame = format!("{:.0},{:.0},{:.0},{:.0}", position.x as f64 / scale, position.y as f64 / scale, size.width as f64 / scale, size.height as f64 / scale);
    if let Ok(mut pending) = PENDING.lock() {
        *pending = Some((float_frame_key(family), frame, std::time::Instant::now()));
    }
    if WRITER.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_millis(300));
        let settled = PENDING.lock().ok().and_then(|mut pending| match pending.as_ref() {
            Some((_, _, at)) if at.elapsed() >= std::time::Duration::from_secs(1) => pending.take(),
            _ => None,
        });
        if let Some((key, frame, _)) = settled {
            if let Some(db) = app.try_state::<crate::db::Db>() {
                if let Ok(conn) = db.0.lock() {
                    let _ = crate::db::queries::set_setting(&conn, &key, &frame);
                }
            }
            WRITER.store(false, Ordering::SeqCst);
            return;
        }
    });
}

/// The browser window's id — there is one (see `SatelliteKind::Browser`).
pub const BROWSER_REF_ID: &str = "web";

/// The browser window's label.
pub fn browser_label() -> String {
    label_for(SatelliteKind::Browser, BROWSER_REF_ID)
}

/// The browser window's bar — its own webview, the first child of the window (see
/// [`open_browser_window`]). The window's label is the satellite one ([`browser_label`]): that is what
/// the capability and the frontend's identity read, through `getCurrentWindow()`.
pub fn browser_bar_label() -> String {
    format!("{}-bar", browser_label())
}

/// Opens the browser window, or brings it forward, and hands it back.
///
/// A plain window with **only child webviews** — the bar, filling the window and following its
/// size, and each tab's page laid over it below the bar (`crate::browser_window`) — which is how
/// Tauri's multiwebview is meant to be used. A first version put the pages into a `WebviewWindow`
/// beside its own webview, a mix Tauri barely exercises, and the bar stopped answering while a page
/// was open (user report, 2026-11-22).
pub async fn open_browser_window(app: &AppHandle) -> Result<tauri::Window, String> {
    let label = browser_label();
    if let Some(existing) = app.get_window(&label) {
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(existing);
    }
    crate::applog::info(&format!("window: open browser {label}"));
    let registry = app.state::<SatelliteRegistry>();
    {
        let mut held = registry.open.lock().map_err(|e| e.to_string())?;
        held.insert(
            label.clone(),
            SatelliteInfo { label: label.clone(), kind: SatelliteKind::Browser, ref_id: BROWSER_REF_ID.to_string(), title: "Navegador".to_string() },
        );
    }
    let forget_on_error = |e: String| {
        if let Ok(mut held) = registry.open.lock() {
            held.remove(&label);
        }
        e
    };
    let (width, height) = (1200.0, 820.0);
    let mut builder = tauri::window::WindowBuilder::new(app, &label)
        .title("Navegador")
        .inner_size(width, height)
        .min_inner_size(480.0, 360.0)
        .position(cascade_offset(app), cascade_offset(app) + 24.0);
    // The same frame as every satellite (see `with_satellite_chrome`): AppKit's lights over the bar on
    // macOS, no frame elsewhere so the bar draws its own controls.
    #[cfg(target_os = "macos")]
    {
        builder = builder.decorations(true).title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true);
    }
    #[cfg(not(target_os = "macos"))]
    {
        builder = builder.decorations(false);
    }
    let window = builder.build().map_err(|e| forget_on_error(e.to_string()))?;
    let url = format!("window.html?kind={}&ref={}", SatelliteKind::Browser.slug(), BROWSER_REF_ID);
    let bar = tauri::WebviewBuilder::new(browser_bar_label(), WebviewUrl::App(url.into()))
        // The app's own pages: no inspector outside debug builds (Tauri's `devtools` feature is for
        // «Navegador»'s pages, `browser_window::open_in`).
        .devtools(cfg!(debug_assertions))
        // As every window: without it WebView2 refuses every clipboard read — the address bar's paste.
        .enable_clipboard_access()
        // WebView2's own keys off (Windows only; a no-op elsewhere): F5 and Ctrl+R reloaded the whole app,
        // Ctrl+F opened the browser's find bar and Ctrl+P its print dialog, ahead of the app's own shortcuts.
        .browser_accelerator_keys(false)
        .auto_resize();
    let size = window.inner_size().map_err(|e| e.to_string())?.to_logical::<f64>(window.scale_factor().unwrap_or(1.0));
    window
        .add_child(bar, tauri::LogicalPosition::new(0.0, 0.0), tauri::LogicalSize::new(size.width, size.height))
        .map_err(|e| {
            let _ = window.close();
            forget_on_error(e.to_string())
        })?;
    // The pages have fixed frames: they follow the window by hand.
    let handle = app.clone();
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Resized(_) | tauri::WindowEvent::ScaleFactorChanged { .. }) {
            crate::browser_window::relayout(&handle);
        }
    });
    announce(app);
    Ok(window)
}

/// The «Te necesitan» window's id.
pub const ATTENTION_REF_ID: &str = "attention";

/// Opens the attention window, or brings it forward. Built like Codi's (claimed before it is built, for the
/// same reason: two presses of a chord must not make two windows), small and on every desktop.
pub async fn open_attention(app: AppHandle) -> Result<String, String> {
    let label = label_for(SatelliteKind::Attention, ATTENTION_REF_ID);
    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(label);
    }
    let registry = app.state::<SatelliteRegistry>();
    {
        let mut held = registry.open.lock().map_err(|e| e.to_string())?;
        if held.contains_key(&label) {
            return Ok(label);
        }
        held.insert(
            label.clone(),
            SatelliteInfo { label: label.clone(), kind: SatelliteKind::Attention, ref_id: ATTENTION_REF_ID.to_string(), title: "CodeFlow".to_string() },
        );
    }
    let url = format!("window.html?kind={}&ref={}", SatelliteKind::Attention.slug(), ATTENTION_REF_ID);
    let look = crate::glass::stored(&app);
    let mut builder = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(url.into()))
        // The app's own pages: no inspector outside debug builds (Tauri's `devtools` feature is for
        // «Navegador»'s pages, `browser_window::open_in`).
        .devtools(cfg!(debug_assertions))
        .enable_clipboard_access()
        // WebView2's own keys off (Windows only; a no-op elsewhere): F5 and Ctrl+R reloaded the whole app,
        // Ctrl+F opened the browser's find bar and Ctrl+P its print dialog, ahead of the app's own shortcuts.
        .browser_accelerator_keys(false)
        .transparent(true)
        .title("CodeFlow")
        .inner_size(380.0, 320.0)
        .min_inner_size(300.0, 160.0)
        .always_on_top(true)
        // Summoned and dismissed, like the ask box: not a destination to alt-tab into.
        .skip_taskbar(true)
        .decorations(false)
        .resizable(true);
    #[cfg(target_os = "macos")]
    {
        builder = builder.visible_on_all_workspaces(true);
    }
    // Top-right of the primary screen's work area, where a notice would be, instead of the middle of what the
    // person is doing.
    builder = match app.primary_monitor() {
        Ok(Some(monitor)) => {
            let scale = monitor.scale_factor();
            let size = monitor.size().to_logical::<f64>(scale);
            let origin = monitor.position().to_logical::<f64>(scale);
            builder.position(origin.x + size.width - 380.0 - 16.0, origin.y + 48.0)
        }
        _ => builder.center(),
    };
    if let Some(script) = crate::glass::init_script(&look) {
        builder = builder.initialization_script(script);
    }
    match builder.build() {
        Ok(window) => {
            crate::glass::round_corners(&window, CODI_CORNER_RADIUS);
            crate::glass::on_create(&window, &look);
        }
        Err(e) => {
            if let Ok(mut held) = registry.open.lock() {
                held.remove(&label);
            }
            return Err(e.to_string());
        }
    }
    announce(&app);
    Ok(label)
}

/// What Codi asked the ask box to start with (`quick.open`): taken once by the box, on its first
/// mount or on `quick-ask:codi`.
static QUICK_DRAFT: Mutex<Option<(Option<String>, bool)>> = Mutex::new(None);

/// The box Codi opens is a new one, with `draft` written in it when given.
pub fn set_quick_ask_draft(draft: Option<String>) {
    if let Ok(mut slot) = QUICK_DRAFT.lock() {
        *slot = Some((draft, false));
    }
}

/// A new question Codi asked the ask box for, and its words when it was told them.
#[derive(Serialize)]
pub struct QuickDraft {
    text: Option<String>,
    /// Asked to go as it stands (a chat's `?pregunta`), not only to be written in the box.
    send: bool,
}

/// What Codi left for the ask box, once — `None` when Codi asked for nothing.
#[tauri::command]
pub fn quick_ask_take_draft() -> Option<QuickDraft> {
    QUICK_DRAFT.lock().ok().and_then(|mut slot| slot.take()).map(|(text, send)| QuickDraft { text, send })
}

/// A chat's `?pregunta`: the ask box opens with the question and sends it — an answer on the side,
/// outside the conversation it was typed in.
#[tauri::command]
pub async fn quick_ask_ask(app: AppHandle, text: String) -> Result<String, String> {
    if let Ok(mut slot) = QUICK_DRAFT.lock() {
        *slot = Some((Some(text), true));
    }
    let label = open_quick_ask(app.clone()).await?;
    let _ = tauri::Emitter::emit_to(&app, label.as_str(), "quick-ask:codi", ());
    Ok(label)
}

/// What the hotkey, the tray item and the frontend all call. See [`open_quick_ask`].
#[tauri::command]
pub async fn quick_ask_open(app: AppHandle) -> Result<String, String> {
    open_quick_ask(app).await
}

/// Opens the «Te necesitan» window (or brings it forward). See [`open_attention`].
#[tauri::command]
pub async fn attention_open(app: AppHandle) -> Result<String, String> {
    open_attention(app).await
}

/// Puts the main window back on screen, from a window that is not it.
///
/// # Why `setFocus` from the frontend was not enough
///
/// The `focus-main` message on the window bus does exactly what it says: the main window calls
/// `setFocus()` on itself. That is the right amount of work for the case it was written for — a
/// satellite re-attaching, where the main window is on screen and merely behind something.
///
/// The ask box is the case where it is not. Its entire premise is that it is reachable *while the
/// desk is away*: the main window hides to the tray on its close button, on ⌘W and on Alt+F4, and
/// `close_all` deliberately spares this one window so the hotkey goes on working afterwards (see
/// the note there). So "Open in CodeFlow" is routinely pressed with the main window hidden — and
/// `setFocus()` on a window the platform has hidden raises nothing. The conversation was handed
/// over correctly, to a window the user never saw.
///
/// [`crate::tray::show_main_window`] is the single door every restore path already goes through —
/// the tray's *Show*, a left click on the icon, a second launch, the macOS Dock `Reopen` — and it
/// is the one that knows the whole of the inverse of hiding: `show` before `unminimize` before
/// `set_focus`, the WebView2 controller told to draw again on Windows, and `app:foreground` emitted
/// so the frontend knows it is being looked at. This is that door, with a doorbell on the outside.
#[tauri::command]
pub fn show_main_window(app: AppHandle) {
    crate::tray::show_main_window(&app);
}

/// Destroys the ask box, webview and all.
///
/// The heavier of the two ways it goes away, and the one that is not the ordinary one: dismissing
/// it — Escape, or the hotkey pressed while it is up — **hides** it, because it is re-summoned many
/// times in a session and rebuilding a webview each time is the difference between "instant" and "a
/// beat" (`QuickAskWindow.tsx` says the same thing at its own Escape handler). This is the command
/// for genuinely being done with it: it releases the webview and takes the window out of the
/// registry, which is what frees its slot against [`MAX_SATELLITES`].
///
/// Nothing is lost either way. The conversation is in SQLite from the moment the question is
/// asked — it is already the first row of the main window's sidebar — so a rebuilt box starting
/// empty is the correct state rather than a loss.
#[tauri::command]
pub fn quick_ask_close(app: AppHandle) -> Result<(), String> {
    let label = label_for(SatelliteKind::Quick, QUICK_REF_ID);
    if let Some(window) = app.get_webview_window(&label) {
        window.close().map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Binds (or rebinds) the system-wide chord that raises the ask box.
///
/// # Why this returns `Err` rather than logging
///
/// A global accelerator is a claim on a chord for the whole machine, and the two ways it fails are
/// both invisible: the string does not parse (`"Alt+Spce"`, a modifier name from a different
/// platform's vocabulary), or the chord is already owned by another application — Spotlight,
/// Alfred, Raycast and a dozen window managers all live in exactly the same keys this feature wants.
/// Neither produces anything the user can see. They press the chord, nothing happens, and there is
/// no surface anywhere in the app that would explain why: the setting still shows what they typed.
///
/// So the failure is returned, loudly, to the one context that can say something about it — the
/// settings field the accelerator was typed into. A silently unbound hotkey is the worst available
/// outcome and is the one this signature exists to prevent.
///
/// **Every previous binding is dropped first.** Rebinding without unregistering would leave the old
/// chord live as well, so a user who moved the hotkey three times would have three of them — and,
/// worse, would have no way to get rid of the ones they moved away from short of restarting.
#[tauri::command]
pub fn register_quick_ask_shortcut(app: AppHandle, accelerator: String) -> Result<(), String> {
    use tauri_plugin_global_shortcut::GlobalShortcutExt;

    let accelerator = accelerator.trim();
    if accelerator.is_empty() {
        return Err("a quick-ask shortcut needs an accelerator".to_string());
    }

    let manager = app.global_shortcut();
    // Not conditional on there being one: the plugin's own bookkeeping is the authority on what is
    // registered, and this process may have inherited a binding from an earlier call in this
    // session that failed halfway.
    manager.unregister_all().map_err(|e| e.to_string())?;
    // The chords active flows listen for went with them; bound again before the new quick-ask one,
    // so a clash between the two is reported on the setting being typed. Codi's too.
    crate::flows::triggers::rebind_hotkeys(&app);
    crate::codi::hotkey::rebind(&app);

    // `register`, and **not** `on_shortcut`. The difference is one call per press.
    //
    // The plugin dispatches a press to *both* handlers it can find: the one attached to the
    // shortcut itself and the process-wide one given to `Builder::with_handler` — see
    // `set_event_handler` in the plugin, which calls each in turn with no `else` between them. This
    // function used to attach its own, and `lib.rs` already installs the process-wide one, so a
    // single ⌥Space ran `toggle_quick_ask` twice.
    //
    // What that looked like is worth writing down, because nothing about it says "the hotkey fired
    // twice": two calls reach the `get_webview_window` guard in `open_quick_ask` before either has
    // built anything, so both go on to build — and the result is **two identical undecorated
    // windows, centred, exactly on top of each other**. One ask box that will not go away when you
    // close it, whose composer is not the one you can see, and which appears to ignore being
    // dragged because the window underneath stays where it was.
    //
    // So the handler stays in exactly one place, which is where `lib.rs` says it is, and this
    // function does the one thing its name claims: bind the chord.
    manager.register(accelerator).map_err(|e| {
        crate::applog::info(&format!("window: quick-ask shortcut '{accelerator}' refused: {e}"));
        format!("could not bind '{accelerator}': {e}")
    })?;

    crate::applog::info(&format!("window: quick-ask shortcut bound to '{accelerator}'"));
    Ok(())
}

/// What one press of the chord does: raise the box, or put it away if it is already up.
///
/// A toggle rather than "always open", because the chord is the only control this window is
/// guaranteed to have — it is summoned over another application, so the user's hands are on the
/// keyboard and nowhere near its close button. Pressing it again has to be the way out, or the
/// hotkey is a one-way door.
///
/// **Hidden, not closed** — the same choice Escape makes inside the window, for the same reason:
/// this is pressed many times in a session and a rebuilt webview is a visible beat before the box
/// appears. [`quick_ask_close`] is the other one, for being done with it.
pub fn toggle_quick_ask(app: &AppHandle) {
    let label = label_for(SatelliteKind::Quick, QUICK_REF_ID);
    if let Some(window) = app.get_webview_window(&label) {
        // Focused means "you are looking at it and pressed the chord again" — dismiss. Anything
        // else — hidden, or up but behind another application — is a request to raise it. Checking
        // focus rather than visibility is what makes the second case work: a visible box the user
        // cannot see because their editor is over it must come forward, not disappear.
        if window.is_focused().unwrap_or(false) {
            let _ = window.hide();
        } else {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
        return;
    }
    let handle = app.clone();
    // The builder is async and this is called from the hotkey callback, which is not.
    tauri::async_runtime::spawn(async move {
        if let Err(e) = open_quick_ask(handle).await {
            crate::applog::info(&format!("window: quick ask could not open: {e}"));
        }
    });
}

/// Tells every window which satellites exist now.
///
/// Pushed rather than polled because the answer changes what the main window's rail *draws* — an
/// icon is marked or it is not — and a rail that catches up on the next render is a rail that lies
/// for however long that takes.
fn announce(app: &AppHandle) {
    let open: Vec<SatelliteInfo> = app
        .state::<SatelliteRegistry>()
        .open
        .lock()
        .map(|held| held.values().cloned().collect())
        .unwrap_or_default();
    let _ = app.emit("windows:satellites", open);
}

// ===================== what each window costs =====================

/// One open window and the memory its page takes — a row of the status bar's panel.
#[derive(Debug, Clone, Serialize)]
pub struct WindowMemory {
    pub label: String,
    /// `main`, or what the window holds (`app`, `repo`, `chat`, `float`…) — see [`SatelliteKind`].
    pub kind: String,
    /// What the OS calls the window. Empty for the main one, which the panel names itself.
    pub title: String,
    /// Bytes, as the OS bills them (`sysload::footprint`).
    pub memory: u64,
}

/// How long the main thread is given to answer for every window's page process.
const PAGE_PID_WAIT: std::time::Duration = std::time::Duration::from_millis(300);

/// Every open window with what its page takes in memory, largest first.
///
/// # What is measured
///
/// A window is a webview, and a webview's page — its JavaScript heap, its DOM, its layers — lives
/// in a process of its own. That process is the part of the app's footprint that belongs to *one*
/// window, and it is nearly all of what opening a window adds; the rest (the app's own process,
/// the GPU and network helpers) is shared by every window and stays in the app's total. So the rows
/// add up to less than that total, on purpose.
///
/// A window holding two webviews (the browser: its bar and the page) is one row with both.
///
/// # Where it answers
///
/// macOS only, today: WebKit says which process holds a view's page ([`page_pid`]). Elsewhere the
/// list comes back empty and the panel leaves the section out, rather than showing an estimate
/// nobody could check against the system's own monitor.
///
/// Never called from the main thread: asking a view is dispatched there and waited for.
pub fn memory_by_window(app: &AppHandle) -> Vec<WindowMemory> {
    let known: HashMap<String, SatelliteInfo> = app
        .state::<SatelliteRegistry>()
        .open
        .lock()
        .map(|held| held.clone())
        .unwrap_or_default();

    // Asked all at once and collected after, so a busy main thread costs one wait and not one per
    // window.
    let (tx, rx) = std::sync::mpsc::channel::<(String, u32)>();
    let mut asked = 0usize;
    let mut titles: HashMap<String, String> = HashMap::new();
    for webview in app.webviews().into_values() {
        let window = webview.window();
        let label = window.label().to_string();
        titles.entry(label.clone()).or_insert_with(|| window.title().unwrap_or_default());
        if ask_page_pid(&webview, label, tx.clone()) {
            asked += 1;
        }
    }
    drop(tx);

    let deadline = std::time::Instant::now() + PAGE_PID_WAIT;
    let mut pids: HashMap<String, HashSet<u32>> = HashMap::new();
    for _ in 0..asked {
        let left = deadline.saturating_duration_since(std::time::Instant::now());
        match rx.recv_timeout(left) {
            Ok((label, pid)) => {
                pids.entry(label).or_default().insert(pid);
            }
            Err(_) => break,
        }
    }

    let mut rows: Vec<WindowMemory> = pids
        .into_iter()
        .filter_map(|(label, pids)| {
            let memory: u64 = pids
                .into_iter()
                .filter_map(|pid| crate::sysload::footprint(sysinfo::Pid::from_u32(pid)))
                .sum();
            if memory == 0 {
                return None;
            }
            let info = known.get(&label);
            let kind = match info {
                Some(info) => info.kind.slug().to_string(),
                None if label == "main" => "main".to_string(),
                None => "other".to_string(),
            };
            let title = if label == "main" {
                String::new()
            } else {
                info.map(|info| info.title.clone())
                    .filter(|title| !title.trim().is_empty())
                    .or_else(|| titles.get(&label).cloned())
                    .unwrap_or_default()
            };
            Some(WindowMemory { label, kind, title, memory })
        })
        .collect();
    rows.sort_by(|a, b| b.memory.cmp(&a.memory).then_with(|| a.label.cmp(&b.label)));
    rows
}

/// Asks one webview, on the main thread, which process holds its page; the answer arrives on `tx`.
/// False when it could not even be asked.
#[cfg(target_os = "macos")]
fn ask_page_pid<R: Runtime>(webview: &tauri::Webview<R>, label: String, tx: std::sync::mpsc::Sender<(String, u32)>) -> bool {
    webview
        .with_webview(move |platform| {
            // Safe: `inner()` is the live `WKWebView` this closure was handed, on the thread that
            // owns it, for the length of the call.
            if let Some(pid) = unsafe { page_pid(platform.inner()) } {
                let _ = tx.send((label, pid));
            }
        })
        .is_ok()
}

#[cfg(not(target_os = "macos"))]
fn ask_page_pid<R: Runtime>(_webview: &tauri::Webview<R>, _label: String, _tx: std::sync::mpsc::Sender<(String, u32)>) -> bool {
    false
}

/// The process holding a `WKWebView`'s page.
///
/// `_webProcessIdentifier` is WebKit SPI — the selector Safari's own tooling and every WebKit
/// embedder's diagnostics use, present since macOS 10.13 — so it is asked for rather than assumed:
/// a WebKit that no longer answers it gets `None`, and the panel simply has no rows.
///
/// # Safety
///
/// `view` must be a live `WKWebView`, and this must run on the main thread.
#[cfg(target_os = "macos")]
unsafe fn page_pid(view: *mut std::ffi::c_void) -> Option<u32> {
    use objc2::runtime::AnyObject;
    use objc2::{msg_send, sel};

    let view = view.cast::<AnyObject>();
    if view.is_null() {
        return None;
    }
    let answers: bool = msg_send![view, respondsToSelector: sel!(_webProcessIdentifier)];
    if !answers {
        return None;
    }
    let pid: i32 = msg_send![view, _webProcessIdentifier];
    (pid > 0).then_some(pid as u32)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A floating conversation is one window per team, per agent and for the call, whichever
    /// conversation it shows — and it is not part of the desk: a call goes on with the main window
    /// in the tray, and no island is spent on it.
    #[test]
    fn a_floating_window_is_known_by_whose_it_is_not_by_what_it_shows() {
        let key = float_key("team:t1|chat-a|ws|t1");
        assert_eq!(key, "team:t1");
        assert_eq!(label_for(SatelliteKind::Float, key), label_for(SatelliteKind::Float, float_key("team:t1|chat-b|ws|t1")));
        assert_ne!(label_for(SatelliteKind::Float, "team:t1"), label_for(SatelliteKind::Float, "agent:t1"));
        assert!(is_float(&label_for(SatelliteKind::Float, "call")));
        assert!(!is_float(&label_for(SatelliteKind::Chat, "call")));
        assert!(SatelliteKind::Float.is_utility());
        assert!(!SatelliteKind::Float.counts_against_ceiling());
        assert_eq!([float_family("call"), float_family("agent:a1"), float_family("team:t1")], ["call", "agent", "team"]);
    }

    /// Where a floating window was left is read back whole or not at all.
    #[test]
    fn a_remembered_frame_is_four_numbers_of_a_window_that_could_be_one() {
        assert_eq!(parse_frame("120,80,1020,780"), Some((120.0, 80.0, 1020.0, 780.0)));
        assert_eq!(parse_frame(" -300, 40, 580, 740 "), Some((-300.0, 40.0, 580.0, 740.0)));
        assert_eq!(parse_frame("120,80,1020"), None);
        assert_eq!(parse_frame("120,80,10,10"), None, "too small to be a window");
        assert_eq!(parse_frame("a,b,c,d"), None);
        assert_eq!(parse_frame(""), None);
    }

    /// The property the whole design rests on: the same thing always resolves to the same window.
    #[test]
    fn one_thing_is_always_one_label() {
        let a = label_for(SatelliteKind::App, "api:requests");
        let b = label_for(SatelliteKind::App, "api:requests");
        assert_eq!(a, b);
        assert!(is_satellite(&a));
    }

    /// Two kinds can share an id — a rail app called `notes` and a project whose id somehow reads
    /// the same — and must not collide into one window.
    #[test]
    fn the_kind_is_part_of_the_label() {
        assert_ne!(
            label_for(SatelliteKind::App, "notes"),
            label_for(SatelliteKind::Repo, "notes")
        );
    }

    /// Labels reach the platform, which rejects most punctuation. A colon is legal in a Tauri label
    /// but is folded anyway, so the one sanitising rule covers every id shape rather than being
    /// correct for today's two.
    #[test]
    fn punctuation_never_reaches_the_platform() {
        let label = label_for(SatelliteKind::App, "api:requests");
        assert!(
            label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'),
            "{label} carries a character the window system may refuse"
        );
    }

    fn info(label: &str, kind: SatelliteKind, ref_id: &str) -> SatelliteInfo {
        SatelliteInfo { label: label.into(), kind, ref_id: ref_id.into(), title: String::new() }
    }

    /// A running (mock) app with these satellites in its registry. No windows exist behind them,
    /// which `close_all` tolerates: a label whose window is already gone is simply skipped.
    fn desk(entries: &[(&str, SatelliteKind, &str)]) -> tauri::App<tauri::test::MockRuntime> {
        let app = tauri::test::mock_app();
        app.manage(SatelliteRegistry::default());
        {
            let registry = app.state::<SatelliteRegistry>();
            let mut held = registry.open.lock().unwrap();
            for (label, kind, ref_id) in entries {
                held.insert(label.to_string(), info(label, *kind, ref_id));
            }
        }
        app
    }

    /// The summoned windows are not part of the desk: they are never counted against the ceilings and are
    /// not put away with it. The «Te necesitan» window joins the ask box and Codi in that.
    #[test]
    fn the_utility_windows_are_not_the_desk() {
        for kind in [SatelliteKind::Quick, SatelliteKind::Codi, SatelliteKind::Attention] {
            assert!(kind.is_utility(), "{kind:?}");
        }
        for kind in [SatelliteKind::App, SatelliteKind::Repo, SatelliteKind::File] {
            assert!(!kind.is_utility(), "{kind:?}");
        }
        assert_eq!(SatelliteKind::Attention.slug(), "attention");
        assert_eq!(label_for(SatelliteKind::Attention, ATTENTION_REF_ID), "sat-attention-attention");
    }

    /// A chat island is part of the desk (put away and restored with it) but spends no island of the
    /// ceilings; it has its own backstop.
    #[test]
    fn chat_islands_are_desk_but_not_counted() {
        assert!(!SatelliteKind::Chat.is_utility());
        assert!(!SatelliteKind::Chat.counts_against_ceiling());
        assert!(SatelliteKind::App.counts_against_ceiling());
        let mut held = HashMap::new();
        for (label, kind, ref_id) in [
            ("sat-app-notes", SatelliteKind::App, "notes"),
            ("sat-chat-1", SatelliteKind::Chat, "panel:p1:conv-a"),
            ("sat-chat-2", SatelliteKind::Chat, "ws:w1:b"),
        ] {
            held.insert(label.to_string(), info(label, kind, ref_id));
        }
        assert_eq!(SatelliteRegistry::counted(&held), 1);
        assert_eq!(SatelliteRegistry::chats(&held), 2);
        // Digested like a file's: the ids carry `:` and would fold together otherwise.
        let a = label_for(SatelliteKind::Chat, "panel:p1:conv-a");
        assert!(a.starts_with("sat-chat-"));
        assert_ne!(a, label_for(SatelliteKind::Chat, "panel:p1_conv-a"));
        let registry = SatelliteRegistry::default();
        *registry.open.lock().unwrap() = held;
        let plan = registry.put_away();
        assert!(plan.close.contains(&"sat-chat-1".to_string()), "put away with the desk");
    }

    #[test]
    fn a_chat_island_turns_to_another_conversation_and_keeps_its_label() {
        let mut held = HashMap::new();
        for (label, kind, ref_id) in [
            ("sat-app-notes", SatelliteKind::App, "notes"),
            ("sat-chat-1", SatelliteKind::Chat, "ws:w1:a"),
            ("sat-chat-2", SatelliteKind::Chat, "ws:w1:b"),
        ] {
            held.insert(label.to_string(), info(label, kind, ref_id));
        }

        SatelliteRegistry::retarget_chat(&mut held, "sat-chat-1", "ws:w1:c", "C").unwrap();

        assert_eq!(held["sat-chat-1"].ref_id, "ws:w1:c");
        assert_eq!(held["sat-chat-1"].title, "C");
        assert_eq!(SatelliteRegistry::holding(&held, SatelliteKind::Chat, "ws:w1:c").as_deref(), Some("sat-chat-1"));
        assert!(SatelliteRegistry::holding(&held, SatelliteKind::Chat, "ws:w1:a").is_none());
        assert!(SatelliteRegistry::retarget_chat(&mut held, "sat-chat-1", "ws:w1:b", "B").is_err(), "held elsewhere");
        assert!(SatelliteRegistry::retarget_chat(&mut held, "sat-app-notes", "ws:w1:d", "D").is_err(), "not a chat");
        assert_eq!(held["sat-chat-1"].ref_id, "ws:w1:c");
    }

    const NOTES: (&str, SatelliteKind, &str) = ("sat-app-notes", SatelliteKind::App, "notes");
    const REPO: (&str, SatelliteKind, &str) = ("sat-repo-p1", SatelliteKind::Repo, "p1");
    const ASK: (&str, SatelliteKind, &str) = ("sat-quick-ask", SatelliteKind::Quick, QUICK_REF_ID);
    const CODI: (&str, SatelliteKind, &str) = ("sat-codi-codi", SatelliteKind::Codi, CODI_REF_ID);

    /// **The regression.** `close_all` closed the windows and parked nothing, so the tray restore
    /// always found an empty list — the only test filled `parked` by hand. Through `close_all` now,
    /// and the restore's drain after it.
    #[test]
    fn putting_the_desk_away_parks_it_for_the_restore() {
        let app = desk(&[NOTES, REPO, ASK, CODI]);
        close_all(app.handle());

        let registry = app.state::<SatelliteRegistry>();
        let parked = registry.take_parked();
        let labels: Vec<&str> = parked.iter().map(|p| p.info.label.as_str()).collect();
        assert_eq!(labels, ["sat-app-notes", "sat-repo-p1"], "neither the ask box nor Codi is put away");
        assert!(parked.iter().all(|p| !p.hidden));
        // Drained: a second `app:foreground` — alt-tabbing back after already restoring — must not
        // reopen what the user has closed since.
        assert!(registry.take_parked().is_empty(), "the desk comes back exactly once");
    }

    /// Closing the main window used to destroy every detached editor, unsaved tabs and all. A
    /// window that reported unsaved work is hidden instead, and the restore shows it again.
    #[test]
    fn a_window_holding_unsaved_work_is_hidden_not_closed() {
        let app = desk(&[NOTES, REPO]);
        let registry = app.state::<SatelliteRegistry>();
        registry.unsaved.lock().unwrap().insert("sat-repo-p1".into());

        assert_eq!(
            registry.put_away(),
            PutAway { close: vec!["sat-app-notes".into()], hide: vec!["sat-repo-p1".into()] }
        );
        let parked = registry.take_parked();
        assert!(parked.iter().any(|p| p.info.label == "sat-repo-p1" && p.hidden));
        assert!(parked.iter().any(|p| p.info.label == "sat-app-notes" && !p.hidden));
    }

    /// Nothing is parked until something parks it. A launch therefore restores nothing, which is
    /// the whole point: the list used to live in `app_settings` and every window ever detached came
    /// back on every start.
    #[test]
    fn a_fresh_registry_has_no_desk_to_restore() {
        let registry = SatelliteRegistry::default();
        assert!(registry.take_parked().is_empty());
        assert!(registry.open.lock().unwrap().is_empty());
    }

    /// The label the spec names, and the property that makes the hotkey idempotent: one ask box,
    /// always at the same address.
    #[test]
    fn the_quick_ask_window_is_a_singleton_at_a_known_label() {
        let label = label_for(SatelliteKind::Quick, QUICK_REF_ID);
        assert_eq!(label, "sat-quick-ask");
        assert!(is_satellite(&label), "it must be covered by the `sat-*` capability");
        assert_eq!(label, label_for(SatelliteKind::Quick, QUICK_REF_ID));
    }

    /// The ask box is hidden, not closed, between uses — "open" all day — so counting it made a
    /// limit of four windows mean three once the hotkey had been pressed.
    #[test]
    fn the_ask_box_never_counts_against_the_ceiling() {
        let app = desk(&[NOTES, ASK]);
        let registry = app.state::<SatelliteRegistry>();
        let held = registry.open.lock().unwrap();
        assert_eq!(SatelliteRegistry::counted(&held), 1);
    }

    /// Unset gets the default, "off" gets nothing, anything else is the user's chord.
    #[test]
    fn the_hotkey_setting_tells_unset_from_off() {
        assert_eq!(
            resolve_quick_ask_accelerator(None).as_deref(),
            Some(DEFAULT_QUICK_ASK_ACCELERATOR)
        );
        assert_eq!(
            resolve_quick_ask_accelerator(Some("  ")).as_deref(),
            Some(DEFAULT_QUICK_ASK_ACCELERATOR)
        );
        assert_eq!(resolve_quick_ask_accelerator(Some(QUICK_ASK_OFF)), None);
        assert_eq!(
            resolve_quick_ask_accelerator(Some("Ctrl+Shift+Space")).as_deref(),
            Some("Ctrl+Shift+Space")
        );
    }

    /// Alt+Space is the window menu of every application on Windows; the default must not take it.
    #[test]
    fn the_default_hotkey_leaves_the_windows_system_menu_alone() {
        if cfg!(target_os = "macos") {
            assert_eq!(DEFAULT_QUICK_ASK_ACCELERATOR, "Alt+Space");
        } else {
            assert_ne!(DEFAULT_QUICK_ASK_ACCELERATOR, "Alt+Space");
        }
    }

    /// The main window is not a satellite, and neither is anything that merely mentions one.
    #[test]
    fn only_the_prefix_makes_a_satellite() {
        assert!(!is_satellite("main"));
        assert!(!is_satellite("mobile"));
        assert!(is_satellite("sat-app-notes"));
    }

    /// The query string a satellite reads its identity out of has to survive the one id shape that
    /// carries punctuation.
    #[test]
    fn the_query_string_escapes_what_would_break_it() {
        assert_eq!(urlencode("api:requests"), "api%3Arequests");
        assert_eq!(urlencode("plain-id"), "plain-id");
        // A floating editor's id is a path, and `URLSearchParams` would read these two back wrong.
        assert_eq!(urlencode("p1:c++/100%.md"), "p1%3Ac%2B%2B/100%25.md");
        // A floating chat's ref, and a path older macOS would refuse raw.
        assert_eq!(urlencode("team:t1|c1|w1|t1"), "team%3At1%7Cc1%7Cw1%7Ct1");
        assert_eq!(urlencode("p1:año.md"), "p1%3Aa%C3%B1o.md");
    }

    /// A file's id is a path, and two paths that fold to the same spelling are still two files —
    /// with the sanitised label the second window would have "already existed".
    #[test]
    fn two_files_never_share_a_window() {
        let a = label_for(SatelliteKind::File, "p1:src/a-b.ts");
        let b = label_for(SatelliteKind::File, "p1:src/a_b.ts");
        assert_ne!(a, b);
        assert_eq!(a, label_for(SatelliteKind::File, "p1:src/a-b.ts"), "the restore needs it stable");
        assert!(is_satellite(&a));
        assert!(
            a.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'),
            "{a} carries a character the window system may refuse"
        );
        assert_ne!(a, label_for(SatelliteKind::Repo, "p1:src/a-b.ts"));
    }

    /// A floating editor is a webview like any other, so it is a window like any other for the
    /// ceilings — unlike the ask box.
    #[test]
    fn a_floating_editor_counts_against_the_ceiling() {
        let app = desk(&[NOTES, ASK, ("sat-file-1", SatelliteKind::File, "p1:src/main.rs")]);
        let registry = app.state::<SatelliteRegistry>();
        let held = registry.open.lock().unwrap();
        assert_eq!(SatelliteRegistry::counted(&held), 2);
    }
    #[test]
    fn a_border_is_named_by_its_compass_point() {
        assert_eq!(Edges::parse("n"), Some(Edges { north: true, south: false, east: false, west: false }));
        assert_eq!(Edges::parse("se"), Some(Edges { north: false, south: true, east: true, west: false }));
        assert_eq!(Edges::parse("nw"), Some(Edges { north: true, south: false, east: false, west: true }));
        for wrong in ["", "ns", "ew", "x", "nse", "north"] {
            assert_eq!(Edges::parse(wrong), None, "{wrong}");
        }
    }

    #[test]
    fn carrying_a_border_moves_that_side_and_leaves_the_opposite_one_where_it_was() {
        let start = (100.0, 200.0, 600.0, 400.0);
        let min = (300.0, 250.0);
        let edges = |name: &str| Edges::parse(name).unwrap();
        // The right side follows the pointer; the left one stays.
        assert_eq!(resized_frame(start, (50.0, 999.0), edges("e"), min, None), (100.0, 200.0, 650.0, 400.0));
        // The left side follows it, and the right one — x + width — stays at 700.
        assert_eq!(resized_frame(start, (-40.0, 0.0), edges("w"), min, None), (60.0, 200.0, 640.0, 400.0));
        // Upwards is more `y`: the top side goes up, the bottom one stays.
        assert_eq!(resized_frame(start, (0.0, 30.0), edges("n"), min, None), (100.0, 200.0, 600.0, 430.0));
        // The bottom side goes down with the pointer, and the top one — y + height — stays at 600.
        assert_eq!(resized_frame(start, (0.0, -30.0), edges("s"), min, None), (100.0, 170.0, 600.0, 430.0));
        // A corner carries both.
        assert_eq!(resized_frame(start, (-40.0, -30.0), edges("sw"), min, None), (60.0, 170.0, 640.0, 430.0));
    }

    #[test]
    fn a_window_is_not_carried_past_its_smallest_size_nor_under_the_menu_bar() {
        let start = (100.0, 200.0, 600.0, 400.0);
        let min = (300.0, 250.0);
        let edges = |name: &str| Edges::parse(name).unwrap();
        // Pushed in past its minimum from the left, it stops there with the right side still at 700.
        assert_eq!(resized_frame(start, (900.0, 0.0), edges("w"), min, None), (400.0, 200.0, 300.0, 400.0));
        // And from the bottom, with the top side still at 600.
        assert_eq!(resized_frame(start, (0.0, 900.0), edges("s"), min, None), (100.0, 350.0, 600.0, 250.0));
        assert_eq!(resized_frame(start, (-900.0, -900.0), edges("ne"), min, None), (100.0, 200.0, 300.0, 250.0));
        // The top side stops where the menu bar begins.
        assert_eq!(resized_frame(start, (0.0, 500.0), edges("n"), min, Some(700.0)), (100.0, 200.0, 600.0, 500.0));
        // A window that was already above it (another screen's arrangement) is left to go on.
        assert_eq!(resized_frame(start, (0.0, 50.0), edges("n"), min, Some(550.0)), (100.0, 200.0, 600.0, 450.0));
    }

}

/// Starts moving the window that asked — on Windows only while the primary mouse button is still
/// down.
///
/// tao marks a window "dragging" before it posts the caption press, and only the end of a move loop
/// (`WM_EXITSIZEMOVE`) clears the mark. A press that reaches it after the button was released — a
/// quick click, the first half of a double-click on the title bar — never starts that loop, and from
/// then on every drag of the window is ignored until something else ends a move loop (resizing it
/// from an edge, which is how users found their way out). The frontend already starts only on a
/// move with the button held (`lib/windowDrag`); this closes the last gap, the IPC between that
/// move and here.
#[tauri::command]
pub fn window_start_drag(window: tauri::WebviewWindow) -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON};
        use windows_sys::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_SWAPBUTTON};
        // `GetAsyncKeyState` reads the physical buttons: with them swapped, the primary is the right.
        let primary = if unsafe { GetSystemMetrics(SM_SWAPBUTTON) } != 0 { VK_RBUTTON } else { VK_LBUTTON };
        let held = unsafe { GetAsyncKeyState(i32::from(primary)) } as u16 & 0x8000 != 0;
        if !held {
            return Ok(());
        }
    }
    window.start_dragging().map_err(|e| e.to_string())
}
