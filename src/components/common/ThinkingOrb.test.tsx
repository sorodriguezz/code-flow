import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ThinkingActivity } from "../../lib/thinking/activity";
import { ThinkingOrb } from "./ThinkingOrb";
import {
  DEFAULT_THINKING_DESIGN,
  isThinkingDesign,
  storedThinkingDesign,
  thinkingFinishMs,
  thinkingSpeaksItself,
  THINKING_DESIGNS,
  THINKING_HEADS,
} from "../../lib/thinkingDesigns";
import { translations } from "../../lib/i18n/translations";
import { es } from "../../lib/i18n/translations.es";

// Read from disk: vitest hands CSS imports back empty, `?raw` included.
const css = readFileSync(new URL("../../index.css", import.meta.url), "utf8");

// The setting, stood in for. A static render reads a zustand store's *initial* state (its server
// snapshot), so `setState` could never show here whether the orb follows the store.
const setting = vi.hoisted(() => ({ design: "sphere", accessories: true, head: "big", headColor: null, headless: false }));
const EVERY = THINKING_DESIGNS.map((design) => design.id);
const EXPECTED_DESIGN_COUNT = 21;
const VOICED_DESIGNS = ["orb", "walle", "axolotl", "wave", "baymax", "r2d2", "calcifer", "cloud", "bulb", "alien", "nutcracker"];
const CHARACTER_SUCCESSORS = [
  ["tars", "baymax"], ["spark", "calcifer"], ["halo", "walle"], ["moon", "baymax"], ["atom", "r2d2"],
] as const;
const PROTOTYPE_KEYS = ["__proto__", "constructor", "toString"];
const SUCCESSOR_TEST = "migrates the saved %s selection to %s";
const UNKNOWN_KEY_TEST = "rejects the inherited key %s";
vi.mock("../../state/thinkingDesignStore", () => ({
  useThinkingDesignStore: (select: (state: typeof setting) => unknown) => select(setting),
}));

/**
 * The thinking mark's designs. What can break silently is the join between the component and the
 * stylesheet — a part with no rule is an element with no size, so a design renders as nothing and
 * the row it sits in just looks idle — and the join between the orb and the setting, which is the
 * whole feature: every orb that was not told otherwise must wear the chosen design.
 */

/** Every `cf-orb-…` class a rendered orb carries — its size and its parts, not the `cf-orb--<design>`
 *  marker, which names the design for anyone reading the DOM and styles nothing. */
function partClasses(markup: string): string[] {
  const classes = [...markup.matchAll(/class="([^"]*)"/g)].flatMap((match) => match[1].split(/\s+/));
  return [...new Set(classes.filter((name) => name.startsWith("cf-orb-") && !name.startsWith("cf-orb--")))];
}

afterEach(() => {
  setting.design = "sphere";
  setting.accessories = true;
  setting.headless = false;
});

const PREVIEW_CASES: [ThinkingActivity, string][] = [
  [{ phase: "think" }, "bulb"],
  [{ phase: "read" }, "book"],
  [{ phase: "edit" }, "laptop"],
  [{ phase: "write" }, "notebook"],
  [{ phase: "speak" }, "microphone"],
  [{ phase: "listen" }, "headphones"],
  [{ quiet: true, phase: "think" }, "pillow"],
  [{ done: true, quiet: true }, "stamp"],
  [{ failed: true, done: true }, "document"],
];
const ACCESSORY_CLASS = 'class="cf-accessory"';
const ACCESSORY_TEST = "adds the %s activity layer (%s) without replacing the selected design";
const HIDDEN_TEST = "omits props for small marks, unknown activity, stops and the stored opt-out";
const WRITE_ACTIVITY: ThinkingActivity = { phase: "write" };
const STOP_ACTIVITY: ThinkingActivity = { phase: "read", stopping: true };
const ACCESSORY_SUITE = "Thinking accessories";

describe(ACCESSORY_SUITE, () => {
  it.each(PREVIEW_CASES)(ACCESSORY_TEST, (activity, accessory) => {
    const attribute = `data-accessory="${accessory}"`;
    for (const { id } of THINKING_DESIGNS) {
      const element = <ThinkingOrb design={id} activity={activity} size="lg" />;
      const markup = renderToStaticMarkup(element);
      const marker = `cf-orb--${id}`;
      expect(markup).toContain(marker);
      expect(markup).toContain(attribute);
      expect(markup).toContain(ACCESSORY_CLASS);
    }
  });

  it(HIDDEN_TEST, () => {
    const marks = [
      <ThinkingOrb size="sm" activity={WRITE_ACTIVITY} />,
      <ThinkingOrb />,
      <ThinkingOrb activity={STOP_ACTIVITY} />,
    ];
    for (const mark of marks) {
      const markup = renderToStaticMarkup(mark);
      expect(markup).not.toContain(ACCESSORY_CLASS);
    }
    setting.accessories = false;
    const disabled = <ThinkingOrb size="hero" activity={WRITE_ACTIVITY} />;
    const markup = renderToStaticMarkup(disabled);
    expect(markup).not.toContain(ACCESSORY_CLASS);
  });
});

describe("the heads", () => {
  it("are what every mark is, in the place the travelling one takes: a dot while it is somewhere else", () => {
    setting.design = "head";
    const markup = renderToStaticMarkup(<ThinkingOrb size="sm" activity={{ failed: true }} />);
    expect(markup).toContain("cf-orb-sm cf-orb--head");
    expect(markup).toContain('data-state="failed"');
    expect(markup).toContain("cf-head-dot");
    expect(markup).not.toContain("<canvas");
  });

  it("have one of their own on the rail and in Codi's window", () => {
    setting.design = "head";
    for (const mark of [<ThinkingOrb size="card" follow />, <ThinkingOrb size="hero" />, <ThinkingOrb size="lg" inline />]) {
      expect(renderToStaticMarkup(mark)).toContain("<canvas");
    }
  });

  it("leave a question's icon where it is, and give way to an earlier look without WebGL", () => {
    const question = <ThinkingOrb seat="ask"><i>?</i></ThinkingOrb>;
    expect(renderToStaticMarkup(question)).toBe("<i>?</i>");
    setting.design = "head";
    expect(renderToStaticMarkup(question)).toContain("<i>?</i>");
    setting.headless = true;
    expect(renderToStaticMarkup(<ThinkingOrb />)).toContain("cf-orb--sphere");
  });

  it("have a rule for each of their parts", () => {
    for (const name of ["cf-head-rest", "cf-head-dot", "cf-head-own", "cf-head-box", "cf-head-skin", "cf-head-canvas"]) expect(css).toContain(`.${name} {`);
  });
});

describe("ThinkingOrb", () => {
  it("draws the design it is pinned to, whatever the setting says", () => {
    setting.design = "bot";
    for (const { id } of THINKING_DESIGNS) {
      expect(renderToStaticMarkup(<ThinkingOrb design={id} />)).toContain(`cf-orb--${id}`);
    }
  });

  it("follows the setting when it is not pinned", () => {
    expect(renderToStaticMarkup(<ThinkingOrb size="sm" />)).toContain("cf-orb--sphere");
    setting.design = "plasma";
    const markup = renderToStaticMarkup(<ThinkingOrb size="sm" />);
    expect(markup).toContain("cf-orb--plasma");
    expect(markup).toContain("cf-orb-sm");
    expect(markup).toContain('aria-hidden="true"');
  });

  it("draws the canvas designs on a canvas and the others from parts", () => {
    for (const { id, kind } of THINKING_DESIGNS) {
      const markup = renderToStaticMarkup(<ThinkingOrb design={id} />);
      expect(markup.includes("<canvas"), `${id} is ${kind}`).toBe(kind === "canvas");
    }
  });

  it("says the run's state on the mark, and nothing while it simply runs", () => {
    expect(renderToStaticMarkup(<ThinkingOrb activity={{ phase: "read" }} />)).not.toContain("data-state");
    expect(renderToStaticMarkup(<ThinkingOrb activity={{ quiet: true }} />)).toContain('data-state="quiet"');
    expect(renderToStaticMarkup(<ThinkingOrb activity={{ done: true, quiet: true }} />)).toContain('data-state="done"');
    expect(renderToStaticMarkup(<ThinkingOrb activity={{ stopping: true }} />)).toContain('data-state="stopping"');
    // A failure wins over `done`: the mark must not celebrate a run that failed.
    expect(renderToStaticMarkup(<ThinkingOrb activity={{ failed: true, done: true }} />)).toContain('data-state="failed"');
  });

  it("tells the CSS designs what kind of phase is running, and only while it runs", () => {
    const phaseOf = (activity: Parameters<typeof ThinkingOrb>[0]["activity"], design: "bot" | "sphere" = "bot") =>
      renderToStaticMarkup(<ThinkingOrb design={design} activity={activity} />).match(/data-phase="(\w+)"/)?.[1];
    expect(phaseOf({ phase: "think" })).toBe("think");
    expect(phaseOf({ phase: "search" })).toBe("read");
    expect(phaseOf({ phase: "edit" })).toBe("work");
    expect(phaseOf({ phase: "tool" })).toBe("work");
    expect(phaseOf({ phase: "write" })).toBe("write");
    expect(phaseOf({ phase: "write", done: true })).toBeUndefined();
    // The canvas designs read the phase itself.
    expect(phaseOf({ phase: "edit" }, "sphere")).toBeUndefined();
  });

  it("styles a failure for every CSS design, and shudders every design", () => {
    expect(css).toContain('.cf-orb[data-state="failed"] {');
    expect(css).toContain("--cf-orb-end: var(--cf-danger)");
    for (const { id, kind } of THINKING_DESIGNS) {
      if (kind !== "css") continue;
      const parts = partClasses(renderToStaticMarkup(<ThinkingOrb design={id} />));
      expect(
        parts.some((name) => css.includes(`.cf-orb[data-state="failed"] .${name}`)),
        `${id} has no failed rule`,
      ).toBe(true);
    }
  });

  it("has a rule in the stylesheet for every part of every design", () => {
    for (const { id } of THINKING_DESIGNS) {
      for (const name of partClasses(renderToStaticMarkup(<ThinkingOrb design={id} />))) {
        expect(css.includes(`.${name}`), `${id}: .${name} has no CSS`).toBe(true);
      }
    }
    // Every size the component accepts has its square.
    for (const size of ["sm", "md", "card", "lg", "hero"]) expect(css.includes(`.cf-orb-${size} {`), size).toBe(true);
  });

  it("mounts every design listening, with each cue, at Codi's size and gain", () => {
    const cues = [undefined, { kind: "wake", at: performance.now() }, { kind: "ask", at: 0 }] as const;
    for (const { id } of THINKING_DESIGNS) {
      for (const cue of cues) {
        for (const phase of ["listen", "speak", "think"] as const) {
          const markup = renderToStaticMarkup(<ThinkingOrb design={id} size="hero" gain={2.2} activity={{ phase, cue }} />);
          expect(markup, id).toContain("cf-orb-hero");
          expect(markup, id).toContain("--cf-orb-gain:2.2");
        }
      }
      // An ending wins over a cue: no cue is said on a mark that is finishing.
      const done = renderToStaticMarkup(<ThinkingOrb design={id} size="hero" activity={{ phase: "listen", done: true, cue: { kind: "ask", at: 0 } }} />);
      expect(done).toContain('data-state="done"');
      expect(done).not.toContain("data-cue");
    }
    // At gain 1 — everywhere else in the app — nothing is written for it.
    expect(renderToStaticMarkup(<ThinkingOrb design="bot" gain={1} activity={{ phase: "listen" }} />)).not.toContain("--cf-orb-gain");
  });

  it("gives listening a look of its own on every CSS design, and Codi's cues too", () => {
    const phaseOf = (design: "bot" | "sphere") =>
      renderToStaticMarkup(<ThinkingOrb design={design} activity={{ phase: "listen" }} />).match(/data-phase="(\w+)"/)?.[1];
    expect(phaseOf("bot")).toBe("listen");
    expect(phaseOf("sphere")).toBeUndefined();
    expect(renderToStaticMarkup(<ThinkingOrb design="bot" activity={{ phase: "listen", cue: { kind: "ask", at: 0 } }} />)).toContain(
      'data-cue="ask"',
    );
    // The canvas designs are handed the cue themselves.
    expect(renderToStaticMarkup(<ThinkingOrb design="cat" activity={{ phase: "listen", cue: { kind: "ask", at: 0 } }} />)).not.toContain(
      "data-cue",
    );
    for (const { id, kind } of THINKING_DESIGNS) {
      if (kind !== "css") continue;
      const parts = partClasses(renderToStaticMarkup(<ThinkingOrb design={id} />));
      for (const rule of ['[data-phase="listen"]', '[data-cue="wake"]', '[data-cue="ask"]']) {
        expect(
          parts.some((name) => css.includes(`.cf-orb${rule} .${name}`)),
          `${id} has no ${rule} rule`,
        ).toBe(true);
      }
    }
  });

  it("gives every CSS design a still frame under reduced motion", () => {
    const reduced = [...css.matchAll(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/g)].map((m) => m[1]).join("\n");
    for (const { id, kind } of THINKING_DESIGNS) {
      // The canvas designs paint their own still frame (`Painter.still`) when motion is reduced.
      if (kind === "canvas") continue;
      const animated = partClasses(renderToStaticMarkup(<ThinkingOrb design={id} />)).filter(
        (name) => !/^cf-orb-(sm|md|card|lg)$/.test(name),
      );
      expect(
        animated.some((name) => reduced.includes(`.${name}`)),
        `${id} has no reduced-motion rule`,
      ).toBe(true);
    }
  });
});

describe("the thinking designs", () => {
  it.each(CHARACTER_SUCCESSORS)(SUCCESSOR_TEST, (previous, successor) => {
    const retired = isThinkingDesign(previous);
    const selected = storedThinkingDesign(previous, EVERY);
    expect(retired).toBe(false);
    expect(selected).toBe(successor);
  });

  it.each(PROTOTYPE_KEYS)(UNKNOWN_KEY_TEST, (key) => {
    const selected = storedThinkingDesign(key, EVERY);
    expect(selected).toBe(DEFAULT_THINKING_DESIGN);
  });

  it("are kept, and read as a head unless they are offered", () => {
    expect(DEFAULT_THINKING_DESIGN).toBe("head");
    for (const stored of ["crab", "star", null]) expect(storedThinkingDesign(stored)).toBe("head");
    for (const stored of ["r2d2", "ghost", "rocky"]) expect(storedThinkingDesign(stored)).toBe(stored);
  });

  it("include the seasonal design, the sphere first", () => {
    const ids = THINKING_DESIGNS.map((design) => design.id);
    expect(ids).toHaveLength(EXPECTED_DESIGN_COUNT);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids[0]).toBe("sphere");
  });

  it("give the avatar time for the finishes built around one, and a brief resolve to the rest", () => {
    const finishing = [
      "orb", "axolotl", "wave", "liquid", "crystal", "cat", "rocky", "ghost", "walle",
      "crab", "baymax", "r2d2", "calcifer", "cloud", "bulb", "alien", "nutcracker",
    ] as const;
    for (const id of finishing) {
      expect(thinkingFinishMs(id), id).toBeGreaterThanOrEqual(1400);
      // Within the window in which a landed turn still counts as just landed (`AssistantAvatar`).
      expect(thinkingFinishMs(id), id).toBeLessThan(4000);
    }
    expect(thinkingFinishMs("sphere")).toBe(900);
  });

  it("draw speaking from the voice where they can, and are handed writing's look elsewhere", () => {
    const voiced = THINKING_DESIGNS.filter((design) => thinkingSpeaksItself(design.id)).map((design) => design.id);
    expect(voiced).toEqual(VOICED_DESIGNS);
    // Only a painter can read the voice frame by frame; a CSS design has no voice of its own.
    for (const id of voiced) expect(THINKING_DESIGNS.find((design) => design.id === id)?.kind, id).toBe("canvas");
  });

  it("are named in both languages", () => {
    for (const { id, labelKey } of [...THINKING_DESIGNS, ...THINKING_HEADS]) {
      expect(translations.en[labelKey], `${id} (en)`).toBeTruthy();
      expect(es[labelKey], `${id} (es)`).toBeTruthy();
    }
  });

  it("recognises only its own ids — the retired ones fall back to the default", () => {
    expect(isThinkingDesign("orb")).toBe(true);
    expect(isThinkingDesign("reactor")).toBe(false);
    expect(isThinkingDesign("spinner")).toBe(false);
    expect(isThinkingDesign(null)).toBe(false);
  });

  it("reads a replaced design as its successor, and anything else unknown as the default", () => {
    expect(isThinkingDesign("star")).toBe(false);
    expect(storedThinkingDesign("star", EVERY)).toBe("cat");
    expect(storedThinkingDesign("panda", EVERY)).toBe("baymax");
    expect(isThinkingDesign("pixels")).toBe(false);
    expect(storedThinkingDesign("pixels", EVERY)).toBe("rocky");
    expect(isThinkingDesign("network")).toBe(false);
    expect(storedThinkingDesign("network", EVERY)).toBe("axolotl");
    expect(storedThinkingDesign("cat", EVERY)).toBe("cat");
    expect(storedThinkingDesign("reactor", EVERY)).toBe(DEFAULT_THINKING_DESIGN);
    expect(storedThinkingDesign(null, EVERY)).toBe(DEFAULT_THINKING_DESIGN);
  });
});
