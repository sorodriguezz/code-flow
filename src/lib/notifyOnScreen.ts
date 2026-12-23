import { WINDOW } from "./windowIdentity";
import { useUiStore, type MainView, viewShown } from "../state/uiStore";

/**
 * "Is the user looking at it?" — the question a notification's `seenHere` answers, asked the same
 * way by every call site that can: the window on screen, and the view the thing lives in showing in
 * it. In an app's own window the view is the window; in the main window (or a repository's) it is
 * the active view, with Settings not covering it.
 */

/** This window is on screen — not minimised, not hidden to the tray. */
export function windowOnScreen(): boolean {
  return typeof document === "undefined" || document.visibilityState === "visible";
}

/** `view` is what this window shows, and the window is on screen. */
export function viewOnScreen(view: MainView): boolean {
  if (!windowOnScreen()) return false;
  const satellite = WINDOW.satellite;
  if (satellite?.kind === "app") return satellite.refId === view || satellite.refId.startsWith(`${view}:`);
  const ui = useUiStore.getState();
  return !ui.settingsOpen && viewShown(ui, view);
}
