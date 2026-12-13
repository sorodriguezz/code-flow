import { create } from "zustand";
import { usePreferencesStore } from "../state/preferencesStore";
import { inFocusSchedule, useNoticeAppearanceStore } from "../state/noticeAppearanceStore";

/**
 * Focus mode: the bell keeps recording, but nothing interrupts — no cards, no sound, no voice, no
 * system notifications — except what needs the user (`action` rows), which always gets through.
 *
 * Two ways in, and they add up rather than override each other:
 *
 * - **By hand**, from the bell's moon or its shortcut (`notificationFocusManual`, saved).
 * - **On its own**, while a team call is on, a meeting is being recorded, or a dictation is under way
 *   (`notificationFocusAuto`, on unless turned off). Those are the moments a card or a chime lands on
 *   top of something the user is doing with their voice, and the moments the app already keeps its
 *   own voice quiet (`speechStore.quietNow`).
 *
 * - **On a schedule**, between two times the user picked (Ajustes › Notificaciones › Entrega, «Horario»),
 *   which counts whatever the automatic switch says: it was asked for on its own.
 *
 * The automatic reasons are watched here rather than reported by the stores that own them: those
 * stores already depend on the notification centre, and the centre importing them back would close a
 * cycle. They are imported lazily, once, from `startFocusWatch`.
 */
export type FocusReason = "call" | "meeting" | "dictation" | "schedule";

interface FocusState {
  reasons: FocusReason[];
}

export const useFocusStore = create<FocusState>(() => ({ reasons: [] }));

function setReason(reason: FocusReason, on: boolean): void {
  const current = useFocusStore.getState().reasons;
  const has = current.includes(reason);
  if (on === has) return;
  useFocusStore.setState({ reasons: on ? [...current, reason] : current.filter((r) => r !== reason) });
}

/** The reasons that count: the schedule always, the rest while the automatic switch is on. */
function countedReasons(reasons: readonly FocusReason[], auto: boolean): FocusReason[] {
  return reasons.filter((reason) => reason === "schedule" || auto);
}

/** Whether focus mode is in force right now, by hand or on its own. */
export function focusActive(): boolean {
  const { notificationFocusManual, notificationFocusAuto } = usePreferencesStore.getState();
  if (notificationFocusManual) return true;
  return countedReasons(useFocusStore.getState().reasons, notificationFocusAuto).length > 0;
}

/** The same answer as a hook, plus why — the bell's moon and its tooltip read this. */
export function useFocusMode(): { active: boolean; manual: boolean; reasons: FocusReason[] } {
  const manual = usePreferencesStore((s) => s.notificationFocusManual);
  const auto = usePreferencesStore((s) => s.notificationFocusAuto);
  const reasons = useFocusStore((s) => s.reasons);
  const automatic = countedReasons(reasons, auto);
  return { active: manual || automatic.length > 0, manual, reasons: automatic };
}

/** Puts the schedule's reason on or off for the time it is now. Exported for the tests. */
export function readFocusSchedule(now = new Date()): void {
  setReason("schedule", inFocusSchedule(useNoticeAppearanceStore.getState().focusSchedule, now));
}

export function toggleFocusManual(): void {
  const prefs = usePreferencesStore.getState();
  void prefs.setNotificationFocusManual(!prefs.notificationFocusManual);
}

let watching = false;

/**
 * Follows the three automatic reasons. Called once from the main window; idempotent.
 */
export function startFocusWatch(): void {
  if (watching) return;
  watching = true;
  // The schedule: checked every half minute, and at once when it is changed.
  readFocusSchedule();
  window.setInterval(() => readFocusSchedule(), 30_000);
  useNoticeAppearanceStore.subscribe((state, previous) => {
    if (state.focusSchedule !== previous.focusSchedule) readFocusSchedule();
  });
  void Promise.all([
    import("../state/teamCallStore"),
    import("../state/meetingsStore"),
    import("../state/dictationStore"),
  ]).then(([calls, meetings, dictation]) => {
    const read = () => {
      setReason("call", calls.callOngoing(calls.useTeamCallStore.getState().call));
      setReason("meeting", Boolean(meetings.useMeetingsStore.getState().status?.recording));
      setReason("dictation", dictation.useDictationStore.getState().phase !== "idle");
    };
    read();
    calls.useTeamCallStore.subscribe(read);
    meetings.useMeetingsStore.subscribe(read);
    dictation.useDictationStore.subscribe(read);
  });
}
