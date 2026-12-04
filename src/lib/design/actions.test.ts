import { describe, expect, it } from "vitest";
import type { DesignDoc, DesignNode, DesignOp } from "../../types/design";
import { canOrder, duplicateOps, duplicateScreenOp, groupOps, orderOps, pasteOps, ungroupOps, PASTE_OFFSET } from "./actions";
import { findNode, parentOf } from "./tree";

const free = (id: string, x: number, y: number, w = 10, h = 10): DesignNode => ({ id, type: "frame", layout: { position: "absolute", x, y, width: w, height: h } });

const doc = (): DesignDoc =>
  ({
    version: 1,
    tokens: {},
    components: [],
    flows: [],
    pages: [
      {
        id: "p",
        name: "P",
        screens: [
          {
            id: "s",
            name: "Inicio",
            width: 390,
            breakpoints: [],
            x: 0,
            y: 0,
            root: {
              id: "root",
              type: "frame",
              layout: { display: "flex", direction: "column" },
              children: [free("a", 10, 20), free("b", 50, 60, 20, 30), { id: "col", type: "frame", layout: { display: "flex", direction: "column" }, children: [{ id: "t", type: "text" }] }],
            },
          },
        ],
      },
    ],
  }) as unknown as DesignDoc;

/** The node ops applied as the backend applies them, enough to check what they leave. */
function run(d: DesignDoc, ops: DesignOp[]): DesignNode {
  const root = d.pages[0].screens[0].root;
  for (const op of ops) {
    if (op.op === "add_node") {
      const p = findNode(root, op.parent)!;
      p.children = p.children ?? [];
      p.children.splice(op.index ?? p.children.length, 0, op.node);
    } else if (op.op === "remove_node") {
      const p = parentOf(root, op.id)!;
      p.children = p.children!.filter((c) => c.id !== op.id);
    } else if (op.op === "move_node") {
      const p = parentOf(root, op.id)!;
      const n = findNode(root, op.id)!;
      p.children = p.children!.filter((c) => c.id !== op.id);
      const to = findNode(root, op.parent)!;
      to.children = to.children ?? [];
      to.children.splice(op.index ?? to.children.length, 0, n);
    } else if (op.op === "update_node") {
      const n = findNode(root, op.id)!;
      n.layout = { ...(n.layout ?? {}), ...(op.layout ?? {}) };
      for (const [k, v] of Object.entries(n.layout)) if (v === null) delete n.layout[k];
    }
  }
  return root;
}

const ids = (n: DesignNode) => (n.children ?? []).map((c) => c.id);

describe("design actions", () => {
  it("duplicates beside the original with new ids, a free copy a little down and right", () => {
    const d = doc();
    const r = duplicateOps(d, ["a", "b"]);
    const root = run(d, r.ops);
    expect(ids(root)).toEqual(["a", r.ids[1], "b", r.ids[0], "col"]);
    expect(findNode(root, r.ids[1])!.layout).toMatchObject({ x: 10 + PASTE_OFFSET, y: 20 + PASTE_OFFSET });
    expect(r.ids.every((id) => !["a", "b"].includes(id))).toBe(true);
  });

  it("pastes beside a plain frame (a rectangle), not into it", () => {
    const d = doc();
    const r = pasteOps(d, [free("z", 0, 0)], "a", { offset: true })!;
    const root = run(d, r.ops);
    expect(ids(root)).toEqual(["a", r.ids[0], "b", "col"]);
    expect(ids(findNode(root, "a")!)).toEqual([]);
  });

  it("pastes into an auto-layout frame as part of its flow, and after a node that is not a frame", () => {
    const d = doc();
    const into = pasteOps(d, [free("a", 10, 20)], "col", { offset: true })!;
    const root = run(d, into.ops);
    expect(ids(findNode(root, "col")!)).toEqual(["t", into.ids[0]]);
    expect(findNode(root, into.ids[0])!.layout).toEqual({ width: 10, height: 10 });
    const after = pasteOps(d, [{ id: "z", type: "text" }], "t", { offset: false })!;
    run(d, after.ops);
    expect(ids(findNode(root, "col")!)).toEqual(["t", after.ids[0], into.ids[0]]);
  });

  it("moves layers to the front and back, keeping a selected run in order", () => {
    const d = doc();
    expect(canOrder(d, ["col"], "front")).toBe(false);
    let root = run(d, orderOps(d, ["a", "b"], "front"));
    expect(ids(root)).toEqual(["col", "a", "b"]);
    root = run(d, orderOps(d, ["a", "b"], "back"));
    expect(ids(root)).toEqual(["a", "b", "col"]);
    root = run(d, orderOps(d, ["a"], "forward"));
    expect(ids(root)).toEqual(["b", "a", "col"]);
  });

  it("frames free nodes around their box and keeps them where they were on the screen", () => {
    const d = doc();
    const r = groupOps(d, ["b", "a"], undefined, "Frame", () => null)!;
    const root = run(d, r.ops);
    expect(ids(root)).toEqual([r.id, "col"]);
    const frame = findNode(root, r.id)!;
    expect(frame.layout).toMatchObject({ position: "absolute", x: 10, y: 20, width: 60, height: 70 });
    expect(ids(frame)).toEqual(["a", "b"]);
    expect(findNode(root, "b")!.layout).toMatchObject({ x: 40, y: 40 });
    // …and taking them out puts them back where they were.
    const back = run(d, ungroupOps(d, r.id, undefined)!.ops);
    expect(ids(back)).toEqual(["a", "b", "col"]);
    expect(findNode(back, "a")!.layout).toMatchObject({ x: 10, y: 20 });
    expect(findNode(back, "b")!.layout).toMatchObject({ x: 50, y: 60 });
  });

  it("does not frame nodes from different frames, nor a screen's root", () => {
    expect(groupOps(doc(), ["a", "t"], undefined, "F", () => null)).toBeNull();
    expect(groupOps(doc(), ["root"], undefined, "F", () => null)).toBeNull();
  });

  it("duplicates a screen with fresh ids, placed by the backend", () => {
    const op = duplicateScreenOp(doc(), "s", "Inicio (copia)") as Extract<DesignOp, { op: "add_screen" }>;
    expect(op.screen.name).toBe("Inicio (copia)");
    expect(op.screen.root.id).not.toBe("root");
    expect(op.screen.root.children!.map((c) => c.id)).not.toContain("a");
    expect([op.screen.x, op.screen.y, op.index]).toEqual([0, 0, 1]);
  });
});
