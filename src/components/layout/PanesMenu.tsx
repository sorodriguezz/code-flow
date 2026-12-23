import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, LayoutPanelLeft, Plus, Trash2, X } from "lucide-react";
import { buttonClass, iconButtonClass } from "../common/Button";
import { fieldClass, popoverClass, segItemClass, segTrackClass } from "../common/recipes";
import { useDismissOnOutside, type DismissReason } from "../../lib/useDismissOnOutside";
import { fitCount, layoutPanes, MAX_PANES, PANE_MAX_WIDTHS, PANE_MODES, PANE_PRESETS, type PaneMode } from "../../lib/panes";
import { useShortcutHint } from "../../lib/useShortcutHint";
import type { TranslationKey } from "../../lib/i18n/translations";
import { useT } from "../../state/languageStore";
import { usePanesStore } from "../../state/panesStore";
import { paneApp, usePaneMenu } from "./Panes";

const MODE_LABEL: Record<PaneMode, TranslationKey> = {
  single: "layout.panes.single",
  columns: "layout.panes.columns",
  rows: "layout.panes.rows",
  mainSide: "layout.panes.mainSide",
  mainBelow: "layout.panes.mainBelow",
  grid: "layout.panes.grid",
};
const DRAWN: Record<PaneMode, number> = { single: 1, columns: 3, rows: 3, mainSide: 3, mainBelow: 3, grid: 4 };

const names = (keys: readonly string[], t: ReturnType<typeof useT>) =>
  keys.flatMap((key) => {
    const app = paneApp(key);
    return app ? [t(app.labelKey)] : [];
  });

/** An arrangement as a little drawing, from the same function that lays the apps out. */
function ModeDrawing({ mode, count = DRAWN[mode] }: { mode: PaneMode; count?: number }) {
  // Laid out large and scaled down, so the smallest sizes do not bend the drawing.
  const scale = 100;
  const { rects } = layoutPanes(mode, count, 44 * scale, 26 * scale, {});
  return (
    <svg aria-hidden viewBox="0 0 44 26" width={44} height={26}>
      {rects.map((r, i) => (
        <rect
          key={i}
          x={r.x / scale + 0.75}
          y={r.y / scale + 0.75}
          width={Math.max(0, r.w / scale - 1.5)}
          height={Math.max(0, r.h / scale - 1.5)}
          rx={2}
          fill="currentColor"
          fillOpacity={i === 0 ? 0.35 : 0.14}
          stroke="currentColor"
          strokeOpacity={0.6}
          strokeWidth={0.8}
        />
      ))}
    </svg>
  );
}

/** «Disposición»: which apps this window shows at once, and how. In the bar beside the clipboard and
 *  the sticky notes, since it belongs to no app. */
export function PanesButton() {
  const t = useT();
  const hint = useShortcutHint();
  const open = usePanesStore((s) => s.menuOpen);
  const several = usePanesStore((s) => s.mode !== "single");
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        data-tour="panes-button"
        aria-label={t("layout.panes.title")}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={hint("panes.menu", t("layout.panes.title"))}
        onClick={() => usePanesStore.getState().setMenuOpen(!open)}
        className={iconButtonClass({
          size: "md",
          active: open,
          className: several && !open ? "!text-[var(--cf-accent)]" : "",
        })}
      >
        <LayoutPanelLeft size={15} />
      </button>
      {open && <PanesPanel trigger={trigger} />}
    </>
  );
}

function PanesPanel({ trigger }: { trigger: React.RefObject<HTMLButtonElement | null> }) {
  const t = useT();
  const panel = useRef<HTMLDivElement>(null);
  const [right, setRight] = useState(8);
  const [top, setTop] = useState(44);
  const { mode, keys, saved, maxWidth, terminalSide, area, waiting } = usePanesStore();
  const { setMode, removePane, changePane, addPane, apply, save, forget, setMaxWidth, setTerminalSide, setMenuOpen, focusPane } = usePanesStore.getState();
  const [name, setName] = useState("");

  const dismiss = useCallback(
    (reason: DismissReason) => {
      setMenuOpen(false);
      if (reason === "escape") trigger.current?.focus({ preventScroll: true });
    },
    [setMenuOpen, trigger],
  );
  // The app picker is a menu of its own, drawn on the page.
  const ownsMenu = useCallback((target: Element) => target.closest('[role="menu"]') !== null, []);
  useDismissOnOutside(true, dismiss, [panel, trigger], ownsMenu);

  useLayoutEffect(() => {
    const place = () => {
      const box = trigger.current?.getBoundingClientRect();
      if (!box) return;
      setTop(box.bottom + 6);
      setRight(Math.max(8, Math.min(window.innerWidth - box.right, window.innerWidth - 388)));
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [trigger]);
  useEffect(() => panel.current?.focus({ preventScroll: true }), []);

  const several = mode !== "single";
  const roomForOne = area.width > 0 && !PANE_MODES.some((m) => m !== "single" && fitCount(m, 2, area.width, area.height) > 1);
  const add = usePaneMenu(addPane, keys);
  const [changing, setChanging] = useState<string | null>(null);
  const change = usePaneMenu((next) => changing && changePane(changing, next), changing ? [changing] : []);

  const label = (text: string) => <p className="mb-1.5 mt-3 text-[11.5px] font-medium text-[var(--cf-text-muted)]">{text}</p>;
  const chip = (id: string, title: string, entry: { mode: PaneMode; keys: string[]; shares?: Record<string, number[]> }, remove?: () => void) => (
    <span key={id} className="group inline-flex max-w-full items-center rounded-md border border-[var(--cf-border)] text-[12px] hover:bg-[var(--cf-hover)]">
      <button type="button" title={names(entry.keys, t).join(" · ")} onClick={() => apply(entry)} className="flex h-7 min-w-0 items-center gap-1.5 px-2 text-[var(--cf-text)]">
        <span className="truncate">{title}</span>
      </button>
      {remove && (
        <button
          type="button"
          onClick={remove}
          title={t("layout.panes.delete", { name: title })}
          aria-label={t("layout.panes.delete", { name: title })}
          className="mr-1 flex h-5 w-5 items-center justify-center rounded text-[var(--cf-text-muted)] hover:text-[var(--cf-danger)]"
        >
          <Trash2 size={11} />
        </button>
      )}
    </span>
  );

  const onModes = (event: KeyboardEvent<HTMLDivElement>) => {
    const by = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : event.key === "ArrowDown" ? 3 : event.key === "ArrowUp" ? -3 : 0;
    if (!by) return;
    event.preventDefault();
    const next = PANE_MODES[(PANE_MODES.indexOf(mode) + by + PANE_MODES.length) % PANE_MODES.length];
    setMode(next);
    event.currentTarget.querySelector<HTMLElement>(`[data-mode="${next}"]`)?.focus();
  };

  return createPortal(
    <div
      ref={panel}
      role="dialog"
      aria-label={t("layout.panes.title")}
      tabIndex={-1}
      style={{ top, right, maxHeight: `calc(100vh - ${top + 12}px)` }}
      className={`cf-fade-in fixed z-[60] w-[380px] max-w-[calc(100vw-16px)] overflow-y-auto outline-none ${popoverClass} !p-3`}
    >
      <div role="radiogroup" aria-label={t("layout.panes.title")} onKeyDown={onModes} className="grid grid-cols-3 gap-1.5">
        {PANE_MODES.map((m) => (
          <button
            key={m}
            type="button"
            role="radio"
            data-mode={m}
            aria-checked={m === mode}
            tabIndex={m === mode ? 0 : -1}
            onClick={() => setMode(m)}
            className={`flex flex-col items-center gap-1.5 rounded-lg border px-1.5 py-2 text-center text-[11.5px] leading-tight ${
              m === mode
                ? "border-[var(--cf-accent)] bg-[var(--cf-accent-soft)] text-[var(--cf-text)]"
                : "border-[var(--cf-border)] text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
            }`}
          >
            <ModeDrawing mode={m} />
            {t(MODE_LABEL[m])}
          </button>
        ))}
      </div>
      {roomForOne && <p className="mt-2 text-[12px] text-[var(--cf-text-muted)]">{t("layout.panes.noRoom")}</p>}

      {several && (
        <>
          {label(t("layout.panes.apps"))}
          <div className="flex flex-col gap-0.5">
            {keys.map((key, index) => {
              const app = paneApp(key);
              if (!app) return null;
              const Icon = app.icon;
              const appName = t(app.labelKey);
              return (
                <div key={key} className="flex h-7 items-center gap-1 rounded-md pl-1.5 pr-0.5 text-[12.5px] hover:bg-[var(--cf-hover)]">
                  <span className="w-4 shrink-0 text-center text-[11px] tabular-nums text-[var(--cf-text-muted)]">{index + 1}</span>
                  <button
                    type="button"
                    aria-haspopup="menu"
                    title={t("layout.panes.change")}
                    onClick={(event) => {
                      setChanging(key);
                      change.open(event.currentTarget);
                    }}
                    className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left text-[var(--cf-text)]"
                  >
                    <Icon size={13} className="shrink-0 text-[var(--cf-text-muted)]" />
                    <span className="truncate">{appName}</span>
                    <ChevronDown size={11} className="shrink-0 text-[var(--cf-text-muted)]" />
                  </button>
                  <button
                    type="button"
                    onClick={() => removePane(key)}
                    title={t("layout.panes.remove", { name: appName })}
                    aria-label={t("layout.panes.remove", { name: appName })}
                    className={iconButtonClass({ size: "xs" })}
                  >
                    <X size={12} />
                  </button>
                </div>
              );
            })}
            {keys.length < MAX_PANES && (
              <button
                type="button"
                aria-haspopup="menu"
                onClick={(event) => add.open(event.currentTarget)}
                className="flex h-7 items-center gap-1.5 rounded-md px-2 text-[12.5px] text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
              >
                <Plus size={13} />
                {t("layout.panes.add")}
              </button>
            )}
          </div>
          {waiting.length > 0 && !roomForOne && (
            <p className="mt-1.5 text-[12px] text-[var(--cf-text-muted)]">{t("layout.panes.waiting", { names: names(waiting, t).join(", ") })}</p>
          )}
        </>
      )}

      {label(t("layout.panes.presets"))}
      <div className="flex flex-wrap gap-1.5">{PANE_PRESETS.map((p) => chip(p.id, t(`layout.panes.p.${p.id}`), p))}</div>

      {(saved.length > 0 || several) && label(t("layout.panes.saved"))}
      {saved.length > 0 && <div className="flex flex-wrap gap-1.5">{saved.map((s) => chip(s.id, s.name, s, () => forget(s.id)))}</div>}
      {several && (
        <form
          className="mt-1.5 flex gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            save(name);
            setName("");
          }}
        >
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t("layout.panes.name")} aria-label={t("layout.panes.name")} className={fieldClass({ size: "sm", className: "min-w-0 flex-1" })} />
          <button type="submit" disabled={!name.trim()} className={buttonClass({ size: "sm" })}>
            {t("layout.panes.save")}
          </button>
        </form>
      )}

      {label(t("layout.panes.terminal"))}
      <div role="radiogroup" aria-label={t("layout.panes.terminal")} className={segTrackClass()}>
        {[false, true].map((side) => (
          <button key={String(side)} type="button" role="radio" aria-checked={terminalSide === side} onClick={() => setTerminalSide(side)} className={`${segItemClass(terminalSide === side)} ${terminalSide === side ? "bg-[var(--cf-control)] shadow-sm" : ""}`}>
            {t(side ? "layout.panes.terminalSide" : "layout.panes.terminalBelow")}
          </button>
        ))}
      </div>

      {/* Only where it would change anything: a window wider than the narrowest of the limits. */}
      {(maxWidth > 0 || window.innerWidth > 2560) && (
        <>
          {label(t("layout.panes.width"))}
          <div role="radiogroup" aria-label={t("layout.panes.width")} className={segTrackClass()}>
            {PANE_MAX_WIDTHS.map((w) => (
              <button key={w} type="button" role="radio" aria-checked={maxWidth === w} onClick={() => setMaxWidth(w)} className={`${segItemClass(maxWidth === w)} ${maxWidth === w ? "bg-[var(--cf-control)] shadow-sm" : ""}`}>
                {w === 0 ? t("layout.panes.widthAll") : t("layout.panes.widthMid", { n: w })}
              </button>
            ))}
          </div>
        </>
      )}
      {/* Keeps the keyboard's way to an app that is waiting, whatever the bar has room for. */}
      {waiting.length > 0 && roomForOne && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {waiting.map((key) => {
            const app = paneApp(key);
            return app ? (
              <button key={key} type="button" onClick={() => focusPane(key)} className={buttonClass({ size: "sm" })}>
                {t(app.labelKey)}
              </button>
            ) : null;
          })}
        </div>
      )}
      {add.menu}
      {change.menu}
    </div>,
    document.body,
  );
}

/** The apps of the arrangement with no room now, by name: one press and they take the place of the
 *  app being worked in. */
export function WaitingPanes() {
  const t = useT();
  const waiting = usePanesStore((s) => s.waiting);
  if (waiting.length === 0) return null;
  return (
    <div className="flex min-w-0 items-center gap-1 overflow-hidden" title={t("layout.panes.waiting", { names: names(waiting, t).join(", ") })}>
      {waiting.map((key) => {
        const app = paneApp(key);
        if (!app) return null;
        const Icon = app.icon;
        return (
          <button
            key={key}
            type="button"
            onClick={() => usePanesStore.getState().focusPane(key)}
            className="flex h-6 min-w-0 items-center gap-1 rounded-md border border-dashed border-[var(--cf-border)] px-1.5 text-[11.5px] text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
          >
            <Icon size={12} className="shrink-0" />
            <span className="truncate">{t(app.labelKey)}</span>
          </button>
        );
      })}
    </div>
  );
}
