import { describe, expect, it } from "vitest";
import { decideDelivery, HISTORY_MAX, timeGroupOf, trimHistory, type DeliveryContext } from "./notificationPolicy";

/**
 * How loudly each thing reaches the user. The rules the redesign is built on: what waits on the
 * user is never swallowed, what they watched happen is only recorded, focus mode keeps the rest for
 * later, and information is shown without being announced.
 */

const base: DeliveryContext = {
  level: "success",
  appVisible: true,
  panelOpen: false,
  focus: false,
  seenHere: false,
  cardless: false,
  silent: false,
  soundEnabled: true,
  nativeEnabled: true,
  nativeOnlyBackground: true,
  nativeMuted: false,
};

const decide = (patch: Partial<DeliveryContext>) => decideDelivery({ ...base, ...patch });

describe("decideDelivery", () => {
  it("a finished job in front of the user: card and sound, no banner over the window", () => {
    expect(decide({})).toEqual({ seen: false, card: true, sound: true, native: false, speak: true, attention: false });
  });

  it("with the window hidden: the system banner instead of the card", () => {
    const d = decide({ appVisible: false });
    expect(d.card).toBe(false);
    expect(d.native).toBe(true);
    expect(d.attention).toBe(false);
  });

  it("what the user watched happen is recorded read, and nothing else", () => {
    expect(decide({ seenHere: true, level: "error" })).toEqual({
      seen: true, card: false, sound: false, native: false, speak: false, attention: false,
    });
  });

  it("focus mode keeps it unread and quiet", () => {
    const d = decide({ focus: true, level: "error", appVisible: false });
    expect(d).toEqual({ seen: false, card: false, sound: false, native: false, speak: false, attention: false });
  });

  it("information is shown but not announced", () => {
    const d = decide({ level: "info", appVisible: false });
    expect(d.sound).toBe(false);
    expect(d.native).toBe(false);
    expect(decide({ level: "info" }).card).toBe(true);
  });

  it("an open panel replaces the card; per-source switches are honoured", () => {
    expect(decide({ panelOpen: true }).card).toBe(false);
    expect(decide({ cardless: true }).card).toBe(false);
    expect(decide({ silent: true }).sound).toBe(false);
    expect(decide({ appVisible: false, nativeMuted: true }).native).toBe(false);
    expect(decide({ nativeOnlyBackground: false }).native).toBe(true);
  });

  it("waiting on the user survives focus, a muted card and 'they were looking'", () => {
    const d = decide({ level: "action", focus: true, cardless: true, seenHere: true, appVisible: false });
    expect(d.seen).toBe(false);
    expect(d.native).toBe(true);
    expect(d.sound).toBe(true);
    expect(d.attention).toBe(true);
    expect(d.speak).toBe(false);
    expect(decide({ level: "action", cardless: true }).card).toBe(true);
  });
});

describe("trimHistory", () => {
  const day = 24 * 60 * 60 * 1000;
  const now = 100 * day;

  it("drops rows older than a week but never a pending action", () => {
    const items = [
      { id: "new", finishedAt: now - day, status: "success" as const },
      { id: "old", finishedAt: now - 8 * day, status: "error" as const },
      { id: "waiting", finishedAt: now - 30 * day, status: "action" as const },
      { id: "answered", finishedAt: now - 30 * day, status: "action" as const, resolvedAt: now - 29 * day },
    ];
    expect(trimHistory(items, now).map((i) => i.id)).toEqual(["new", "waiting"]);
  });

  it("keeps at most the newest rows, plus whatever is still waiting", () => {
    const items = Array.from({ length: HISTORY_MAX + 10 }, (_, i) => ({ id: `r${i}`, finishedAt: now - i, status: "success" as const }));
    items.push({ id: "waiting", finishedAt: now - 1000, status: "action" as never });
    const kept = trimHistory(items, now);
    expect(kept).toHaveLength(HISTORY_MAX + 1);
    expect(kept[HISTORY_MAX - 1].id).toBe(`r${HISTORY_MAX - 1}`);
    expect(kept.some((i) => i.id === "waiting")).toBe(true);
  });
});

describe("timeGroupOf", () => {
  it("now, today, yesterday, earlier", () => {
    const now = new Date(2026, 11, 12, 18, 0).getTime();
    expect(timeGroupOf(now - 5 * 60 * 1000, now)).toBe("now");
    expect(timeGroupOf(new Date(2026, 11, 12, 9, 0).getTime(), now)).toBe("today");
    expect(timeGroupOf(new Date(2026, 11, 11, 23, 0).getTime(), now)).toBe("yesterday");
    expect(timeGroupOf(new Date(2026, 11, 10, 23, 0).getTime(), now)).toBe("earlier");
  });
});
