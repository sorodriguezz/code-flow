import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { AiBrain } from "../common/AiGlyph";
import { useT } from "../../state/languageStore";
import { useConversationStore } from "../../state/conversationStore";
import { useEffortLevels } from "../../lib/useEffortSupport";
import { EFFORT_HINT, EFFORT_LABEL, NEUTRAL_EFFORTS, fitEffort } from "../../lib/effortLevels";

/**
 * How hard the model should think, per conversation — a dial of the model's own steps.
 *
 * # The model's steps, not a fixed four
 *
 * Every CLI spells reasoning differently and every model has its own steps: Claude Code takes five
 * (`low`…`max`), a Codex model lists its own in the catalog (`gpt-5.5` stops at `xhigh`), a Gemini
 * family has the variants agy lists (sometimes just `low` and `high`), and an opencode model says
 * its own in its session. The dial draws exactly those (`chat_effort_levels`), by their own names,
 * and the level is stored by that name. A conversation that moves to a model without the step it
 * had keeps it, and runs at the strongest step below — which the dial shows, and says once.
 *
 * Engines that cannot be told a level the app can fit (Grok, Cline and the local ones) have no
 * dial at all: an absent control is honest, a dial that turns nothing is not.
 *
 * # "The CLI's own setting" is the first stop, and the middle
 *
 * Choosing nothing sends no flag, which leaves whatever the user configured inside the CLI in
 * charge — someone with `model_reasoning_effort = "max"` in `~/.codex/config.toml` has already
 * answered. So it is a real state and the one a conversation starts in: the left end of the arc,
 * and the button in the middle of the dial, which always goes back to it (user's pick, 2026-12-14:
 * a dial whose first stop was empty made people click around it, and a click in the middle must
 * never land on the far end).
 *
 * # Motion
 *
 * The user's pick from four proposals (2026-12-14): the arc fills in the accent with a spring, the
 * needle's thumb glows brighter the higher the step and pulses at the top one, the name rolls. The
 * ends settle without the bounce — a spring past the end of the arc swung the needle off it. All of
 * it is CSS transitions on `transform`, `stroke-dashoffset` and opacity (`.cf-effort-*` in
 * `index.css`), off under reduced motion.
 */
export function EffortPicker({
  value,
  supported,
  disabled,
  onPick,
  compact = false,
  title,
  defaultLabel,
  provider = "",
  model = "",
}: {
  /** The tooltip and heading, when "reasoning effort" needs saying for something specific. */
  title?: string;
  /** What `""` means where this is used — a PR review's is the level's own effort, not the CLI's. */
  defaultLabel?: string;
  /** The AI panel's composer row, whose controls are a step smaller than the chat workspace's. */
  compact?: boolean;
  /** The conversation's level by the CLI's name, or `""` for the CLI's own setting. */
  value: string;
  /** Whether this conversation's engine accepts a level. `false` renders nothing at all. */
  supported: boolean;
  disabled?: boolean;
  onPick: (effort: string) => void | Promise<void>;
  /** The engine and model the turn runs on: whose steps the dial draws. */
  provider?: string;
  model?: string;
}) {
  const t = useT();
  const known = useEffortLevels(provider, model);
  const levels = provider ? known : NEUTRAL_EFFORTS;
  const ensure = useConversationStore((s) => s.ensureEffortSupport);
  const [open, setOpen] = useState(false);
  const [alignRight, setAlignRight] = useState(false);
  /** The step under the pointer while dragging, by index (0 = the CLI's own). Committed on release. */
  const [dragging, setDragging] = useState<number | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dialRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [open]);

  // opencode says a model's steps in its session, so what was known when the composer mounted may
  // have grown since a turn ran: asked again each time the dial opens.
  useEffect(() => {
    if (open && provider === "opencode") ensure(provider, model, true);
  }, [open, provider, model, ensure]);

  // Opens over the composer, towards the side with room.
  useLayoutEffect(() => {
    if (!open) return;
    const rect = triggerRef.current?.getBoundingClientRect();
    if (rect) setAlignRight(rect.left + POPOVER_WIDTH > window.innerWidth - 8);
    dialRef.current?.focus({ preventScroll: true });
  }, [open]);

  if (!supported || levels.length === 0) return null;

  const heading = title ?? t("chat.effortTitle");
  const nameOf = (level: string) => (level === "" && defaultLabel ? defaultLabel : t(EFFORT_LABEL[level] ?? "chat.effortDefault"));
  const fitted = fitEffort(value, levels) ?? "";
  const count = levels.length;
  const settled = fitted ? levels.indexOf(fitted) + 1 : 0;
  const index = dragging ?? settled;
  const level = index === 0 ? "" : levels[index - 1];
  const cli = index === 0;
  const frac = index / count;
  const top = index === count;
  const moved = value !== "" && fitted !== value;

  const pick = (at: number) => {
    const next = at === 0 ? "" : levels[at - 1];
    if (next !== value) void onPick(next);
  };
  const stepAt = (e: ReactPointerEvent<HTMLDivElement>): number | null => {
    const rect = e.currentTarget.getBoundingClientRect();
    const scale = rect.width / DIAL_W;
    const dx = (e.clientX - rect.left) / scale - CX;
    const dy = CY - (e.clientY - rect.top) / scale;
    // The middle is the CLI button's; a click there says nothing about a direction.
    if (Math.hypot(dx, dy) < HUB_R + 16) return null;
    const angle = Math.atan2(Math.max(0, dy), dx);
    return Math.min(count, Math.max(0, Math.round((1 - angle / Math.PI) * count)));
  };

  const stops = [""].concat(levels).map((stop, at) => {
    const angle = Math.PI * (1 - at / count);
    const x = CX + R * Math.cos(angle);
    const y = CY - R * Math.sin(angle);
    const end = at === 0 || at === count;
    return {
      stop,
      at,
      x,
      y,
      lx: end ? x : CX + LABEL_R * Math.cos(angle),
      ly: end ? y + 24 : CY - LABEL_R * Math.sin(angle),
      lit: !cli && at > 0 && at <= index,
    };
  });

  const triggerLabel = value ? (fitted ? nameOf(fitted) : nameOf(value)) : "";

  return (
    <div ref={boxRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={() => setOpen((was) => !was)}
        title={heading}
        aria-label={heading}
        aria-expanded={open}
        data-set={value ? "true" : undefined}
        className={`cf-effort-trigger flex ${compact ? "h-6 px-1.5 text-[11px]" : "h-[26px] px-2 text-[12px]"} items-center gap-1.5 rounded-md transition-colors hover:bg-[var(--cf-hover)] disabled:cursor-not-allowed disabled:opacity-40 ${
          open ? "bg-[var(--cf-accent-soft)]" : ""
        }`}
      >
        {value ? (
          <svg width="15" height="11" viewBox="0 0 32 20" aria-hidden className="shrink-0">
            <path d="M4 18 A12 12 0 0 1 28 18" fill="none" stroke="var(--cf-border-strong)" strokeWidth="4" strokeLinecap="round" />
            <path
              d="M4 18 A12 12 0 0 1 28 18"
              fill="none"
              stroke="currentColor"
              strokeWidth="4"
              strokeLinecap="round"
              strokeDasharray="38 100"
              strokeDashoffset={38 * (1 - settled / count)}
              className="cf-effort-mini"
            />
          </svg>
        ) : (
          <AiBrain size={13} />
        )}
        {/* The word only when a level was actually chosen. An unchosen control that announces
            "Default" next to the model name is noise in the row that matters most. */}
        {triggerLabel && <span>{triggerLabel}</span>}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label={heading}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              setOpen(false);
              triggerRef.current?.focus();
            }
          }}
          style={{ width: POPOVER_WIDTH }}
          className={`cf-effort-pop absolute bottom-[calc(100%+6px)] z-30 rounded-2xl border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] px-4 pb-3.5 pt-3 shadow-[var(--cf-shadow)] ${
            alignRight ? "right-0 origin-bottom-right" : "left-0 origin-bottom-left"
          }`}
        >
          <p className="text-[11px] text-[var(--cf-text-muted)]">{heading}</p>
          <div
            ref={dialRef}
            role="slider"
            tabIndex={0}
            aria-label={heading}
            aria-valuemin={0}
            aria-valuemax={count}
            aria-valuenow={index}
            aria-valuetext={nameOf(level)}
            onKeyDown={(e) => {
              const step = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
              if (e.key === "Home" || e.key === "End") {
                e.preventDefault();
                pick(e.key === "Home" ? 0 : count);
              } else if (step) {
                e.preventDefault();
                pick(Math.min(count, Math.max(0, settled + step)));
              }
            }}
            onPointerDown={(e) => {
              const at = stepAt(e);
              if (at === null) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              setDragging(at);
            }}
            onPointerMove={(e) => {
              if (dragging === null) return;
              const at = stepAt(e);
              if (at !== null && at !== dragging) setDragging(at);
            }}
            onPointerUp={() => {
              if (dragging === null) return;
              pick(dragging);
              setDragging(null);
            }}
            onPointerCancel={() => setDragging(null)}
            data-dragging={dragging !== null ? "true" : undefined}
            data-end={index === 0 || top ? "true" : undefined}
            style={{ width: DIAL_W, height: DIAL_H, "--cf-effort-glow": `${Math.round(frac * 20)}px` } as CSSProperties}
            className="cf-effort-dial relative mx-auto touch-none select-none outline-none"
          >
            <svg width={DIAL_W} height={DIAL_H} viewBox={`0 0 ${DIAL_W} ${DIAL_H}`} aria-hidden className="pointer-events-none absolute inset-0 overflow-visible">
              <defs>
                <linearGradient id="cf-effort-fill" x1={CX - R} y1="0" x2={CX + R} y2="0" gradientUnits="userSpaceOnUse">
                  <stop offset="0" stopColor="color-mix(in oklab, var(--cf-accent) 40%, var(--cf-surface))" />
                  <stop offset="1" stopColor="var(--cf-accent)" />
                </linearGradient>
              </defs>
              <path d={ARC} fill="none" stroke="var(--cf-border)" strokeWidth="10" strokeLinecap="round" />
              <path
                d={ARC}
                fill="none"
                stroke="url(#cf-effort-fill)"
                strokeWidth="10"
                strokeLinecap="round"
                strokeDasharray={`${ARC_LEN} 1000`}
                strokeDashoffset={ARC_LEN * (1 - frac)}
                className="cf-effort-arc"
              />
            </svg>

            {stops.map((s) => (
              <span key={`dot-${s.at}`} aria-hidden className="cf-effort-dot" data-lit={s.lit ? "true" : undefined} data-cli={s.at === 0 ? "true" : undefined} data-on={s.at === index ? "true" : undefined} style={{ left: s.x, top: s.y, transitionDelay: `${s.at * 50}ms` }} />
            ))}
            {stops.map((s) => (
              <button
                key={`label-${s.at}`}
                type="button"
                tabIndex={-1}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => pick(s.at)}
                data-on={s.at === index ? "true" : undefined}
                className="cf-effort-label"
                style={{ left: s.lx, top: s.ly }}
              >
                {s.at === 0 ? t("chat.effortCli") : nameOf(s.stop)}
              </button>
            ))}

            <div className="cf-effort-arm" data-cli={cli ? "true" : undefined} style={{ left: CX, top: CY, width: R, transform: `rotate(${180 + frac * 180}deg)` }}>
              <span className="cf-effort-needle" />
              <span className="cf-effort-thumb" style={{ left: R }}>
                {top && !cli && <span className="cf-effort-ping" />}
              </span>
            </div>

            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => pick(0)}
              aria-pressed={cli}
              aria-label={t("chat.effortHub")}
              title={t("chat.effortHub")}
              data-on={cli ? "true" : undefined}
              className="cf-effort-hub"
              style={{ left: CX, top: CY, width: HUB_R * 2, height: HUB_R * 2 }}
            >
              <AiBrain size={18} />
            </button>
          </div>

          <div className="mt-0.5 text-center" aria-live="polite">
            <p key={`n-${level}`} className={`cf-effort-name text-[14px] font-semibold leading-5 ${cli ? "text-[var(--cf-text)]" : "text-[var(--cf-accent)]"}`}>
              {nameOf(level)}
            </p>
            <p key={`h-${level}`} className="cf-effort-name text-[12px] leading-4 text-[var(--cf-text-muted)]">
              {t(EFFORT_HINT[level] ?? "chat.effortHintDefault")}
            </p>
          </div>
          {moved && dragging === null && (
            <p className="mt-2 rounded-lg bg-[var(--cf-accent-soft)] px-2.5 py-1.5 text-[11.5px] leading-4 text-[var(--cf-text)]">
              {t("chat.effortFitted", { wanted: nameOf(value), level: nameOf(fitted) })}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

const POPOVER_WIDTH = 300;
const DIAL_W = 268;
const DIAL_H = 172;
const CX = 134;
const CY = 138;
const R = 90;
const LABEL_R = 118;
const HUB_R = 24;
const ARC = `M${CX - R} ${CY} A${R} ${R} 0 0 1 ${CX + R} ${CY}`;
const ARC_LEN = Math.ceil(Math.PI * R);
