/**
 * The Componentes tab of the left side (user, 2026-12-04: the list sat under the whole layer tree
 * and the gallery under the screens was too small to use). Each component is a card with its
 * preview, how often and where it is used, and what can be done with it: show its uses, open it on
 * its own artboard to edit it, put one in the selected frame, rename it, or delete it — its uses
 * then stay as plain nodes that look the same.
 */
import { useMemo, useState } from "react";
import { Crosshair, Pencil, Plus, Trash2 } from "lucide-react";
import type { DesignComponent } from "../../types/design";
import { useDesignStore, useShownDoc } from "../../state/designStore";
import { useT } from "../../state/languageStore";
import { asInstanceRoot, findInDoc, newNodeId, parentOf, screenOf, tokenVars } from "../../lib/design/tree";
import { usesOf } from "../../lib/design/components";
import { DesignNodeView } from "./DesignRenderer";
import { Tooltip } from "../common/Tooltip";
import { iconButtonClass } from "../common/Button";
import { designActions } from "./designActions";

/** The preview box, in panel pixels: the component is scaled down to fit, never up. */
const THUMB = { w: 196, h: 84 };

function Thumb({ component }: { component: DesignComponent }) {
  const doc = useShownDoc();
  const dark = useDesignStore((s) => s.dark);
  const vars = useMemo(() => (doc ? tokenVars(doc, dark) : {}), [doc, dark]);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  if (!doc) return null;
  const scale = size ? Math.min(1, (THUMB.w - 16) / Math.max(1, size.w), (THUMB.h - 16) / Math.max(1, size.h)) : 1;
  return (
    <div
      className="relative grid place-items-center overflow-hidden rounded-t-[9px]"
      style={{ ...vars, height: THUMB.h, background: "var(--color-background, #fff)", color: "var(--color-text, #111)", fontFamily: "var(--font-body, system-ui, sans-serif)", colorScheme: dark ? "dark" : "light" }}
      aria-hidden
    >
      <div
        className="pointer-events-none"
        style={{ transform: `scale(${scale})`, transformOrigin: "center", visibility: size ? "visible" : "hidden" }}
        ref={(el) => {
          if (!el || size) return;
          const r = el.firstElementChild?.getBoundingClientRect();
          if (r) setSize({ w: r.width, h: r.height });
        }}
      >
        <div style={{ width: "max-content", maxWidth: 1200 }}>
          <DesignNodeView node={asInstanceRoot(component.root)} ctx={{ doc, width: 1440, base: 0 }} parentFlex={false} />
        </div>
      </div>
    </div>
  );
}

export function ComponentsTab() {
  const t = useT();
  const doc = useShownDoc();
  const editing = useDesignStore((s) => s.editingComponent);
  const editComponent = useDesignStore((s) => s.editComponent);
  const selection = useDesignStore((s) => s.selection);
  const activeScreen = useDesignStore((s) => s.activeScreen);
  const apply = useDesignStore((s) => s.apply);
  const [query, setQuery] = useState("");
  if (!doc) return null;
  const q = query.trim().toLowerCase();
  const list = doc.components.filter((c) => !q || c.name.toLowerCase().includes(q) || c.description?.toLowerCase().includes(q));

  /** The frame an instance goes into: the selected frame, the parent of what is selected, or the screen. */
  const targetFrame = (): string | null => {
    const found = selection[0] ? findInDoc(doc, selection[0]) : null;
    if (found?.screen) return found.node.type === "frame" ? found.node.id : (parentOf(found.screen.root, found.node.id)?.id ?? found.screen.root.id);
    return (activeScreen ? screenOf(doc, activeScreen)?.root.id : null) ?? null;
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {doc.components.length > 3 && (
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("design.searchComponents")}
          aria-label={t("design.searchComponents")}
          className="mx-2 mb-2 h-[28px] rounded-md border border-[var(--cf-border)] bg-[var(--cf-bg)] px-2 text-[12px] text-[var(--cf-text)] outline-none placeholder:text-[var(--cf-text-faint)] focus:border-[var(--cf-accent)]"
        />
      )}
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-2 pb-2">
        {doc.components.length === 0 && <div className="px-1 py-2 text-[11.5px] leading-relaxed text-[var(--cf-text-muted)]">{t("design.noComponents")}</div>}
        {doc.components.length > 0 && list.length === 0 && <div className="px-1 py-2 text-[11.5px] text-[var(--cf-text-muted)]">{t("design.noComponentMatch")}</div>}
        {list.map((c) => {
          const uses = usesOf(doc, c.id);
          const count = uses.ids.length + uses.inComponents;
          const where = uses.screens.length ? uses.screens.join(" · ") : uses.inComponents ? t("design.componentInComponents") : t("design.componentUnused");
          const on = editing === c.id;
          return (
            <div key={c.id} className={`overflow-hidden rounded-[10px] border bg-[var(--cf-surface-raised)] ${on ? "border-[var(--cf-accent)]" : "border-[var(--cf-border)]"}`}>
              <button type="button" className="block w-full text-left" onClick={() => editComponent(on ? null : c.id)} title={t("design.editComponent")}>
                <Thumb key={JSON.stringify(c.root).length} component={c} />
              </button>
              <div className="px-2.5 pt-2">
                <div className="truncate text-[12.5px] font-medium text-[var(--cf-text)]" onDoubleClick={() => void designActions.renameComponent(t, c.id)} title={c.description || c.name}>
                  {c.name}
                </div>
                <div className="truncate text-[11px] text-[var(--cf-text-muted)]" title={where}>
                  {t("design.componentUses", { count })} · {where}
                </div>
              </div>
              <div className="flex items-center gap-0.5 px-1.5 pb-1.5 pt-1">
                <Tooltip label={t("design.showUses")}>
                  <button type="button" disabled={!uses.ids.length} className={iconButtonClass({ size: "xs" })} aria-label={t("design.showUses")} onClick={() => designActions.showUses(c.id)}>
                    <Crosshair size={13} />
                  </button>
                </Tooltip>
                <Tooltip label={t("design.editComponent")}>
                  <button type="button" className={iconButtonClass({ size: "xs" })} aria-label={t("design.editComponent")} aria-pressed={on} onClick={() => editComponent(on ? null : c.id)}>
                    <Pencil size={13} />
                  </button>
                </Tooltip>
                <Tooltip label={t("design.insertInstance")}>
                  <button
                    type="button"
                    className={iconButtonClass({ size: "xs" })}
                    aria-label={t("design.insertInstance")}
                    onClick={() => {
                      const parent = targetFrame();
                      if (parent) void apply([{ op: "add_node", parent, node: { id: newNodeId(), type: "instance", component: c.id, name: c.name } }]);
                    }}
                  >
                    <Plus size={13} />
                  </button>
                </Tooltip>
                <Tooltip label={t("design.rename")}>
                  <button type="button" className={`${iconButtonClass({ size: "xs" })} text-[11px]`} aria-label={t("design.rename")} onClick={() => void designActions.renameComponent(t, c.id)}>
                    Aa
                  </button>
                </Tooltip>
                <Tooltip label={t("design.deleteComponent")}>
                  <button type="button" className={`${iconButtonClass({ size: "xs" })} ml-auto hover:text-[var(--cf-danger)]`} aria-label={t("design.deleteComponent")} onClick={() => void designActions.removeComponent(c.id)}>
                    <Trash2 size={13} />
                  </button>
                </Tooltip>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
