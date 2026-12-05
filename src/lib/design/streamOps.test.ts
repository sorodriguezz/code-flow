import { describe, expect, it } from "vitest";
import { readOps, withStableIds } from "./streamOps";

describe("readOps", () => {
  it("takes the whole operations and reads the one being written as far as it goes", () => {
    const text = '```json\n{ "summary": "Login", "ops": [ { "op": "set_token", "group": "color", "name": "primary", "value": "#0a0" }, { "op": "add_screen", "page": "p1", "screen": { "id": "s", "name": "Login", "width": 390, "root": { "id": "r", "type": "frame", "children": [ { "id": "t", "type": "text", "props": { "text": "Hola, }{ mund';
    const { complete, partial } = readOps(text);
    expect(complete).toEqual([{ op: "set_token", group: "color", name: "primary", value: "#0a0" }]);
    expect(partial).toEqual({
      op: "add_screen",
      page: "p1",
      screen: { id: "s", name: "Login", width: 390, root: { id: "r", type: "frame", children: [{ id: "t", type: "text" }] } },
    });
  });

  it("has nothing partial between operations or once the list is closed", () => {
    expect(readOps('{"ops":[{"op":"remove_node","id":"a"},').partial).toBeNull();
    const done = readOps('{"ops":[{"op":"remove_node","id":"a"}], "summary": "x"}');
    expect(done.complete).toHaveLength(1);
    expect(done.partial).toBeNull();
    expect(readOps('{"summary": "pensando').complete).toEqual([]);
  });
});

describe("withStableIds", () => {
  it("names id-less nodes by where they sit, the same way every time", () => {
    const ops = [{ op: "add_node", parent: "r", node: { type: "frame", children: [{ type: "text" }, { id: "keep", type: "text" }] } }];
    const once = withStableIds(ops);
    expect(once).toEqual(withStableIds(ops));
    expect(once[0]).toMatchObject({ node: { id: "ai_0", children: [{ id: "ai_0_0" }, { id: "keep" }] } });
    expect(ops[0].node).not.toHaveProperty("id");
  });
});

describe("idsOfOp", () => {
  it("lists what an operation adds or touches, so each AI's cursor places its own", async () => {
    const { idsOfOp } = await import("./streamOps");
    const [op] = withStableIds([{ op: "add_screen", page: "p", screen: { name: "S", width: 390, root: { type: "frame", children: [{ type: "text" }] } } }], "2");
    expect(idsOfOp(op)).toEqual(["ai2_s0", "ai2_0r", "ai2_0r_0"]);
    expect(idsOfOp({ op: "update_node", id: "x", style: { color: "red" } })).toEqual(["x"]);
  });
});
