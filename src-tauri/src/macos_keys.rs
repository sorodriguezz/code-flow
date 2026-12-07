//! Arrow keys that typed boxes into text fields (macOS, user report 2026-12-07).
//!
//! With Tauri's multiwebview (`unstable`, which the browser and the satellite title bars need),
//! every webview is a child WKWebView added straight into tao's content view, `TaoView`. A key the
//! page does not act on — ← at the start of a field, → at its end, an arrow in an empty one,
//! Home/End — goes up the responder chain to `TaoView`, whose `keyDown:` runs
//! `interpretKeyEvents:` on itself. AppKit then delivers the key's raw function-key character
//! (U+F702 for ←, U+F703 for →, private-use glyphs drawn as boxes) as text to the focused field,
//! which is the page's input. A single-webview window does not do this: wry wraps its webview in a
//! parent whose `keyDown:` only offers the key to the menu.
//!
//! Nothing in the app needs that path: `TaoView` is never the text input here, the webview is, and
//! the webview's own typing (accents, dead keys, IME) goes through the webview's input context,
//! never this one. So `interpretKeyEvents:` is switched off for that one class. tao still queues
//! its keyboard event for the key; only the text it would have produced is dropped.
//!
//! The same fix other Tauri apps on the multiwebview shipped; see tauri-apps/tauri#10194.

/// Makes `TaoView` ignore `interpretKeyEvents:`. Idempotent and cheap after the first success, so
/// it is called from every window event: the class exists only once tao has built a window, and
/// the main window is built late in `setup`.
#[cfg(target_os = "macos")]
pub fn install() {
    use objc2::ffi::class_addMethod;
    use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
    use std::sync::atomic::{AtomicBool, Ordering};

    extern "C-unwind" fn ignore(_this: *mut AnyObject, _cmd: Sel, _events: *mut AnyObject) {}

    static DONE: AtomicBool = AtomicBool::new(false);
    if DONE.load(Ordering::Acquire) {
        return;
    }
    let Some(class) = AnyClass::get(c"TaoView") else {
        return;
    };
    if DONE.swap(true, Ordering::AcqRel) {
        return;
    }
    // SAFETY: `ignore` has the `v@:@` signature registered for it (void return, self, _cmd, one
    // object argument: the NSArray of events). `class_addMethod` only adds an implementation on
    // `TaoView` itself, overriding the one it inherits from NSResponder; it never replaces a
    // method the class defines (it returns NO instead, which is logged).
    let added = unsafe {
        let imp: Imp = std::mem::transmute::<extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject), Imp>(ignore);
        class_addMethod(
            class as *const AnyClass as *mut AnyClass,
            objc2::sel!(interpretKeyEvents:),
            imp,
            c"v@:@".as_ptr(),
        )
    };
    crate::applog::info(if added.as_bool() {
        "keys: tao's content view no longer types unhandled keys into the page"
    } else {
        "keys: tao's content view already defines interpretKeyEvents:, left as it is"
    });
}

#[cfg(not(target_os = "macos"))]
pub fn install() {}
