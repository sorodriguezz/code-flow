/**
 * The left side: the pages and their screens, the layers of the active screen, and the components.
 * Layers are dragged to reorder or to move into another frame; a component's ◇ puts an instance of
 * it in the selected frame.
 */
import { useState, type DragEvent, type MouseEvent as RMouseEvent } from "react";
import { ChevronDown, ChevronRight, Component as ComponentIcon, Frame, Image as ImageIcon, Plus, Shapes, TextCursorInput, Trash2, Type, Diamond, Smartphone, Tablet, Monitor } from "lucide-react";
import type { DesignNode } from "../../types/design";
import { useDesignStore, useShownDoc } from "../../state/designStore";
import { useT } from "../../state/languageStore";
import { dropPlacement, findInDoc, parentOf, screenOf, newNodeId, type DropWhere } from "../../lib/design/tree";
import { iconButtonClass } from "../common/Button";
import { Tooltip } from "../common/Tooltip";
import { ContextMenu, type MenuItem } from "../common/ContextMenu";
import { menuTargets, nodeMenu } from "./designActions";

const KIND_ICON = { frame: Frame, text: Type, image: ImageIcon, icon: Shapes, input: TextCursorInput, instance: Diamond, vector: Shapes } as const;

export function LayersPanel() {
  const t = useT();
  const doc = useShownDoc();
  const activeScreen = useDesignStore((s) => s.activeScreen);
  const selection = useDesignStore((s) => s.selection);
  const select = useDesignStore((s) => s.select);
  const setScreen = useDesignStore((s) => s.setScreen);
  const apply = useDesignStore((s) => s.apply);
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const [dragging, setDragging] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  if (!doc) return null;
  const openMenu = (e: RMouseEvent, ids: () => string[]) => {
    e.preventDefault();
    e.stopPropagation();
    const items = nodeMenu(t, ids());
    if (items.length) setMenu({ x: e.clientX, y: e.clientY, items });
  };
  const screen = activeScreen ? screenOf(doc, activeScreen) : null;

  const addScreen = (pageId: string, width: number) => {
    const n = doc.pages.find((p) => p.id === pageId)?.screens.length ?? 0;
    void apply([
      {
        op: "add_screen",
        page: pageId,
        screen: {
          name: `${t("design.screen")} ${n + 1}`,
          width,
          height: width >= 1024 ? 900 : 844,
          breakpoints: [],
          x: 0,
          y: 0,
          root: {
            id: newNodeId(),
            type: "frame",
            layout: { display: "flex", direction: "column", gap: "{spacing.md}", padding: "{spacing.lg}" },
            style: { background: "{color.background}", color: "{color.text}", fontFamily: "{font.body}" },
          },
        },
      },
    ]);
  };

  const onDrop = (e: DragEvent, target: DesignNode) => {
    e.preventDefault();
    const id = dragging ?? e.dataTransfer.getData("text/x-design-node");
    setDragging(null);
    if (!id || !screen) return;
    // The upper part of a row puts the node before it; the rest of a frame's row puts it inside,
    // of anything else's, after it. A screen's root only takes nodes inside.
    const where: DropWhere = target.id === screen.root.id ? "inside" : e.nativeEvent.offsetY <= 7 ? "before" : target.type === "frame" ? "inside" : "after";
    const place = dropPlacement(screen.root, id, target.id, where);
    if (place) void apply([{ op: "move_node", id, parent: place.parent, index: place.index }]);
  };

  const row = (node: DesignNode, depth: number) => {
    const Icon = KIND_ICON[node.type] ?? Frame;
    const open = !folded.has(node.id);
    const kids = node.children ?? [];
    const label = node.name ?? (node.type === "text" ? String(node.props?.text ?? "").slice(0, 28) : node.type === "instance" ? doc.components.find((c) => c.id === node.component)?.name : null) ?? t(`design.kind.${node.type}` as never);
    const selected = selection.includes(node.id);
    return (
      <div key={node.id}>
        <div
          draggable={depth > 0}
          onDragStart={(e) => {
            e.dataTransfer.setData("text/x-design-node", node.id);
            setDragging(node.id);
          }}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => onDrop(e, node)}
          onClick={(e) => select(e.shiftKey ? (selected ? selection.filter((x) => x !== node.id) : [...selection, node.id]) : [node.id])}
          onContextMenu={(e) => openMenu(e, () => menuTargets(node.id))}
          className={`flex h-[26px] cursor-default items-center gap-1 rounded-md pr-1.5 text-[12px] ${selected ? "bg-[var(--cf-accent-soft)] text-[var(--cf-text)]" : "text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)]"}`}
          style={{ paddingLeft: 4 + depth * 12 }}
        >
          {kids.length ? (
            <button
              type="button"
              className="grid h-4 w-4 place-items-center"
              onClick={(e) => {
                e.stopPropagation();
                const next = new Set(folded);
                if (open) next.add(node.id);
                else next.delete(node.id);
                setFolded(next);
              }}
            >
              {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            </button>
          ) : (
            <span className="w-4" />
          )}
          <Icon size={13} className={node.type === "instance" ? "text-[var(--cf-accent)]" : ""} />
          <span className="truncate">{label}</span>
          {Object.keys(node.overrides ?? {}).length > 0 && <span className="ml-auto text-[10px] text-[var(--cf-accent)]" title={t("design.hasOverrides")}>◐</span>}
        </div>
        {open && kids.map((c) => row(c, depth + 1))}
      </div>
    );
  };

  const targetFrame = (): string | null => {
    const sel = selection[0];
    const found = sel ? findInDoc(doc, sel) : null;
    if (found?.node.type === "frame") return found.node.id;
    if (found?.screen) return parentOf(found.screen.root, found.node.id)?.id ?? found.screen.root.id;
    return screen?.root.id ?? null;
  };

  return (
    <div className="flex min-h-0 w-[240px] shrink-0 flex-col border-r border-[var(--cf-border)] bg-[var(--cf-surface)]">
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {doc.pages.map((page) => (
          <div key={page.id} className="mb-2">
            <div className="flex items-center justify-between px-1 pb-1 text-[11px] font-medium uppercase tracking-wide text-[var(--cf-text-muted)]">
              <span className="truncate">{page.name}</span>
              <span className="flex gap-0.5">
                {([
                  [390, Smartphone, "design.addPhone"],
                  [768, Tablet, "design.addTablet"],
                  [1440, Monitor, "design.addDesktop"],
                ] as const).map(([w, Icon, key]) => (
                  <Tooltip key={w} label={t(key)}>
                    <button type="button" className={iconButtonClass({ size: "xs" })} onClick={() => addScreen(page.id, w)} aria-label={t(key)}>
                      <Icon size={12} />
                    </button>
                  </Tooltip>
                ))}
              </span>
            </div>
            {page.screens.map((s) => (
              <div
                key={s.id}
                onClick={() => {
                  setScreen(s.id);
                  select([s.root.id]);
                }}
                onContextMenu={(e) =>
                  openMenu(e, () => {
                    setScreen(s.id);
                    return [s.root.id];
                  })
                }
                className={`group flex h-[26px] items-center gap-1.5 rounded-md px-1.5 text-[12px] ${activeScreen === s.id ? "bg-[var(--cf-hover)] text-[var(--cf-text)]" : "text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)]"}`}
              >
                <Frame size={13} />
                <span className="truncate">{s.name}</span>
                <span className="ml-auto text-[10.5px] opacity-60">{s.width}</span>
                <button
                  type="button"
                  className="hidden text-[var(--cf-text-muted)] hover:text-[var(--cf-danger)] group-hover:block"
                  aria-label={t("design.deleteScreen")}
                  onClick={(e) => {
                    e.stopPropagation();
                    void apply([{ op: "remove_screen", id: s.id }]);
                  }}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            ))}
          </div>
        ))}
        {screen && (
          <div className="mt-3 border-t border-[var(--cf-border)] pt-2">
            <div className="px-1 pb-1 text-[11px] font-medium uppercase tracking-wide text-[var(--cf-text-muted)]">{t("design.layers")}</div>
            {row(screen.root, 0)}
          </div>
        )}
        <div className="mt-3 border-t border-[var(--cf-border)] pt-2">
          <div className="px-1 pb-1 text-[11px] font-medium uppercase tracking-wide text-[var(--cf-text-muted)]">{t("design.components")}</div>
          {doc.components.length === 0 && <div className="px-1.5 text-[11.5px] text-[var(--cf-text-muted)]">{t("design.noComponents")}</div>}
          {doc.components.map((c) => (
            <div key={c.id} className="group flex h-[26px] items-center gap-1.5 rounded-md px-1.5 text-[12px] text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)]" onClick={() => select([c.root.id])}>
              <ComponentIcon size={13} className="text-[var(--cf-accent)]" />
              <span className="truncate">{c.name}</span>
              <Tooltip label={t("design.insertInstance")}>
                <button
                  type="button"
                  className="ml-auto hidden group-hover:block"
                  aria-label={t("design.insertInstance")}
                  onClick={(e) => {
                    e.stopPropagation();
                    const parent = targetFrame();
                    if (parent) void apply([{ op: "add_node", parent, node: { id: newNodeId(), type: "instance", component: c.id, name: c.name } }]);
                  }}
                >
                  <Plus size={12} />
                </button>
              </Tooltip>
            </div>
          ))}
        </div>
      </div>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
    </div>
  );
}
