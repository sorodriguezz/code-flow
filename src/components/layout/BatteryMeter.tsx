import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Leaf, Plug, Zap } from "lucide-react";
import { useT } from "../../state/languageStore";
import { useDismissOnOutside } from "../../lib/useDismissOnOutside";
import { batterySeverity, formatRunway, usePowerStore } from "../../state/powerStore";
import { usePowerSaveStore, type SaveLevel } from "../../state/powerSaveStore";
import { Segmented } from "../common/Segmented";
import { Checkbox } from "../common/Checkbox";
import type { TranslationKey } from "../../lib/i18n/translations";

const PANEL_WIDTH = 300;

/** The colour of the icon at each severity. Same three as the AI limits beside it, so one glance
 * across the status bar reads by colour without having to know which widget said it. */
/** What each level does, in its own words — the panel lists the ones that apply now. Each level
 *  does everything the ones before it do. */
const SAVES: Record<Exclude<SaveLevel, 0>, TranslationKey[]> = {
  1: ["battery.save.motionMedium", "battery.save.noBlur", "battery.save.slowerReads"],
  2: ["battery.save.motionOff", "battery.save.noFetch", "battery.save.noVectorize", "battery.save.noCodi", "battery.save.noMeetings", "battery.save.noInline", "battery.save.idleModels"],
  3: ["battery.save.stopModels", "battery.save.lspIdle", "battery.save.noWebgl", "battery.save.ciOnOpen"],
};

const TINT: Record<ReturnType<typeof batterySeverity>, string | undefined> = {
  normal: undefined,
  low: "text-[var(--cf-warning)]",
  critical: "text-[var(--cf-danger)]",
};

/**
 * Battery level, next to the AI limits.
 *
 * **A desktop draws nothing.** No battery is not a battery at 100% — it is a machine the question
 * does not apply to, and a permanently full icon is a pixel that never changes and stops being
 * read. The backend answers `null` for it and this renders nothing at all, which also covers the
 * read failing: the honest fallback for "we could not tell" is the same as for a desktop.
 *
 * It is a plain poll, unlike the AI limits beside it, and can afford to be: reading the battery is
 * a native call with no subprocess and no network, so nothing about it costs a provider a request
 * or — on Windows — flashes a console window over the user's work.
 */
export function BatteryMeter() {
  const t = useT();
  const status = usePowerStore((s) => s.status);
  const watch = usePowerStore((s) => s.watch);
  const choice = usePowerSaveStore((s) => s.choice);
  const level = usePowerSaveStore((s) => s.level);
  const setChoice = usePowerSaveStore((s) => s.setChoice);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ bottom: number; right: number } | null>(null);

  useEffect(() => watch(), [watch]);

  const reposition = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    // Upward: this sits in a footer pinned to the bottom of the window, so there is never room
    // below it. Same geometry as the limits panel two icons along.
    setPos({ bottom: window.innerHeight - rect.top + 6, right: Math.max(8, window.innerWidth - rect.right) });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    reposition();
    const onScroll = () => reposition();
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
    };
  }, [open, reposition]);

  // The cable coming out, caught as a *transition* and not as a state. `plugged_in` being false is
  // the ordinary condition of a laptop and animating it would mean animating for ever; what is worth
  // one shot of motion is the moment it changes. `undefined` on the first reading is what keeps
  // opening the app on battery from replaying a disconnection that happened before it was running.
  const wasPluggedIn = useRef<boolean | undefined>(undefined);
  const [justUnplugged, setJustUnplugged] = useState(false);
  const pluggedIn = status?.plugged_in;

  useEffect(() => {
    if (pluggedIn === undefined) return;
    const previously = wasPluggedIn.current;
    wasPluggedIn.current = pluggedIn;
    if (previously !== true || pluggedIn) return;

    setJustUnplugged(true);
    // Cleared on a timer rather than on `animationend`: the class has to come off even when the
    // animation never ran at all, which is exactly what `prefers-reduced-motion` arranges.
    const done = setTimeout(() => setJustUnplugged(false), 700);
    return () => clearTimeout(done);
  }, [pluggedIn]);

  // The shared hook rather than a listener of this component's own, which is what this used to be:
  // it is the one that hears a press on a canvas — the diagram editor, the schema canvas — and a
  // panel left hanging over a drawing the user has gone back to is exactly the case that made it
  // shared. See `useDismissOnOutside`.
  const dismiss = useCallback(() => setOpen(false), []);
  useDismissOnOutside(open, dismiss, [panelRef, triggerRef]);

  if (!status) return null;

  const severity = batterySeverity(status.percent, status.plugged_in);
  // Floored, not rounded: 99.6% reading as 100 would claim a full battery that is not, and the
  // direction that matters here is the one it is heading in.
  const percent = Math.floor(Math.max(0, Math.min(100, status.percent)));
  const motion = motionFor(status.charging, severity, justUnplugged);

  // "Plugged in" alone would leave the reader wondering why the number is not climbing. The OS says
  // "AC attached; not charging" for this state and it is worth passing that on verbatim in spirit:
  // the cable is in, and the battery is deliberately being held where it is.
  const state = status.charging
    ? t("battery.charging")
    : status.plugged_in
      ? t(percent >= 99 ? "battery.pluggedIn" : "battery.pluggedNotCharging")
      : t("battery.onBattery");
  // The runway lives in the panel, never in the pill: there is room for one number in a status bar
  // and it is the percentage. It is also the figure the OS is least sure of — absent entirely for
  // the first minutes after a cable moves — so a pill that showed it would keep changing width.
  const runway = status.minutes_left
    ? t(status.charging ? "battery.untilFull" : "battery.remaining", {
        time: formatRunway(status.minutes_left),
      })
    : "";

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((wasOpen) => !wasOpen)}
        aria-expanded={open}
        title={level > 0 ? `${t("battery.title")} · ${t("battery.save.on", { mode: t(`battery.save.level${level}` as TranslationKey) })}` : t("battery.title")}
        className={`flex h-[22px] shrink-0 items-center gap-[5px] rounded-md px-1.5 text-[12px] tabular-nums hover:bg-[var(--cf-hover)] ${
          TINT[severity] ?? "text-[var(--cf-text-muted)]"
        }`}
      >
        {/* The number lives inside the battery and the outline is the meter (user, 2026-12-10). */}
        <BatteryGlyph percent={percent} severity={severity} className={`shrink-0 ${motion}`} />
        <span className="sr-only">{percent}%</span>
        {/* Three power states, three marks, none claiming the others: charging is the bolt, on mains
            and holding is a plug, running down is the battery alone. */}
        {status.charging ? (
          <Zap size={10} aria-hidden className="shrink-0" style={{ color: "var(--cf-accent)" }} />
        ) : (
          status.plugged_in && percent < 99 && <Plug size={10} aria-hidden className="shrink-0" />
        )}
        {/* Saving: a leaf, in the success green, so a slower app explains itself at a glance. */}
        {level > 0 && <Leaf size={12} aria-hidden className="shrink-0 text-[var(--cf-success)]" />}
      </button>

      {open &&
        pos &&
        createPortal(
          <div
            ref={panelRef}
            style={{ bottom: pos.bottom, right: pos.right, width: PANEL_WIDTH }}
            className="cf-fade-in fixed z-[60] overflow-hidden rounded-lg border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] px-3 py-2.5 shadow-[var(--cf-shadow)]"
          >
            <div className="flex items-baseline gap-1.5">
              <span className="min-w-0 flex-1 truncate text-[12px] font-semibold">{t("battery.title")}</span>
              <span className={`shrink-0 text-[12px] font-semibold tabular-nums ${TINT[severity] ?? ""}`}>
                {percent}%
              </span>
            </div>
            <p className="mt-0.5 text-[11px] leading-snug text-[var(--cf-text-muted)]">{state}</p>

            {/* The estimate, which is the whole reason this panel exists — and the one number the
                OS refuses to give for minutes after a cable moves, or whenever it is plugged in and
                deliberately not charging. Saying so is better than an empty row: the reader is
                looking for a figure and needs to know nobody is withholding it on purpose. */}
            <p className="mt-2 border-t border-[var(--cf-border)] pt-2 text-[11px] leading-snug text-[var(--cf-text)]">
              {runway || t("battery.noEstimate")}
            </p>

            {/* Battery saving (user, 2026-10-23). Automatic follows the battery; a level picked by
                hand stays until changed. */}
            <div className="mt-2 border-t border-[var(--cf-border)] pt-2">
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 text-[12px] font-semibold">{t("battery.save.title")}</span>
                <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--cf-text-muted)]">
                  <Checkbox checked={choice === "auto"} onChange={(on) => void setChoice(on ? "auto" : level)} />
                  {t("battery.save.auto")}
                </label>
              </div>
              <Segmented
                className="mt-1.5"
                size="sm"
                full
                layoutId="cf-battery-save"
                ariaLabel={t("battery.save.title")}
                value={String(level) as "0" | "1" | "2" | "3"}
                onChange={(value) => void setChoice(Number(value) as SaveLevel)}
                options={([0, 1, 2, 3] as const).map((n) => ({
                  value: String(n) as "0" | "1" | "2" | "3",
                  label: t(`battery.save.level${n}` as TranslationKey),
                }))}
              />
              <p className="mt-1.5 text-[10.5px] leading-snug text-[var(--cf-text-muted)]">
                {choice === "auto" ? t("battery.save.autoHint") : t("battery.save.manualHint")}
              </p>
              {level > 0 && (
                <ul className="mt-1.5 space-y-0.5 text-[11px] leading-snug text-[var(--cf-text)]">
                  {([1, 2, 3] as const)
                    .filter((n) => n <= level)
                    .flatMap((n) => SAVES[n])
                    // Fuerte's «sin animaciones» says more than Ligero's «como máximo Media».
                    .filter((key) => !(level >= 2 && key === "battery.save.motionMedium"))
                    .map((key) => (
                      <li key={key} className="flex gap-1.5">
                        <span aria-hidden className="text-[var(--cf-success)]">·</span>
                        {t(key)}
                      </li>
                    ))}
                </ul>
              )}
              {level > 0 && <p className="mt-1.5 text-[10.5px] leading-snug text-[var(--cf-text-muted)]">{t("battery.save.yours")}</p>}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

/** Half the height of a digit, as a share of the font size (the system UI fonts' cap height is ~0.7).
 *  Only the first frame's guess: `useInkBox` replaces it with the digits' measured ink. */
const DIGIT_HALF_CAP = 0.355;

// The battery body, in a 31×16 box drawn at 1:1 (user, 2026-12-11, option A of the mock-up: «la
// cápsula ajustada»): the outline hugs the number — wider than tall, a thin stroke, a short nub —
// so the digits can be 11px, near their 12px neighbours, without the icon reading heavier.
const BOX = { w: 31, h: 16 };
const BODY = { x: 0.75, y: 0.75, w: 27, h: 14.5, r: 4.5 };
const DIGITS_PX = 11;
/** "100" is a digit wider than the body holds at 11px. */
const DIGITS_PX_FULL = 9.5;

/** The two halves of the outline, both from the middle of the left side to the middle of the right
 *  one — one over the top, one under the bottom — so the stroke fills left to right on both edges
 *  at once, the way the charge sits inside a battery. */
function outlineHalves(): [string, string] {
  const { x, y, w, h, r } = BODY;
  const mid = y + h / 2;
  return [
    `M${x},${mid} V${y + r} A${r},${r} 0 0 1 ${x + r},${y} H${x + w - r} A${r},${r} 0 0 1 ${x + w},${y + r} V${mid}`,
    `M${x},${mid} V${y + h - r} A${r},${r} 0 0 0 ${x + r},${y + h} H${x + w - r} A${r},${r} 0 0 0 ${x + w},${y + h - r} V${mid}`,
  ];
}
const HALVES = outlineHalves();

/** The meter's colour: the accent, unless the battery is low enough that the warning matters more. */
const METER: Record<ReturnType<typeof batterySeverity>, string> = {
  normal: "var(--cf-accent)",
  low: "var(--cf-warning)",
  critical: "var(--cf-danger)",
};

let measureCanvas: HTMLCanvasElement | null = null;

/**
 * Where to put the text so its INK — not its em box, not its advance — sits in the middle of the
 * body (user, 2026-12-11: «que el número se vea centrado al icono»). `text-anchor: middle` centres
 * the advance, which leaves a "1" visibly off to one side, and any baseline rule centres the em
 * box, which carries the descender space and draws digits low. So the digits are measured in the
 * face the page actually uses, at the size drawn, and placed from their own bounds; measured again
 * once the webfonts have loaded, as the first pass may have seen the fallback face.
 */
function useInkBox(textRef: React.RefObject<SVGTextElement | null>, text: string, fontSize: number) {
  const [ink, setInk] = useState<{ left: number; right: number; ascent: number; descent: number } | null>(null);
  useLayoutEffect(() => {
    let live = true;
    const measure = () => {
      const el = textRef.current;
      if (!el || !live) return;
      measureCanvas ??= document.createElement("canvas");
      const ctx = measureCanvas.getContext("2d");
      if (!ctx) return;
      const style = getComputedStyle(el);
      ctx.font = `${style.fontWeight} ${fontSize}px ${style.fontFamily}`;
      const m = ctx.measureText(text);
      setInk({
        left: m.actualBoundingBoxLeft,
        right: m.actualBoundingBoxRight,
        ascent: m.actualBoundingBoxAscent,
        descent: m.actualBoundingBoxDescent,
      });
    };
    measure();
    void document.fonts?.ready.then(measure);
    return () => {
      live = false;
    };
  }, [textRef, text, fontSize]);
  return ink;
}

/**
 * The battery with its percentage written inside, and the outline painted in the accent up to the
 * same percentage; the rest of the outline stays as a grey track. At 99 % and over the nub lights
 * too. `stroke="var(--cf-accent)"` is an attribute on purpose: it is what the neon rule matches.
 */
function BatteryGlyph({
  percent,
  severity,
  className,
}: {
  percent: number;
  severity: ReturnType<typeof batterySeverity>;
  className?: string;
}) {
  const colour = METER[severity];
  const full = percent >= 99;
  const { x, y, w, h } = BODY;
  const fontSize = percent === 100 ? DIGITS_PX_FULL : DIGITS_PX;
  const label = String(percent);
  const textRef = useRef<SVGTextElement>(null);
  const ink = useInkBox(textRef, label, fontSize);
  const cx = x + w / 2;
  const cy = y + h / 2;
  // Measured: the ink's own middle on the body's middle. Until then, the old estimate.
  const tx = ink ? cx - (ink.right - ink.left) / 2 : cx;
  const ty = ink ? cy + (ink.ascent - ink.descent) / 2 : cy + DIGIT_HALF_CAP * fontSize;
  const glowId = `cf-battery-glow-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const meter = (key: string) =>
    percent > 0 &&
    HALVES.map((d) => (
      <path
        key={`${key}${d}`}
        d={d}
        fill="none"
        stroke={colour}
        strokeWidth={1.3}
        strokeLinecap="round"
        pathLength={100}
        strokeDasharray={`${percent} 100`}
        className="cf-battery-meter"
      />
    ));
  const nub = (key: string, lit: boolean) => (
    <rect key={key} x={x + w + 1} y={cy - 2.6} width={1.8} height={5.2} rx={0.9} fill={lit ? colour : "var(--cf-border-strong)"} className="cf-battery-meter" />
  );
  return (
    <svg width={BOX.w} height={BOX.h} viewBox={`0 0 ${BOX.w} ${BOX.h}`} aria-hidden className={className} style={{ overflow: "visible" }}>
      {/* The neon, as the rail's limit rings have it (user, 2026-12-11: «tengo el neón al máximo y no
          le afecta tanto»): the generic icon drop-shadow is one short blur, next to nothing on a
          1.3px line. A blurred copy of the meter — a near and a far blur, the near one twice — laid
          under the crisp line, never the line through a filter (that drew it soft over the glass).
          Hidden unless the neon accent is on; its strength follows the brightness slider. */}
      <defs>
        <filter id={glowId} x="-60%" y="-100%" width="220%" height="300%">
          <feGaussianBlur in="SourceGraphic" stdDeviation="1" result="near" />
          <feGaussianBlur in="SourceGraphic" stdDeviation="2.6" result="far" />
          <feMerge>
            <feMergeNode in="far" />
            <feMergeNode in="near" />
            <feMergeNode in="near" />
          </feMerge>
        </filter>
        {/* Over the see-through window: no far halo (it smears over the desktop), the near blur
            doubled instead, so the line still reads as lit. */}
        <filter id={`${glowId}-soft`} x="-60%" y="-100%" width="220%" height="300%">
          <feGaussianBlur in="SourceGraphic" stdDeviation="1" result="near" />
          <feMerge>
            <feMergeNode in="near" />
            <feMergeNode in="near" />
          </feMerge>
        </filter>
      </defs>
      <g
        className="cf-battery-glow"
        style={{ "--cf-battery-glow": `url(#${glowId})`, "--cf-battery-glow-soft": `url(#${glowId}-soft)` } as CSSProperties}
      >
        {meter("g")}
        {full && nub("gn", true)}
      </g>
      {HALVES.map((d) => (
        <path key={`t${d}`} d={d} fill="none" stroke="var(--cf-border-strong)" strokeWidth={1.1} />
      ))}
      {meter("m")}
      {nub("n", full)}
      {/* Proportional digits, as the canvas measured them: tabular figures would space them
          differently from the measurement, and the width never moves the icon anyway — the ink is
          centred, whatever the number. */}
      <text
        ref={textRef}
        x={tx}
        y={ty}
        textAnchor={ink ? "start" : "middle"}
        fontSize={fontSize}
        fontWeight={650}
        fill="currentColor"
      >
        {label}
      </text>
    </svg>
  );
}

/** Which of the four animations the icon is wearing, if any.
 *
 * They are mutually exclusive and the order is the priority. The one-shot disconnection wins
 * outright: it is the only one describing something that just *happened* rather than a condition
 * that is merely true, and a level warning has the rest of the battery's life to be seen. Charging
 * comes next because a machine filling up is not running out however low it is — animating alarm
 * over a battery that is being fixed is how a widget teaches people to ignore it.
 *
 * `severity` is already plug-aware (`batterySeverity` returns `normal` on mains), so nothing here
 * has to re-check the cable.
 */
function motionFor(
  charging: boolean,
  severity: ReturnType<typeof batterySeverity>,
  justUnplugged: boolean,
): string {
  if (justUnplugged) return "cf-battery-unplug";
  if (charging) return "cf-battery-charge";
  if (severity === "critical") return "cf-battery-alarm";
  if (severity === "low") return "cf-battery-breath";
  return "";
}
