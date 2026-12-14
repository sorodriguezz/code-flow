import { useEffect, useRef, useState } from "react";
import { ChevronDown, Coins, Gauge, Loader2, Pin, ScanText, Shrink, Undo2 } from "lucide-react";
import {
  CONTEXT_FULL_AT,
  CONTEXT_WARN_AT,
  contextFraction,
  contextSplit,
  formatTokens,
} from "../../lib/contextWindow";
import { useLocale } from "./chatChrome";
import { useT } from "../../state/languageStore";
import { usePreferencesStore } from "../../state/preferencesStore";
import { useChatPinsStore } from "../../state/chatPinsStore";
import { SentTurnDialog } from "./SentTurnDialog";
import { COMPOSER_ICON, composerTrigger } from "./composerChip";

/** What the meter is drawn from. Assembled by `ChatView`, which is the only place that has both
 *  the conversation row and its transcript. */
export interface ContextReading {
  /** Tokens in front of the model — measured when `measured`, estimated otherwise. */
  tokens: number;
  /** Whether {@link tokens} came from the engine's own report rather than from counting characters.
   *  Drawn differently, and the difference is the point — see `lib/contextWindow`. */
  measured: boolean;
  /**
   * A measurement that is no longer this turn's: the last turn ran and reported nothing, so what
   * is shown was measured before it and does not include whatever has been said since.
   *
   * It is kept rather than discarded — the previous turn's figure beats no figure at all — but it
   * is drawn as an approximation, because presenting a frozen number as exact is what made the
   * meter look broken on every engine but Claude.
   */
  stale?: boolean;
  /** What the transcript alone accounts for, when it is known. Only used to split a measurement
   *  into the conversation and the engine's own overhead — see `contextSplit`. */
  conversationTokens?: number;
  /** The model's window, or `null` when this app does not know it. `null` means no bar and no
   *  percentage, ever. */
  window: number | null;
  /** Whether the next turn continues the engine's session or opens a fresh one and replays. */
  resumes: boolean;
  /** How many turns are already covered by a summary, or `0` on an uncompacted thread. */
  compactedTurns: number;
  /** Whether a turn on this conversation would compact it by itself before running. Narrower than
   *  "the setting is on" — see where it is computed, in `ChatView`. */
  autoCompacts: boolean;
  /** The summary itself, so the panel can show it. The user is entitled to read the thing the
   *  engine will be told their conversation said. */
  summary: string;
  compacting: boolean;
  /** The conversation, as the backend files its turns: opens «Ver lo enviado» (`SentTurnDialog`).
   *  Absent where there is no turn of the kind to show. */
  sentKey?: string;
  /** Absent where the surface has no way to compact — the repository chat on an engine without a
   *  `/compact` of its own. The button and its hint are left out rather than shown dead. */
  onCompact?: () => void;
  onUncompact: () => void;
}

/** The ring. A twelve-pixel donut rather than a bar, because it has to sit in a row of 28px square
 *  controls without being the widest thing in it. */
function Ring({ fraction, tone }: { fraction: number; tone: string }) {
  const r = 5;
  const circumference = 2 * Math.PI * r;
  return (
    <svg width={COMPOSER_ICON.size} height={COMPOSER_ICON.size} viewBox="0 0 14 14" className="shrink-0">
      <circle cx="7" cy="7" r={r} fill="none" strokeWidth="2" className="stroke-current opacity-20" />
      <circle
        cx="7"
        cy="7"
        r={r}
        fill="none"
        strokeWidth="2"
        strokeLinecap="round"
        // From twelve o'clock, clockwise, which is the only direction a gauge reads in.
        transform="rotate(-90 7 7)"
        strokeDasharray={`${circumference * fraction} ${circumference}`}
        style={{ stroke: tone }}
      />
    </svg>
  );
}

/**
 * How full the model's context is, and the one button that does something about it.
 *
 * # Why a chat client needs this at all
 *
 * Every conversation here grows until it stops working, and the failure is silent in both of the
 * ways it can happen. A resuming engine fills its window inside the CLI, where this app cannot see;
 * a replaying one is truncated by `REPLAY_CHAR_BUDGET`, which drops the oldest turns *without
 * telling anyone*. Either way the first symptom is a model that has quietly forgotten the beginning
 * of the conversation and answers as though it never happened — which reads as the model getting
 * worse, not as a limit being hit.
 *
 * So the number is put where the decision is made, next to the send button, and the remedy is one
 * click away from it.
 *
 * # Measured and estimated are drawn differently on purpose
 *
 * Where the engine reported its own final prompt, that is the figure, and it is exact — it includes
 * the system prompt and tool schemas, which nothing on this side can count. Everywhere else the
 * meter counts characters and says so, with a `~` the measured number does not carry. Swapping one
 * for the other silently would be the sort of lie that is only found out when a long question is
 * refused.
 *
 * # And the percentage is allowed to be absent
 *
 * The window comes from `ai::context_window_for`, which answers `null` for every model the app is
 * not sure about — including every locally-served one, since `ollama` will run a nominally-128k
 * model at 4096 and nothing in the name says so. Those get the token count and no ring. A gauge at
 * the wrong scale is worse than no gauge, and this is the exact setup where a wrong one would be
 * most confident.
 */
/** The card's width when there is room for it, and how far it keeps from the edge that clips it. */
const CARD_WIDTH = 320;
const EDGE = 8;

export function ContextMeter({ reading }: { reading: ContextReading }) {
  const t = useT();
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [showSummary, setShowSummary] = useState(false);
  const [showSent, setShowSent] = useState(false);
  // What the user pinned to this conversation (`lib/chatPins`), filed under the same key as its
  // turns. Part of what fills a new session, so the meter says it is there.
  const pinned = useChatPinsStore((s) => (reading.sentKey ? (s.byChat[reading.sentKey]?.length ?? 0) : 0));
  const box = useRef<HTMLDivElement>(null);
  /**
   * Where the card opens against its button: from the left edge by default, from the right when
   * that would run past the edge of what holds it — the meter sits at the far right of the panel's
   * composer now, and opening rightward hid most of the card (user report, 2026-11-18). Narrowed to
   * fit when even that is too wide.
   */
  const [place, setPlace] = useState<{ side: "left" | "right"; width: number }>({ side: "left", width: CARD_WIDTH });
  const toggle = () => {
    if (!open && box.current) {
      const anchor = box.current.getBoundingClientRect();
      // The sheet it sits in clips it (the AI panel is `overflow: hidden`); the window otherwise.
      const sheet = box.current.closest(".cf-sheet")?.getBoundingClientRect();
      const left = (sheet?.left ?? 0) + EDGE;
      const right = (sheet?.right ?? window.innerWidth) - EDGE;
      const fitsRight = anchor.left + CARD_WIDTH <= right;
      const side = fitsRight ? "left" : "right";
      const room = side === "left" ? right - anchor.left : anchor.right - left;
      setPlace({ side, width: Math.max(220, Math.min(CARD_WIDTH, room)) });
    }
    setOpen((v) => !v);
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const fraction = contextFraction(reading.tokens, reading.window);
  const tone =
    fraction === null || fraction < CONTEXT_WARN_AT
      ? "var(--cf-accent)"
      : fraction < CONTEXT_FULL_AT
        ? "var(--cf-warning)"
        : "var(--cf-danger)";
  const ringTone = fraction !== null && fraction >= CONTEXT_WARN_AT ? tone : "currentColor";
  const count = formatTokens(reading.tokens, locale);
  // A measurement from an earlier turn is an approximation of this one, and wears the same `~` an
  // estimate does: whatever has been said since it was taken is not in it.
  const exact = reading.measured && !reading.stale;
  const shown = exact ? count : `~${count}`;
  const split = reading.stale ? null : contextSplit(reading.measured ? reading.tokens : null, reading.conversationTokens ?? 0);
  /** The user's own compaction line, in thousands; `0` is none. Global, like the switch it sits
   *  beside in Settings — a per-conversation line would be one more thing to forget was set. */
  const thresholdK = usePreferencesStore((s) => s.chatCompactThresholdK);
  const setThresholdK = usePreferencesStore((s) => s.setChatCompactThresholdK);
  const [thresholdDraft, setThresholdDraft] = useState<string | null>(null);
  const commitThreshold = () => {
    if (thresholdDraft === null) return;
    void setThresholdK(Number(thresholdDraft));
    setThresholdDraft(null);
  };
  const thresholdTokens = thresholdK * 1000;
  /** Where the line falls on the bar, when there is a bar and the line is inside it. */
  const thresholdAt =
    thresholdK > 0 && reading.window && thresholdTokens < reading.window ? thresholdTokens / reading.window : null;
  /** A line below what the CLI carries on its own would compact after every single answer. */
  const thresholdTooLow = thresholdK > 0 && split !== null && thresholdTokens <= split.overhead;

  return (
    <div ref={box} className="relative">
      <button
        type="button"
        onClick={toggle}
        title={t("chat.contextTitle")}
        aria-expanded={open}
        className={`${composerTrigger(open)} tabular-nums`}
      >
        {reading.compacting ? (
          <Loader2 {...COMPOSER_ICON} className="shrink-0 animate-spin" />
        ) : fraction === null ? (
          // No window, no ring. The icon still says "this is about size" without drawing a
          // proportion nobody can stand behind.
          <Gauge {...COMPOSER_ICON} className="shrink-0" />
        ) : (
          <Ring fraction={fraction} tone={ringTone} />
        )}
        {shown}
      </button>

      {open && (
        <div
          style={{ width: place.width }}
          className={`absolute bottom-9 ${place.side === "left" ? "left-0" : "right-0"} z-30 rounded-xl border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] p-3 text-[12px] shadow-[var(--cf-shadow)]`}
        >
          <p className="mb-2 text-[11px] font-semibold text-[var(--cf-text)]">
            {t("chat.contextTitle")}
          </p>

          <p className="flex items-baseline gap-1.5">
            <span className="text-[18px] font-semibold tabular-nums text-[var(--cf-text)]">
              {shown}
            </span>
            <span className="text-[11px] text-[var(--cf-text-muted)]">
              {reading.window
                ? t("chat.contextOfWindow", {
                    total: formatTokens(reading.window, locale),
                    percent: Math.round((fraction ?? 0) * 100),
                  })
                : t("chat.contextTokensLabel")}
            </span>
          </p>

          {/* One bar, in two parts when the measurement can be split: the conversation, and the
              CLI's own furniture around it — the part compacting can shrink and the part it can't.
              The tick is the user's threshold, so "how far until it compacts" is read off the bar. */}
          {fraction !== null && reading.window && (
            <div className="relative mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--cf-press)]">
              {split ? (
                <div className="flex h-full">
                  <div
                    className="h-full transition-[width]"
                    style={{ width: `${Math.max(1, (split.overhead / reading.window) * 100)}%`, background: tone, opacity: 0.45 }}
                  />
                  <div
                    className="h-full transition-[width]"
                    style={{ width: `${Math.max(1, (split.conversation / reading.window) * 100)}%`, background: tone }}
                  />
                </div>
              ) : (
                <div
                  className="h-full rounded-full transition-[width]"
                  style={{ width: `${Math.max(2, fraction * 100)}%`, background: tone }}
                />
              )}
              {thresholdAt !== null && (
                <div
                  className="absolute top-0 h-full w-[2px] bg-[var(--cf-text)]"
                  style={{ left: `calc(${thresholdAt * 100}% - 1px)` }}
                />
              )}
            </div>
          )}

          {/* The split, as a legend rather than a sentence; the sentence is its tooltip. */}
          {split && (
            <p
              className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[10px] tabular-nums text-[var(--cf-text-muted)]"
              title={t("chat.contextSplit", {
                conversation: formatTokens(split.conversation, locale),
                overhead: formatTokens(split.overhead, locale),
              })}
            >
              <span className="flex items-center gap-1">
                <span className="h-1.5 w-1.5 rounded-full" style={{ background: tone }} />
                {t("chat.contextLegendConversation")} ~{formatTokens(split.conversation, locale)}
              </span>
              <span className="flex items-center gap-1">
                <span className="h-1.5 w-1.5 rounded-full" style={{ background: tone, opacity: 0.45 }} />
                {t("chat.contextLegendOverhead")} ~{formatTokens(split.overhead, locale)}
              </span>
              {reading.window && (
                <span className="flex items-center gap-1">
                  <span className="h-1.5 w-1.5 rounded-full bg-[var(--cf-press)]" />
                  {t("chat.contextLegendFree")} {formatTokens(Math.max(0, reading.window - reading.tokens), locale)}
                </span>
              )}
            </p>
          )}

          <p className="mt-2 text-[10.5px] leading-relaxed text-[var(--cf-text-muted)]">
            {reading.stale
              ? t("chat.contextStale")
              : reading.measured
                ? t("chat.contextMeasured")
                : t("chat.contextEstimated")}
            {!reading.window && ` ${t("chat.contextUnknownWindow")}`}
          </p>

          {/* What the *next* question actually carries, which is the thing the number is about and
              is different for the two halves of this app's providers. */}
          <p className="mt-1.5 text-[10.5px] leading-relaxed text-[var(--cf-text-muted)]">
            {reading.resumes ? t("chat.contextResumes") : t("chat.contextReplays")}
          </p>

          {/* Whether anything happens without being asked. Said either way: a user who does not
              know it is on reads an unexplained extra turn as the app misbehaving, and one who
              assumes it is on when it cannot be (a resuming engine whose window is unknown) is
              relying on a protection that is not there. */}
          <p className="mt-1.5 text-[10.5px] leading-relaxed text-[var(--cf-text-muted)]">
            {reading.onCompact && thresholdK > 0
              ? t("chat.contextThresholdOn", { k: formatTokens(thresholdTokens, locale) })
              : t(reading.autoCompacts ? "chat.contextAutoOn" : "chat.contextAutoOff")}
          </p>

          {pinned > 0 && (
            <p className="mt-1.5 flex items-start gap-1.5 text-[10.5px] leading-relaxed text-[var(--cf-text-muted)]">
              <Pin size={10} className="mt-[3px] shrink-0 text-[var(--cf-accent)]" />
              <span>
                <span className="text-[var(--cf-text)]">{t("chatPins.meter", { n: String(pinned) })}</span> — {t("chatPins.meterHint")}
              </span>
            </p>
          )}

          {/* The other half of "how full": what the app itself put there, block by block. */}
          {reading.sentKey && (
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setShowSent(true);
              }}
              title={t("chat.sent.openHint")}
              className="mt-2 flex w-full items-center gap-2 rounded-lg border border-[var(--cf-border)] px-2.5 py-1.5 text-left text-[12px] transition-colors hover:border-[var(--cf-accent)]"
            >
              <ScanText size={12} className="shrink-0 text-[var(--cf-text-muted)]" />
              <span className="flex-1">{t("chat.sent.open")}</span>
            </button>
          )}

          <div className="my-2.5 h-px bg-[var(--cf-border)]" />

          {reading.compactedTurns > 0 && (
            <div className="mb-2">
              <p className="text-[11px] text-[var(--cf-text)]">
                {t("chat.contextCompacted", { n: reading.compactedTurns })}
              </p>
              <div className="mt-1 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowSummary((v) => !v)}
                  className="flex items-center gap-0.5 text-[10.5px] text-[var(--cf-accent)] hover:underline"
                >
                  <ChevronDown
                    size={10}
                    className={`transition-transform ${showSummary ? "rotate-180" : ""}`}
                  />
                  {t(showSummary ? "chat.contextHideSummary" : "chat.contextShowSummary")}
                </button>
                <button
                  type="button"
                  onClick={() => reading.onUncompact()}
                  className="flex items-center gap-1 text-[10.5px] text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]"
                >
                  <Undo2 size={10} />
                  {t("chat.contextUncompact")}
                </button>
              </div>
              {showSummary && (
                // `whitespace-pre-wrap` and a scroll box: this is prose the model wrote, it can run
                // to several paragraphs, and it must be readable in full rather than elided — the
                // whole reason it is here is so the user can check what was kept.
                <p className="mt-1.5 max-h-40 overflow-y-auto whitespace-pre-wrap rounded-lg bg-[var(--cf-hover)] p-2 text-[10.5px] leading-relaxed text-[var(--cf-text-muted)]">
                  {reading.summary}
                </p>
              )}
            </div>
          )}

          {reading.onCompact && (
            <>
              <button
                type="button"
                onClick={() => reading.onCompact?.()}
                disabled={reading.compacting}
                className="flex w-full items-center gap-2 rounded-lg border border-[var(--cf-border)] px-2.5 py-1.5 text-left text-[12px] transition-colors hover:border-[var(--cf-accent)] disabled:opacity-50"
              >
                {reading.compacting ? (
                  <Loader2 size={12} className="shrink-0 animate-spin" />
                ) : (
                  <Shrink size={12} className="shrink-0 text-[var(--cf-text-muted)]" />
                )}
                <span className="flex-1">
                  {t(reading.compacting ? "chat.contextCompacting" : "chat.contextCompact")}
                </span>
                {/* The same coin the regenerate and branch buttons carry, and for the same reason:
                    this one looks like a local tidy-up and is in fact a full turn against the engine. */}
                {!reading.compacting && <Coins size={10} className="shrink-0 text-[var(--cf-text-muted)]" />}
              </button>
              <p className="mt-1 text-[10.5px] leading-relaxed text-[var(--cf-text-muted)]">
                {t("chat.contextCompactHint")}
              </p>

              {/* The user's own line. `0` is none, and is the default: compacting costs a turn and
                  breaks the prompt cache, so it is never done on the app's say-so below the
                  backstop — only where somebody decided the size was worth paying to cut. */}
              <label className="mt-2.5 flex items-center gap-1.5 text-[11px] text-[var(--cf-text)]">
                <span className="flex-1">{t("chat.contextThresholdLabel")}</span>
                <input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  step={10}
                  value={thresholdDraft ?? String(thresholdK)}
                  onChange={(event) => setThresholdDraft(event.target.value)}
                  onBlur={commitThreshold}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      commitThreshold();
                    }
                  }}
                  aria-label={t("chat.contextThresholdLabel")}
                  className="h-6 w-16 rounded-md border border-[var(--cf-border)] bg-[var(--cf-surface)] px-1.5 text-right text-[11px] tabular-nums outline-none focus:border-[var(--cf-accent)]"
                />
                <span className="text-[var(--cf-text-muted)]">K</span>
              </label>
              <p className="mt-1 text-[10.5px] leading-relaxed text-[var(--cf-text-muted)]">
                {t("chat.contextThresholdHint")}
              </p>
              {thresholdTooLow && split && (
                <p className="mt-1 text-[10.5px] leading-relaxed text-[var(--cf-warning)]">
                  {t("chat.contextThresholdTooLow", { overhead: formatTokens(split.overhead, locale) })}
                </p>
              )}
            </>
          )}
        </div>
      )}
      {showSent && reading.sentKey && <SentTurnDialog conversationId={reading.sentKey} onClose={() => setShowSent(false)} />}
    </div>
  );
}
