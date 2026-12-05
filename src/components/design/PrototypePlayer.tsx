/**
 * The prototype: the active screen at its real size, used rather than edited. A click follows the
 * node's interaction — to another screen (with a short transition), back, an overlay on top, a node
 * shown or hidden, or a link — so a flow can be walked and shown to someone before it is code.
 */
import { useMemo, useState } from "react";
import { ArrowLeft, RotateCcw, X } from "lucide-react";
import type { DesignNode } from "../../types/design";
import { useDesignStore, useShownDoc } from "../../state/designStore";
import { useT } from "../../state/languageStore";
import { allScreens, screenOf, tokenVars } from "../../lib/design/tree";
import { openExternalUrl } from "../../lib/tauri/commands";
import { DesignNodeView } from "./DesignRenderer";
import { useDesignFonts } from "./useDesignFonts";

export function PrototypePlayer() {
  const t = useT();
  const doc = useShownDoc();
  const activeScreen = useDesignStore((s) => s.activeScreen);
  const dark = useDesignStore((s) => s.dark);
  const breakpoint = useDesignStore((s) => s.breakpoint);
  const start = activeScreen ?? (doc ? allScreens(doc)[0]?.id : null) ?? null;
  const [history, setHistory] = useState<string[]>(start ? [start] : []);
  const [overlay, setOverlay] = useState<string | null>(null);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [enter, setEnter] = useState(0);
  const vars = useMemo(() => (doc ? tokenVars(doc, dark) : {}), [doc, dark]);
  useDesignFonts(doc);
  if (!doc) return null;
  const currentId = history[history.length - 1] ?? start;
  const screen = currentId ? screenOf(doc, currentId) : null;
  if (!screen) return <div className="p-6 text-[var(--cf-text-muted)]">{t("design.noScreens")}</div>;
  const width = breakpoint ?? screen.width;

  const interact = (node: DesignNode, on: "click" | "hover" | "submit"): boolean => {
    const i = node.interactions?.find((x) => x.on === on);
    if (!i) return false;
    switch (i.action) {
      case "navigate":
        if (i.target && screenOf(doc, i.target)) {
          setOverlay(null);
          setHistory((h) => [...h, i.target!]);
          setEnter((n) => n + 1);
        }
        return true;
      case "overlay":
        if (i.target) setOverlay(i.target);
        return true;
      case "back":
        if (overlay) setOverlay(null);
        else setHistory((h) => (h.length > 1 ? h.slice(0, -1) : h));
        return true;
      case "toggle":
        if (i.target)
          setHidden((s) => {
            const next = new Set(s);
            if (next.has(i.target!)) next.delete(i.target!);
            else next.add(i.target!);
            return next;
          });
        return true;
      case "url":
        if (i.target) void openExternalUrl(i.target);
        return true;
    }
  };

  const over = overlay ? screenOf(doc, overlay) : null;
  const frame = (s: typeof screen, w: number) => (
    <div
      style={{ ...vars, width: w, minHeight: s.height ?? 600, background: "var(--color-background,#fff)", color: "var(--color-text,#111)", fontFamily: "var(--font-body, system-ui, sans-serif)", colorScheme: dark ? "dark" : "light" }}
      className="overflow-hidden rounded-[18px] shadow-[0_8px_40px_rgba(0,0,0,0.25)] [&>[data-node-id]]:min-h-[inherit]"
    >
      <DesignNodeView node={s.root} ctx={{ doc, width: w, base: s.width, onInteract: interact, hidden }} parentFlex={false} />
    </div>
  );

  return (
    <div className="relative flex min-h-0 flex-1 flex-col items-center overflow-auto bg-[var(--cf-sunken)] p-8">
      <div className="mb-3 flex items-center gap-2 text-[12px] text-[var(--cf-text-muted)]">
        <button type="button" className="flex items-center gap-1 hover:text-[var(--cf-text)] disabled:opacity-40" disabled={history.length < 2} onClick={() => setHistory((h) => h.slice(0, -1))}>
          <ArrowLeft size={13} /> {t("design.back")}
        </button>
        <span>·</span>
        <span className="text-[var(--cf-text)]">{screen.name}</span>
        <span>·</span>
        <button
          type="button"
          className="flex items-center gap-1 hover:text-[var(--cf-text)]"
          onClick={() => {
            setHistory(start ? [start] : []);
            setOverlay(null);
            setHidden(new Set());
          }}
        >
          <RotateCcw size={12} /> {t("design.restart")}
        </button>
      </div>
      <div key={`${currentId}-${enter}`} className="animate-[cf-design-enter_180ms_ease-out]">
        {frame(screen, width)}
      </div>
      {over && (
        <div className="absolute inset-0 grid place-items-center bg-black/40" onClick={() => setOverlay(null)}>
          <div className="relative" onClick={(e) => e.stopPropagation()}>
            <button type="button" className="absolute -right-3 -top-3 z-10 grid h-7 w-7 place-items-center rounded-full bg-white text-black shadow" onClick={() => setOverlay(null)} aria-label={t("design.close")}>
              <X size={14} />
            </button>
            {frame(over, Math.min(over.width, width))}
          </div>
        </div>
      )}
      <style>{`@keyframes cf-design-enter{from{opacity:0;transform:translateX(16px)}to{opacity:1;transform:none}}`}</style>
    </div>
  );
}
