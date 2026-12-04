import { describe, expect, it } from "vitest";
import type { DesignNode } from "../../types/design";
import { dropPlacement } from "./tree";

const tree = (): DesignNode => ({
  id: "root",
  type: "frame",
  children: [
    { id: "a", type: "text" },
    { id: "b", type: "text" },
    { id: "c", type: "frame", children: [{ id: "c1", type: "text" }] },
  ],
});

describe("dropPlacement", () => {
  it("counts the index after the node has left its place", () => {
    // a after b: [b, a, c] → index 1 once a is gone from [b, c].
    expect(dropPlacement(tree(), "a", "b", "after")).toEqual({ parent: "root", index: 1 });
    expect(dropPlacement(tree(), "c", "a", "before")).toEqual({ parent: "root", index: 0 });
    expect(dropPlacement(tree(), "a", "c", "after")).toEqual({ parent: "root", index: 2 });
  });

  it("does nothing where the node already is", () => {
    expect(dropPlacement(tree(), "a", "b", "before")).toBeNull();
    expect(dropPlacement(tree(), "b", "a", "after")).toBeNull();
    expect(dropPlacement(tree(), "a", "a", "after")).toBeNull();
  });

  it("goes inside a frame, last", () => {
    expect(dropPlacement(tree(), "a", "c", "inside")).toEqual({ parent: "c", index: 1 });
    expect(dropPlacement(tree(), "a", "b", "inside")).toBeNull();
  });

  it("moves between frames and refuses a node into its own subtree or beside the root", () => {
    expect(dropPlacement(tree(), "a", "c1", "before")).toEqual({ parent: "c", index: 0 });
    expect(dropPlacement(tree(), "c", "c1", "after")).toBeNull();
    expect(dropPlacement(tree(), "a", "root", "after")).toBeNull();
    expect(dropPlacement(tree(), "root", "a", "after")).toBeNull();
  });
});
