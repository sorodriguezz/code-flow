/**
 * The UX flow: every screen as a card with its thumbnail, and an arrow for each way from one to
 * another — the interactions that navigate (solid) and the notes a person or the AI drew (dashed).
 * Connecting two cards draws a note; a note's arrow can be deleted, an interaction's is changed on
 * the node that has it.
 */
import "@xyflow/react/dist/style.css";
import { useMemo } from "react";
import { Background, Controls, Handle, MarkerType, Position, ReactFlow, type Connection, type Edge, type Node, type NodeProps } from "@xyflow/react";
import type { DesignDoc, DesignScreen } from "../../types/design";
import { useDesignStore, useShownDoc } from "../../state/designStore";
import { useT } from "../../state/languageStore";
import { allScreens, tokenVars } from "../../lib/design/tree";
import { DesignNodeView } from "./DesignRenderer";

const THUMB = 180;

/** The arrows of the flow, as `design::doc::flow_edges` computes them. */
export function flowEdges(doc: DesignDoc): Array<{ id: string; from: string; to: string; label: string; note: boolean }> {
  const out: Array<{ id: string; from: string; to: string; label: string; note: boolean }> = [];
  for (const s of allScreens(doc)) {
    const walk = (n: DesignScreen["root"]) => {
      for (const i of n.interactions ?? [])
        if ((i.action === "navigate" || i.action === "overlay") && i.target)
          out.push({ id: `i:${n.id}:${i.target}`, from: s.id, to: i.target, label: n.name ?? String(n.props?.text ?? ""), note: false });
      (n.children ?? []).forEach(walk);
    };
    walk(s.root);
  }
  for (const f of doc.flows ?? []) out.push({ id: f.id, from: f.from, to: f.to, label: f.label ?? "", note: true });
  return out;
}

type ScreenData = { screen: DesignScreen; doc: DesignDoc; dark: boolean };

function ScreenCard({ data }: NodeProps<Node<ScreenData>>) {
  const { screen, doc, dark } = data;
  const scale = THUMB / screen.width;
  const height = Math.min(screen.height ?? 844, 1200) * scale;
  return (
    <div className="rounded-lg border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] p-1.5 shadow-sm">
      <Handle type="target" position={Position.Left} />
      <div className="mb-1 truncate px-0.5 text-[11px] font-medium text-[var(--cf-text)]" style={{ width: THUMB }}>
        {screen.name}
      </div>
      <div className="pointer-events-none overflow-hidden rounded" style={{ width: THUMB, height }}>
        <div style={{ ...tokenVars(doc, dark), width: screen.width, transform: `scale(${scale})`, transformOrigin: "top left", background: "var(--color-background,#fff)", color: "var(--color-text,#111)", fontFamily: "var(--font-body, system-ui)" }}>
          <DesignNodeView node={screen.root} ctx={{ doc, width: screen.width, base: screen.width, editing: true }} parentFlex={false} />
        </div>
      </div>
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

const nodeTypes = { screen: ScreenCard };

export function FlowMap() {
  const t = useT();
  const doc = useShownDoc();
  const dark = useDesignStore((s) => s.dark);
  const apply = useDesignStore((s) => s.apply);
  const setScreen = useDesignStore((s) => s.setScreen);
  const setMode = useDesignStore((s) => s.setMode);

  const { nodes, edges } = useMemo(() => {
    if (!doc) return { nodes: [], edges: [] };
    const screens = allScreens(doc);
    const edgesList = flowEdges(doc);
    // Columns by distance from the first screen, so the flow reads left to right.
    const depth = new Map<string, number>();
    if (screens[0]) depth.set(screens[0].id, 0);
    for (let pass = 0; pass < screens.length; pass++)
      for (const e of edgesList) {
        const d = depth.get(e.from);
        if (d !== undefined && !depth.has(e.to)) depth.set(e.to, d + 1);
      }
    const rows = new Map<number, number>();
    const nodes: Node<ScreenData>[] = screens.map((s) => {
      const col = depth.get(s.id) ?? (depth.size ? Math.max(...depth.values()) + 1 : 0);
      const row = rows.get(col) ?? 0;
      rows.set(col, row + 1);
      return { id: s.id, type: "screen", position: { x: col * (THUMB + 120), y: row * 420 }, data: { screen: s, doc, dark } };
    });
    const edges: Edge[] = edgesList.map((e) => ({
      id: e.id,
      source: e.from,
      target: e.to,
      label: e.label,
      animated: !e.note,
      deletable: e.note,
      style: e.note ? { strokeDasharray: "5 4" } : undefined,
      markerEnd: { type: MarkerType.ArrowClosed },
      data: { note: e.note },
    }));
    return { nodes, edges };
  }, [doc, dark]);

  if (!doc) return null;
  return (
    <div className="relative min-h-0 flex-1">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        fitView
        nodesDraggable={false}
        onConnect={(c: Connection) => c.source && c.target && void apply([{ op: "add_flow", flow: { id: "", from: c.source, to: c.target, label: "" } }])}
        onEdgesDelete={(list) => {
          const notes = list.filter((e) => (e.data as { note?: boolean } | undefined)?.note);
          if (notes.length) void apply(notes.map((e) => ({ op: "remove_flow" as const, id: e.id })));
        }}
        onNodeDoubleClick={(_, n) => {
          setScreen(n.id);
          setMode("design");
        }}
        proOptions={{ hideAttribution: true }}
      >
        <Background />
        <Controls showInteractive={false} />
      </ReactFlow>
      <div className="pointer-events-none absolute left-3 top-3 rounded-md bg-[var(--cf-surface-raised)] px-2 py-1 text-[11.5px] text-[var(--cf-text-muted)] shadow-sm">{t("design.flowHint")}</div>
    </div>
  );
}
