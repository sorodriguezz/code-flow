import React, { useEffect } from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { ErrorBoundary } from "./components/common/ErrorBoundary";
import { MotionLevel } from "./components/common/MotionLevel";
import { bootReady } from "./lib/tauri/commands";
// `./lib/monacoSetup` is deliberately NOT imported here, and that absence is the point.
//
// It used to be, "before any editor mounts" — which is true of every module that renders one, and
// was the cheapest place to say it. The cost was invisible until the entry chunk was measured:
// `monacoSetup` imports `monaco-editor` at the top level, so importing it here made the editor a
// *static* dependency of the entry — 3.98 MB of JS and 162 KB of CSS fetched, parsed, evaluated and
// kept resident on every launch, before the first frame, for a session that may never open an
// editor at all. Monaco is not inert on evaluation either: it stands up ~90 language contributions
// and its theme/command/keybinding registries, and `monacoSetup` then defines 24 themes on top.
//
// So the statement moved to the modules that actually put an editor on screen — `EditorPane`,
// `EditorView`, `SplitFileDiff`, `ConflictResolveModal`, `StreamPanel`, and every panel that
// imports `OVERFLOW_SAFE_OPTIONS` from it — all of which live in lazy chunks. The module is
// idempotent and module-cached, so repeating it there is free, and Monaco now arrives with the
// first thing that needs it.
//
// If you add a component that renders `<Editor>` or `<DiffEditor>`, import `lib/monacoSetup` in it.
// Forgetting shows up as `@monaco-editor/react` trying to fetch the editor from a CDN.
// Widens a scrollbar slightly while its pane is moving. One document-level listener rather than a
// hook every scrollable pane would have to remember to call.
import { startScrollFeedback } from "./lib/scrollFeedback";
// Sends link clicks to the user's browser instead of navigating this webview — which, for a link
// inside an AI answer or a repo file, means replacing the app with a web page it can't come back
// from. One document-level listener, for the links no component of ours ever sees.
import { startExternalLinks } from "./lib/externalLinks";
// The macOS menu's ⌘Z, ⌘⇧Z, ⌘A and ⌘W, handed back to the page — see `lib/menuChords.ts`.
import { startMenuChords } from "./lib/menuChords";
// Leaves right-click to the app's own menus by swallowing the webview's — the Reload/Back/Inspect
// one, which belongs to a browser this window isn't.
import { startContextMenuGuard } from "./lib/contextMenuGuard";
// Keeps the title bar draggable underneath a modal's backdrop, which covers it and would otherwise
// leave the window stuck in place for as long as a dialog is open.
import { startOverlayDragRegion } from "./lib/overlayDragRegion";
// Keeps Escape from taking the window out of macOS fullscreen: the webview hands any Escape the
// app leaves unclaimed back to AppKit, which treats it as "leave fullscreen".
import { startEscapeFullscreenGuard } from "./lib/escapeFullscreenGuard";
// At the full motion level, everything that appears fades up into place — see `lib/enterAnimator`.
import { startEnterAnimator } from "./lib/enterAnimator";
// `<input list>` suggestions in the app's own menu, not the OS popup — see `lib/themedDatalist`.
import { startThemedDatalists } from "./lib/themedDatalist";
// Uncaught errors and unhandled rejections into `codeflow.log` — until this they reached the
// console and nowhere a user could send. See `lib/diagnostics.ts`.
import { installErrorReporting } from "./lib/diagnostics";
// The app's two default faces, from the bundle rather than a CDN: Instrument Sans for the interface
// and JetBrains Mono for code, hashes and paths. `@font-face` only — each subset (~30–40 KB) is read
// the first time a glyph in its range is drawn, and never from the network. See `--font-sans` in
// `index.css`. The other faces in Apariencia › Fuentes load on demand — see `lib/fonts.ts`.
import "@fontsource-variable/instrument-sans/wght.css";
import "@fontsource-variable/instrument-sans/wght-italic.css";
import "@fontsource-variable/jetbrains-mono/wght.css";
import "@fontsource-variable/jetbrains-mono/wght-italic.css";
import "./index.css";
import { startFonts } from "./state/fontStore";

// Before the first render, so the window paints in the chosen face from its first frame.
startFonts();
startScrollFeedback();
startExternalLinks();
startMenuChords();
startContextMenuGuard();
startOverlayDragRegion();
startEscapeFullscreenGuard();
startEnterAnimator();
startThemedDatalists();
installErrorReporting();

/**
 * Tells the backend the shell rendered — the boot watchdog's all-clear (`boot_guard::arm_watchdog`).
 * Without it, 30 s after launch the backend offers an update from a native dialog, because a
 * frontend that never comes up never runs its own update check.
 *
 * A sibling of `App` inside the same boundary, and that placement is the point: a shell that throws
 * on its first render takes this down with it, so the fatal fallback — an error and a reload button,
 * no app — does not count as having started.
 */
function BootReady() {
  useEffect(() => {
    void bootReady().catch(() => {});
  }, []);
  return null;
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {/* The outermost net. The per-view boundaries in `App` catch a broken screen and leave the
        shell usable; this one catches a throw in the shell itself — the title bar, the sidebar, the
        status bar — where there is no view left to walk to. Its only offer is a reload, which
        rebuilds the webview without restarting the process, so terminals, clones and background
        work all survive it. Without either, React tears down the whole tree on any uncaught throw
        and leaves a blank window that can only be quit. */}
    <ErrorBoundary fatal>
      <MotionLevel>
        <App />
        <BootReady />
      </MotionLevel>
    </ErrorBoundary>
  </React.StrictMode>,
);
