/**
 * The big picture above every notices pane (user, 2026-12-12: «y luego una visualización gigante»):
 * a CodeFlow window drawn to scale, where notices keep arriving on their own with every setting as
 * it stands — style, colours, text size, where they sit and how far from the edge, how they move,
 * how long they stay, how many at once, deck or list, repeats, the timer line, presentation mode.
 *
 * «En vivo» plays a short script on a loop and starts it again the moment a setting changes, so a
 * choice is seen at once. «Todos juntos» lays every kind and level side by side, still, which is the
 * better way to compare looks — and checks that a title in the tone's colour can be read.
 *
 * Everything inside is the real components (`NoticeCard`, `MorphToast`, `NoticeMotionBox`), laid out
 * on a 900 × 470 canvas the way `NoticeDock` lays them on the window, then scaled to fit.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ChevronDown, ChevronUp, Play, RotateCcw } from "lucide-react";
import { MorphToast, MORPH_WIDTH, type ToastTone } from "../../common/MorphToast";
import { NoticeCard, NoticeMotionBox, NoticePeek, noticeWidth, useDeckSelection } from "../../common/NoticeCard";
import { Segmented } from "../../common/Segmented";
import { buttonClass, iconButtonClass } from "../../common/Button";
import {
  noticeDuration,
  piecesFor,
  targetOf,
  useNoticeAppearanceStore,
  type NoticeAppearance,
  type NoticeKindKey,
  type NoticeTarget,
} from "../../../state/noticeAppearanceStore";
import { placementOf, useNoticePositionStore, type NoticeAlign, type NoticeEdge, type NoticeKind } from "../../../state/noticePositionStore";
import { usePresentationActive } from "../../../lib/noticePresentation";
import { useT } from "../../../state/languageStore";
import type { TranslationKey } from "../../../lib/i18n/translations";
import { useToastStore } from "../../../state/toastStore";
import { notify } from "../../../state/notificationStore";
import { useWorkspaceStore } from "../../../state/workspaceStore";
import { contrastOf } from "../NoticeStyleBuilder";

const W = 900;
const H = 470;
/** The tallest the preview is drawn, so the options under it keep most of the pane. */
const MAX_HEIGHT = 340;
/** As `NoticeDock`: above the status bar, below the title bar, 12px in. */
const EDGE_PX: Record<NoticeEdge, number> = { top: 48, bottom: 40 };
const SIDE_PX = 12;
const OFFSET_PX = { near: -6, normal: 0, far: 20 } as const;
const GAP_PX = { tight: 6, normal: 12, loose: 20 } as const;
/** A pinned card's clock in the stage: the loop clears it first. */
const STILL_MS = 2_000_000_000;

export type StageMode = "live" | "gallery";

interface Sample {
  kind: NoticeKindKey;
  tone: ToastTone;
  title: TranslationKey;
  detail?: TranslationKey;
  meta?: TranslationKey;
  link?: TranslationKey;
  actions?: boolean;
}

/** What arrives, in order: both kinds, every tone, one repeat (for «Juntar repetidos»). */
const SCRIPT: Sample[] = [
  { kind: "toasts", tone: "success", title: "notifications.sample.toastSaved" },
  { kind: "cards", tone: "success", title: "notifications.sample.doneTitle", detail: "notifications.sample.doneDetail", meta: "notifications.sample.doneMeta" },
  { kind: "toasts", tone: "error", title: "notifications.sample.toastError" },
  { kind: "cards", tone: "action", title: "notifications.sample.askTitle", detail: "notifications.sample.askDetail", meta: "notifications.sample.askMeta", actions: true },
  { kind: "toasts", tone: "success", title: "notifications.sample.toastSaved" },
  { kind: "toasts", tone: "info", title: "notifications.sample.toastUndo", link: "notifications.sample.undo" },
  { kind: "cards", tone: "error", title: "notifications.sample.failTitle", detail: "notifications.sample.failDetail", meta: "notifications.sample.failMeta" },
  { kind: "toasts", tone: "warning", title: "notifications.sample.warnTitle" },
];
const ARRIVE_EVERY_MS = 1500;
const LEAVE_MS = 600;

interface Entry {
  id: number;
  sample: Sample;
  count: number;
  /** Bumped by a repeat: the clock starts over. */
  raise: number;
  leaving: boolean;
}

const pinned = (entry: Entry) => entry.sample.tone === "action";

/** Plays the script: arrivals, clocks, the limit, repeats; starts over when `version` changes. */
function useStageScript(appearance: NoticeAppearance, version: string, running: boolean) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const settings = useRef(appearance);
  settings.current = appearance;

  useEffect(() => {
    // The list lives here and is copied into state after each change: no side effects in updaters.
    let list: Entry[] = [];
    const commit = (next: Entry[]) => {
      list = next;
      setEntries(next);
    };
    commit([]);
    if (!running) return;
    const timers = new Set<number>();
    const later = (fn: () => void, ms: number) => {
      const id = window.setTimeout(() => {
        timers.delete(id);
        fn();
      }, ms);
      timers.add(id);
    };
    let nextId = 0;
    const leave = (id: number) => {
      if (!list.some((e) => e.id === id && !e.leaving)) return;
      commit(list.map((e) => (e.id === id ? { ...e, leaving: true } : e)));
      later(() => commit(list.filter((e) => e.id !== id)), LEAVE_MS);
    };
    const clock = (id: number, raise: number, tone: ToastTone) => {
      if (tone === "action") return;
      const lasts = noticeDuration(settings.current, tone);
      if (!Number.isFinite(lasts)) return;
      later(() => {
        if (list.find((e) => e.id === id)?.raise === raise) leave(id);
      }, lasts);
    };
    const arrive = (sample: Sample) => {
      const { groupRepeats, maxVisible } = settings.current;
      const twin =
        groupRepeats && sample.kind === "toasts"
          ? list.find((e) => !e.leaving && e.sample.kind === "toasts" && e.sample.title === sample.title && e.sample.tone === sample.tone)
          : undefined;
      if (twin) {
        const raise = twin.raise + 1;
        commit(list.map((e) => (e === twin ? { ...e, count: e.count + 1, raise } : e)));
        clock(twin.id, raise, sample.tone);
        return;
      }
      const id = nextId++;
      commit([...list, { id, sample, count: 1, raise: 0, leaving: false }]);
      clock(id, 0, sample.tone);
      // Over the limit, the oldest of the kind that is not waiting leaves early.
      const live = list.filter((e) => !e.leaving && e.sample.kind === sample.kind);
      if (live.length > maxVisible) leave((live.find((e) => !pinned(e)) ?? live[0]).id);
    };
    const play = () => {
      SCRIPT.forEach((sample, i) => later(() => arrive(sample), 250 + i * ARRIVE_EVERY_MS));
      // Then everything goes, and it starts again.
      later(() => {
        commit(list.map((e) => ({ ...e, leaving: true })));
        later(() => {
          commit([]);
          play();
        }, LEAVE_MS + 300);
      }, 250 + SCRIPT.length * ARRIVE_EVERY_MS + 5200);
    };
    play();
    return () => timers.forEach((id) => clearTimeout(id));
  }, [version, running]);

  return entries;
}

export function NoticeStage({ mode: initialMode, target }: { mode: StageMode; target?: NoticeTarget }) {
  const t = useT();
  const appearance = useNoticeAppearanceStore();
  const spots = useNoticePositionStore((s) => s.spots);
  const [mode, setMode] = useState<StageMode>(initialMode);
  const [open, setOpen] = useState(true);
  const [run, setRun] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.5);
  const [lowContrast, setLowContrast] = useState<number | null>(null);

  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const fit = () => setScale(Math.min(element.clientWidth / W, MAX_HEIGHT / H));
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    return () => observer.disconnect();
  }, [open]);

  // Any setting that changes what the loop shows starts it again, so the change is seen now.
  const version = [
    run,
    appearance.motion,
    appearance.speed,
    appearance.duration,
    appearance.errorsSticky,
    appearance.maxVisible,
    appearance.grouping,
    appearance.groupRepeats,
    appearance.progress,
  ].join("|");
  const entries = useStageScript(appearance, version, open && mode === "live");

  return (
    <div className="sticky top-0 z-10 -mx-1 mb-4 bg-[var(--cf-surface)] px-1 pb-2 pt-0.5">
      <div className="mb-1.5 flex flex-wrap items-center gap-2">
        <span className="text-[12px] font-medium text-[var(--cf-text)]">{t("notifications.stageTitle")}</span>
        {open && (
          <Segmented
            layoutId="cf-notice-stage-mode"
            size="sm"
            ariaLabel={t("notifications.stageTitle")}
            value={mode}
            onChange={setMode}
            options={[
              { value: "live", label: t("notifications.stageLive") },
              { value: "gallery", label: t("notifications.stageGallery") },
            ]}
          />
        )}
        <span className="ml-auto flex items-center gap-1">
          {open && mode === "live" && (
            <button type="button" className={iconButtonClass({ size: "xs" })} title={t("notifications.stageRestart")} aria-label={t("notifications.stageRestart")} onClick={() => setRun((n) => n + 1)}>
              <RotateCcw size={13} />
            </button>
          )}
          <TryInApp />
          <button
            type="button"
            className={iconButtonClass({ size: "xs" })}
            title={open ? t("notifications.stageHide") : t("notifications.stageShow")}
            aria-label={open ? t("notifications.stageHide") : t("notifications.stageShow")}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
        </span>
      </div>
      {open && (
        <div ref={box} aria-hidden inert className="relative w-full overflow-hidden rounded-lg border border-[var(--cf-border)] bg-[var(--cf-sunken)] shadow-[0_10px_30px_-18px_var(--cf-toast-shadow)]" style={{ height: H * scale }}>
          <div className="absolute top-0 origin-top-left" style={{ width: W, height: H, left: `calc(50% - ${(W * scale) / 2}px)`, transform: `scale(${scale})` }}>
            {mode === "live" && <FakeWindow />}
            {mode === "live" ? (
              <LiveDocks entries={entries} appearance={appearance} spots={spots} />
            ) : (
              <Gallery appearance={appearance} target={target} onContrast={setLowContrast} />
            )}
          </div>
        </div>
      )}
      {open && mode === "gallery" && lowContrast !== null && (
        <p className="mt-1.5 text-[11.5px] leading-snug text-[var(--cf-warning)]">{t("notifications.styleContrast", { ratio: lowContrast.toFixed(1) })}</p>
      )}
    </div>
  );
}

/** «Probar en la app»: one of each kind on the real screen. */
function TryInApp() {
  const t = useT();
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  return (
    <button
      type="button"
      className={buttonClass({ variant: "secondary", size: "sm" })}
      title={t("notifications.tryAppearanceHint")}
      onClick={() => {
        useToastStore.getState().pushToast(t("notifications.appearanceSampleToast"), "success");
        notify({ source: "app", workspaceId, titleKey: "notifications.testTitle", detail: t("notifications.appearanceSampleCard"), status: "success", test: true });
      }}
    >
      <Play size={12} />
      {t("notifications.tryButton")}
    </button>
  );
}

/** A CodeFlow window, in outline: title bar, rail, sidebar, an editor, the status bar. */
function FakeWindow() {
  const line = (width: string, tone = 12) => (
    <span className="block h-[9px] rounded" style={{ width, background: `color-mix(in oklab, var(--cf-text) ${tone}%, transparent)` }} />
  );
  return (
    <div className="absolute inset-0 flex flex-col bg-[var(--cf-bg)]">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-[var(--cf-border)] bg-[var(--cf-surface)] px-3">
        <span className="h-3 w-3 rounded-full bg-[#ff5f57]" />
        <span className="h-3 w-3 rounded-full bg-[#febc2e]" />
        <span className="h-3 w-3 rounded-full bg-[#28c840]" />
        <span className="ml-6 h-[18px] w-40 rounded-md bg-[var(--cf-sunken)]" />
        <span className="h-[18px] w-28 rounded-md bg-[color-mix(in_oklab,var(--cf-accent)_14%,transparent)]" />
      </div>
      <div className="flex min-h-0 flex-1">
        <div className="flex w-14 shrink-0 flex-col items-center gap-3 border-r border-[var(--cf-border)] bg-[var(--cf-surface)] pt-3">
          {Array.from({ length: 6 }, (_, i) => (
            <span key={i} className="h-7 w-7 rounded-lg" style={{ background: i === 1 ? "var(--cf-accent)" : "var(--cf-sunken)" }} />
          ))}
        </div>
        <div className="flex w-44 shrink-0 flex-col gap-2.5 border-r border-[var(--cf-border)] bg-[var(--cf-surface)] p-4">
          {["70%", "55%", "80%", "40%", "65%", "50%", "75%"].map((w, i) => (
            <span key={i}>{line(w, i === 2 ? 22 : 10)}</span>
          ))}
        </div>
        <div className="flex flex-1 flex-col gap-3 p-6">
          {["45%", "72%", "60%", "30%", "82%", "54%", "66%", "38%", "70%", "48%"].map((w, i) => (
            <span key={i} style={{ marginLeft: (i % 3) * 22 }}>
              {line(w, i % 4 === 0 ? 20 : 11)}
            </span>
          ))}
        </div>
      </div>
      <div className="h-7 shrink-0 border-t border-[var(--cf-border)] bg-[var(--cf-surface)]" />
    </div>
  );
}

const ITEMS: Record<NoticeAlign, string> = { left: "flex-start", center: "center", right: "flex-end" };

/** The two stacks, docked as the window docks them — one shared column when they share a spot. */
function LiveDocks({ entries, appearance, spots }: { entries: Entry[]; appearance: NoticeAppearance; spots: Record<NoticeKind, string> }) {
  const offset = OFFSET_PX[appearance.offset];
  const gap = GAP_PX[appearance.gap];
  const toasts = placementOf(spots.toasts as never);
  const popups = placementOf(spots.popups as never);
  const shared = spots.toasts === spots.popups;
  const dock = (edge: NoticeEdge, align: NoticeAlign, children: ReactNode, key: string) => {
    const style: CSSProperties = {
      position: "absolute",
      display: "flex",
      flexDirection: "column",
      alignItems: ITEMS[align],
      gap,
      [edge]: Math.max(4, EDGE_PX[edge] + offset),
      ...(align === "center" ? { left: "50%", transform: "translateX(-50%)" } : { [align]: Math.max(4, SIDE_PX + offset) }),
    };
    return (
      <div key={key} style={style}>
        {children}
      </div>
    );
  };
  const stack = (kind: NoticeKindKey, edge: NoticeEdge, align: NoticeAlign, order: number) => (
    <div key={kind} style={{ order, display: "flex", flexDirection: edge === "top" ? "column-reverse" : "column", alignItems: ITEMS[align], gap }}>
      <StageStack kind={kind} entries={entries.filter((e) => e.sample.kind === kind)} appearance={appearance} edge={edge} align={align} />
    </div>
  );
  if (shared) {
    const { edge, align } = popups;
    return dock(edge, align, [stack("toasts", edge, align, edge === "bottom" ? 1 : 2), stack("cards", edge, align, edge === "bottom" ? 2 : 1)], "shared");
  }
  return (
    <>
      {dock(toasts.edge, toasts.align, stack("toasts", toasts.edge, toasts.align, 1), "toasts")}
      {dock(popups.edge, popups.align, stack("cards", popups.edge, popups.align, 1), "cards")}
    </>
  );
}

function StageStack({ kind, entries, appearance, edge, align }: { kind: NoticeKindKey; entries: Entry[]; appearance: NoticeAppearance; edge: NoticeEdge; align: NoticeAlign }) {
  const t = useT();
  const bare = usePresentationActive();
  const deckEntries = useMemo(() => entries.map((entry) => ({ key: String(entry.id), item: entry, leaving: entry.leaving })), [entries]);
  const deck = useDeckSelection(deckEntries, appearance.grouping === "deck", pinned);
  const base = piecesFor(appearance, kind);
  const behind = Math.min(2, deck.behind);
  let newest: string | null = null;
  for (const entry of deck.shown) if (!entry.leaving) newest = entry.key;

  return (
    <>
      {Array.from({ length: behind }, (_, i) => (
        <NoticePeek key={`peek-${i}`} pieces={base} depth={(behind - i) as 1 | 2} edge={edge} width={noticeWidth(base, kind === "cards" ? "card" : "toast", MORPH_WIDTH)} />
      ))}
      {deck.shown.map(({ key, item, leaving }) => {
        const { sample } = item;
        const pieces = piecesFor(appearance, kind, sample.tone);
        const goo = pieces.shape === "goo";
        const title = item.count > 1 ? `${t(sample.title)} ×${item.count}` : t(sample.title);
        const duration = sample.tone === "action" ? STILL_MS : noticeDuration(appearance, sample.tone);
        const body = kind === "cards" && sample.detail && !bare ? t(sample.detail) : undefined;
        const actions = sample.actions ? (
          <>
            <span className="cf-notice-btn inline-flex items-center" data-primary="true">
              {t("notifications.sample.allow")}
            </span>
            <span className="cf-notice-btn inline-flex items-center">{t("notifications.sample.deny")}</span>
          </>
        ) : sample.link ? (
          <span className="cf-notice-link inline-flex items-center">{t(sample.link)}</span>
        ) : undefined;
        const notice = goo ? (
          <MorphToast
            tone={sample.tone}
            title={title}
            titleKey={`${sample.title}|${item.count}`}
            body={body || sample.actions ? (
              <>
                {body && <span className="block">{body}</span>}
                {sample.actions && <span className="mt-2 flex gap-1.5">{actions}</span>}
              </>
            ) : undefined}
            align={align}
            edge={edge}
            duration={Number.isFinite(duration) ? duration : STILL_MS}
            raise={item.raise}
            canExpand={key === newest}
            leaving={leaving}
            externalMotion={appearance.motion !== "unfold"}
            plainTitle={!pieces.titleTone}
            closeAlways={pieces.close === "always"}
          />
        ) : (
          <NoticeCard
            kind={kind === "cards" ? "card" : "toast"}
            pieces={pieces}
            tone={sample.tone}
            title={title}
            body={body}
            meta={kind === "cards" && sample.meta && !bare ? t(sample.meta) : undefined}
            when={kind === "cards" ? "10:42" : undefined}
            actions={actions}
            onDismiss={() => {}}
            closeLabel={t("common.close")}
            progress={appearance.progress && sample.tone !== "action" ? { duration, paused: false, cycle: `${item.id}:${item.raise}` } : null}
          />
        );
        if (goo && appearance.motion === "unfold") return <div key={key}>{notice}</div>;
        return (
          <NoticeMotionBox key={key} motion={appearance.motion} speed={appearance.speed} edge={edge} align={align} leaving={leaving} collapse={!goo}>
            {notice}
          </NoticeMotionBox>
        );
      })}
    </>
  );
}

/* ---------------------------------- Gallery --------------------------------- */

const GALLERY_TOASTS: Sample[] = [
  { kind: "toasts", tone: "success", title: "notifications.sample.toastSaved" },
  { kind: "toasts", tone: "info", title: "notifications.sample.toastUndo", link: "notifications.sample.undo" },
  { kind: "toasts", tone: "warning", title: "notifications.sample.warnTitle" },
  { kind: "toasts", tone: "error", title: "notifications.sample.toastError" },
];
const GALLERY_CARDS: Sample[] = [
  { kind: "cards", tone: "success", title: "notifications.sample.doneTitle", detail: "notifications.sample.doneDetail", meta: "notifications.sample.doneMeta" },
  { kind: "cards", tone: "action", title: "notifications.sample.askTitle", detail: "notifications.sample.askDetail", meta: "notifications.sample.askMeta", actions: true },
  { kind: "cards", tone: "error", title: "notifications.sample.failTitle", detail: "notifications.sample.failDetail", meta: "notifications.sample.failMeta" },
];

/**
 * Every kind and level, still, side by side; what the pieces being edited change is at full
 * strength. Says so when a title in the tone's colour would not read on its surface.
 */
function Gallery({ appearance, target, onContrast }: { appearance: NoticeAppearance; target?: NoticeTarget; onContrast: (ratio: number | null) => void }) {
  const t = useT();
  const bare = usePresentationActive();
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    let worst: number | null = null;
    for (const notice of root.querySelectorAll<HTMLElement>('.cf-notice[data-title="tone"]')) {
      const title = notice.querySelector<HTMLElement>(".cf-notice-title");
      if (!title) continue;
      const ratio = contrastOf(getComputedStyle(title).color, getComputedStyle(notice).backgroundColor);
      if (ratio !== null && ratio < 4.5 && (worst === null || ratio < worst)) worst = ratio;
    }
    onContrast(worst);
  }, [appearance, onContrast]);

  const dim = (kind: NoticeKindKey, tone: string) => (target && targetOf(appearance, kind, tone) !== target ? 0.35 : 1);
  const draw = (sample: Sample) => {
    const kind = sample.kind;
    const pieces = piecesFor(appearance, kind, sample.tone);
    const body = kind === "cards" && sample.detail && !bare ? t(sample.detail) : undefined;
    const actions = sample.actions ? (
      <>
        <span className="cf-notice-btn inline-flex items-center" data-primary="true">
          {t("notifications.sample.allow")}
        </span>
        <span className="cf-notice-btn inline-flex items-center">{t("notifications.sample.deny")}</span>
      </>
    ) : sample.link ? (
      <span className="cf-notice-link inline-flex items-center">{t(sample.link)}</span>
    ) : undefined;
    return (
      <div key={sample.title} style={{ opacity: dim(kind, sample.tone), transition: "opacity 160ms" }}>
        {pieces.shape === "goo" ? (
          <MorphToast
            tone={sample.tone}
            title={t(sample.title)}
            titleKey={sample.title}
            body={body ? <span className="block">{body}</span> : undefined}
            align={kind === "cards" ? "right" : "left"}
            duration={STILL_MS}
            canExpand={Boolean(body)}
            leaving={false}
            plainTitle={!pieces.titleTone}
            closeAlways={pieces.close === "always"}
          />
        ) : (
          <NoticeCard
            kind={kind === "cards" ? "card" : "toast"}
            pieces={pieces}
            tone={sample.tone}
            title={t(sample.title)}
            body={body}
            meta={kind === "cards" && sample.meta && !bare ? t(sample.meta) : undefined}
            when={kind === "cards" ? "10:42" : undefined}
            actions={actions}
            onDismiss={() => {}}
            closeLabel={t("common.close")}
            progress={appearance.progress && sample.tone !== "action" ? { duration: STILL_MS, paused: true, cycle: "still" } : null}
          />
        )}
      </div>
    );
  };

  return (
    <div ref={ref} className="absolute inset-0 flex items-start justify-between gap-6 px-6 py-5" style={{ background: "radial-gradient(120% 90% at 50% 0%, color-mix(in oklab, var(--cf-accent) 8%, var(--cf-bg)), var(--cf-bg))" }}>
      <div className="flex w-[380px] shrink-0 flex-col items-start gap-3">
        <span className="text-[14px] font-semibold uppercase tracking-wide text-[var(--cf-text-faint)]">{t("notifications.stageToasts")}</span>
        {GALLERY_TOASTS.map(draw)}
      </div>
      <div className="flex w-[400px] shrink-0 flex-col items-end gap-3">
        <span className="text-[14px] font-semibold uppercase tracking-wide text-[var(--cf-text-faint)]">{t("notifications.stageCards")}</span>
        {GALLERY_CARDS.map(draw)}
      </div>
    </div>
  );
}
