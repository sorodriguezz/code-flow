import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Cpu, HardDrive, MemoryStick, Monitor } from "lucide-react";
import { useT } from "../../state/languageStore";
import { formatBytes, loadSeverity, useSystemLoadStore } from "../../state/systemLoadStore";
import type { WindowMemory } from "../../types/domain";

const PANEL_WIDTH = 300;

/** How many windows the panel names before it folds the rest into one line. The panel is a glance,
 *  not a task manager: past this the answer to "which one is heavy" is already on screen. */
const WINDOW_ROWS = 6;

type MeterKey = "cpu" | "memory" | "disk";

/** The colour at each level. The battery's three, deliberately — one glance across the bar should
 *  read by colour without having to know which widget it came from. */
const TINT: Record<ReturnType<typeof loadSeverity>, string | undefined> = {
  normal: undefined,
  high: "text-[var(--cf-warning)]",
  critical: "text-[var(--cf-danger)]",
};

/** The same three levels as a colour value, for the bubble's dot and the panel's bars. */
const LEVEL_COLOR: Record<ReturnType<typeof loadSeverity>, string> = {
  normal: "var(--cf-accent)",
  high: "var(--cf-warning)",
  critical: "var(--cf-danger)",
};

/** One decimal under 10, none above: a figure that is 0.3 today and 41 tomorrow needs the precision
 *  only at the bottom of the range, and "41.0%" is two characters of noise. */
function pct(percent: number): string {
  return `${percent.toFixed(percent < 10 ? 1 : 0)}%`;
}

/**
 * CPU, memory and disk — the machine's, in the bar; one of them, beside the pointer; all of them and
 * this app's share, in the panel a click opens.
 *
 * The rail's limit rings set the pattern (user, 2026-12-11: «muy parecido a como se hace en los
 * límites»): resting on a reading shows that reading alone in a bubble, at once; pressing one opens
 * the whole card, which stays until a press outside or Esc. It used to open on hover with every
 * figure at once, and the card could not be entered — it was a tooltip the size of a panel.
 *
 * **The bar answers "is this machine busy", the panel answers "is it us".** The app's share is drawn
 * inside each machine bar, in full colour over the machine's paler fill, so "the box is at 75% and
 * this much of it is us" is read off one ruler. Both come from a single backend refresh (see
 * `sysload.rs`), so the app can never draw past the machine.
 */
export function SystemMeter() {
  const t = useT();
  const load = useSystemLoadStore((s) => s.load);
  const watch = useSystemLoadStore((s) => s.watch);
  const watchDetail = useSystemLoadStore((s) => s.watchDetail);

  const groupRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  /** The reading the panel was opened from; `null` while it is closed. */
  const [open, setOpen] = useState<MeterKey | null>(null);
  const [hovered, setHovered] = useState<{ key: MeterKey; rect: DOMRect } | null>(null);
  const [pos, setPos] = useState<{ bottom: number; right: number } | null>(null);

  useEffect(() => watch(), [watch]);

  // The app's share (`app_cpu_percent`, `app_mem`, `app_processes`) means walking every process on
  // the machine, so it is asked for only while someone is reading it: the panel open, or a bubble
  // up. The refresh this triggers makes the figures current rather than one poll old.
  const reading = open !== null || hovered !== null;
  useEffect(() => (reading ? watchDetail() : undefined), [reading, watchDetail]);

  const reposition = useCallback(() => {
    const rect = groupRef.current?.getBoundingClientRect();
    if (!rect) return;
    // Upward: this lives in a footer pinned to the bottom of the window, so there is never room
    // below it. Same geometry as the battery and the limits panel beside it.
    setPos({ bottom: window.innerHeight - rect.top + 6, right: Math.max(8, window.innerWidth - rect.right) });
  }, []);

  useLayoutEffect(() => {
    if (open === null) return;
    reposition();
    const onMove = () => reposition();
    // A press anywhere but the panel or the pills closes it; a press on a pill is the pill's own
    // click (toggle or switch), so it is left to that.
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (panelRef.current?.contains(target) || groupRef.current?.contains(target)) return;
      setOpen(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(null);
    };
    window.addEventListener("resize", onMove);
    window.addEventListener("scroll", onMove, true);
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("resize", onMove);
      window.removeEventListener("scroll", onMove, true);
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, reposition]);

  if (!load) return null;
  const appOwnMem = Math.max(0, load.app_mem - (load.app_launched_mem ?? 0));
  const appMem = load.app_mem_capped ? `≤ ${formatBytes(load.app_mem)}` : formatBytes(load.app_mem);
  const diskFree = Math.max(0, load.disk_total - load.disk_used);
  const memFree = Math.max(0, load.mem_total - load.mem_used);

  const meters: { key: MeterKey; icon: typeof Cpu; label: string; percent: number }[] = [
    { key: "cpu", icon: Cpu, label: t("sysload.cpu"), percent: load.cpu_percent },
    { key: "memory", icon: MemoryStick, label: t("sysload.memory"), percent: load.mem_percent },
    { key: "disk", icon: HardDrive, label: t("sysload.disk"), percent: load.disk_percent },
  ];

  /** What a bubble says: the reading, what explains it, and the app's share where it has one. */
  const bubbleFor = (key: MeterKey) => {
    if (key === "cpu") {
      return { label: t("sysload.cpu"), percent: load.cpu_percent, detail: t("sysload.cores", { n: load.cpu_cores }), app: pct(load.app_cpu_percent) };
    }
    if (key === "memory") {
      return {
        label: t("sysload.memory"),
        percent: load.mem_percent,
        detail: t("sysload.memOf", { used: formatBytes(load.mem_used), total: formatBytes(load.mem_total) }),
        app: appMem,
      };
    }
    return { label: t("sysload.disk"), percent: load.disk_percent, detail: t("sysload.free", { size: formatBytes(diskFree) }), app: null };
  };

  return (
    <>
      {/* Tighter than the bar's own spacing, and deliberately without the hairline that separates
          everything else in that row: these three are one reading of one machine, so the rule
          belongs around the group rather than inside it. */}
      <div ref={groupRef} data-tour="system-meter" className="flex shrink-0 items-center gap-0.5">
        {meters.map((m) => (
          <Pill
            key={m.key}
            icon={m.icon}
            percent={m.percent}
            label={m.label}
            active={open !== null}
            expanded={open === m.key}
            onEnter={(rect) => setHovered({ key: m.key, rect })}
            onLeave={() => setHovered((h) => (h?.key === m.key ? null : h))}
            onPress={() => {
              setHovered(null);
              setOpen((current) => (current === m.key ? null : m.key));
            }}
          />
        ))}
      </div>

      {/* No bubble over an open panel: the panel already says it, larger. */}
      {hovered && open === null && <MeterBubble rect={hovered.rect} {...bubbleFor(hovered.key)} />}

      {open !== null &&
        pos &&
        createPortal(
          <div
            ref={panelRef}
            role="dialog"
            aria-label={t("sysload.machine")}
            style={{ bottom: pos.bottom, right: pos.right, width: PANEL_WIDTH }}
            className="cf-fade-in fixed z-[60] overflow-hidden rounded-lg border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] px-3.5 pb-2.5 pt-3 shadow-[var(--cf-shadow)]"
          >
            <div className="flex items-center gap-2">
              <Monitor size={15} className="shrink-0 text-[var(--cf-accent)]" />
              <p className="min-w-0 flex-1 truncate text-[13px] font-semibold text-[var(--cf-text)]">{t("sysload.machine")}</p>
              <span className="shrink-0 rounded border border-[var(--cf-border)] px-[5px] py-0.5 text-[9px] font-semibold uppercase text-[var(--cf-text-muted)]">
                {t("sysload.specs", { cores: load.cpu_cores, memory: formatBytes(load.mem_total) })}
              </span>
            </div>

            <MeterBlock
              label={t("sysload.cpu")}
              percent={load.cpu_percent}
              figure={pct(load.cpu_percent)}
              suffix={t("sysload.inUse")}
              own={load.app_cpu_percent}
              left={t("sysload.appShare", { value: pct(load.app_cpu_percent) })}
              right={t("sysload.restShare", { value: pct(Math.max(0, load.cpu_percent - load.app_cpu_percent)) })}
            />
            <MeterBlock
              label={t("sysload.memory")}
              percent={load.mem_percent}
              figure={pct(load.mem_percent)}
              suffix={`· ${t("sysload.memOf", { used: formatBytes(load.mem_used), total: formatBytes(load.mem_total) })}`}
              own={load.app_mem_percent}
              left={t("sysload.appShare", { value: appMem })}
              right={t("sysload.free", { size: formatBytes(memFree) })}
            />
            <MeterBlock
              label={t("sysload.disk")}
              percent={load.disk_percent}
              figure={pct(load.disk_percent)}
              suffix={t("sysload.diskUsed")}
              // The free figure first, because the percentage already said used and the question
              // behind looking is whether there is room left.
              left={t("sysload.free", { size: formatBytes(diskFree) })}
              right={t("sysload.diskOf", { size: formatBytes(load.disk_total) })}
            />

            {/* Split, because a build an agent started can be most of the figure, and «CodeFlow»
                beside the machine's own number read as the app taking all of it. */}
            <section className="mt-3.5 border-t border-[var(--cf-border)] pt-2.5">
              <p className="flex items-baseline justify-between gap-2 text-[12px] font-semibold text-[var(--cf-text)]">
                {t("sysload.appMemory")}
                <span className="shrink-0 text-[11px] font-normal tabular-nums text-[var(--cf-text-muted)]">
                  {t("sysload.processes", { size: appMem, n: load.app_processes })}
                </span>
              </p>
              <MemorySplit own={appOwnMem} launched={load.app_launched_mem ?? 0} />
              {load.app_mem_capped && (
                <p className="mt-1.5 text-[10.5px] leading-snug text-[var(--cf-warning)]">{t("sysload.appCapped")}</p>
              )}
            </section>

            <WindowRows windows={load.windows ?? []} />

            <p className="mt-3 flex items-center justify-between gap-2.5 border-t border-[var(--cf-border)] pt-2 text-[10px] text-[var(--cf-text-muted)]">
              <span className="min-w-0 truncate">{t("sysload.closeHint")}</span>
              <span className="shrink-0">{t("sysload.escCloses")}</span>
            </p>
          </div>,
          document.body,
        )}
    </>
  );
}

/**
 * The bubble over a reading under the pointer: a pill with a dot of the reading's level, its figure,
 * what explains it and the app's share — the rings' `ArcBubble`, turned to sit above a footer. At
 * once, with no delay: it reads as part of the pill, not as a label.
 */
function MeterBubble({
  rect,
  label,
  percent,
  detail,
  app,
}: {
  rect: DOMRect;
  label: string;
  percent: number;
  detail: string;
  app: string | null;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [left, setLeft] = useState<number | null>(null);
  // Centred on the pill, then held inside the window: the meters sit near its right edge.
  useLayoutEffect(() => {
    const width = ref.current?.offsetWidth ?? 0;
    const centre = rect.left + rect.width / 2;
    setLeft(Math.max(8, Math.min(centre - width / 2, window.innerWidth - width - 8)));
  }, [rect, label, detail, app]);
  return createPortal(
    <div
      ref={ref}
      role="tooltip"
      className="cf-tip pointer-events-none fixed z-[100020] flex items-center gap-2 whitespace-nowrap rounded-full border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] px-3.5 py-2 text-[13px] font-medium text-[var(--cf-text)]"
      style={{ left: left ?? 0, bottom: window.innerHeight - rect.top + 8, visibility: left === null ? "hidden" : "visible" }}
    >
      <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ background: LEVEL_COLOR[loadSeverity(percent)] }} />
      <span className="tabular-nums">{label} · {pct(percent)}</span>
      <span className="font-normal text-[var(--cf-text-muted)]">{detail}</span>
      {app && (
        <span className="border-l border-[var(--cf-border)] pl-2 font-normal text-[var(--cf-text-muted)]">
          CodeFlow <b className="font-semibold tabular-nums text-[var(--cf-text)]">{app}</b>
        </span>
      )}
    </div>,
    document.body,
  );
}

/**
 * One reading in the panel: its name and figure, a full-width bar, and a line under it.
 *
 * The bar is the machine's, in a pale wash of the level's colour; `own`, when given, is the app's
 * share of the same machine drawn over it in full colour from the left — so the two are read on one
 * ruler. Both scaled rather than sized: a transform moves on the compositor, a width re-lays the
 * panel out on every frame, and these move each time the machine is sampled.
 */
function MeterBlock({
  label,
  percent,
  figure,
  suffix,
  own,
  left,
  right,
}: {
  label: string;
  percent: number;
  /** The figure, in bold, and what follows it plain: "75%" and "· 12.0 GB of 16.0 GB". */
  figure: string;
  suffix: string;
  own?: number;
  left: string;
  right: string;
}) {
  const color = LEVEL_COLOR[loadSeverity(percent)];
  const scale = (p: number) => `scaleX(${Math.max(2, Math.min(100, p)) / 100})`;
  return (
    <div className="mt-3.5">
      <div className="flex items-baseline justify-between gap-3 text-[12px]">
        <span className="text-[var(--cf-text)]">{label}</span>
        <span className="min-w-0 truncate tabular-nums text-[var(--cf-text-muted)]">
          <b className="text-[13px] font-semibold text-[var(--cf-text)]">{figure}</b> {suffix}
        </span>
      </div>
      <span aria-hidden className="relative mt-1.5 block h-1.5 overflow-hidden rounded-full bg-[var(--cf-press)]">
        <span
          className="absolute inset-0 origin-left rounded-full transition-transform duration-300"
          style={{ transform: scale(percent), background: own === undefined ? `color-mix(in oklab, ${color} 70%, var(--cf-press))` : `color-mix(in oklab, ${color} 45%, var(--cf-press))` }}
        />
        {own !== undefined && (
          <span className="absolute inset-0 origin-left rounded-full transition-transform duration-300" style={{ transform: scale(Math.min(own, percent)), background: color }} />
        )}
      </span>
      <div className="mt-[5px] flex justify-between gap-2 whitespace-nowrap text-[10.5px] tabular-nums text-[var(--cf-text-muted)]">
        <span className="flex min-w-0 items-center gap-[5px] truncate">
          {own !== undefined && <span aria-hidden className="h-[7px] w-[7px] shrink-0 rounded-[2px]" style={{ background: color }} />}
          {left}
        </span>
        <span className="shrink-0">{right}</span>
      </div>
    </div>
  );
}

/**
 * What each open window takes, largest first.
 *
 * Here because nothing limits how many windows are open any more: the machine's memory is the
 * limit, so the panel that shows the memory is where the cost of each window is said. A size and a
 * name per row, and no bar — these are parts of the figure above them, not shares of the machine.
 *
 * Absent when the backend sent no rows (a platform that cannot tell one page's process from
 * another), rather than present and empty.
 */
function WindowRows({ windows }: { windows: WindowMemory[] }) {
  const t = useT();
  if (windows.length === 0) return null;
  const shown = windows.slice(0, WINDOW_ROWS);
  const rest = windows.slice(WINDOW_ROWS);
  const restBytes = rest.reduce((sum, w) => sum + w.memory, 0);
  return (
    <section className="mt-3 border-t border-[var(--cf-border)] pt-2.5">
      <p className="flex items-baseline justify-between text-[12px] font-semibold text-[var(--cf-text)]">
        {t("sysload.windows")}
        <span className="text-[11px] font-normal tabular-nums text-[var(--cf-text-muted)]">{windows.length}</span>
      </p>
      <ul className="mt-1.5 space-y-1">
        {shown.map((w) => (
          <li key={w.label} className="flex items-center gap-2 text-[11px]">
            <span className="min-w-0 flex-1 truncate text-[var(--cf-text-muted)]">
              {w.kind === "main" ? t("sysload.mainWindow") : w.title || t("sysload.untitledWindow")}
            </span>
            <span className="shrink-0 font-medium tabular-nums text-[var(--cf-text)]">{formatBytes(w.memory)}</span>
          </li>
        ))}
        {rest.length > 0 && (
          <li className="flex items-center gap-2 text-[11px] text-[var(--cf-text-muted)]">
            <span className="min-w-0 flex-1 truncate">{t("sysload.moreWindows", { n: rest.length })}</span>
            <span className="shrink-0 tabular-nums">{formatBytes(restBytes)}</span>
          </li>
        )}
      </ul>
    </section>
  );
}

/** One reading on the bar. Tinted by its own level, so a machine short of disk says so without the
 *  other two shouting along with it. A button now: resting on it shows its bubble, pressing it opens
 *  the panel at its reading (and pressing it again closes it). */
function Pill({
  icon: Icon,
  percent,
  label,
  active,
  expanded,
  onEnter,
  onLeave,
  onPress,
}: {
  icon: typeof Cpu;
  percent: number;
  label: string;
  /** The panel is open: every pill shows lit, as the group it belongs to. */
  active: boolean;
  expanded: boolean;
  onEnter: (rect: DOMRect) => void;
  onLeave: () => void;
  onPress: () => void;
}) {
  const tint = TINT[loadSeverity(percent)];
  return (
    <button
      type="button"
      aria-label={`${label} ${Math.round(percent)}%`}
      aria-haspopup="dialog"
      aria-expanded={expanded}
      onPointerEnter={(e) => onEnter(e.currentTarget.getBoundingClientRect())}
      onPointerLeave={onLeave}
      onFocus={(e) => onEnter(e.currentTarget.getBoundingClientRect())}
      onBlur={onLeave}
      onClick={onPress}
      className={`flex h-[22px] shrink-0 items-center gap-[5px] rounded-md px-1.5 text-[12px] tabular-nums transition-colors hover:bg-[color-mix(in_oklab,var(--cf-accent)_12%,transparent)] ${
        active ? "bg-[color-mix(in_oklab,var(--cf-accent)_12%,transparent)]" : ""
      } ${tint ?? (active ? "text-[var(--cf-text)]" : "text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]")}`}
    >
      <Icon size={14} className="shrink-0" />
      {/* The load as a length as well as a number: read at a glance, and it keeps its place when the
          digits change. `scaleX`, not `width` — it moves every couple of seconds. */}
      <span aria-hidden className="h-1 w-[18px] shrink-0 overflow-hidden rounded-full bg-[var(--cf-press)]">
        <span
          className="block h-full origin-left rounded-full bg-current opacity-70 transition-transform duration-300"
          style={{ transform: `scaleX(${Math.min(1, Math.max(0, percent / 100))})` }}
        />
      </span>
      {/* Fixed width, right-aligned: these change every couple of seconds, and three digits
          appearing under two would shuffle the three pills and the battery beside them. */}
      <span className="w-[30px] text-right">{Math.round(percent)}%</span>
    </button>
  );
}

/** The app's memory in its two halves — the app and its windows, and what it launched — as one bar
 *  split in two colours with a legend under it. */
function MemorySplit({ own, launched }: { own: number; launched: number }) {
  const t = useT();
  const total = own + launched;
  const rows = [
    { label: t("sysload.appOwn"), bytes: own, color: "var(--cf-accent)" },
    { label: t("sysload.appLaunched"), bytes: launched, color: "var(--cf-accent-pair)" },
  ];
  return (
    <>
      {total > 0 && (
        <span aria-hidden className="mt-2 flex h-1.5 gap-0.5">
          {rows.map(
            (r) =>
              r.bytes > 0 && <span key={r.color} className="rounded-full" style={{ flex: r.bytes, background: r.color }} />,
          )}
        </span>
      )}
      <div className="mt-2 grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-[7px] gap-y-1 text-[11px] text-[var(--cf-text-muted)]">
        {rows.map((r) => (
          <Fragment key={r.color}>
            <span aria-hidden className="h-[7px] w-[7px] rounded-[2px]" style={{ background: r.color }} />
            <span className="truncate">{r.label}</span>
            <span className="text-right font-medium tabular-nums text-[var(--cf-text)]">{formatBytes(r.bytes)}</span>
          </Fragment>
        ))}
      </div>
    </>
  );
}
