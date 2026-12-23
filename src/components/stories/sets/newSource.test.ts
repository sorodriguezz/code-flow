import { describe, expect, it } from "vitest";
import { readWikiUrl, sniff } from "./newSource";

describe("what was pasted", () => {
  it.each([
    ["  ", "empty"],
    ["Las salas se reservan por hora", "text"],
    ["https://example.com/a y más", "text"],
    ["https://example.com/guia", "page"],
    ["https://dev.azure.com/o/p/_wiki/wikis/p.wiki/12/Guias", "wiki"],
    ["https://dev.azure.com/o/p/_workitems/edit/482", "item"],
    ["https://x.atlassian.net/browse/WEB-12", "item"],
    ["https://github.com/o/r/issues/7", "item"],
    ["https://gitlab.com/o/r/-/issues/7", "item"],
    ["https://github.com/o/r/pull/7", "page"],
  ])("%s", (text, kind) => expect(sniff(text)).toBe(kind));

  it("a wiki address names its page", () => {
    expect(readWikiUrl("https://dev.azure.com/o/Mi%20Proyecto/_wiki/wikis/p.wiki/12/Guias")).toEqual({ org: "o", project: "Mi Proyecto", wiki: "p.wiki", path: "/Guias" });
    expect(readWikiUrl("https://o.visualstudio.com/p/_wiki/wikis/w?pagePath=%2FA%20B")).toMatchObject({ org: "o", path: "/A B" });
    expect(readWikiUrl("https://example.com/o/p/_wiki/wikis/w/1/A")).toBeNull();
  });
});
