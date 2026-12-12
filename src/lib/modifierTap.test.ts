import { describe, expect, it } from "vitest";
import { createModifierTapDetector, isModifierTapBinding, MAX_HOLD_MS, WINDOW_MS, type TapKeyEvent } from "./modifierTap";

/** Drives a detector with a script of key events: `"Shift↓"`, `"Shift↑"`, `"A↓"`, each at a time. */
function run(script: [string, number, Partial<TapKeyEvent>?][], mac = true) {
  const taps: string[] = [];
  const detector = createModifierTapDetector<TapKeyEvent>((modifier) => taps.push(modifier), mac);
  for (const [step, at, extra] of script) {
    const key = step.slice(0, -1);
    const event = { key, timeStamp: at, ...extra };
    if (step.endsWith("↓")) detector.keydown(event);
    else detector.keyup(event);
  }
  return taps;
}

describe("the modifier double tap", () => {
  it("fires on two quick taps of Shift alone", () => {
    expect(run([["Shift↓", 0], ["Shift↑", 60], ["Shift↓", 150], ["Shift↑", 210]])).toEqual(["Shift"]);
  });

  it("does not fire while typing capitals — a letter goes down while Shift is held", () => {
    expect(run([["Shift↓", 0], ["A↓", 30], ["A↑", 60], ["Shift↑", 80], ["Shift↓", 150], ["B↓", 170], ["Shift↑", 210]])).toEqual([]);
  });

  it("does not fire when a key comes between the two taps", () => {
    expect(run([["Shift↓", 0], ["Shift↑", 60], ["a↓", 100], ["Shift↓", 150], ["Shift↑", 210]])).toEqual([]);
  });

  it("does not fire with Shift held, nor with taps too far apart", () => {
    expect(run([["Shift↓", 0], ["Shift↑", MAX_HOLD_MS + 50], ["Shift↓", MAX_HOLD_MS + 100], ["Shift↑", MAX_HOLD_MS + 150]])).toEqual([]);
    expect(run([["Shift↓", 0], ["Shift↑", 50], ["Shift↓", WINDOW_MS + 100], ["Shift↑", WINDOW_MS + 150]])).toEqual([]);
    expect(run([["Shift↓", 0], ["Shift↓", 40, { repeat: true }], ["Shift↑", 80], ["Shift↓", 120], ["Shift↑", 160]])).toEqual([]);
  });

  it("does not fire for a chord of two modifiers, nor while an input method composes", () => {
    expect(run([["Shift↓", 0], ["Meta↓", 20], ["Meta↑", 50], ["Shift↑", 60], ["Shift↓", 100], ["Shift↑", 140]])).toEqual([]);
    expect(run([["Shift↓", 0], ["Shift↑", 40], ["Shift↓", 80, { isComposing: true }], ["Shift↑", 120]])).toEqual([]);
  });

  it("fires once per pair: a third tap starts over", () => {
    expect(
      run([["Shift↓", 0], ["Shift↑", 40], ["Shift↓", 80], ["Shift↑", 120], ["Shift↓", 160], ["Shift↑", 200]]),
    ).toEqual(["Shift"]);
  });

  it("names Meta as Mod on a Mac and Control as Mod elsewhere", () => {
    expect(run([["Meta↓", 0], ["Meta↑", 40], ["Meta↓", 80], ["Meta↑", 120]], true)).toEqual(["Mod"]);
    expect(run([["Control↓", 0], ["Control↑", 40], ["Control↓", 80], ["Control↑", 120]], false)).toEqual(["Mod"]);
  });

  it("recognises the bindings it answers for", () => {
    expect(isModifierTapBinding("Shift Shift")).toBe(true);
    expect(isModifierTapBinding("Shift Alt")).toBe(false);
    expect(isModifierTapBinding("Mod+K Mod+S")).toBe(false);
  });
});
