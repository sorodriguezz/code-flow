import { useState } from "react";
import { Check, ChevronDown, GitFork, Minus, Plus, Scale } from "lucide-react";
import { buttonClass } from "../../common/Button";
import { chipClass } from "../../common/recipes";
import { chosenAlternative, type ChatAlternatives, type Level } from "../../../lib/chatAlternatives";
import { useT } from "../../../state/languageStore";
import { useChatIterationContext } from "./context";
import { CARD } from "./PlanCard";

const EFFORT_TONE: Record<Level, "ok" | "warn" | "bad"> = { low: "ok", medium: "warn", high: "bad" };

/**
 * The alternatives an answer ends with (`lib/chatAlternatives`), side by side: what each gives, what
 * it costs, and which one the model would take. Only the latest answer's can be chosen from; an
 * earlier one's fold into a line that says which was.
 */
export function AlternativesCard({ alternatives, open: answerable, answeredWith, asked }: { alternatives: ChatAlternatives; open: boolean; answeredWith?: string; asked: string }) {
  const t = useT();
  const chat = useChatIterationContext();
  const live = answerable && chat !== null;
  const chosen = chosenAlternative(alternatives, answeredWith);
  const [unfolded, setUnfolded] = useState(false);
  const open = live || chat === null || unfolded;
  const levels = { low: t("iterate.alt.low"), medium: t("iterate.alt.medium"), high: t("iterate.alt.high") };
  const title = alternatives.question || t("iterate.alt.title");
  return (
    <section className={CARD} aria-label={title}>
      <button
        type="button"
        aria-expanded={open}
        disabled={live || chat === null}
        onClick={() => setUnfolded((v) => !v)}
        className="flex w-full min-w-0 items-start gap-1.5 px-2.5 py-1.5 text-left enabled:hover:bg-[var(--cf-hover)]"
      >
        <Scale size={13} className="mt-0.5 shrink-0 text-[var(--cf-accent)]" />
        <span className="min-w-0 flex-1 font-semibold leading-snug text-[var(--cf-text)] [overflow-wrap:anywhere]">{title}</span>
        {!live && chosen >= 0 && (
          <span className="inline-flex min-w-0 max-w-[50%] items-center gap-1 text-[11.5px] text-[var(--cf-success)]">
            <Check size={11} className="shrink-0" />
            <span className="truncate">{alternatives.options[chosen].title}</span>
          </span>
        )}
        {!live && chat !== null && <ChevronDown size={11} className={`mt-1 shrink-0 text-[var(--cf-text-muted)] transition-transform ${open ? "rotate-180" : ""}`} />}
      </button>
      {open && (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,210px),1fr))] gap-2 border-t border-[var(--cf-border)] p-2.5">
          {alternatives.options.map((option, i) => (
            <div
              key={`${i}-${option.title}`}
              className={`flex min-w-0 flex-col gap-1.5 rounded-lg p-2.5 ${
                option.recommended || i === chosen ? "bg-[var(--cf-accent-soft)] shadow-[inset_0_0_0_1px_var(--cf-accent)]" : "shadow-[inset_0_0_0_1px_var(--cf-border)]"
              }`}
            >
              <p className="font-semibold leading-snug text-[var(--cf-text)] [overflow-wrap:anywhere]">{option.title}</p>
              {(option.recommended || option.effort || option.risk) && (
                <p className="flex flex-wrap gap-1">
                  {option.recommended && <span className={chipClass("accent")}>{t("iterate.alt.recommended")}</span>}
                  {option.effort && <span className={chipClass(EFFORT_TONE[option.effort])}>{t("iterate.alt.effort", { level: levels[option.effort] })}</span>}
                  {option.risk && <span className={chipClass(EFFORT_TONE[option.risk])}>{t("iterate.alt.risk", { level: levels[option.risk] })}</span>}
                </p>
              )}
              {option.summary && <p className="select-text text-[12px] leading-snug text-[var(--cf-text-muted)] [overflow-wrap:anywhere]">{option.summary}</p>}
              <ul className="flex-1 select-text space-y-0.5 text-[12px] leading-snug text-[var(--cf-text)] [overflow-wrap:anywhere]">
                {option.pros.map((pro) => (
                  <li key={`+${pro}`} className="flex gap-1.5">
                    <Plus size={11} aria-label={t("iterate.alt.pro")} className="mt-[3px] shrink-0 text-[var(--cf-success)]" />
                    <span className="min-w-0">{pro}</span>
                  </li>
                ))}
                {option.cons.map((con) => (
                  <li key={`-${con}`} className="flex gap-1.5">
                    <Minus size={11} aria-label={t("iterate.alt.con")} className="mt-[3px] shrink-0 text-[var(--cf-danger)]" />
                    <span className="min-w-0">{con}</span>
                  </li>
                ))}
              </ul>
              {live && (
                <button type="button" onClick={() => chat.choose(alternatives, i)} className={buttonClass({ variant: option.recommended ? "primary" : "secondary", size: "sm", className: "mt-0.5 w-full" })}>
                  {t("iterate.alt.choose")}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {live && (
        <div className="flex flex-wrap items-center gap-1.5 px-2.5 pb-2.5">
          <button type="button" onClick={() => chat.tryTwo(alternatives, asked)} title={t("iterate.try.hint")} className={buttonClass({ size: "sm" })}>
            <GitFork size={11} />
            {t("iterate.try.open")}
          </button>
          <span className="text-[11px] text-[var(--cf-text-faint)]">{t("iterate.alt.orWrite")}</span>
        </div>
      )}
    </section>
  );
}
