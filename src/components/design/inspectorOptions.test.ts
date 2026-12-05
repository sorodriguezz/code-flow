import { describe, expect, it } from "vitest";
import type { DesignDoc } from "../../types/design";
import { fieldMenus, namedOption, readable, tokenChoices } from "./inspectorOptions";

const doc = {
  tokens: {
    spacing: { md: { value: 16 } },
    color: { border: { value: "#e5e7eb", dark: "#333" }, primary: { value: "{color.border}" } },
  },
} as unknown as DesignDoc;
const l = (k: string) => k;

describe("tokenChoices", () => {
  it("offers a token by its name and what it stands for, never its braces", () => {
    expect(tokenChoices(doc, "spacing", false)).toEqual([{ value: "{spacing.md}", label: "md", detail: "16px", swatch: undefined, token: true }]);
    expect(tokenChoices(doc, "color", true).map((o) => [o.label, o.swatch])).toEqual([["border", "#333"], ["primary", "#333"]]);
  });
});

describe("namedOption", () => {
  const menus = fieldMenus(doc, false, l);
  it("names a keyword or a token, and leaves a plain number alone", () => {
    expect(namedOption(menus.width.options, "fill")?.label).toBe("design.size.fill");
    expect(namedOption(menus.fontWeight.options, 600)?.label).toBe("design.weight.600");
    expect(namedOption(menus.opacity.options, 0.5)?.label).toBe("50 %");
    expect(namedOption(menus.gap.options, "{spacing.md}")?.label).toBe("md");
    expect(namedOption(menus.gap.options, 12)).toBeNull();
  });
  it("uses the border token when the design has one", () => {
    expect(menus.border.options[0].value).toBe("1px solid {color.border}");
    expect(menus.border.options[0].detail).toBe("1px · border");
  });
});

describe("readable", () => {
  it("writes tokens inside a value by name", () => {
    expect(readable("1px solid {color.border}")).toBe("1px solid border");
  });
});
