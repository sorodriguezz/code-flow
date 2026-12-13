/**
 * The operating system's own notifications.
 *
 * The app deliberately keeps running with its window hidden — closing it parks the process in the
 * tray so agent runs, reviews and terminals survive — which meant that until this existed, "your
 * review finished" landed in a bell inside a window nobody could see. The in-app notification is
 * still the record; this is the tap on the shoulder.
 *
 * Talks to `tauri-plugin-notification` through `invoke` rather than through its npm package. The
 * package is a thin wrapper over exactly these three commands, and this file is smaller than the
 * dependency — which matters more than usual here, because the whole surface is "may I?", "am I
 * allowed?" and "here it is".
 *
 * **Everything degrades to silence.** A platform with no notification service, a user who said no,
 * a Linux desktop without a daemon: all of them throw, and none of them is an error the person who
 * asked for a code review needs to hear about. The in-app bell already has the message.
 */

import { invoke } from "./tauri/invoke";

type Permission = "granted" | "denied" | "default";

/**
 * Cached so a burst of finishing runs does not ask the OS the same question five times. Reset by
 * `requestNativePermission`, which is the only thing that can change the answer.
 */
let granted: boolean | null = null;

export async function nativePermission(): Promise<Permission> {
  try {
    const ok = await invoke<boolean>("plugin:notification|is_permission_granted");
    granted = ok;
    return ok ? "granted" : "default";
  } catch {
    return "denied";
  }
}

/**
 * Asks for permission, returning what the user said.
 *
 * macOS shows its prompt once per install and remembers the answer forever, so this is called from
 * the settings toggle rather than at startup: a permission dialog on first launch, before the user
 * has seen anything finish, is one people dismiss on reflex and can then only undo in System
 * Settings.
 */
export async function requestNativePermission(): Promise<Permission> {
  try {
    const answer = await invoke<Permission>("plugin:notification|request_permission");
    granted = answer === "granted";
    return answer;
  } catch {
    granted = false;
    return "denied";
  }
}

/** A button on a system notification: its id comes back in the action event. */
export interface NativeButton {
  id: string;
  title: string;
}

/**
 * Posts one notification, if we are allowed: `id` is the notification centre's row id, and comes
 * back with a press (`onNativeNotificationAction`) — `tap` for the notification itself, a button's
 * id for a button. The buttons show on macOS (two or more under an "Options" menu) and Windows.
 *
 * Never throws and never awaits anything the caller depends on.
 */
export function sendNativeNotification(id: string, title: string, body: string, buttons: NativeButton[] = []): void {
  void (async () => {
    try {
      if (granted === null) await nativePermission();
      if (!granted) return;
      await invoke("native_notice_show", { id, title, body, buttons });
    } catch {
      // See the header: silence is the correct failure mode here.
    }
  })();
}

/** A press on one of this app's system notifications: the row id and `tap` or the button's id. */
export function onNativeNotificationAction(listener: (press: { id: string; action: string }) => void): void {
  void import("@tauri-apps/api/event")
    .then(({ listen }) => listen<{ id: string; action: string }>("native-notice:action", (event) => listener(event.payload)))
    .catch(() => undefined);
}

/**
 * The count on the Dock icon (macOS) or the taskbar (where the platform has one): how many things
 * are waiting on the user. Zero takes it away.
 */
export function setAttentionBadge(count: number): void {
  void invoke("attention_badge", { count }).catch(() => undefined);
}

/** Bounces the Dock icon / flashes the taskbar once — for something that is waiting on the user. */
export async function requestAttention(): Promise<void> {
  await invoke("attention_request").catch(() => undefined);
}
