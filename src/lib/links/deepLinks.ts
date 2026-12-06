import { listen } from "@tauri-apps/api/event";
import { isMainWindow } from "../windowIdentity";
import { linksTakeOpenLink } from "../tauri/linksCommands";
import { translate } from "../../state/languageStore";
import { pushErrorToast } from "../../state/toastStore";
import { openRef } from "./openRef";

/**
 * `codeflow://open?ref=…` links opened from outside — «Copiar vínculo» pasted in a ticket, a
 * document or a message.
 *
 * The backend keeps what the link names and says one arrived; the main window takes it and opens
 * the thing, in whichever workspace holds it. Anything on the machine can open such a link, so it
 * only ever *shows* something, and only what this person may see: a reference that names nothing
 * of theirs says so and goes nowhere. Also taken once at start, for the link that launched the app.
 */
let started = false;

async function take(): Promise<void> {
  const ref = await linksTakeOpenLink().catch(() => null);
  if (!ref) return;
  // Asked without a workspace: the thing says which one it is in, and the navigator crosses to it.
  const opened = await openRef(ref, null).catch(() => false);
  if (!opened) pushErrorToast(translate("links.open.gone"));
}

/** Starts listening, once, in the main window. It lives as long as the app. */
export function startOpenLinks(): void {
  if (started || !isMainWindow()) return;
  started = true;
  void listen("links:open", () => void take());
  void take();
}
