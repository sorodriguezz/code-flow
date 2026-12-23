import { Fragment, useState } from "react";
import { Check } from "lucide-react";
import { Checkbox } from "../common/Checkbox";
import { ThinkingOrb } from "../common/ThinkingOrb";
import { OFFERED_DESIGNS, THINKING_DESIGNS, THINKING_HEADS, type EarlierDesign } from "../../lib/thinkingDesigns";
import type { ThinkingActivity } from "../../lib/thinking/activity";
import { useThinkingDesignStore } from "../../state/thinkingDesignStore";
import { useT } from "../../state/languageStore";
import { AGENT_COLORS, COLOR_NAMES } from "../../lib/agents/agentColors";
import type { HeadName } from "../../lib/visi/core/parts/heads.ts";
import { useLanguageStore } from "../../state/languageStore";
import { ThinkingHead } from "../common/ThinkingHead";
import { onRadioKeys } from "./settingsNav";

/**
 * The look of the "a model is thinking" mark: the heads, and the few earlier characters still offered (`OFFERED_DESIGNS`),
 * in one grid. The state above it is what every tile previews. Choosing is instant and for every window
 * (`thinkingDesignStore`). The colour is the heads'; the accessories, the characters'.
 */

/** What a head can be seen doing: every one of its gestures is its own. */
const HEAD_PREVIEWS = {
  think: { phase: "think" },
  read: { phase: "read" },
  search: { phase: "search" },
  work: { phase: "edit" },
  run: { phase: "run" },
  delegate: { phase: "delegate" },
  write: { phase: "write" },
  speak: { phase: "speak" },
  listen: { phase: "listen" },
  ask: { cue: { kind: "ask", at: 0 } },
  wake: { cue: { kind: "wake", at: 0 } },
  quiet: { quiet: true },
  stop: { stopping: true },
  done: { done: true },
  failed: { failed: true },
} satisfies Record<string, ThinkingActivity>;
type HeadPreview = keyof typeof HEAD_PREVIEWS;
/** Played once: pointing at a head plays it again. */
const ONCE: readonly HeadPreview[] = ["wake", "stop", "done", "failed"];

const TILE = "rounded-lg transition-[box-shadow,background-color] duration-100";
const PICKED = "shadow-[0_0_0_2px_var(--cf-accent)]";
const UNPICKED = "shadow-[0_0_0_1px_var(--cf-border-strong)] hover:bg-[var(--cf-hover)]";

export function ThinkingDesignSettings() {
  const t = useT();
  const spanish = useLanguageStore((s) => s.language) === "es";
  const { design, head, headColor, accessories, setHead, setHeadColor, setDesign, setAccessories } = useThinkingDesignStore();
  const [preview, setPreview] = useState<HeadPreview>("think");
  const [replays, setReplays] = useState<Partial<Record<HeadName | EarlierDesign, number>>>({});
  const again = (id: HeadName | EarlierDesign) => {
    if (ONCE.includes(preview)) setReplays((was) => ({ ...was, [id]: (was[id] ?? 0) + 1 }));
  };
  const tiles = [
    ...THINKING_HEADS.map(({ id, labelKey }) => ({
      id,
      labelKey,
      selected: design === "head" && id === head,
      pick: () => {
        if (id !== head) void setHead(id);
        if (design !== "head") void setDesign("head");
      },
      mark: <ThinkingHead size="lg" inline seat="work" head={id} activity={HEAD_PREVIEWS[preview]} />,
    })),
    ...THINKING_DESIGNS.filter(({ id }) => OFFERED_DESIGNS.includes(id)).map(({ id, labelKey }) => ({
      id,
      labelKey,
      selected: id === design,
      pick: () => {
        if (id !== design) void setDesign(id);
      },
      mark: <ThinkingOrb size="lg" design={id} activity={HEAD_PREVIEWS[preview]} />,
    })),
  ];
  const colors = [null, ...AGENT_COLORS];
  return (
    <div className="@container">
      <p className="mb-3 text-[12px] leading-snug text-[var(--cf-text-muted)]">{t("settings.thinkingHeadHint")}</p>
      {/* Wrapping, not one long bar: with fifteen of them a bar hides the last ones. */}
      <div role="group" aria-label={t("settings.thinkingPreview")} className="mb-3 flex flex-wrap gap-1">
        {(Object.keys(HEAD_PREVIEWS) as HeadPreview[]).map((value) => (
          <button
            key={value}
            type="button"
            aria-pressed={value === preview}
            onClick={() => setPreview(value)}
            className={`h-6 rounded-md px-2 text-[12px] ${
              value === preview
                ? "bg-[var(--cf-accent-soft)] font-medium text-[var(--cf-accent)]"
                : "text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
            }`}
          >
            {t(`settings.thinkingState.${value}`)}
          </button>
        ))}
      </div>
      <div role="radiogroup" aria-label={t("settings.thinkingTitle")} onKeyDown={onRadioKeys} className="grid grid-cols-2 gap-2.5 p-0.5 @[520px]:grid-cols-4">
        {tiles.map(({ id, labelKey, selected, pick, mark }) => {
          return (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={selected}
              tabIndex={selected ? 0 : -1}
              onClick={pick}
              onPointerEnter={() => again(id)}
              onFocus={() => again(id)}
              className={`flex flex-col gap-2 p-2 text-left ${TILE} ${selected ? PICKED : UNPICKED}`}
            >
              <span aria-hidden className="flex h-[76px] items-center justify-center rounded-md bg-[var(--cf-sunken)]">
                <Fragment key={`${preview}-${replays[id] ?? 0}`}>{mark}</Fragment>
              </span>
              <span className={`flex items-center gap-2 px-0.5 text-[13px] font-medium ${selected ? "text-[var(--cf-text)]" : "text-[var(--cf-text-muted)]"}`}>
                <span className="min-w-0 flex-1 break-words">{t(labelKey)}</span>
                {selected && <Check size={13} className="shrink-0 text-[var(--cf-accent)]" />}
              </span>
            </button>
          );
        })}
      </div>
      {design === "head" ? (
      <>
      <p className="mb-1.5 mt-4 text-[13px] font-medium text-[var(--cf-text)]">{t("settings.thinkingHeadColor")}</p>
      <div role="radiogroup" aria-label={t("settings.thinkingHeadColor")} onKeyDown={onRadioKeys} className="flex flex-wrap items-center gap-2 p-1">
        {colors.map((color) => {
          const selected = color === headColor;
          const name = color ? COLOR_NAMES[color][spanish ? 0 : 1] : t("settings.thinkingHeadAccent");
          const paint = color ? `var(--cf-agent-${color})` : "var(--cf-accent)";
          return (
            <button
              key={color ?? "accent"}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={name}
              title={name}
              tabIndex={selected ? 0 : -1}
              onClick={() => void setHeadColor(color)}
              className={color ? "grid h-7 w-7 shrink-0 place-items-center rounded-full" : `flex h-7 items-center gap-2 rounded-full pl-1.5 pr-3 text-[12px] font-medium`}
              style={{
                background: color ? paint : undefined,
                boxShadow: selected ? `0 0 0 2px var(--cf-surface), 0 0 0 4px ${paint}` : color ? undefined : "0 0 0 1px var(--cf-border-strong)",
              }}
            >
              {!color && <span aria-hidden className="h-4 w-4 rounded-full" style={{ background: paint }} />}
              {!color && name}
              {color && selected && <Check size={14} strokeWidth={3} className="text-white" />}
            </button>
          );
        })}
      </div>
      </>
      ) : (
        <label className="mt-4 flex w-fit cursor-pointer items-center gap-2 text-[13px] text-[var(--cf-text)]">
          <Checkbox checked={accessories} onChange={setAccessories} />
          {t("settings.thinkingAccessories")}
        </label>
      )}
    </div>
  );
}
