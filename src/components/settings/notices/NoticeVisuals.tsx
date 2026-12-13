/**
 * Ajustes › Notificaciones: every option is chosen by its picture (user, 2026-12-12: «cada cosa
 * debería tener su visualización»). A choice is a row of tiles, each drawing what that option does —
 * the real notice components shrunk to fit where it is about the look, a small looping animation
 * where it is about movement or time — so nothing has to be read to be understood.
 */

import type { CSSProperties, ReactNode } from "react";
import { Check, MousePointer2, Pin } from "lucide-react";
import type { ToastTone } from "../../common/MorphToast";
import { MorphToast } from "../../common/MorphToast";
import { NoticeCard } from "../../common/NoticeCard";
import { onRadioKeys } from "../settingsNav";
import { SPEED_FACTOR, type NoticeMotion, type NoticePieces, type NoticeSpeed } from "../../../state/noticeAppearanceStore";
import { useT } from "../../../state/languageStore";
import "../../common/NoticeCard.css";
import "./NoticeVisuals.css";

/** The goo card's clock in a picture: as long as a timer can be set for. */
const STILL_MS = 2_000_000_000;

export interface VisualOption<T extends string> {
  value: T;
  label: string;
  /** Beside the label, smaller: «4 s». */
  sub?: string;
  /** The default: a small mark on the picture, so it never crowds the label. */
  isDefault?: boolean;
  visual: ReactNode;
}

/** One choice, as a row of pictured tiles. Arrow keys move through it like any radio group. */
export function VisualChoice<T extends string>({
  label,
  hint,
  value,
  options,
  onChange,
  disabled,
  note,
  min = 128,
}: {
  label: string;
  hint?: string;
  value: T;
  options: VisualOption<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  /** Why it is inert, beside the label. */
  note?: string;
  /** The narrowest a tile gets, in px. */
  min?: number;
}) {
  const t = useT();
  return (
    <div className={`flex min-w-0 flex-col gap-1.5 py-2 ${disabled ? "opacity-50" : ""}`}>
      <span className="flex items-baseline justify-between gap-2">
        <span className="text-[13px] font-medium text-[var(--cf-text)]">{label}</span>
        {note && <span className="text-right text-[11px] text-[var(--cf-text-muted)]">{note}</span>}
      </span>
      <div
        role="radiogroup"
        aria-label={label}
        onKeyDown={onRadioKeys}
        className="grid gap-2"
        style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${min}px, 1fr))` }}
      >
        {options.map((option) => {
          const selected = option.value === value;
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={selected}
              tabIndex={selected ? 0 : -1}
              disabled={disabled}
              onClick={() => onChange(option.value)}
              className={`group relative flex min-w-0 flex-col gap-1.5 rounded-lg border p-1.5 text-left transition-colors ${
                selected
                  ? "border-[var(--cf-accent)] bg-[color-mix(in_oklab,var(--cf-accent)_8%,transparent)] shadow-[0_0_0_1px_var(--cf-accent)]"
                  : "border-[var(--cf-border)] hover:border-[var(--cf-text-faint)] hover:bg-[var(--cf-hover)]"
              }`}
            >
              <span aria-hidden className="cf-vis-frame block">
                {option.visual}
                {option.isDefault && (
                  <span className="absolute left-1 top-1 rounded bg-[color-mix(in_oklab,var(--cf-surface-raised)_88%,transparent)] px-1 text-[9.5px] font-medium uppercase tracking-wide text-[var(--cf-text-muted)]">
                    {t("notifications.defaultMark")}
                  </span>
                )}
              </span>
              <span className="flex min-w-0 items-center gap-1 px-0.5">
                <span className={`min-w-0 truncate text-[12px] ${selected ? "font-medium text-[var(--cf-text)]" : "text-[var(--cf-text-muted)]"}`}>
                  {option.label}
                </span>
                {option.sub && <span className="shrink-0 text-[11px] text-[var(--cf-text-faint)]">{option.sub}</span>}
                {selected && <Check size={12} className="ml-auto shrink-0 text-[var(--cf-accent)]" />}
              </span>
            </button>
          );
        })}
      </div>
      {hint && <span className="max-w-[62ch] text-[11px] leading-snug text-[var(--cf-text-muted)]">{hint}</span>}
    </div>
  );
}

/** A switch as two pictured tiles: how it is without, and with. */
export function VisualToggle({
  label,
  hint,
  checked,
  onChange,
  off,
  on,
  offLabel,
  onLabel,
  disabled,
  note,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  off: ReactNode;
  on: ReactNode;
  offLabel: string;
  onLabel: string;
  disabled?: boolean;
  note?: string;
}) {
  return (
    <VisualChoice
      label={label}
      hint={hint}
      value={checked ? "on" : "off"}
      onChange={(value) => onChange(value === "on")}
      disabled={disabled}
      note={note}
      min={150}
      options={[
        { value: "off", label: offLabel, visual: off },
        { value: "on", label: onLabel, visual: on },
      ]}
    />
  );
}

/* ---------------------------------- Pictures --------------------------------- */

/** A real notice, as the pieces draw it, shrunk into the tile. */
export function MiniNotice({
  pieces,
  kind = "card",
  tone = "success",
  scale,
  bare = false,
  progress = false,
  style,
}: {
  pieces: NoticePieces;
  kind?: "card" | "toast";
  tone?: ToastTone;
  scale?: number;
  bare?: boolean;
  progress?: boolean;
  style?: CSSProperties;
}) {
  const t = useT();
  const sample = SAMPLE[tone];
  // The goo card is a small pill: drawn larger, or it is a smudge.
  const shrink = scale ?? (pieces.shape === "goo" ? 0.78 : kind === "card" ? 0.42 : 0.55);
  return (
    <span className="cf-vis-scaled" style={{ "--cf-vis-scale": shrink, ...style } as CSSProperties}>
      {pieces.shape === "goo" ? (
        <MorphToast
          tone={tone}
          title={t(sample.title)}
          titleKey={sample.title}
          align="center"
          duration={STILL_MS}
          // Closed: in a tile the pill is the picture; opened, it would be cut off.
          canExpand={false}
          leaving={false}
          plainTitle={!pieces.titleTone}
          closeAlways={pieces.close === "always"}
        />
      ) : (
        <NoticeCard
          kind={kind}
          pieces={pieces}
          tone={tone}
          title={t(sample.title)}
          body={kind === "card" && !bare ? t(sample.detail) : undefined}
          meta={kind === "card" && !bare ? t(sample.meta) : undefined}
          when={kind === "card" ? "10:42" : undefined}
          onDismiss={() => {}}
          closeLabel={t("common.close")}
          progress={progress ? { duration: STILL_MS, paused: true, cycle: "still" } : null}
        />
      )}
    </span>
  );
}

const SAMPLE: Record<ToastTone, { title: "notifications.sample.doneTitle" | "notifications.sample.failTitle" | "notifications.sample.askTitle" | "notifications.sample.toastUndo" | "notifications.sample.warnTitle"; detail: "notifications.sample.doneDetail" | "notifications.sample.failDetail" | "notifications.sample.askDetail" | "notifications.sample.warnDetail"; meta: "notifications.sample.doneMeta" | "notifications.sample.failMeta" | "notifications.sample.askMeta" }> = {
  success: { title: "notifications.sample.doneTitle", detail: "notifications.sample.doneDetail", meta: "notifications.sample.doneMeta" },
  error: { title: "notifications.sample.failTitle", detail: "notifications.sample.failDetail", meta: "notifications.sample.failMeta" },
  warning: { title: "notifications.sample.warnTitle", detail: "notifications.sample.warnDetail", meta: "notifications.sample.failMeta" },
  action: { title: "notifications.sample.askTitle", detail: "notifications.sample.askDetail", meta: "notifications.sample.askMeta" },
  info: { title: "notifications.sample.toastUndo", detail: "notifications.sample.doneDetail", meta: "notifications.sample.doneMeta" },
};

/** A plain notice-shaped block — for pictures about movement, time or how many. */
export function Block({ tone, style, className = "" }: { tone?: ToastTone; style?: CSSProperties; className?: string }) {
  const toneVar = tone ? TONE_VAR[tone] : undefined;
  return <span className={`cf-vis-block ${className}`} style={{ ...(toneVar ? { "--cf-vis-tone": toneVar } : {}), ...style } as CSSProperties} />;
}

export const TONE_VAR: Record<ToastTone, string> = {
  success: "var(--cf-notice-c-success, var(--cf-success))",
  error: "var(--cf-notice-c-error, var(--cf-danger))",
  warning: "var(--cf-notice-c-warning, var(--cf-warning))",
  info: "var(--cf-notice-c-info, var(--cf-text-muted))",
  action: "var(--cf-notice-c-action, var(--cf-accent))",
};

/** One motion, looping: in, a pause, out. Its loop follows the speed. */
export function MotionPicture({ motion, speed }: { motion: NoticeMotion; speed: NoticeSpeed }) {
  return (
    <span className="cf-vis-motion absolute inset-0" data-motion={motion} style={{ "--cf-vis-loop": `${2.6 * SPEED_FACTOR[speed]}s` } as CSSProperties}>
      <Block />
    </span>
  );
}

/** How long it stays, as a bar as long as its seconds, running out. */
export function DurationPicture({ ms, longest }: { ms: number; longest: number }) {
  const width = Math.round((ms / longest) * 78);
  return (
    <span className="absolute inset-x-3 top-1/2 -translate-y-1/2">
      <span className="relative block" style={{ width: `${width}%` }}>
        <Block className="cf-vis-leaves" style={{ position: "relative", width: "100%", "--cf-vis-loop": `${ms / 2000}s` } as CSSProperties} />
        <span className="cf-vis-drain" style={{ "--cf-vis-loop": `${ms / 2000}s` } as CSSProperties} />
      </span>
    </span>
  );
}

/** An error that leaves on its own, or one pinned until closed. */
export function StickyPicture({ sticky }: { sticky: boolean }) {
  return (
    <span className="absolute inset-x-5 top-1/2 -translate-y-1/2">
      <span className="relative block">
        <Block tone="error" className={sticky ? "" : "cf-vis-leaves"} style={{ position: "relative", width: "100%" }} />
        {sticky ? (
          <Pin size={12} className="absolute -right-1.5 -top-2 rotate-45 text-[var(--cf-text)]" />
        ) : (
          <span className="cf-vis-drain" style={{ "--cf-vis-tone": TONE_VAR.error } as CSSProperties} />
        )}
      </span>
    </span>
  );
}

/** How many at once: that many blocks, stacked. */
export function CountPicture({ count }: { count: number }) {
  const step = count > 3 ? 11 : 14;
  return (
    <span className="absolute inset-x-4 bottom-2 top-2">
      {Array.from({ length: count }, (_, i) => (
        <Block key={i} style={{ left: 0, right: 0, bottom: i * step, height: step - 3 }} />
      ))}
    </span>
  );
}

/** A list, every notice in full; or a deck, the newest with two edges behind. */
export function GroupingPicture({ grouping }: { grouping: "list" | "deck" }) {
  if (grouping === "list") return <CountPicture count={3} />;
  return (
    <span className="absolute inset-x-4 bottom-2 top-2">
      <Block style={{ left: "12%", right: "12%", bottom: 22, height: 8, opacity: 0.5 }} />
      <Block style={{ left: "6%", right: "6%", bottom: 17, height: 8, opacity: 0.75 }} />
      <Block style={{ left: 0, right: 0, bottom: 0, height: 18 }} />
    </span>
  );
}

/** The same message three times: one with ×3, or three. */
export function RepeatsPicture({ grouped }: { grouped: boolean }) {
  if (!grouped) return <CountPicture count={3} />;
  return (
    <span className="absolute inset-x-4 bottom-2">
      <Block style={{ position: "relative", width: "100%", height: 18 }} />
      <span className="absolute -right-1 -top-2 rounded-full bg-[var(--cf-accent-fill)] px-1.5 text-[10px] font-semibold leading-4 text-[var(--cf-on-accent)]">×3</span>
    </span>
  );
}

/** What a click does: goes somewhere, closes it, or nothing. */
export function ClickPicture({ click }: { click: "go" | "dismiss" | "nothing" }) {
  return (
    <span className="absolute inset-0">
      <Block style={{ left: 10, top: 28, width: "52%", height: 20, opacity: click === "dismiss" ? 0.45 : 1 }} />
      <MousePointer2 size={14} className="cf-vis-cursor" style={{ left: "38%", top: 40 }} />
      {click === "go" && (
        <span className="absolute right-2 top-[18px] flex h-[40px] w-[30%] flex-col gap-1 rounded-md border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] p-1.5">
          <span className="h-1 w-3/4 rounded bg-[var(--cf-accent)]" />
          <span className="h-1 w-full rounded bg-[color-mix(in_oklab,var(--cf-text)_20%,transparent)]" />
          <span className="h-1 w-2/3 rounded bg-[color-mix(in_oklab,var(--cf-text)_20%,transparent)]" />
        </span>
      )}
      {click === "go" && <span className="absolute right-[34%] top-[34px] text-[12px] text-[var(--cf-text-muted)]">→</span>}
      {click === "dismiss" && <span className="absolute right-4 top-[26px] text-[16px] leading-none text-[var(--cf-text-muted)]">×</span>}
      {click === "nothing" && <span className="absolute right-4 top-[26px] text-[15px] leading-none text-[var(--cf-text-faint)]">∅</span>}
    </span>
  );
}

/** Thrown sideways and gone, or staying put. */
export function SwipePicture({ swipe }: { swipe: boolean }) {
  return (
    <span className="absolute inset-0">
      <Block className={swipe ? "cf-vis-thrown" : ""} style={{ left: "18%", top: 30, width: "56%", height: 18 }} />
      {swipe ? (
        <span className="absolute right-3 top-[30px] text-[13px] text-[var(--cf-text-muted)]">⇢</span>
      ) : (
        <MousePointer2 size={13} className="cf-vis-cursor" style={{ left: "52%", top: 40 }} />
      )}
    </span>
  );
}

/** The five tones in a palette. */
export function PalettePicture({ colors }: { colors: string[] }) {
  return (
    <span className="absolute inset-0 flex items-center justify-center gap-1.5">
      {colors.map((color, i) => (
        <span key={i} className="h-4 w-4 rounded-full shadow-[inset_0_0_0_1px_rgb(0_0_0/0.15)]" style={{ background: color }} />
      ))}
    </span>
  );
}

/** A small window with a notice at the given distance from its corner. */
export function OffsetPicture({ px }: { px: number }) {
  const at = 4 + px * 0.35;
  return (
    <span className="absolute inset-1.5 rounded border border-[var(--cf-border)] bg-[var(--cf-surface)]">
      <span className="absolute inset-x-0 bottom-0 h-[6px] rounded-b bg-[var(--cf-sunken)]" />
      <Block style={{ right: at, bottom: 6 + at, width: "46%", height: 14 }} />
      <span className="absolute border-b border-r border-dashed border-[var(--cf-accent)]" style={{ right: 0, bottom: 6, width: at, height: at }} />
    </span>
  );
}

/** Two notices at the given space between them. */
export function GapPicture({ px }: { px: number }) {
  const gap = px * 0.6;
  return (
    <span className="absolute inset-x-6 bottom-3">
      <Block style={{ position: "relative", width: "100%", height: 14 }} />
      <span className="block" style={{ height: gap }} />
      <Block style={{ position: "relative", width: "100%", height: 14 }} />
    </span>
  );
}
