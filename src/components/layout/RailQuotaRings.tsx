import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { ArrowUpRight } from "lucide-react";
import { useLanguageStore, useT } from "../../state/languageStore";
import {
  RAIL_WARNING_COLOR,
  formatResetAt,
  formatResetIn,
  missingClaudeWeekly,
  quotaBlocks,
  quotaKey,
  railSeverityOf,
  railWindows,
  useQuotaStore,
  type QuotaBlock,
} from "../../state/quotaStore";
import { useAccountName, useAiAccountsStore } from "../../state/aiAccountsStore";
import { useUiStore } from "../../state/uiStore";
import { providerDisplayLabel } from "../../lib/aiProviders";
import { MissingWeeklyQuota, limitLabel, narrowedKinds, quotaAccountLabel, resetAtLabel } from "../ai/QuotaLimits";
import { ProviderGlyph } from "../ai/ProviderGlyph";
import { place } from "../common/Tooltip";
import type { ProviderQuota, QuotaLimit } from "../../types/domain";

/*
 * One tile per account in the rail (user, 2026-12-10, from a mock-up they picked): a single ring
 * cut in two, the session on top — the shorter arc, five blocks, in the accent — and the longer
 * window below — ten blocks, in the accent's pair (`lib/accentPair`). Both show what is LEFT and
 * drain as it is used, as the bubble over each arc says («5 horas · 82 % restante»). A click opens
 * the full card; it used to open on hover, which the arcs' own bubbles now have.
 */

const SIZE = 36;
const RING_PX = 32;
const CENTER = 18;
const RADIUS = 15.5;
const STROKE = 2.6;
/** The session's arc, in degrees: shorter than the weekly's, which takes the rest of the turn. */
const TOP_SPAN = 140;
/** The cut between the two arcs, each side. */
const JOINT = 18;
const SESSION_BLOCKS = 5;
const WEEKLY_BLOCKS = 10;
/** The gap between two blocks: what is left of the line once the round caps have had theirs. */
const BLOCK_GAP_DEG = ((1.6 + STROKE) / RADIUS) * (180 / Math.PI);
/** The top arc's hover band, in tile pixels: down to where the two arcs meet. */
const TOP_ZONE_PX = 14;
const CARD_WIDTH = 288;
/** Between the ring and the card or bubble beside it. */
const CARD_GAP = 10;
const SESSION_COLOR = "var(--cf-accent)";
const LONG_COLOR = "var(--cf-accent-pair)";

function clampedUsed(limit: QuotaLimit | null): number {
  if (!limit) return 0;
  return Math.min(100, Math.max(0, limit.used_percent));
}

/** What is left of a window, as the number beside it shows it: `formatUsed` rounds the used share
 *  up, so the two always add to 100. */
function leftPercent(used: number): number {
  return 100 - Math.ceil(Math.min(100, Math.max(0, used)));
}

/** A window's colour: its calm one — the accent for the session, the pair for the rest — until it is
 *  nearly gone. Thresholds live in `railSeverityOf`, shared with the card's bars. */
function windowColor(used: number, calm: string): string {
  const severity = railSeverityOf(used);
  return severity === "normal" ? calm : RAIL_WARNING_COLOR[severity];
}

function point(angle: number): string {
  const t = (angle * Math.PI) / 180;
  return `${(CENTER + RADIUS * Math.cos(t)).toFixed(2)} ${(CENTER + RADIUS * Math.sin(t)).toFixed(2)}`;
}

function arc(from: number, to: number): string {
  const large = Math.abs(to - from) > 180 ? 1 : 0;
  const sweep = to > from ? 1 : 0;
  return `M${point(from)}A${RADIUS} ${RADIUS} 0 ${large} ${sweep} ${point(to)}`;
}

/** One arc's blocks: the track, and the share `value` (0–100) of them filled, from the left end. */
export function arcBlocks(start: number, direction: 1 | -1, span: number, blocks: number, value: number) {
  const slot = span / blocks;
  const length = slot - BLOCK_GAP_DEG;
  let track = "";
  let fill = "";
  for (let i = 0; i < blocks; i++) {
    const from = start + direction * (i * slot + BLOCK_GAP_DEG / 2);
    track += arc(from, from + direction * length);
    const share = Math.min(1, Math.max(0, (value - (i * 100) / blocks) / (100 / blocks)));
    if (share > 0) fill += arc(from, from + direction * Math.max(length * share, 0.01));
  }
  return { track, fill };
}

/** Both arcs of a tile. The cut sits above the middle, so the session's arc is the shorter one;
 *  each fills from its left end, the top clockwise and the bottom the other way round. */
export function ringArcs(sessionLeft: number, longLeft: number) {
  const leftJoint = 270 - TOP_SPAN / 2;
  return {
    session: arcBlocks(leftJoint + JOINT / 2, 1, TOP_SPAN - JOINT, SESSION_BLOCKS, sessionLeft),
    long: arcBlocks(leftJoint - JOINT / 2, -1, 360 - TOP_SPAN - JOINT, WEEKLY_BLOCKS, longLeft),
  };
}

export function RailQuotaRings() {
  const enabled = useQuotaStore((s) => s.railRings);
  const providers = useQuotaStore((s) => s.providers);
  const hidden = useQuotaStore((s) => s.railHidden);
  const ensureAccounts = useAiAccountsStore((s) => s.ensure);
  const watch = useQuotaStore((s) => s.watch);
  const [openKey, setOpenKey] = useState<string | null>(null);

  useEffect(() => (enabled ? watch() : undefined), [enabled, watch]);
  const anyAccount = providers.some((quota) => quota.account_id);
  useEffect(() => {
    if (enabled && anyAccount) void ensureAccounts();
  }, [enabled, anyAccount, ensureAccounts]);
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const id = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => clearInterval(id);
  }, [enabled]);

  if (!enabled) return null;
  const rows = providers
    .map((quota) => ({ quota, ...railWindows(quota) }))
    .filter((row) => (row.session || row.long) && !hidden.includes(quotaKey(row.quota)));
  if (rows.length === 0) return null;

  return (
    <>
      {rows.map(({ quota, session, long }, index) => (
        <QuotaTile
          key={quotaKey(quota)}
          quota={quota}
          session={session}
          long={long}
          index={index}
          open={openKey === quotaKey(quota)}
          anyOpen={openKey !== null}
          onOpenChange={(open) => setOpenKey(open ? quotaKey(quota) : null)}
        />
      ))}
      <span className="my-1 h-px w-5 bg-[var(--cf-border)]" />
    </>
  );
}

function QuotaTile({
  quota,
  session,
  long,
  index,
  open,
  anyOpen,
  onOpenChange,
}: {
  quota: ProviderQuota;
  session: QuotaLimit | null;
  long: QuotaLimit | null;
  index: number;
  open: boolean;
  /** Some tile's card is open — this one's or another's: no bubble then, over the card or beside it. */
  anyOpen: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT();
  const accounts = useAiAccountsStore((s) => s.accounts);
  const nameOf = useAccountName();
  const glowId = `cf-quota-glow-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [hovered, setHovered] = useState<{ arc: "session" | "long"; y: number } | null>(null);
  const hover = (arc: "session" | "long") => (event: React.MouseEvent<HTMLSpanElement>) => {
    const band = event.currentTarget.getBoundingClientRect();
    setHovered({ arc, y: band.top + band.height / 2 });
  };

  const account = quotaAccountLabel(quota, accounts, nameOf);
  const who = account ? `${providerDisplayLabel(quota.provider, t)} · ${account}` : providerDisplayLabel(quota.provider, t);
  const narrowed = narrowedKinds(quota);
  const sessionUsed = clampedUsed(session);
  const longUsed = clampedUsed(long);
  const fullest = Math.max(sessionUsed, longUsed);
  const arcs = ringArcs(session ? leftPercent(sessionUsed) : 0, long ? leftPercent(longUsed) : 0);
  const sessionColor = windowColor(sessionUsed, SESSION_COLOR);
  const longColor = windowColor(longUsed, LONG_COLOR);

  // The session's name in the bubble: «5 horas» for the two whose session is a five-hour window,
  // the window's own label for the rest.
  const sessionName = quota.provider === "claude" || quota.provider === "codex" ? t("quota.fiveHours") : session ? limitLabel(session, narrowed, t) : "";
  const longName = long ? limitLabel(long, narrowed, t) : "";
  const bubble = (name: string, used: number) => `${name} · ${t("quota.left", { percent: `${leftPercent(used)}%` })}`;
  const summary = [session && bubble(sessionName, sessionUsed), long && bubble(longName, longUsed)].filter(Boolean).join(" · ");

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-label={`${t("quota.title")} · ${who} · ${summary}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => {
          setHovered(null);
          onOpenChange(!open);
        }}
        className="cf-quota-orbit relative block h-9 w-9 shrink-0 rounded-full"
        data-severity={railSeverityOf(fullest)}
        data-open={open || undefined}
        style={{ "--cf-quota-color": windowColor(fullest, SESSION_COLOR), "--cf-quota-delay": `${Math.min(index, 5) * 65}ms` } as CSSProperties}
      >
        <svg
          width={RING_PX}
          height={RING_PX}
          viewBox={`0 0 ${SIZE} ${SIZE}`}
          className="absolute"
          style={{ left: (SIZE - RING_PX) / 2, top: (SIZE - RING_PX) / 2 }}
          aria-hidden
        >
          {/* The neon glow, each arc in its own colour: a blurred copy of the arcs, laid UNDER them.
              The filters hold blurs only — never the arc itself. Merging `SourceGraphic` into the
              blur (as it used to) put the arc through the filter's raster too, which WebKit draws
              at a lower resolution than the screen: with the see-through window the rings looked
              out of focus even at the lowest brightness (user report, 2026-12-11). The crisp arcs
              are drawn after, with no filter at all. Hidden unless the neon accent is on. */}
          <defs>
            <filter id={glowId} x="-50%" y="-50%" width="200%" height="200%">
              <feGaussianBlur in="SourceGraphic" stdDeviation="0.9" result="near" />
              <feGaussianBlur in="SourceGraphic" stdDeviation="2.2" result="far" />
              <feMerge>
                <feMergeNode in="far" />
                <feMergeNode in="near" />
                <feMergeNode in="near" />
              </feMerge>
            </filter>
            {/* Over the see-through window: the near blur alone. The wide one is a halo that only
                reads as light on a dark ground; over the desktop it read as a smear. */}
            <filter id={`${glowId}-soft`} x="-50%" y="-50%" width="200%" height="200%">
              <feGaussianBlur in="SourceGraphic" stdDeviation="0.6" />
            </filter>
            {/* The arc under the pointer: a soft halo of its own colour, much fainter than the neon. */}
            <filter id={`${glowId}-hot`} x="-50%" y="-50%" width="200%" height="200%">
              <feGaussianBlur in="SourceGraphic" stdDeviation="0.8" />
            </filter>
          </defs>
          <Arc d={arcs.session.track} color={hovered?.arc === "session" ? "var(--cf-border-strong)" : "var(--cf-border)"} faint={!session} />
          <Arc d={arcs.long.track} color={hovered?.arc === "long" ? "var(--cf-border-strong)" : "var(--cf-border)"} faint={!long} />
          <g className="cf-quota-glow" aria-hidden style={{ "--cf-quota-glow": `url(#${glowId})`, "--cf-quota-glow-soft": `url(#${glowId}-soft)` } as CSSProperties}>
            {session && arcs.session.fill && <Arc d={arcs.session.fill} color={sessionColor} fill dim={hovered?.arc === "long"} />}
            {long && arcs.long.fill && <Arc d={arcs.long.fill} color={longColor} fill dim={hovered?.arc === "session"} />}
          </g>
          {session && arcs.session.fill && (
            <Arc d={arcs.session.fill} color={sessionColor} fill hot={hovered?.arc === "session"} dim={hovered?.arc === "long"} halo={`${glowId}-hot`} />
          )}
          {long && arcs.long.fill && (
            <Arc d={arcs.long.fill} color={longColor} fill hot={hovered?.arc === "long"} dim={hovered?.arc === "session"} halo={`${glowId}-hot`} />
          )}
        </svg>
        <span className="cf-quota-core" aria-hidden>
          <ProviderGlyph providerId={quota.provider} size={13} className="cf-quota-logo" />
        </span>
        {/* The two arcs' hover bands, each with its own bubble. */}
        {session && <span className="absolute inset-x-0 top-0" style={{ height: TOP_ZONE_PX }} onMouseEnter={hover("session")} onMouseLeave={() => setHovered(null)} />}
        {long && <span className="absolute inset-x-0 bottom-0" style={{ top: TOP_ZONE_PX }} onMouseEnter={hover("long")} onMouseLeave={() => setHovered(null)} />}
      </button>
      {hovered && !anyOpen && (
        <ArcBubble
          anchor={buttonRef}
          y={hovered.y}
          color={hovered.arc === "session" ? sessionColor : longColor}
          text={hovered.arc === "session" ? bubble(sessionName, sessionUsed) : bubble(longName, longUsed)}
        />
      )}
      {open && <QuotaCard quota={quota} who={who} anchor={buttonRef} onClose={() => onOpenChange(false)} />}
    </>
  );
}

/** How much thicker the arc under the pointer is drawn: barely — it should read as lit, not as
 *  grown (user, 2026-12-10: «que no sea muy notorio, sino que sea muuuuuy leve»). */
const HOT_STROKE = STROKE + 0.4;
/** The other arc while one is pointed at: stepped back a little, so the chosen one stands out. */
const DIM_OPACITY = 0.6;

function Arc({
  d,
  color,
  fill = false,
  faint = false,
  hot = false,
  dim = false,
  halo,
}: {
  d: string;
  color: string;
  fill?: boolean;
  faint?: boolean;
  /** Under the pointer: a touch thicker, with a soft halo of its own colour. */
  hot?: boolean;
  /** The other arc is under the pointer. */
  dim?: boolean;
  halo?: string;
}) {
  const width = hot ? HOT_STROKE : STROKE;
  const opacity = faint ? 0.4 : dim ? DIM_OPACITY : 1;
  const style = { stroke: color, transition: "stroke 300ms ease, stroke-width 160ms ease, opacity 160ms ease" };
  const className = fill ? "cf-quota-segment" : undefined;
  return (
    <>
      {/* The halo is a blurred copy under the arc, never the arc through a filter: see the glow. */}
      {hot && halo && (
        <path d={d} fill="none" strokeWidth={width} strokeLinecap="round" filter={`url(#${halo})`} className={className} style={style} aria-hidden />
      )}
      <path d={d} fill="none" strokeWidth={width} strokeLinecap="round" opacity={opacity} className={className} style={style} />
    </>
  );
}

/** The bubble beside an arc under the pointer: a pill to the tile's left, level with the arc, with a
 *  dot of the arc's colour. At once, with no delay: it reads as part of the arc, not as a label. */
function ArcBubble({ anchor, y, color, text }: { anchor: React.RefObject<HTMLButtonElement | null>; y: number; color: string; text: string }) {
  const rect = anchor.current ? restingRect(anchor.current) : null;
  if (!rect) return null;
  return createPortal(
    <div
      role="tooltip"
      className="cf-tip pointer-events-none fixed z-[100020] flex items-center gap-2 whitespace-nowrap rounded-full border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] px-3.5 py-2 text-[13px] font-medium text-[var(--cf-text)]"
      style={{ right: window.innerWidth - rect.left + CARD_GAP, top: y, translate: "0 -50%" }}
    >
      <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ background: color }} />
      {text}
    </div>,
    document.body,
  );
}

/** Where a ring sits at rest. The hover and the open card scale it up (`.cf-quota-orbit`), and a
 *  box measured mid-scale would put whatever is anchored to it a little off each time: taken from
 *  its centre and its unscaled size instead. */
function restingRect(ring: HTMLElement): DOMRect {
  const box = ring.getBoundingClientRect();
  const x = box.left + box.width / 2 - SIZE / 2;
  const y = box.top + box.height / 2 - SIZE / 2;
  return new DOMRect(x, y, SIZE, SIZE);
}

/** The full card, on a click: every limit with its bar, what is left and when it comes back. */
function QuotaCard({
  quota,
  who,
  anchor,
  onClose,
}: {
  quota: ProviderQuota;
  who: string;
  anchor: React.RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}) {
  const t = useT();
  const cardRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ right: number; top: number } | null>(null);
  // Read through a ref, so a new `onClose` on every render of the rail does not re-run the effect
  // below — which re-measured the card each time and made it jump as the pointer crossed the other
  // rings (user report, 2026-12-10).
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  const reposition = useCallback(() => {
    const ring = anchor.current ? restingRect(anchor.current) : null;
    const card = cardRef.current;
    if (!ring || !card) return;
    // Its right edge fixed beside the ring, and level with it as far as the window allows.
    const placed = place(ring, CARD_WIDTH, card.offsetHeight, "left");
    setPos((old) =>
      old && old.top === placed.top && old.right === window.innerWidth - ring.left + CARD_GAP
        ? old
        : { right: window.innerWidth - ring.left + CARD_GAP, top: placed.top },
    );
  }, [anchor]);

  useLayoutEffect(() => {
    reposition();
    const close = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!cardRef.current?.contains(target) && !anchor.current?.contains(target)) closeRef.current();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      closeRef.current();
      anchor.current?.focus();
    };
    // Only what really moves the ring or resizes the card puts it somewhere else.
    const grows = new ResizeObserver(reposition);
    if (cardRef.current) grows.observe(cardRef.current);
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    window.addEventListener("pointerdown", close, true);
    window.addEventListener("keydown", escape);
    return () => {
      grows.disconnect();
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
      window.removeEventListener("pointerdown", close, true);
      window.removeEventListener("keydown", escape);
    };
  }, [anchor, reposition]);

  return createPortal(
    <div
      ref={cardRef}
      role="dialog"
      aria-label={who}
      className="cf-tip fixed z-[100020] rounded-lg border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] px-3 py-2.5"
      style={{ width: CARD_WIDTH, right: pos?.right ?? 0, top: pos?.top ?? 0, visibility: pos ? "visible" : "hidden" }}
    >
      <div className="flex items-center gap-2">
        <ProviderGlyph providerId={quota.provider} size={13} />
        <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-[var(--cf-text)]">{who}</span>
        {quota.plan && <span className="cf-quota-plan">{quota.plan}</span>}
      </div>
      <span className="cf-quota-details">
        {quotaBlocks(quota).map((block) => (
          <QuotaBlockView key={`${block.kind}|${block.limit.scope}`} block={block} />
        ))}
        {missingClaudeWeekly(quota) && <span className="mt-3 block"><MissingWeeklyQuota /></span>}
        <button
          type="button"
          className="cf-quota-hint w-full text-left hover:text-[var(--cf-text)]"
          onClick={() => {
            onClose();
            useUiStore.getState().openSettingsAt("claude", "limits");
          }}
        >
          {t("quota.railOpenLimits")} <ArrowUpRight size={12} aria-hidden />
        </button>
      </span>
    </div>,
    document.body,
  );
}

/** "82% left" with only the number in weight: the word is the same on every row, so it steps back. */
function LeftValue({ used }: { used: number }) {
  const t = useT();
  const mark = "\u0001";
  const [before, after = ""] = t("quota.left", { percent: mark }).split(mark);
  return (
    <span className="cf-quota-value-text">
      {before}<b>{leftPercent(used)}%</b>{after}
    </span>
  );
}

/** When a window comes back: the clock reading on the left, how long until then on the right. */
function ResetLine({ resetsAt }: { resetsAt: string }) {
  const t = useT();
  const language = useLanguageStore((s) => s.language);
  const now = Date.now();
  const left = formatResetIn(resetsAt, now);
  if (!left) return null;
  const at = formatResetAt(resetsAt, now, language);
  return (
    <span className="cf-quota-reset">
      <span className="truncate">{at ? t("quota.resetsOn", { when: resetAtLabel(at, t) }) : t("quota.resetsIn", { time: left })}</span>
      {at && <span className="cf-quota-reset-left">{left}</span>}
    </span>
  );
}

const NO_NARROWING = new Set<string>();

function QuotaBlockView({ block }: { block: QuotaBlock }) {
  const t = useT();
  const { limit } = block;
  // «Semanal» for the total, «Semanal · Fable» for a model's slice, the scope alone for a kindless
  // bucket — `limitLabel`'s rule, minus the «· Todos los modelos» the slices now make needless.
  const title = limitLabel(limit, NO_NARROWING, t) || block.kind;
  const used = clampedUsed(limit);
  // The bar is the ring's arc laid flat: what is left, in the arc's own colour.
  const color = windowColor(used, block.kind === "session" ? SESSION_COLOR : LONG_COLOR);
  return (
    <span className="cf-quota-window">
      <span className="cf-quota-window-heading">
        <span className="cf-quota-window-name" title={title}>{title}</span>
        <LeftValue used={used} />
      </span>
      <span className="cf-quota-meter" aria-hidden>
        <span style={{ width: `${leftPercent(used)}%`, background: color }} />
      </span>
      {limit.resets_at && <ResetLine resetsAt={limit.resets_at} />}
    </span>
  );
}

