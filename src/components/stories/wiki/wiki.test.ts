import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => null }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {}, emit: async () => {} }));

const { pathInside } = await import("./WikiPagePicker");
const { similarPaths } = await import("./wikiFacts");
const { wikiPathFrom } = await import("./wikiPaths");

describe("wiki paths", () => {
  it("puts a page inside another without its title making folders", () => {
    expect(pathInside("/Guías", "Altas / bajas")).toBe("/Guías/Altas - bajas");
    expect(pathInside("", " Inicio ")).toBe("/Inicio");
  });

  it("reads a pasted address and finds the page it meant", () => {
    const path = wikiPathFrom("https://dev.azure.com/acme/P/_wiki/wikis/P.wiki/12/Guía-de-uso");
    expect(path).toBe("/Guía-de-uso");
    const pages = ["/Guía de uso", "/Otra"].map((p) => ({ path: p, title: p.slice(1), depth: 0, has_children: false }));
    expect(similarPaths(pages, path)).toEqual(["/Guía de uso"]);
  });
});
