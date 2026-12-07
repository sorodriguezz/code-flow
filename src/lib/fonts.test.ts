import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CODE_FONTS, UI_FONTS, codeFontStackFor, findFont, uiFontStackFor } from "./fonts";
import { DEFAULT_FONT_FAMILY, terminalFontFamily } from "../state/terminalPrefsStore";

describe("fonts", () => {
  it("offers at least eight interface faces and unique ids", () => {
    expect(UI_FONTS.length).toBeGreaterThanOrEqual(8);
    for (const list of [UI_FONTS, CODE_FONTS]) {
      const ids = list.map((option) => option.id);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });

  it("keeps the defaults byte-for-byte the stacks index.css ships", () => {
    const css = readFileSync(new URL("../index.css", import.meta.url), "utf8");
    const sans = /--font-sans: (.+);/.exec(css)?.[1];
    const mono = /--font-mono: (.+);/.exec(css)?.[1];
    expect(uiFontStackFor("instrument-sans")).toBe(sans);
    expect(codeFontStackFor("jetbrains-mono")).toBe(mono);
  });

  it("falls back to the default for an unknown id", () => {
    expect(findFont("ui", "comic-sans").id).toBe("instrument-sans");
    expect(findFont("code", null).id).toBe("jetbrains-mono");
  });

  it("puts a picked code face first in the terminal, unless the terminal has its own", () => {
    expect(terminalFontFamily("", "jetbrains-mono")).toBe(DEFAULT_FONT_FAMILY);
    expect(terminalFontFamily("", "fira-code")).toBe(`"Fira Code Variable", "Fira Code", ${DEFAULT_FONT_FAMILY}`);
    expect(terminalFontFamily("  Hack  ", "fira-code")).toBe("Hack");
  });
});
