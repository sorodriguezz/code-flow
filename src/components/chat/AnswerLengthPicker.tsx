import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import type { TranslationKey } from "../../lib/i18n/translations";
import { useT } from "../../state/languageStore";
import { motionOff } from "../../lib/motion";
import { ComposerMenu } from "./ComposerMenu";
import { COMPOSER_CHIP_LABEL } from "./composerChip";
import { useAnswerLengthStore, type AnswerLength } from "../../state/answerLengthStore";

const LABEL: Record<AnswerLength, TranslationKey> = {
  auto: "chat.length.auto",
  short: "chat.length.short",
  normal: "chat.length.normal",
  detailed: "chat.length.detailed",
};

const HINT: Record<AnswerLength, TranslationKey> = {
  auto: "chat.length.autoHint",
  short: "chat.length.shortHint",
  normal: "chat.length.normalHint",
  detailed: "chat.length.detailedHint",
};

/** What the miniature page says it holds, in its corner. */
const SHAPE_NOTE: Record<AnswerLength, TranslationKey> = {
  auto: "chat.length.previewAuto",
  short: "chat.length.previewShort",
  normal: "chat.length.previewNormal",
  detailed: "chat.length.previewDetailed",
};

/** The ruler's stops, left to right. Automatic is not on it: it is the round button beside it. */
const STOPS = ["short", "normal", "detailed"] as const satisfies readonly AnswerLength[];
type Stop = (typeof STOPS)[number];
/** The order the arrow keys walk: Automatic first, as the button sits left of the ruler. */
const ORDER: AnswerLength[] = ["auto", ...STOPS];

/**
 * The miniature page's lines, drawn once and switched on per length: a heading, four lines of text,
 * a code block, a second heading and two more lines. `w` is each line's width when it shows.
 */
const LINES: { kind: "heading" | "text" | "code"; w: Record<Stop, number> }[] = [
  { kind: "heading", w: { short: 0, normal: 0, detailed: 46 } },
  { kind: "text", w: { short: 96, normal: 100, detailed: 100 } },
  { kind: "text", w: { short: 58, normal: 92, detailed: 94 } },
  { kind: "text", w: { short: 0, normal: 97, detailed: 98 } },
  { kind: "text", w: { short: 0, normal: 64, detailed: 72 } },
  { kind: "code", w: { short: 0, normal: 0, detailed: 100 } },
  { kind: "heading", w: { short: 0, normal: 0, detailed: 38 } },
  { kind: "text", w: { short: 0, normal: 0, detailed: 90 } },
  { kind: "text", w: { short: 0, normal: 0, detailed: 60 } },
];

/** Automatic's miniature runs through the shapes it may take, one every this long. */
const AUTO_CYCLE: Stop[] = ["short", "normal", "detailed", "normal"];
const AUTO_STEP_MS = 1100;

const POPOVER_WIDTH = 300;

/** Where a stop sits on the ruler: the ruler is inset 8px a side so the thumb never overhangs. */
const at = (index: number): string => `calc(8px + (100% - 16px) * ${index / (STOPS.length - 1)})`;

/**
 * How long the answers are: short and precise, normal (nothing added), detailed (a full structure)
 * or automatic (a quick answer to a quick question). One setting for both chats, so it reads the
 * same wherever it is turned. Beside the reasoning dial, and like it says its word only when
 * something other than the default is chosen.
 *
 * The user's pick of three proposals (2026-12-14), a sibling of the reasoning dial: a miniature page
 * takes the shape of the answer, a ruler of three stops carries a thumb that can be dragged, and
 * Automatic is the round button beside it — as the dial's middle is the CLI's own setting. While
 * Automatic is on, the page runs through the shapes it may take. The trigger's three lines take the
 * length too. Motion is CSS (`.cf-length-*` in `index.css`), off under reduced motion.
 */
export function AnswerLengthPicker({ compact = false, disabled }: { compact?: boolean; disabled?: boolean }) {
  const t = useT();
  const length = useAnswerLengthStore((s) => s.length);
  const [open, setOpen] = useState(false);
  /** The stop under the pointer while dragging; committed on release. */
  const [dragging, setDragging] = useState<Stop | null>(null);
  const [cycle, setCycle] = useState(0);
  const [pinged, setPinged] = useState(0);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const rulerRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);

  const shown: AnswerLength = dragging ?? length;
  const index = shown === "auto" ? -1 : STOPS.indexOf(shown);

  useEffect(() => {
    if (!open || shown !== "auto" || motionOff()) return;
    const timer = window.setInterval(() => setCycle((n) => n + 1), AUTO_STEP_MS);
    return () => window.clearInterval(timer);
  }, [open, shown]);

  useEffect(() => {
    if (open) rulerRef.current?.focus({ preventScroll: true });
  }, [open]);

  const pick = (next: AnswerLength) => {
    setPinged((n) => n + 1);
    if (next !== length) void useAnswerLengthStore.getState().pick(next);
  };
  const stopAt = (e: ReactPointerEvent<HTMLDivElement>): Stop => {
    const rect = e.currentTarget.getBoundingClientRect();
    const frac = (e.clientX - rect.left - 8) / Math.max(1, rect.width - 16);
    return STOPS[Math.max(0, Math.min(STOPS.length - 1, Math.round(frac * (STOPS.length - 1))))];
  };

  const page: Stop = shown === "auto" ? (motionOff() ? "normal" : AUTO_CYCLE[cycle % AUTO_CYCLE.length]) : shown;

  return (
    <div className="relative">
      <button
        ref={anchorRef}
        type="button"
        disabled={disabled}
        onClick={() => setOpen((was) => !was)}
        title={t("chat.length.title")}
        aria-label={t("chat.length.title")}
        aria-expanded={open}
        data-set={length !== "normal" ? "true" : undefined}
        className={`cf-length-trigger flex ${compact ? "h-6 px-1.5 text-[11px]" : "h-[26px] px-2 text-[12px]"} items-center gap-1 rounded-md transition-colors hover:bg-[var(--cf-hover)] disabled:cursor-not-allowed disabled:opacity-40 ${
          open ? "bg-[var(--cf-accent-soft)]" : ""
        }`}
      >
        <span className="cf-length-glyph" data-v={length} aria-hidden>
          <i />
          <i />
          <i />
        </span>
        {length !== "normal" && <span className={COMPOSER_CHIP_LABEL}>{t(LABEL[length])}</span>}
      </button>

      <ComposerMenu
        anchor={anchorRef}
        open={open}
        onClose={close}
        width={POPOVER_WIDTH}
        role="dialog"
        label={t("chat.length.title")}
        className="cf-length-pop rounded-2xl px-4 pb-3.5 pt-3"
      >
        <p className="mb-2 text-[11px] text-[var(--cf-text-muted)]">{t("chat.length.title")}</p>

        <div className="cf-length-page" aria-hidden>
          {LINES.map((line, i) => {
            const width = line.w[page];
            return (
              <span
                key={i}
                data-kind={line.kind}
                data-off={width === 0 ? "true" : undefined}
                style={{ "--i": i, width: `${width || 100}%` } as CSSProperties}
              />
            );
          })}
          <em>{t(SHAPE_NOTE[shown])}</em>
        </div>

        <div className="mt-3.5 flex items-center gap-3">
          <button
            type="button"
            className="cf-length-hub"
            data-on={shown === "auto" ? "true" : undefined}
            aria-pressed={shown === "auto"}
            aria-label={t("chat.length.auto")}
            title={t("chat.length.autoHint")}
            onClick={() => pick("auto")}
          >
            {t("chat.length.autoBadge")}
          </button>
          <div
            ref={rulerRef}
            role="slider"
            tabIndex={0}
            aria-label={t("chat.length.title")}
            aria-valuemin={0}
            aria-valuemax={STOPS.length}
            aria-valuenow={index + 1}
            aria-valuetext={t(LABEL[shown])}
            data-dragging={dragging ? "true" : undefined}
            className="cf-length-ruler"
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              setDragging(stopAt(e));
            }}
            onPointerMove={(e) => {
              if (dragging === null) return;
              const next = stopAt(e);
              if (next !== dragging) setDragging(next);
            }}
            onPointerUp={(e) => {
              if (dragging === null) return;
              const next = stopAt(e);
              setDragging(null);
              pick(next);
            }}
            onPointerCancel={() => setDragging(null)}
            onKeyDown={(e) => {
              const now = ORDER.indexOf(length);
              let next: number | null = null;
              if (e.key === "ArrowRight" || e.key === "ArrowUp") next = Math.min(ORDER.length - 1, now + 1);
              else if (e.key === "ArrowLeft" || e.key === "ArrowDown") next = Math.max(0, now - 1);
              else if (e.key === "Home") next = 0;
              else if (e.key === "End") next = ORDER.length - 1;
              else if (e.key === "Enter") {
                e.preventDefault();
                setOpen(false);
                anchorRef.current?.focus();
                return;
              }
              if (next === null) return;
              e.preventDefault();
              pick(ORDER[next]);
            }}
          >
            <span className="cf-length-rail" />
            <span className="cf-length-fill" style={{ width: index < 0 ? 0 : `calc((100% - 16px) * ${index / (STOPS.length - 1)})`, opacity: index < 0 ? 0 : 1 }} />
            {STOPS.map((stop, i) => (
              <span key={stop} className="cf-length-dot" data-lit={i <= index ? "true" : undefined} style={{ left: at(i) }} />
            ))}
            {STOPS.map((stop, i) => (
              <button
                key={stop}
                type="button"
                tabIndex={-1}
                className="cf-length-label"
                data-at={i === 0 ? "start" : i === STOPS.length - 1 ? "end" : undefined}
                data-on={i === index ? "true" : undefined}
                style={{ left: at(i) }}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => pick(stop)}
              >
                {t(LABEL[stop])}
              </button>
            ))}
            <span className="cf-length-thumb" data-gone={index < 0 ? "true" : undefined} style={{ left: at(Math.max(0, index)) }}>
              <span key={pinged} className="cf-length-ping" />
            </span>
          </div>
        </div>

        {/* Every length's name and hint in one cell, only the chosen one visible: the panel is as
            tall as the longest of them whatever is picked, so it does not grow and shrink (and,
            sitting above its chip, jump up and down) as the pick changes. */}
        <div className="mt-2.5 grid text-[11.5px] leading-snug text-[var(--cf-text-muted)]">
          {ORDER.map((option) => (
            <p
              key={option === shown ? `on-${option}` : option}
              aria-hidden={option !== shown}
              className={`[grid-area:1/1] ${option === shown ? "cf-effort-name" : "invisible"}`}
            >
              <span className="block text-[12.5px] font-semibold text-[var(--cf-text)]">{t(LABEL[option])}</span>
              {t(HINT[option])}
            </p>
          ))}
        </div>
      </ComposerMenu>
    </div>
  );
}
