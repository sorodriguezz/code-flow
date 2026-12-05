import { describe, expect, it } from "vitest";
import { nodeCss } from "./tree";
import type { DesignNode } from "../../types/design";

const bar: DesignNode = { id: "b", type: "frame", layout: { width: "fill", height: 40 } } as DesignNode;
const tall: DesignNode = { id: "t", type: "frame", layout: { height: "fill" } } as DesignNode;

describe("«fill» follows the parent's direction", () => {
  it("shares a row without undoing its alignment", () => {
    const css = nodeCss(bar, { width: 390, base: 390, parentFlex: true, parentRow: true });
    expect(css.flexGrow).toBe(1);
    expect(css.flexBasis).toBe(0);
    expect(css.alignSelf).toBeUndefined();
    expect(nodeCss(tall, { width: 390, base: 390, parentFlex: true, parentRow: true })).toMatchObject({ alignSelf: "stretch" });
  });

  it("stretches across a column, as before", () => {
    expect(nodeCss(bar, { width: 390, base: 390, parentFlex: true })).toMatchObject({ alignSelf: "stretch", width: "100%" });
    expect(nodeCss(tall, { width: 390, base: 390, parentFlex: true })).toMatchObject({ flexGrow: 1 });
  });
});
