import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { currentPlatform } from "./platform";

/**
 * Starts moving the window from a press — on Windows only once the pointer moves with the button
 * still held.
 *
 * # Why Windows waits
 *
 * `startDragging` reaches the window through IPC and tao then *posts* a `WM_NCLBUTTONDOWN` on the
 * caption — after setting its own "dragging" flag, which only the end of a move loop
 * (`WM_EXITSIZEMOVE`) clears. A short click lets the button go before that message is handled:
 * Windows then never enters the move loop, the flag is never cleared, and from then on every
 * drag of that window is silently ignored — the bar "sticks" and will not move (users on Windows,
 * 2026-12-15; macOS's path has no such flag). Starting on the first move with the button down
 * means the press is still a press when Windows reads it, and a plain click never asks at all.
 * The first half of a double-click on the title bar was the usual way in (a user found that restoring
 * by double-click jammed the window and resizing it from an edge freed it: that resize is the move
 * loop that clears the flag). The backend (`window_start_drag`) checks the button once more on
 * arrival, for the IPC between the move and the post.
 *
 * Elsewhere it starts at once, as before.
 */
export function dragWindowFromPress(event: MouseEvent): void {
  if (currentPlatform() !== "windows") {
    void getCurrentWindow()
      .startDragging()
      .catch((e: unknown) => console.error("startDragging", e));
    return;
  }
  const startX = event.screenX;
  const startY = event.screenY;
  const done = () => {
    window.removeEventListener("mousemove", move, true);
    window.removeEventListener("mouseup", done, true);
    window.removeEventListener("blur", done);
  };
  const move = (next: MouseEvent) => {
    // The button already let go — a click, whatever the event order said.
    if ((next.buttons & 1) === 0) {
      done();
      return;
    }
    if (Math.abs(next.screenX - startX) < 2 && Math.abs(next.screenY - startY) < 2) return;
    done();
    void invoke("window_start_drag").catch((e: unknown) => console.error("window_start_drag", e));
  };
  window.addEventListener("mousemove", move, true);
  window.addEventListener("mouseup", done, true);
  window.addEventListener("blur", done);
}
