import { describe, expect, it } from "vitest";
import { choiceSource } from "./paramChoices";

describe("number node lists", () => {
  it("offers the units it converts and the locales it writes in", async () => {
    const units = await choiceSource("units", {}, "ws", "es")!.load();
    expect(units.find((u) => u.value === "km")?.label).toContain("longitud");
    expect(units.some((u) => u.value === "gib")).toBe(true);
    const locales = await choiceSource("numberLocales", {}, "ws", "en")!.load();
    expect(locales.some((l) => l.value === "es-CL")).toBe(true);
  });
});
