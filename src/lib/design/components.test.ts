import { describe, expect, it } from "vitest";
import { usesOf } from "./components";
import type { DesignDoc } from "../../types/design";

const doc = {
  pages: [
    {
      id: "p",
      name: "P",
      screens: [
        { id: "s1", name: "Inicio", width: 390, root: { id: "r1", type: "frame", children: [{ id: "i1", type: "instance", component: "btn" }, { id: "i2", type: "instance", component: "btn" }] } },
        { id: "s2", name: "Vacía", width: 390, root: { id: "r2", type: "frame" } },
        { id: "s3", name: "Pago", width: 390, root: { id: "r3", type: "frame", children: [{ id: "f", type: "frame", children: [{ id: "i3", type: "instance", component: "btn" }] }] } },
      ],
    },
  ],
  components: [
    { id: "btn", name: "Botón", root: { id: "c1", type: "frame" } },
    { id: "card", name: "Tarjeta", root: { id: "c2", type: "frame", children: [{ id: "i4", type: "instance", component: "btn" }] } },
  ],
  tokens: {},
} as unknown as DesignDoc;

describe("usesOf", () => {
  it("counts a component's instances and the screens that hold them", () => {
    const u = usesOf(doc, "btn");
    expect(u.ids).toEqual(["i1", "i2", "i3"]);
    expect(u.screens).toEqual(["Inicio", "Pago"]);
    expect(u.firstScreen).toBe("s1");
    expect(u.inComponents).toBe(1);
  });

  it("says nothing for an unused one", () => {
    expect(usesOf(doc, "card")).toEqual({ ids: [], screens: [], firstScreen: null, inComponents: 0 });
  });
});
