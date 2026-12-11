import React from "react";
import ReactDOM from "react-dom/client";
import SatelliteApp from "./SatelliteApp";
import { ErrorBoundary } from "./components/common/ErrorBoundary";
import { MotionLevel } from "./components/common/MotionLevel";
// The same document-level listeners `main.tsx` starts, and for the same reasons — a satellite is a
// webview like any other: it scrolls, it holds links that must open in the browser rather than
// replacing the window, it has a right-click menu that is not the app's, it draws its own title bar
// under modal backdrops, and it can go fullscreen. See the notes in `main.tsx`, which are not
// repeated here.
import { startScrollFeedback } from "./lib/scrollFeedback";
import { startExternalLinks } from "./lib/externalLinks";
// The macOS menu's ⌘Z, ⌘⇧Z, ⌘A and ⌘W, handed back to the page — see `lib/menuChords.ts`.
import { startMenuChords } from "./lib/menuChords";
import { startContextMenuGuard } from "./lib/contextMenuGuard";
import { startOverlayDragRegion } from "./lib/overlayDragRegion";
import { startEscapeFullscreenGuard } from "./lib/escapeFullscreenGuard";
import { startEnterAnimator } from "./lib/enterAnimator";
// `<input list>` suggestions in the app's own menu, not the OS popup — see `lib/themedDatalist`.
import { startThemedDatalists } from "./lib/themedDatalist";
// Every way out of this window goes through one close: hidden, then destroyed — see `lib/windowClose.ts`.
import { startWindowClose } from "./lib/windowClose";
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

// Before the first render, so the window paints in the chosen face from its first frame; and it
// follows the main window's pick through `settings:changed` (see `fontStore`).
startFonts();
startScrollFeedback();
startExternalLinks();
startMenuChords();
startContextMenuGuard();
startOverlayDragRegion();
startEscapeFullscreenGuard();
startEnterAnimator();
startThemedDatalists();
startWindowClose();
installErrorReporting();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {/* A satellite has no shell to fall back to, so a throw anywhere in it takes the whole window.
        The reload this offers rebuilds the webview without restarting the process, which is exactly
        the right cost here: everything this window shows lives in Rust or in SQLite. */}
    <ErrorBoundary fatal>
      <MotionLevel>
        <SatelliteApp />
      </MotionLevel>
    </ErrorBoundary>
  </React.StrictMode>,
);
