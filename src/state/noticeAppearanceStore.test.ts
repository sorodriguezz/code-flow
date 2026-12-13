import { describe, expect, it, vi } from "vitest";

vi.mock("../lib/tauri/commands", () => ({ getSettings: vi.fn(async () => ({})), setSetting: vi.fn(async () => {}) }));
vi.mock("../lib/settingsSync", () => ({ watchSettings: () => () => {} }));

import {
  APPEARANCE_DEFAULTS,
  applyNoticeVariables,
  COLORBLIND_COLORS,
  decodeStyleCode,
  encodeStyleCode,
  inFocusSchedule,
  matchStyle,
  noticeDuration,
  NOTICE_PRESETS,
  parseAppearance,
  piecesFor,
  sanitizeBehavior,
  sanitizePieces,
  seedLevels,
  targetOf,
  useNoticeAppearanceStore,
} from "./noticeAppearanceStore";

describe("parseAppearance", () => {
  it("starts as the app always looked: the goo card for both kinds, its own unfold, no timer line", () => {
    const read = parseAppearance({});
    expect(read).toEqual(APPEARANCE_DEFAULTS);
    expect(read.cards).toEqual(NOTICE_PRESETS.classic);
    expect(read.linked).toBe(true);
    expect(read.motion).toBe("unfold");
    expect(read.progress).toBe(false);
  });

  it("carries the single look the first version stored into pieces", () => {
    const read = parseAppearance({ notification_look: "glass" });
    expect(read.cards).toEqual(NOTICE_PRESETS.glass);
    expect(read.toasts).toEqual(NOTICE_PRESETS.glass);
    expect(read.basedOn).toBe("glass");
  });

  it("reads back pieces split by kind and the styles saved by name", () => {
    const cards = { ...NOTICE_PRESETS.card, accent: "glow", radius: "pill" };
    const read = parseAppearance({
      notification_style: JSON.stringify({ linked: false, cards, toasts: NOTICE_PRESETS.compact, basedOn: "card" }),
      notification_styles_saved: JSON.stringify([{ id: "mine-1", name: "Neón", pieces: cards }]),
      notification_motion: "spring",
      notification_progress: "true",
    });
    expect(read.linked).toBe(false);
    expect(read.cards.accent).toBe("glow");
    expect(piecesFor(read, "toasts")).toEqual(NOTICE_PRESETS.compact);
    expect(read.saved).toEqual([{ id: "mine-1", name: "Neón", pieces: cards }]);
    expect(matchStyle(read.cards, read.saved)).toBe("mine-1");
    expect(read.motion).toBe("spring");
    expect(read.progress).toBe(true);
  });

  it("falls back piece by piece on anything it does not know, and on broken JSON", () => {
    const pieces = sanitizePieces({ surface: "neon", accent: "stripe", border: "yes" }, NOTICE_PRESETS.card);
    expect(pieces.surface).toBe("solid");
    expect(pieces.accent).toBe("stripe");
    expect(pieces.border).toBe(true);
    expect(parseAppearance({ notification_style: "{oops" }).cards).toEqual(NOTICE_PRESETS.classic);
  });

  it("lets the toasts follow the cards while linked", () => {
    const read = { linked: true, cards: NOTICE_PRESETS.tone, toasts: NOTICE_PRESETS.compact };
    expect(piecesFor(read, "toasts")).toBe(NOTICE_PRESETS.tone);
  });
});

describe("the store", () => {
  it("names a starting point exactly, and nothing once a piece moves", () => {
    expect(matchStyle(NOTICE_PRESETS.stripe, [])).toBe("stripe");
    expect(matchStyle({ ...NOTICE_PRESETS.stripe, shadow: "none" }, [])).toBeNull();
  });

  it("splits, saves and deletes", async () => {
    const store = useNoticeAppearanceStore.getState();
    await store.setLinked(false);
    await useNoticeAppearanceStore.getState().setPieces("toasts", { ...NOTICE_PRESETS.inverse }, "inverse");
    let state = useNoticeAppearanceStore.getState();
    expect(state.toasts).toEqual(NOTICE_PRESETS.inverse);
    expect(state.cards).toEqual(NOTICE_PRESETS.classic);

    const saved = await state.saveStyle("  Mío  ", { ...NOTICE_PRESETS.inverse, accent: "glow" });
    state = useNoticeAppearanceStore.getState();
    expect(saved.name).toBe("Mío");
    expect(state.saved).toHaveLength(1);
    expect(state.basedOn).toBe(saved.id);

    await state.deleteStyle(saved.id);
    await useNoticeAppearanceStore.getState().setLinked(true);
    state = useNoticeAppearanceStore.getState();
    expect(state.saved).toHaveLength(0);
    expect(state.toasts).toEqual(state.cards);
  });
});

describe("by importance", () => {
  const base = { ...APPEARANCE_DEFAULTS, byLevel: true, ...seedLevels(NOTICE_PRESETS.card) };

  it("gives errors and warnings their pieces, and what waits on the user (cards only) theirs", () => {
    expect(piecesFor(base, "cards", "error")).toBe(base.important);
    expect(piecesFor(base, "toasts", "warning")).toBe(base.important);
    expect(piecesFor(base, "cards", "action")).toBe(base.waiting);
    expect(piecesFor(base, "cards", "success")).toBe(base.cards);
    expect(piecesFor({ ...base, byLevel: false }, "cards", "error")).toBe(base.cards);
  });

  it("starts the levels from a built card, told apart by a stripe and a glow", () => {
    const seeded = seedLevels(NOTICE_PRESETS.classic);
    expect(seeded.important.shape).toBe("card");
    expect(seeded.important.accent).toBe("stripe");
    expect(seeded.waiting.accent).toBe("glow");
  });

  it("knows which target a notice is drawn from", () => {
    expect(targetOf(base, "cards", "error")).toBe("important");
    expect(targetOf(base, "cards", "action")).toBe("waiting");
    expect(targetOf(base, "toasts", "info")).toBe("cards");
    expect(targetOf({ ...base, linked: false }, "toasts", "info")).toBe("toasts");
  });
});

describe("behaviour", () => {
  it("times notices by duration, longer for errors, and keeps errors when asked", () => {
    expect(noticeDuration(APPEARANCE_DEFAULTS, "success")).toBe(6000);
    expect(noticeDuration(APPEARANCE_DEFAULTS, "warning")).toBe(8000);
    expect(noticeDuration({ duration: "short", errorsSticky: false }, "info")).toBe(4000);
    expect(noticeDuration({ duration: "long", errorsSticky: false }, "error")).toBe(14000);
    expect(noticeDuration({ duration: "normal", errorsSticky: true }, "error")).toBe(Infinity);
    expect(noticeDuration({ duration: "normal", errorsSticky: true }, "warning")).toBe(8000);
  });

  it("falls back field by field on a broken row", () => {
    const read = sanitizeBehavior({ duration: "forever", maxVisible: 9, colors: { error: "#ff0000", success: "red" }, swipe: true, focusSchedule: { on: true, from: "25:00", to: "07:30" } });
    expect(read.duration).toBe("normal");
    expect(read.maxVisible).toBe(3);
    expect(read.colors).toEqual({ error: "#ff0000" });
    expect(read.swipe).toBe(true);
    expect(read.focusSchedule).toEqual({ on: true, from: "22:00", to: "07:30" });
    expect(parseAppearance({ notification_behavior: "{nope" }).maxVisible).toBe(3);
  });

  it("reads a schedule, including one over midnight", () => {
    const at = (h: number, m = 0) => new Date(2026, 11, 12, h, m);
    const night = { on: true, from: "22:00", to: "08:00" };
    expect(inFocusSchedule(night, at(23))).toBe(true);
    expect(inFocusSchedule(night, at(7, 59))).toBe(true);
    expect(inFocusSchedule(night, at(8))).toBe(false);
    expect(inFocusSchedule(night, at(12))).toBe(false);
    const day = { on: true, from: "09:00", to: "12:30" };
    expect(inFocusSchedule(day, at(10))).toBe(true);
    expect(inFocusSchedule(day, at(12, 30))).toBe(false);
    expect(inFocusSchedule({ ...day, on: false }, at(10))).toBe(false);
  });

  it("sets the palette, text size and room on the document, and takes them back off", () => {
    const props = new Map<string, string>();
    const root = {
      style: {
        setProperty: (name: string, value: string) => props.set(name, value),
        removeProperty: (name: string) => props.delete(name),
        getPropertyValue: (name: string) => props.get(name) ?? "",
      },
    } as unknown as HTMLElement;
    applyNoticeVariables({ ...APPEARANCE_DEFAULTS, palette: "colorblind", textSize: "large", offset: "far", gap: "tight" }, root);
    expect(root.style.getPropertyValue("--cf-notice-c-success")).toBe(COLORBLIND_COLORS.success);
    expect(root.style.getPropertyValue("--cf-toast-danger")).toBe(COLORBLIND_COLORS.error);
    expect(root.style.getPropertyValue("--cf-notice-scale")).toBe("1.14");
    expect(root.style.getPropertyValue("--cf-notice-offset")).toBe("20px");
    expect(root.style.getPropertyValue("--cf-notice-stack-gap")).toBe("6px");
    applyNoticeVariables(APPEARANCE_DEFAULTS, root);
    expect(root.style.getPropertyValue("--cf-notice-c-success")).toBe("");
    expect(root.style.getPropertyValue("--cf-toast-danger")).toBe("");
  });
});

describe("sharing a look", () => {
  it("round-trips through a code, names in any language included", () => {
    const cards = { ...NOTICE_PRESETS.glass, accent: "glow" as const };
    const code = encodeStyleCode({ linked: true, cards, toasts: cards, byLevel: true, saved: [{ name: "Ñandú 🌙", pieces: cards }] });
    expect(code.startsWith("CFAVISOS1:")).toBe(true);
    const read = decodeStyleCode(code);
    expect(read?.look.cards).toEqual(cards);
    expect(read?.look.byLevel).toBe(true);
    expect(read?.saved[0].name).toBe("Ñandú 🌙");
  });

  it("refuses what is not a code", () => {
    expect(decodeStyleCode("hola")).toBeNull();
    expect(decodeStyleCode("CFAVISOS1:@@@")).toBeNull();
  });

  it("imports into the store, without saving a style twice", async () => {
    const pieces = { ...NOTICE_PRESETS.tone, radius: "pill" as const };
    const code = encodeStyleCode({ linked: true, cards: pieces, toasts: pieces, saved: [{ name: "Tono", pieces }] });
    const first = await useNoticeAppearanceStore.getState().importCode(code);
    expect(first).toEqual({ ok: true, added: 1 });
    const second = await useNoticeAppearanceStore.getState().importCode(code);
    expect(second).toEqual({ ok: true, added: 0 });
    const state = useNoticeAppearanceStore.getState();
    expect(state.cards).toEqual(pieces);
    expect(matchStyle(state.cards, state.saved)).toBe(state.saved[0].id);
    expect(await state.importCode("nada")).toEqual({ ok: false });
  });

  it("resets one group and keeps the saved styles", async () => {
    await useNoticeAppearanceStore.getState().setBehavior({ palette: "colorblind", duration: "long" });
    await useNoticeAppearanceStore.getState().reset("colors");
    const state = useNoticeAppearanceStore.getState();
    expect(state.palette).toBe("standard");
    expect(state.duration).toBe("long");
    await state.reset("style");
    expect(useNoticeAppearanceStore.getState().cards).toEqual(NOTICE_PRESETS.classic);
    expect(useNoticeAppearanceStore.getState().saved.length).toBeGreaterThan(0);
  });
});
