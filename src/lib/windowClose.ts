import { invoke } from "@tauri-apps/api/core";
import { TauriEvent } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { WINDOW } from "./windowIdentity";

/**
 * How a satellite window closes: one listener per window, and one way out.
 *
 * # Why one way out
 *
 * Destroying a webview at once can take the whole app down on macOS. A page with a scroll update
 * still queued hands it, on the next display refresh, to a scrolling tree that is already gone
 * (crash of 2026-12-03, «Devolver a la ventana principal» on the database island). So a satellite
 * never destroys itself: once everything in it has agreed, it asks Rust to retire it
 * (`windows::window_retire`), which hides it and destroys it a moment later.
 *
 * # Why one listener
 *
 * Tauri's `onCloseRequested` destroys the window as soon as *its* handler returns, and each module
 * that listened did so on its own: the first to finish closed the window, straight past the others
 * and past the delay above. Listening at all is still what makes Tauri hold the close (any listener
 * of the event does), so this module listens once, and the modules that need a word before the
 * window goes register a guard with [`onWindowClosing`] instead.
 *
 * Every close is a close request: the window's ✕, the red button, ⌘W, `close()` from Rust (the desk
 * going to the tray, `float_close`, `quick_ask_close`). None of them calls `destroy()` directly.
 *
 * Does nothing in the main window, which hides to the tray and is never destroyed until the app quits.
 */

/** Something to do before the window goes. `false` keeps the window open; throwing does too, as a
 *  handler that threw under Tauri's own `onCloseRequested` did. */
export type CloseGuard = () => Promise<boolean | void> | boolean | void;

const guards = new Set<CloseGuard>();
let started = false;
let closing = false;

/** Adds a guard and returns its removal. Guards run one after another, in the order added, and the
 *  first `false` stops the close. */
export function onWindowClosing(guard: CloseGuard): () => void {
  guards.add(guard);
  return () => {
    guards.delete(guard);
  };
}

/** Runs the guards; `true` when the window may go. Exported for the tests. */
export async function runCloseGuards(): Promise<boolean> {
  for (const guard of [...guards]) {
    try {
      if ((await guard()) === false) return false;
    } catch (error) {
      console.error("window close guard failed; the window stays", error);
      return false;
    }
  }
  return true;
}

async function retire(): Promise<void> {
  try {
    await invoke("window_retire");
  } catch {
    // A backend without the command: closed the old way rather than not at all.
    await getCurrentWindow()
      .destroy()
      .catch(() => {});
  }
}

/** Starts listening. Called once, at the satellite's boot (`satellite.tsx`). */
export function startWindowClose(): void {
  if (started || WINDOW.main) return;
  started = true;
  void getCurrentWindow()
    .listen(TauriEvent.WINDOW_CLOSE_REQUESTED, async () => {
      // A second request while the first is still asking (the ✕ clicked twice) is the same close.
      if (closing) return;
      closing = true;
      if (await runCloseGuards()) {
        await retire();
        return;
      }
      closing = false;
    })
    .catch(() => {});
}

export function resetWindowCloseForTests(): void {
  guards.clear();
  started = false;
  closing = false;
}
