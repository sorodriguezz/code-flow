import { useToastStore } from "../state/toastStore";
import { translate } from "../state/languageStore";

/**
 * The floating notices from the keyboard (Ajustes › Atajos › Paneles): close them all, open the
 * newest, and answer what is waiting — approve or reject — without reaching for the mouse.
 *
 * The bell's cards are the popups' own state, so «cerrar todos» is announced and they listen
 * (`onNoticeCommand`); the rest read the notification centre directly. That store is imported lazily:
 * it already depends on the shortcut catalogue's neighbours, and a static import here would close
 * a cycle.
 */

export type NoticeCommand = "dismissAll";

const listeners = new Set<(command: NoticeCommand) => void>();

export function onNoticeCommand(listener: (command: NoticeCommand) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Every toast, and every bell card but what waits on an answer. */
export function dismissAllNotices(): void {
  const toasts = useToastStore.getState();
  toasts.toasts.forEach((toast) => toasts.dismissToast(toast.id));
  listeners.forEach((listener) => listener("dismissAll"));
}

const nothing = (key: "notifications.keysNothingWaiting" | "notifications.keysNothingToOpen") =>
  useToastStore.getState().pushToast(translate(key), "info");

/** Goes to what the newest notification is about — a card on screen or not. */
export function openLastNotice(): void {
  void import("../state/notificationStore").then(({ useNotificationStore, followNotification }) => {
    const newest = [...useNotificationStore.getState().items]
      .filter((item) => item.target)
      .sort((a, b) => b.finishedAt - a.finishedAt)[0];
    if (!newest) return nothing("notifications.keysNothingToOpen");
    void followNotification(newest).catch((e: unknown) => useToastStore.getState().pushToast(String(e), "error"));
  });
}

/**
 * Answers the newest question waiting on the user: its main button to approve; to reject, the one
 * marked dangerous, else the first that is neither the main one nor «Ir».
 */
export function answerWaitingNotice(approve: boolean): void {
  void import("../state/notificationStore").then(({ useNotificationStore, pendingActions, runNotificationAction }) => {
    const waiting = pendingActions(useNotificationStore.getState().items).sort((a, b) => b.finishedAt - a.finishedAt)[0];
    const actions = waiting?.actions ?? [];
    const action = approve
      ? actions.find((entry) => entry.primary)
      : (actions.find((entry) => entry.danger) ?? actions.find((entry) => !entry.primary && entry.id !== "follow"));
    if (!waiting || !action) return nothing("notifications.keysNothingWaiting");
    void runNotificationAction(waiting, action).catch((e: unknown) => useToastStore.getState().pushToast(String(e), "error"));
  });
}
