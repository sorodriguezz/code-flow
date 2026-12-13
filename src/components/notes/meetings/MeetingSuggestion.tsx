import { useEffect } from "react";
import { Mic, X } from "lucide-react";
import { buttonClass } from "../../common/Button";
import { NoticeStack, useNoticePlacement } from "../../common/NoticeDock";
import { MEETING_RECORD_ACTION, MEETING_SUGGESTION_MS, useMeetingsStore } from "../../../state/meetingsStore";
import { registerNotificationAction, resolveNotification } from "../../../state/notificationStore";
import { useWorkspaceStore } from "../../../state/workspaceStore";
import { useUiStore } from "../../../state/uiStore";
import { useWindowStore } from "../../../state/windowStore";
import { broadcast } from "../../../lib/windowBus";
import { focusSatellite } from "../../../lib/tauri/windows";
import { isMainWindow, WINDOW } from "../../../lib/windowIdentity";
import { useLanguageStore, useT, translate } from "../../../state/languageStore";
import { startMeetingNote } from "./meetingNotes";

/** How long the card waits for an answer before it goes away by itself. */
const SHOWN_MS = MEETING_SUGGESTION_MS;

// «Grabar» on the notification a detected call files while the window is hidden — the system's
// banner or the bell's row — does what the card's own button does.
if (isMainWindow()) {
  registerNotificationAction(MEETING_RECORD_ACTION, (item, action) => {
    const app = action.data?.app ?? useMeetingsStore.getState().suggestion?.name ?? "";
    if (item.key) resolveNotification(item.key);
    void takeNotes(app);
  });
}

/**
 * «¿Tomar notas de esta reunión?» — the card the call detector raises when Teams, Zoom or a browser
 * starts using the microphone (`meetings::detect`). It only ever asks: «Tomar notas» makes a note
 * where the workspace's meetings are kept, opens it and starts recording; anything else lets it go. The main
 * window only, in the notification cards' column (Ajustes › Notificaciones decides where), so it never
 * covers one of them.
 */
export function MeetingSuggestion() {
  const t = useT();
  const suggestion = useMeetingsStore((s) => s.suggestion);
  // In the popups' own column, so it stacks with the notification cards instead of drawing over them.
  const placement = useNoticePlacement("popups");

  useEffect(() => {
    if (!suggestion) return;
    const timer = window.setTimeout(() => useMeetingsStore.getState().dismissSuggestion("expired"), SHOWN_MS);
    return () => window.clearTimeout(timer);
  }, [suggestion]);

  if (!suggestion) return null;
  return (
    <NoticeStack kind="popups" placement={placement}>
      <div className="pointer-events-auto flex w-[320px] flex-col gap-2 rounded-lg border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] p-3 text-[12.5px] shadow-lg" role="dialog" aria-label={t("meetings.suggest.title")}>
        <div className="flex items-start gap-2">
          <Mic size={14} className="mt-0.5 shrink-0 text-[var(--cf-accent)]" />
          <p className="min-w-0 flex-1">{t("meetings.suggest.body", { app: suggestion.name })}</p>
          <button type="button" aria-label={t("common.close")} className="text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]" onClick={() => useMeetingsStore.getState().dismissSuggestion()}>
            <X size={13} />
          </button>
        </div>
        <div className="flex justify-end gap-1.5">
          <button type="button" className={buttonClass({ variant: "ghost", size: "sm" })} onClick={() => useMeetingsStore.getState().dismissSuggestion()}>
            {t("meetings.suggest.no")}
          </button>
          <button type="button" className={buttonClass({ variant: "primary", size: "sm" })} onClick={() => void takeNotes(suggestion.name)}>
            {t("meetings.suggest.yes")}
          </button>
        </div>
      </div>
    </NoticeStack>
  );
}

/** A note where the meetings are kept (`meetingNotes`), opened, and recording the call. */
async function takeNotes(app: string) {
  useMeetingsStore.getState().dismissSuggestion();
  // With Notes on an island, the note is made and recorded there — where the user takes notes.
  const island = useWindowStore.getState().detachedLabel("app", "notes");
  if (island && island !== WINDOW.label) {
    broadcast({ kind: "meeting-take-notes", to: island, app });
    await focusSatellite(island).catch(() => {});
    return;
  }
  await takeNotesHere(app);
}

/** Creates the meeting's note in this window's Notes and starts recording into it. `show: false` (Codi
 *  working out of sight) leaves the screen as it is: the meeting bar says it is recording. */
export async function takeNotesHere(app: string, opts: { show?: boolean } = {}) {
  const workspaceId = useWorkspaceStore.getState().activeWorkspaceId;
  if (!workspaceId) return;
  if (isMainWindow() && opts.show !== false) useUiStore.getState().setActiveView("notes");
  const when = new Date().toLocaleString(useLanguageStore.getState().language, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  await startMeetingNote(translate("meetings.suggest.noteTitle", { app, when }), "virtual");
}
