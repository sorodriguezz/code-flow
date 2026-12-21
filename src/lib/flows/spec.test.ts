import { describe, expect, it } from "vitest";
import type { FlowNodeDescriptor } from "../tauri/flowsCommands";
import {
  LOOP_TYPE,
  addNode,
  addNote,
  autoLayout,
  colorNotes,
  connect,
  connectionKey,
  connectionProblem,
  copyFragment,
  emptySpec,
  freshParams,
  hasErrorOutput,
  moveElements,
  noteColor,
  outputCount,
  parseFragment,
  portLabels,
  parseSpec,
  pasteFragment,
  removeElements,
  renameNode,
  serializeSpec,
  setNodeParam,
  setNodeSettings,
  uniqueName,
  type Catalog,
  type FlowSpec,
} from "./spec";

const descriptor = (typeId: string, inputs: number, outputs: number): FlowNodeDescriptor => ({
  typeId,
  family: typeId.split(".")[0] as FlowNodeDescriptor["family"],
  group: "",
  icon: "box",
  inputs,
  outputs,
  inputLabels: [],
  outputLabels: [],
  milestone: 1,
  params: [],
});

/** The shapes the tests need — the real list comes from Rust (`flows_node_catalog`). */
const CATALOG: Catalog = new Map(
  [
    descriptor("trigger.manual", 0, 1),
    descriptor("trigger.schedule", 0, 1),
    descriptor("net.http", 1, 1),
    descriptor("logic.if", 1, 2),
    descriptor("logic.merge", 2, 1),
    descriptor("logic.stop", 1, 0),
    descriptor(LOOP_TYPE, 1, 2),
    descriptor("app.knowledge", 1, 1),
    descriptor("logic.switch", 1, 4),
  ].map((d) => [d.typeId, d]),
);

function build(...types: [string, string][]): FlowSpec {
  let spec = emptySpec();
  for (const [type, name] of types) spec = addNode(spec, type, name, [0, 0]).spec;
  return spec;
}

const idOf = (spec: FlowSpec, name: string) => spec.nodes.find((n) => n.name === name)!.id;

describe("fresh params", () => {
  it("takes only what a new node starts with differently, each a copy", () => {
    const value = { nested: true };
    const fresh = freshParams([{ name: "keepInput", fresh: true }, { name: "prompt" }, { name: "data", fresh: value }]);
    expect(fresh).toEqual({ keepInput: true, data: { nested: true } });
    expect(fresh.data).not.toBe(value);
  });
});

describe("the flow document", () => {
  it("reads what Rust writes and keeps fields it does not know", () => {
    const text = '{"schema":1,"nodes":[{"id":"n1","type":"net.http","name":"API","pos":[10,20],"color":"red"}],"future":true}';
    const spec = parseSpec(text);
    expect(spec.nodes[0]).toMatchObject({ id: "n1", name: "API", pos: [10, 20], params: {}, settings: {} });
    expect((spec.nodes[0] as unknown as Record<string, unknown>).color).toBe("red");
    expect(JSON.parse(serializeSpec(spec)).future).toBe(true);
    expect(parseSpec('{"schema":1}')).toEqual(emptySpec());
    expect(() => parseSpec("[1,2]")).toThrow();
  });

  it("names nodes uniquely, counting on from a trailing number", () => {
    expect(uniqueName("HTTP", [])).toBe("HTTP");
    expect(uniqueName("HTTP", ["HTTP"])).toBe("HTTP 2");
    expect(uniqueName("HTTP 2", ["HTTP", "HTTP 2"])).toBe("HTTP 3");
    const spec = build(["net.http", "HTTP"], ["net.http", "HTTP"]);
    expect(spec.nodes.map((n) => n.name)).toEqual(["HTTP", "HTTP 2"]);
    expect(new Set(spec.nodes.map((n) => n.id)).size).toBe(2);
  });

  it("refuses the connections the backend would refuse", () => {
    const spec = build(["trigger.manual", "T"], ["net.http", "A"], ["net.http", "B"], ["logic.stop", "S"]);
    const [t, a, b, s] = ["T", "A", "B", "S"].map((n) => idOf(spec, n));
    expect(connectionProblem(spec, CATALOG, { from: a, out: 0, to: t, in: 0 })).toBe("port");
    expect(connectionProblem(spec, CATALOG, { from: s, out: 0, to: a, in: 0 })).toBe("port");
    expect(connectionProblem(spec, CATALOG, { from: a, out: 0, to: a, in: 0 })).toBe("self");
    const once = connect(spec, CATALOG, { from: a, out: 0, to: b, in: 0 })!;
    expect(connectionProblem(once, CATALOG, { from: a, out: 0, to: b, in: 0 })).toBe("duplicate");
    expect(connectionProblem(once, CATALOG, { from: b, out: 0, to: a, in: 0 })).toBe("cycle");
    expect(connect(once, CATALOG, { from: t, out: 0, to: a, in: 0 })?.connections).toHaveLength(2);
  });

  it("lets a loop node close a cycle", () => {
    const spec = build(["trigger.manual", "T"], [LOOP_TYPE, "Lotes"], ["net.http", "Cada uno"]);
    const [t, l, h] = ["T", "Lotes", "Cada uno"].map((n) => idOf(spec, n));
    let next = connect(spec, CATALOG, { from: t, out: 0, to: l, in: 0 })!;
    next = connect(next, CATALOG, { from: l, out: 0, to: h, in: 0 })!;
    expect(connect(next, CATALOG, { from: h, out: 0, to: l, in: 0 })).not.toBeNull();
  });

  it("takes a node's connections with it, and keeps the names unambiguous", () => {
    let spec = build(["net.http", "A"], ["net.http", "B"]);
    const [a, b] = ["A", "B"].map((n) => idOf(spec, n));
    spec = connect(spec, CATALOG, { from: a, out: 0, to: b, in: 0 })!;
    expect(removeElements(spec, { nodes: [a] }).connections).toEqual([]);
    expect(removeElements(spec, { connections: [connectionKey(spec.connections[0])] }).nodes).toHaveLength(2);
    expect(renameNode(spec, a, "B")).toBeNull();
    expect(renameNode(spec, a, "  ")).toBeNull();
    expect(renameNode(spec, a, " Pagos ")!.nodes[0].name).toBe("Pagos");
  });

  it("moves only what changed, so the rest keep their identity", () => {
    const spec = build(["net.http", "A"], ["net.http", "B"]);
    const moved = moveElements(spec, new Map([[spec.nodes[0].id, [40, 80] as [number, number]]]));
    expect(moved.nodes[0].pos).toEqual([40, 80]);
    expect(moved.nodes[1]).toBe(spec.nodes[1]);
  });

  it("paints notes in one step, puts them back to the default, and draws only colours it knows", () => {
    const a = addNote(emptySpec(), [0, 0], "a");
    const b = addNote(a.spec, [0, 200], "b");
    const painted = colorNotes(b.spec, [a.id, b.id], "#3b82f6");
    expect(painted.notes.map(noteColor)).toEqual(["#3b82f6", "#3b82f6"]);
    // The same colour again is the same document: `edit` records nothing.
    expect(colorNotes(painted, [a.id], "#3b82f6")).toBe(painted);
    const back = colorNotes(painted, [a.id], "");
    expect("color" in back.notes[0]).toBe(false);
    expect(back.notes[1]).toBe(painted.notes[1]);
    // Kept as written through a load and a save, drawn as the default.
    const odd = parseSpec(serializeSpec({ ...back, notes: [{ ...back.notes[0], color: "amarillo" }] }));
    expect(odd.notes[0].color).toBe("amarillo");
    expect(noteColor(odd.notes[0])).toBe("");
  });
});

describe("copy and paste", () => {
  it("pastes fresh ids, unique names and only the connections inside the selection", () => {
    let spec = build(["net.http", "A"], ["net.http", "B"], ["net.http", "C"]);
    const [a, b, c] = ["A", "B", "C"].map((n) => idOf(spec, n));
    spec = connect(spec, CATALOG, { from: a, out: 0, to: b, in: 0 })!;
    spec = connect(spec, CATALOG, { from: b, out: 0, to: c, in: 0 })!;

    const fragment = parseFragment(JSON.stringify(copyFragment(spec, [a, b], [])))!;
    expect(fragment.connections).toHaveLength(1);

    const pasted = pasteFragment(spec, fragment, CATALOG, [40, 40]);
    expect(pasted.nodeIds).toHaveLength(2);
    expect(pasted.spec.nodes.map((n) => n.name)).toEqual(["A", "B", "C", "A 2", "B 2"]);
    const copies = pasted.spec.nodes.slice(3);
    expect(copies.every((n) => !spec.nodes.some((o) => o.id === n.id))).toBe(true);
    expect(pasted.spec.connections[pasted.spec.connections.length - 1]).toMatchObject({ from: copies[0].id, to: copies[1].id });
    expect(copies[0].pos).toEqual([40, 40]);
  });

  it("ignores text that is not a fragment, and nodes this build does not know", () => {
    expect(parseFragment("hola")).toBeNull();
    expect(parseFragment('{"kind":"other"}')).toBeNull();
    const fragment = parseFragment(
      JSON.stringify({ kind: "codeflow/flow-fragment", version: 1, nodes: [{ id: "x", type: "net.pigeon", name: "P", pos: [0, 0] }] }),
    )!;
    expect(pasteFragment(emptySpec(), fragment, CATALOG, [0, 0]).nodeIds).toEqual([]);
  });
});

describe("tidy", () => {
  it("lays nodes out in columns by dependency depth", () => {
    let spec = build(["trigger.manual", "T"], ["logic.if", "Si"], ["net.http", "Sí"], ["net.http", "No"], ["logic.merge", "Unir"]);
    const [t, si, yes, no, merge] = ["T", "Si", "Sí", "No", "Unir"].map((n) => idOf(spec, n));
    for (const c of [
      { from: t, out: 0, to: si, in: 0 },
      { from: si, out: 0, to: yes, in: 0 },
      { from: si, out: 1, to: no, in: 0 },
      { from: yes, out: 0, to: merge, in: 0 },
      { from: no, out: 0, to: merge, in: 1 },
    ]) spec = connect(spec, CATALOG, c)!;
    spec = moveElements(spec, new Map([[no, [0, 50] as [number, number]]]));

    const laid = autoLayout(spec);
    const x = (id: string) => laid.nodes.find((n) => n.id === id)!.pos[0];
    const y = (id: string) => laid.nodes.find((n) => n.id === id)!.pos[1];
    expect([x(t), x(si), x(yes), x(merge)]).toEqual([0, 200, 400, 600]);
    expect(x(no)).toBe(400);
    // The two branches keep the order they had: "No" was moved below "Sí".
    expect(y(no)).toBeGreaterThan(y(yes));
  });

  it("does not run away on a loop", () => {
    let spec = build(["trigger.manual", "T"], [LOOP_TYPE, "Lotes"], ["net.http", "Cada uno"]);
    const [t, l, h] = ["T", "Lotes", "Cada uno"].map((n) => idOf(spec, n));
    for (const c of [
      { from: t, out: 0, to: l, in: 0 },
      { from: l, out: 0, to: h, in: 0 },
      { from: h, out: 0, to: l, in: 0 },
    ]) spec = connect(spec, CATALOG, c)!;
    const laid = autoLayout(spec);
    expect(laid.nodes.map((n) => n.pos[0])).toEqual([0, 200, 400]);
  });

  it("gives a node an error port while it routes failures there, and takes its wires when it stops", () => {
    let spec = build(["trigger.manual", "Start"], ["net.http", "API"], ["net.http", "Fallback"], ["logic.stop", "Stop"]);
    const api = idOf(spec, "API");
    const http = CATALOG.get("net.http");
    expect(outputCount(spec.nodes[1], http)).toBe(1);
    expect(connect(spec, CATALOG, { from: api, out: 1, to: idOf(spec, "Fallback"), in: 0 })).toBeNull();

    spec = setNodeSettings(spec, CATALOG, api, { onError: "errorOutput" });
    const routed = spec.nodes.find((n) => n.id === api)!;
    expect(hasErrorOutput(routed, http)).toBe(true);
    expect(outputCount(routed, http)).toBe(2);
    spec = connect(spec, CATALOG, { from: api, out: 1, to: idOf(spec, "Fallback"), in: 0 })!;
    expect(spec.connections).toHaveLength(1);

    // Stop never gets one, whatever its settings say.
    const stop = setNodeSettings(spec, CATALOG, idOf(spec, "Stop"), { onError: "errorOutput" });
    expect(outputCount(stop.nodes.find((n) => n.name === "Stop")!, CATALOG.get("logic.stop"))).toBe(0);

    // Back to stopping: the error port goes, and the wire from it with it.
    spec = setNodeSettings(spec, CATALOG, api, { onError: "stop" });
    expect(spec.connections).toHaveLength(0);
    expect(spec.nodes.find((n) => n.id === api)!.settings).toEqual({ onError: "stop" });
  });

  it("keeps every wire's meaning when the status port of a search comes and goes", () => {
    // A search saved before the status port, failures routed to their own node.
    const saved =
      '{"schema":1,"nodes":[{"id":"k","type":"app.knowledge","name":"Buscar","pos":[0,0],"params":{"project":"p1"},"settings":{"onError":"errorOutput"}},' +
      '{"id":"a","type":"net.http","name":"Usar","pos":[200,0]},{"id":"e","type":"net.http","name":"Falla","pos":[200,200]},{"id":"s","type":"net.http","name":"Estados","pos":[200,400]}],' +
      '"connections":[{"from":"k","out":0,"to":"a","in":0},{"from":"k","out":1,"to":"e","in":0}]}';
    let spec = parseSpec(saved);
    const knowledge = CATALOG.get("app.knowledge")!;
    expect(outputCount(spec.nodes[0], knowledge)).toBe(2);
    expect(JSON.parse(serializeSpec(spec)).nodes[0].params).toEqual({ project: "p1" });

    spec = setNodeParam(spec, "k", "searchStatus", true, CATALOG);
    expect(outputCount(spec.nodes[0], knowledge)).toBe(3);
    expect(portLabels(spec.nodes[0], knowledge).outputs).toEqual(["passages", "searchStatus"]);
    expect(spec.connections).toEqual([
      { from: "k", out: 0, to: "a", in: 0 },
      { from: "k", out: 2, to: "e", in: 0 },
    ]);
    spec = connect(spec, CATALOG, { from: "k", out: 1, to: "s", in: 0 })!;
    expect(spec).not.toBeNull();
    // A document written and read again keeps the port and its wires.
    expect(parseSpec(serializeSpec(spec))).toEqual(spec);

    spec = setNodeParam(spec, "k", "searchStatus", false, CATALOG);
    expect(spec.connections).toEqual([
      { from: "k", out: 0, to: "a", in: 0 },
      { from: "k", out: 1, to: "e", in: 0 },
    ]);
    spec = setNodeParam(spec, "k", "searchStatus", undefined, CATALOG);
    expect(parseSpec(serializeSpec(spec)).connections).toEqual(parseSpec(saved).connections);
  });

  it("moves a Switch's error wire with its cases instead of handing it to a case", () => {
    let spec = parseSpec(
      '{"schema":1,"nodes":[{"id":"w","type":"logic.switch","name":"S","pos":[0,0],"params":{"caseCount":2},"settings":{"onError":"errorOutput"}},' +
        '{"id":"a","type":"net.http","name":"A","pos":[200,0]},{"id":"e","type":"net.http","name":"E","pos":[200,200]}],' +
        '"connections":[{"from":"w","out":1,"to":"a","in":0},{"from":"w","out":3,"to":"e","in":0}]}',
    );
    spec = setNodeParam(spec, "w", "caseCount", 4, CATALOG);
    expect(spec.connections).toContainEqual({ from: "w", out: 5, to: "e", in: 0 });
    spec = setNodeParam(spec, "w", "caseCount", 1, CATALOG);
    expect(spec.connections).toEqual([
      { from: "w", out: 1, to: "a", in: 0 },
      { from: "w", out: 2, to: "e", in: 0 },
    ]);
  });

  it("drops a setting set back to its default and a parameter set to undefined", () => {
    let spec = build(["net.http", "API"]);
    const api = idOf(spec, "API");
    spec = setNodeSettings(spec, CATALOG, api, { retryOnFail: true, timeoutSec: 5 });
    spec = setNodeSettings(spec, CATALOG, api, { retryOnFail: false });
    expect(spec.nodes[0].settings).toEqual({ timeoutSec: 5 });
    spec = setNodeParam(spec, api, "url", "={{ $vars.API }}/items");
    expect(spec.nodes[0].params).toEqual({ url: "={{ $vars.API }}/items" });
    spec = setNodeParam(spec, api, "url", undefined);
    expect(spec.nodes[0].params).toEqual({});
  });
});
