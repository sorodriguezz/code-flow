import { describe, expect, it } from "vitest";
import { contentItems } from "./paletteContent";
import type { LinkCard, LinkKind } from "../types/links";
import type { TranslationKey } from "./i18n/translations";

const t = (key: TranslationKey) => key;
const card = (kind: LinkKind, id: string, over: Partial<LinkCard> = {}): LinkCard => ({
  ref: `${kind}:${id}`,
  kind,
  stage: "docs",
  title: `${kind} ${id}`,
  subtitle: "",
  state: "",
  workspaceId: "w1",
  projectId: null,
  url: "",
  nav: {},
  ...over,
});

describe("the palette's content rows", () => {
  it("keeps a few of each kind, so one kind does not bury the others", () => {
    const cards = [...Array.from({ length: 8 }, (_, i) => card("note", String(i))), card("design", "d1"), card("story", "s1")];
    const rows = contentItems(cards, t);
    expect(rows.filter((row) => row.key.startsWith("content:note:"))).toHaveLength(4);
    expect(rows.map((row) => row.key)).toContain("content:design:d1");
    expect(rows.map((row) => row.key)).toContain("content:story:s1");
    expect(rows.every((row) => row.group === "content")).toBe(true);
  });

  it("stops at a screenful", () => {
    const kinds: LinkKind[] = ["note", "meeting", "design", "diagram", "story", "ticket", "chat"];
    const rows = contentItems(kinds.flatMap((kind) => Array.from({ length: 4 }, (_, i) => card(kind, String(i)))), t);
    expect(rows).toHaveLength(16);
  });

  it("says what kind of thing each row is, and where it lives", () => {
    const [row] = contentItems([card("note", "n1", { title: "Runbook", subtitle: "Ops" })], t);
    expect(row.label).toBe("Runbook");
    expect(row.hint).toBe("links.kind.note · Ops");
  });
});
