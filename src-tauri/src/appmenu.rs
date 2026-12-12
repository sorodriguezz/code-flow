//! The macOS application menu.
//!
//! This exists for one reason: **without an Edit menu, ⌘X/⌘C/⌘V/⌘A never reach the webview.**
//! On macOS those chords are menu *key equivalents* — AppKit resolves them against the menu bar
//! before any view sees the key event, so an app with no Edit menu has no clipboard at all in its
//! plain `<input>`s and `<textarea>`s. It looks like the field is ignoring the paste; really the
//! keystroke was never delivered.
//!
//! macOS only. On Windows and Linux the menu is drawn *inside* the window, where it would sit on
//! top of the app's custom title bar — and those platforms deliver the clipboard chords to the
//! webview without a menu anyway. What the Help menu offers there (report an issue, the log folder,
//! the version) lives in Settings › General › About & diagnostics, for every platform.
//!
//! It has since grown past that minimum, because a Mac user reaches for the menu bar for four
//! things before they look anywhere else: **⌘, for settings**, *Check for Updates…*, a **Help**
//! menu, and the **Window** list. None of those existed. Every added item is a message to the
//! frontend rather than logic here — the app already knows how to open its own settings, and a
//! second implementation in Rust would be a second thing to keep in step.
//!
//! **Undo, Redo, Select All and Close Window are the app's own items, not AppKit's.** Since the
//! browser window, the app is built with Tauri's multiwebview (`unstable`), and under it *every*
//! window's webview is a child webview — and wry hands a child webview's ⌘-key events straight to
//! the menu, never to the page (`WryWebView::performKeyEquivalent`). With the predefined items, ⌘Z
//! and ⌘A ran AppKit's `undo:` / `selectAll:` on Monaco's hidden text area, which does nothing
//! visible, and ⌘W closed the window instead of the editor tab. So these four items forward the
//! chord to the webview that has the focus (`forward_chord`), where `lib/menuChords.ts` replays
//! it as the keystroke the page never got. Cut, Copy and Paste stay predefined: AppKit's `copy:`
//! fires the DOM clipboard events, which is all Monaco and the fields listen for.
//!
//! **It speaks the app's language**, and follows it live: the labels were English-only, so a
//! Spanish install had one English corner. [`setup`] listens for the language setting and rebuilds
//! the whole bar — cheap, and simpler than keeping a handle to each of twenty items.

/// Every id this menu's own items carry. Anything else reaching the handler is another menu's item
/// — the tray's, which Tauri delivers to every global menu listener — and must be left alone: see
/// `tray::tray_action` for what answering it used to do.
const APP_MENU_IDS: [&str; 14] = [
    "edit-undo",
    "edit-redo",
    "edit-redo-y",
    "edit-select-all",
    "close-window",
    "quit",
    "stop-agents",
    "settings",
    "check-updates",
    "shortcuts",
    "tour",
    "docs",
    "report-issue",
    "reveal-logs",
];

fn is_app_menu_item(id: &str) -> bool {
    APP_MENU_IDS.contains(&id)
}

/// The chord an Edit or Window item stands for, as `lib/menuChords.ts` names it — `None` for every
/// other item. See the module note for why these are forwarded rather than predefined.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn menu_chord(id: &str) -> Option<&'static str> {
    Some(match id {
        "edit-undo" => "undo",
        "edit-redo" | "edit-redo-y" => "redo",
        "edit-select-all" => "selectAll",
        "close-window" => "closeWindow",
        _ => return None,
    })
}

/// The settings key the app's keyboard shortcuts live under — `shortcutsStore`'s `KEY`: only what
/// the user changed, `{ "app.shortcuts": ["Mod+Alt+K", "?"], "app.settings": null, … }`.
const KEYBINDINGS_KEY: &str = "keybindings";

/// The key equivalent a menu item that stands for an app command should show, read from the user's
/// bindings: the command's default when they never changed it, its first single-keystroke ⌘ binding
/// when they did, and none when they cleared it or bound it to something a menu cannot spell (a
/// sequence, a bare key).
///
/// Why it matters: AppKit resolves a menu's key equivalents before the page sees the key. With ⌘⌥K
/// fixed on «Atajos de teclado», a user who moved the cheat sheet elsewhere still had ⌘⌥K open it,
/// and one who gave ⌘⌥K to another command never reached that command at all.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn command_accelerator(stored: Option<&str>, command: &str, default: &str) -> Option<String> {
    let parsed: Option<serde_json::Value> = stored.and_then(|raw| serde_json::from_str(raw).ok());
    let Some(value) = parsed.as_ref().and_then(|map| map.get(command)) else {
        return Some(default.to_string());
    };
    let list: Vec<&str> = match value {
        serde_json::Value::String(one) => vec![one.as_str()],
        serde_json::Value::Array(many) => many.iter().filter_map(|b| b.as_str()).collect(),
        _ => Vec::new(),
    };
    list.into_iter().find_map(binding_accelerator)
}

/// `Mod+Alt+K` → `Cmd+Alt+K`. `None` for anything a menu item cannot carry safely: a sequence, a
/// key with no ⌘, or a base key outside letters, digits, F-keys, `,` and `.` (Tauri refuses an
/// accelerator it cannot parse, and one refused item would take the whole bar down with it).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn binding_accelerator(binding: &str) -> Option<String> {
    if binding.contains(' ') {
        return None;
    }
    let parts: Vec<&str> = binding.split('+').collect();
    let (base, modifiers) = parts.split_last()?;
    if !modifiers.contains(&"Mod") {
        return None;
    }
    let base_ok = (base.len() == 1 && base.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == ',' || c == '.'))
        || (base.starts_with('F') && base.len() <= 3 && base[1..].chars().all(|c| c.is_ascii_digit()) && base.len() > 1);
    if !base_ok {
        return None;
    }
    let mut out: Vec<&str> = Vec::new();
    for modifier in modifiers {
        out.push(match *modifier {
            "Mod" => "Cmd",
            "Ctrl" => "Ctrl",
            "Alt" => "Alt",
            "Shift" => "Shift",
            _ => return None,
        });
    }
    out.push(base);
    Some(out.join("+"))
}

/// The bar's words, in one language.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
struct MenuText {
    about: &'static str,
    check_updates: &'static str,
    settings: &'static str,
    stop_agents: &'static str,
    services: &'static str,
    hide: &'static str,
    hide_others: &'static str,
    show_all: &'static str,
    quit: &'static str,
    edit: &'static str,
    undo: &'static str,
    redo: &'static str,
    cut: &'static str,
    copy: &'static str,
    paste: &'static str,
    select_all: &'static str,
    window: &'static str,
    minimize: &'static str,
    zoom: &'static str,
    fullscreen: &'static str,
    close_window: &'static str,
    help: &'static str,
    shortcuts: &'static str,
    tour: &'static str,
    docs: &'static str,
    report: &'static str,
    logs: &'static str,
}

/// The words macOS itself uses for the standard items in each language, so the bar reads like
/// every other app's bar on the same machine.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn text(spanish: bool) -> MenuText {
    if spanish {
        MenuText {
            about: "Acerca de CodeFlow",
            check_updates: "Buscar actualizaciones…",
            settings: "Configuración…",
            stop_agents: "Detener todos los agentes",
            services: "Servicios",
            hide: "Ocultar CodeFlow",
            hide_others: "Ocultar otros",
            show_all: "Mostrar todo",
            quit: "Salir de CodeFlow",
            edit: "Edición",
            undo: "Deshacer",
            redo: "Rehacer",
            cut: "Cortar",
            copy: "Copiar",
            paste: "Pegar",
            select_all: "Seleccionar todo",
            window: "Ventana",
            minimize: "Minimizar",
            zoom: "Zoom",
            fullscreen: "Pantalla completa",
            close_window: "Cerrar ventana",
            help: "Ayuda",
            shortcuts: "Atajos de teclado",
            tour: "Tour guiado",
            docs: "Documentación",
            report: "Reportar un problema",
            logs: "Mostrar carpeta de logs",
        }
    } else {
        MenuText {
            about: "About CodeFlow",
            check_updates: "Check for Updates…",
            settings: "Settings…",
            stop_agents: "Stop All Agents",
            services: "Services",
            hide: "Hide CodeFlow",
            hide_others: "Hide Others",
            show_all: "Show All",
            quit: "Quit CodeFlow",
            edit: "Edit",
            undo: "Undo",
            redo: "Redo",
            cut: "Cut",
            copy: "Copy",
            paste: "Paste",
            select_all: "Select All",
            window: "Window",
            minimize: "Minimize",
            zoom: "Zoom",
            fullscreen: "Enter Full Screen",
            close_window: "Close Window",
            help: "Help",
            shortcuts: "Keyboard Shortcuts",
            tour: "Guided Tour",
            docs: "Documentation",
            report: "Report an Issue",
            logs: "Reveal Log Folder",
        }
    }
}

#[cfg(target_os = "macos")]
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
    AppHandle, Emitter, Listener, Wry,
};

/// The whole bar, in the language the app is set to.
#[cfg(target_os = "macos")]
fn build(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let words = text(crate::tray::spanish(app));
    // The two items that are also app commands show the keys the user gave those commands — see
    // `command_accelerator`.
    let bindings: Option<String> = {
        use tauri::Manager;
        app.try_state::<crate::db::Db>().and_then(|db| {
            db.0.lock().ok().and_then(|conn| crate::db::queries::get_setting(&conn, KEYBINDINGS_KEY).ok().flatten())
        })
    };
    let settings_keys = command_accelerator(bindings.as_deref(), "app.settings", "Cmd+,");
    let shortcuts_keys = command_accelerator(bindings.as_deref(), "app.shortcuts", "Cmd+Alt+K");

    // Quit is a custom item rather than `PredefinedMenuItem::quit` so it goes through the same
    // path as the tray's Quit: the close handler hides the window instead of exiting unless
    // `QuittingFlag` is set first, so the predefined item would make ⌘Q *hide* the app.
    let quit = MenuItem::with_id(app, "quit", words.quit, true, Some("Cmd+Q"))?;

    // ⌘, is the chord every Mac app uses for this, and until now pressing it here did nothing.
    // AppKit resolves menu key equivalents before the webview sees the key, so a settings item in
    // the menu is the only way that chord can work at all — the same reason the Edit menu exists.
    let settings = MenuItem::with_id(app, "settings", words.settings, true, settings_keys.as_deref())?;
    let check_updates = MenuItem::with_id(app, "check-updates", words.check_updates, true, None::<&str>)?;
    // Every AI run the app has going, stopped at once: a runaway agent should not need a hunt through
    // the Agents view for its Stop button. Handled here in Rust (see the event handler).
    let stop_agents = MenuItem::with_id(app, "stop-agents", words.stop_agents, true, Some("Cmd+Alt+."))?;

    let shortcuts = MenuItem::with_id(app, "shortcuts", words.shortcuts, true, shortcuts_keys.as_deref())?;
    let tour = MenuItem::with_id(app, "tour", words.tour, true, None::<&str>)?;
    let docs = MenuItem::with_id(app, "docs", words.docs, true, None::<&str>)?;
    let report = MenuItem::with_id(app, "report-issue", words.report, true, None::<&str>)?;
    let logs = MenuItem::with_id(app, "reveal-logs", words.logs, true, None::<&str>)?;

    let app_menu = Submenu::with_items(
        app,
        app.package_info().name.clone(),
        true,
        &[
            &PredefinedMenuItem::about(app, Some(words.about), None)?,
            &check_updates,
            &PredefinedMenuItem::separator(app)?,
            &settings,
            &stop_agents,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, Some(words.services))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, Some(words.hide))?,
            &PredefinedMenuItem::hide_others(app, Some(words.hide_others))?,
            &PredefinedMenuItem::show_all(app, Some(words.show_all))?,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )?;

    // The app's own, not `PredefinedMenuItem`'s — see the module note.
    let undo = MenuItem::with_id(app, "edit-undo", words.undo, true, Some("Cmd+Z"))?;
    let redo = MenuItem::with_id(app, "edit-redo", words.redo, true, Some("Cmd+Shift+Z"))?;
    // ⌘Y too, the redo Windows taught everyone: under the multiwebview a ⌘-chord with no item here
    // never reaches the page at all, so the canvases' and fields' own ⌘Y answered nothing on macOS.
    // Both items forward the same chord; the menu showing both says each works.
    let redo_y = MenuItem::with_id(app, "edit-redo-y", words.redo, true, Some("Cmd+Y"))?;
    let select_all = MenuItem::with_id(app, "edit-select-all", words.select_all, true, Some("Cmd+A"))?;
    let close_window = MenuItem::with_id(app, "close-window", words.close_window, true, Some("Cmd+W"))?;

    let edit_menu = Submenu::with_items(
        app,
        words.edit,
        true,
        &[
            &undo,
            &redo,
            &redo_y,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, Some(words.cut))?,
            &PredefinedMenuItem::copy(app, Some(words.copy))?,
            &PredefinedMenuItem::paste(app, Some(words.paste))?,
            &select_all,
        ],
    )?;

    // `PredefinedMenuItem::fullscreen` and the window list AppKit maintains itself are what make
    // this a real Window menu rather than three buttons: the list is populated by the platform for
    // every window the app opens, which for this app means every satellite.
    let window_menu = Submenu::with_items(
        app,
        words.window,
        true,
        &[
            &PredefinedMenuItem::minimize(app, Some(words.minimize))?,
            &PredefinedMenuItem::maximize(app, Some(words.zoom))?,
            &PredefinedMenuItem::fullscreen(app, Some(words.fullscreen))?,
            &PredefinedMenuItem::separator(app)?,
            &close_window,
        ],
    )?;

    let help_menu = Submenu::with_items(
        app,
        words.help,
        true,
        &[&shortcuts, &tour, &PredefinedMenuItem::separator(app)?, &docs, &report, &logs],
    )?;

    Menu::with_items(app, &[&app_menu, &edit_menu, &window_menu, &help_menu])
}

#[cfg(target_os = "macos")]
pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    app.set_menu(build(app)?)?;

    // Rebuilt, not relabelled, when the language changes: one `set_menu` against twenty handles.
    // Failing leaves the previous bar up, which is a bar in the old language and nothing worse.
    let handle = app.clone();
    app.listen_any("settings:changed", move |event| {
        // The language, and the keybindings: two items show keys the user can change.
        let key = crate::tray::changed_setting_key(event.payload());
        if key.as_deref() != Some(crate::tray::LANGUAGE_KEY) && key.as_deref() != Some(KEYBINDINGS_KEY) {
            return;
        }
        match build(&handle) {
            Ok(menu) => {
                let _ = handle.set_menu(menu);
            }
            Err(e) => crate::applog::info(&format!("menu: could not rebuild the app menu — {e}")),
        }
    });

    app.on_menu_event(|app, event| {
        let id = event.id.as_ref();
        // The tray's items arrive here too — Tauri hands every menu event to every global
        // listener. They are the tray's to answer; see `APP_MENU_IDS`.
        if !is_app_menu_item(id) {
            return;
        }
        if let Some(chord) = menu_chord(id) {
            forward_chord(app, chord);
            return;
        }
        if id == "quit" {
            // Cmd+Q is a real quit, so it goes the tray's way: asked about unsaved work, then the
            // same closing backup. See `quit_guard`.
            crate::quit_guard::request_quit(app);
            return;
        }

        if id == "stop-agents" {
            // Every tracked run is cancelled and every CLI process is signalled; the quit flag is not
            // raised, so the app carries on and the person can start again.
            let stopped = crate::ai_runs::stop_all_runs();
            crate::applog::info(&format!("menu: stopped {} AI run(s)", stopped.len()));
            return;
        }

        if id == "reveal-logs" {
            // The one item that is genuinely a Rust action: it opens a folder this side owns and
            // the frontend has no path to. Best effort — a machine with no file manager association
            // is not a failure worth a dialog.
            let _ = open::that(crate::paths::logs_dir());
            return;
        }

        // Everything else is a request the app already knows how to serve. Emitted rather than
        // reimplemented: "open settings" means restoring the window, opening the dialog on the last
        // section and honouring whatever the frontend does about unsaved input — three behaviours
        // that exist once, in TypeScript.
        //
        // The window is shown first, because this app hides to the tray rather than exiting: a menu
        // item that opened settings inside a hidden window would look like it did nothing.
        crate::tray::show_main_window(app);
        let _ = app.emit("cf://menu", id.to_string());
    });

    Ok(())
}

/// Hands `chord` to the webview with the focus, in the window with the focus.
///
/// A window may hold several webviews — the browser's bar and one per tab — and Tauri does not say
/// which of them is AppKit's first responder, but each page knows: `document.hasFocus()` is true in
/// exactly that one. So when there are several, every one is told and only the focused one acts.
///
/// The app's own pages replay the chord (`window.__codeflowMenuChord`, `lib/menuChords.ts`); a site
/// in a browser tab gets what the predefined item would have done there, `execCommand`. ⌘W in the
/// browser window closes the window, as it did: nothing in it binds the chord.
#[cfg(target_os = "macos")]
fn forward_chord(app: &AppHandle, chord: &'static str) {
    use tauri::Manager;
    let Some(window) = app.get_focused_window() else { return };
    if chord == "closeWindow" && window.label() == crate::windows::browser_label() {
        let _ = window.close();
        return;
    }
    let webviews = window.webviews();
    let several = webviews.len() > 1;
    for webview in webviews {
        let site = webview.label().starts_with(crate::browser_window::PAGE_LABEL_PREFIX);
        let run = if site {
            format!("document.execCommand('{chord}')")
        } else {
            format!("window.__codeflowMenuChord ? window.__codeflowMenuChord('{chord}') : document.execCommand('{chord}')")
        };
        let js = if several { format!("if (document.hasFocus()) {{ {run} }}") } else { run };
        if let Err(e) = webview.eval(js) {
            crate::applog::info(&format!("menu: could not forward {chord} to {} — {e}", webview.label()));
        }
    }
}

#[cfg(not(target_os = "macos"))]
pub fn setup(_app: &tauri::AppHandle) -> tauri::Result<()> {
    // Referenced so the id list and its check are not dead code off macOS: the test below holds
    // them to the tray's ids on every platform CI builds.
    let _ = is_app_menu_item;
    let _ = menu_chord;
    let _ = command_accelerator;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One click reaches both menus' handlers; each must answer only for its own items. The tray
    /// checks its half in `tray::tests`.
    #[test]
    fn the_app_menu_never_answers_for_a_tray_item() {
        for id in crate::tray::TRAY_MENU_IDS {
            assert!(!is_app_menu_item(id), "{id} is claimed by both menus");
        }
        for id in APP_MENU_IDS {
            assert!(is_app_menu_item(id));
        }
    }

    /// Each forwarded item names a chord `lib/menuChords.ts` knows, and is one of the menu's own.
    #[test]
    fn the_forwarded_items_name_the_chords_the_page_replays() {
        for (id, chord) in [("edit-undo", "undo"), ("edit-redo", "redo"), ("edit-redo-y", "redo"), ("edit-select-all", "selectAll"), ("close-window", "closeWindow")] {
            assert_eq!(menu_chord(id), Some(chord));
            assert!(is_app_menu_item(id));
        }
        assert_eq!(menu_chord("settings"), None);
    }

    /// The menu's keys follow the user's bindings for the two items that are app commands.
    #[test]
    fn the_menu_shows_the_keys_the_user_gave_its_commands() {
        assert_eq!(command_accelerator(None, "app.shortcuts", "Cmd+Alt+K").as_deref(), Some("Cmd+Alt+K"));
        assert_eq!(command_accelerator(Some("{}"), "app.shortcuts", "Cmd+Alt+K").as_deref(), Some("Cmd+Alt+K"));
        assert_eq!(command_accelerator(Some("not json"), "app.settings", "Cmd+,").as_deref(), Some("Cmd+,"));
        let moved = r#"{"app.shortcuts":["?","Mod+Shift+F1"]}"#;
        assert_eq!(command_accelerator(Some(moved), "app.shortcuts", "Cmd+Alt+K").as_deref(), Some("Cmd+Shift+F1"));
        assert_eq!(command_accelerator(Some(r#"{"app.shortcuts":null}"#), "app.shortcuts", "Cmd+Alt+K"), None);
        assert_eq!(command_accelerator(Some(r#"{"app.settings":"Mod+K Mod+,"}"#), "app.settings", "Cmd+,"), None);
        assert_eq!(command_accelerator(Some(r#"{"app.settings":"Mod+Alt+,"}"#), "app.settings", "Cmd+,").as_deref(), Some("Cmd+Alt+,"));
        assert_eq!(binding_accelerator("Mod+Ctrl+["), None);
        assert_eq!(binding_accelerator("Alt+K"), None);
    }

    /// Both languages name every item — a blank label is an item that looks like a separator.
    #[test]
    fn both_languages_name_every_item() {
        for spanish in [false, true] {
            let words = text(spanish);
            for label in [
                words.about, words.check_updates, words.settings, words.stop_agents, words.services, words.hide,
                words.hide_others, words.show_all, words.quit, words.edit, words.undo, words.redo,
                words.cut, words.copy, words.paste, words.select_all, words.window, words.minimize,
                words.zoom, words.fullscreen, words.close_window, words.help, words.shortcuts,
                words.tour, words.docs, words.report, words.logs,
            ] {
                assert!(!label.trim().is_empty());
            }
        }
        assert_eq!(text(true).quit, "Salir de CodeFlow");
    }
}
