import { describe, expect, it } from "vitest";
import { adaptNote, busyNote, collisions, sectionNote, sectionsOf, structureNote } from "./aiCoordination";
import { touchedIds } from "../../lib/design/streamOps";
import type { DesignDoc, DesignNode, DesignOp, DesignProposal } from "../../types/design";

const node = (id: string, children: DesignNode[] = [], name?: string): DesignNode => ({ id, type: "frame", name, children });
const doc = (screens: Array<{ id: string; root: DesignNode }>): DesignDoc =>
  ({ pages: [{ id: "p", name: "P", screens: screens.map((s) => ({ ...s, name: s.id, width: 390, breakpoints: [], x: 0, y: 0 })) }], components: [], tokens: {}, flows: [] }) as unknown as DesignDoc;
const proposal = (id: string, ops: DesignOp[]): DesignProposal => ({ id, docId: "d", origin: "ai", prompt: "", summary: "", ops, status: "pending", createdAt: "" });

const base = doc([{ id: "s1", root: node("r1", [node("header", [node("logo")], "Cabecera"), node("form", [node("email")], "Formulario")]) }]);

describe("touchedIds", () => {
  it("names the existing nodes an operation works on, not what it creates", () => {
    expect(touchedIds({ op: "update_node", id: "a" })).toEqual(["a"]);
    expect(touchedIds({ op: "move_node", id: "a", parent: "b" })).toEqual(["a", "b"]);
    expect(touchedIds({ op: "add_node", parent: "p", node: { id: "new" } })).toEqual(["p"]);
    expect(touchedIds({ op: "add_screen", screen: { id: "s" } })).toEqual([]);
    expect(touchedIds(null)).toEqual([]);
  });
});

describe("busyNote", () => {
  it("names the other AIs, what they were asked and the nodes not to touch", () => {
    const note = busyNote(base, [{ label: "Codex", prompt: "mejora el formulario", zone: ["form"] }]);
    expect(note).toContain("Codex");
    expect(note).toContain("mejora el formulario");
    expect(note).toContain("Formulario (id form)");
    expect(note).toMatch(/No modifiques/);
  });

  it("says nothing with nobody else at work", () => {
    expect(busyNote(base, [])).toBe("");
  });
});

describe("collisions", () => {
  it("marks the operations that touch what another pending proposal touches", () => {
    const mine = proposal("a", [
      { op: "update_node", id: "email", style: { color: "red" } },
      { op: "update_node", id: "logo", style: { color: "blue" } },
    ] as DesignOp[]);
    const theirs = proposal("b", [{ op: "remove_node", id: "form" }] as DesignOp[]);
    const c = collisions(base, mine, [mine, theirs]);
    // Removing «form» takes «email» with it.
    expect([...c.byOp.keys()]).toEqual([0]);
    expect(c.against.get("b")).toBe(1);
  });

  it("finds none between proposals on different nodes", () => {
    const mine = proposal("a", [{ op: "update_node", id: "logo", style: {} }] as DesignOp[]);
    const theirs = proposal("b", [{ op: "add_node", parent: "form", node: node("btn") }] as DesignOp[]);
    expect(collisions(base, mine, [theirs]).against.size).toBe(0);
  });
});

describe("adaptNote", () => {
  it("gives each failed operation with its reason", () => {
    const note = adaptNote({ proposalId: "a", prompt: "un login", ops: [{ op: "remove_node", id: "x" } as DesignOp], errors: ["No existe el nodo x"] });
    expect(note).toContain("un login");
    expect(note).toContain('"remove_node"');
    expect(note).toContain("No existe el nodo x");
  });
});

describe("sectionsOf", () => {
  it("takes the frames of the screen the structure pass added", () => {
    const after = doc([
      { id: "s1", root: base.pages[0].screens[0].root },
      { id: "s2", root: node("r2", [node("hero", [], "Hero"), node("pie", [], "Pie")]) },
    ]);
    expect(sectionsOf(base, after)).toEqual({ screen: "s2", sections: [{ id: "hero", name: "Hero" }, { id: "pie", name: "Pie" }] });
  });

  it("takes the new frames added to a screen that was there", () => {
    const after = doc([{ id: "s1", root: node("r1", [...(base.pages[0].screens[0].root.children ?? []), node("faq", [], "FAQ")]) }]);
    expect(sectionsOf(base, after)).toEqual({ screen: null, sections: [{ id: "faq", name: "FAQ" }] });
  });

  it("tells each engine its section and the others'", () => {
    const all = [{ id: "hero", name: "Hero" }, { id: "pie", name: "Pie" }];
    const note = sectionNote(all[0], all);
    expect(note).toContain("«Hero» (id hero)");
    expect(note).toContain("«Pie» (id pie)");
    expect(structureNote(3)).toContain("entre 2 y 6");
  });
});
