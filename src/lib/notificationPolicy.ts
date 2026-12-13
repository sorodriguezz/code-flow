/**
 * How a notification reaches the user — decided here, once, for every source.
 *
 * Until this existed each of the seventy-odd `notify` call sites decided for itself whether the user
 * was looking, and most did not decide at all: every row raised a card, a sound and, with the window
 * hidden, a system banner — a chat answer the user was reading included, and an auto-fetch every ten
 * seconds. Call sites now say *what happened* (and, when they know it, that it happened in front of
 * the user: `seenHere`); this says *how loudly*.
 *
 * Pure on purpose: everything it needs is passed in, so the rules are tested without a window.
 */

/** How much a notification matters, from "done" to "waiting on you". */
export type NotificationLevel = "success" | "info" | "warning" | "error" | "action";

export interface DeliveryContext {
  level: NotificationLevel;
  /** Some window of the app is on screen (not minimised, not hidden to the tray). */
  appVisible: boolean;
  /** The bell's panel is open: a new row shows up in it, highlighted, instead of as a card. */
  panelOpen: boolean;
  /** Focus mode — by hand or during a call, a recording, a dictation. */
  focus: boolean;
  /** The caller knows the user is looking at the thing this is about. */
  seenHere: boolean;
  /** The source's card is turned off in Settings. */
  cardless: boolean;
  /** The source's sound is turned off in Settings. */
  silent: boolean;
  soundEnabled: boolean;
  nativeEnabled: boolean;
  /** "Only when the window is not in front". */
  nativeOnlyBackground: boolean;
  /** The source is kept out of the system's notifications. */
  nativeMuted: boolean;
}

export interface Delivery {
  /** Recorded already read: the user saw it happen. */
  seen: boolean;
  /** A card in the window. */
  card: boolean;
  sound: boolean;
  /** The operating system's notification. */
  native: boolean;
  /** Read aloud, for sources set to be spoken (the listener filters by source). */
  speak: boolean;
  /** Ask the Dock / taskbar for attention — only for what is waiting on the user. */
  attention: boolean;
}

const QUIET: Delivery = { seen: false, card: false, sound: false, native: false, speak: false, attention: false };

export function decideDelivery(ctx: DeliveryContext): Delivery {
  const nativeAllowed = ctx.nativeEnabled && !ctx.nativeMuted && (!ctx.appVisible || !ctx.nativeOnlyBackground);

  // Waiting on the user: never swallowed. Not by focus mode, not by a muted card, not by "they were
  // looking" — the thing is blocked until they answer, so it stays loud until it is resolved.
  if (ctx.level === "action") {
    return {
      seen: false,
      card: ctx.appVisible && !ctx.panelOpen,
      sound: ctx.soundEnabled && !ctx.silent,
      native: nativeAllowed,
      speak: !ctx.focus,
      attention: !ctx.appVisible,
    };
  }

  // It happened in front of them: a record, nothing more.
  if (ctx.seenHere) return { ...QUIET, seen: true };

  // Focus mode: kept for later, unread, without interrupting.
  if (ctx.focus) return QUIET;

  // Information — new commits upstream, a phone did something — is shown, not announced.
  const informational = ctx.level === "info";
  return {
    seen: false,
    card: ctx.appVisible && !ctx.panelOpen && !ctx.cardless,
    sound: !informational && ctx.soundEnabled && !ctx.silent,
    native: !informational && nativeAllowed,
    speak: true,
    attention: false,
  };
}

/** How long a row is kept, and how many. Whichever limit is reached first. */
export const HISTORY_DAYS = 7;
export const HISTORY_MAX = 200;

/** Trims a newest-first list to the history limits. Unresolved `action` rows are never trimmed. */
export function trimHistory<T extends { finishedAt: number; status: NotificationLevel; resolvedAt?: number }>(
  items: T[],
  now: number,
): T[] {
  const cutoff = now - HISTORY_DAYS * 24 * 60 * 60 * 1000;
  const kept: T[] = [];
  for (const item of items) {
    const pending = item.status === "action" && item.resolvedAt === undefined;
    if (pending) {
      kept.push(item);
      continue;
    }
    if (item.finishedAt < cutoff) continue;
    if (kept.length >= HISTORY_MAX) continue;
    kept.push(item);
  }
  return kept;
}

export type TimeGroup = "now" | "today" | "yesterday" | "earlier";

/** Which heading a row sits under in the panel: the last quarter of an hour, today, yesterday, earlier. */
export function timeGroupOf(at: number, now: number): TimeGroup {
  if (now - at < 15 * 60 * 1000) return "now";
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  if (at >= day.getTime()) return "today";
  if (at >= day.getTime() - 24 * 60 * 60 * 1000) return "yesterday";
  return "earlier";
}
