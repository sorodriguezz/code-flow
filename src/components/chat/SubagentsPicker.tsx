import { useCallback, useRef, useState } from "react";
import { Check, Network } from "lucide-react";
import {
  SUBAGENT_MAX_CHOICES,
  SUBAGENT_MODEL_CHOICES,
  hasChoice,
  type ChatSubagents,
  type SubagentModelChoice,
} from "../../lib/chatSubagents";
import { useT } from "../../state/languageStore";
import { ComposerMenu } from "./ComposerMenu";
import { COMPOSER_CHIP_LABEL } from "./composerChip";

const ALIAS_LABEL: Record<Exclude<SubagentModelChoice, "inherit">, string> = {
  haiku: "Haiku",
  sonnet: "Sonnet",
  opus: "Opus",
};

/**
 * The composer's «Subagentes», beside the permissions: the model Claude's sub-agents get when
 * nothing names one and how many may run at once, for this conversation — see `lib/chatSubagents`.
 * «Como en Ajustes» in either list leaves that one to Settings. The chip shows what the conversation
 * chose, and takes the accent colour when it chose anything, so a turn that runs differently from
 * Settings is visible.
 */
export function SubagentsPicker({ value, onPick }: { value: ChatSubagents | undefined; onPick: (next: ChatSubagents) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const chosen = hasChoice(value);


  const modelLabel = (model: SubagentModelChoice) => (model === "inherit" ? t("assistant.subagents.inherit") : ALIAS_LABEL[model]);
  const maxLabel = (max: number) => (max === 0 ? t("assistant.subagents.noLimit") : String(max));
  const summary = [
    value?.model !== undefined ? modelLabel(value.model) : null,
    value?.max !== undefined ? maxLabel(value.max) : null,
  ]
    .filter((part): part is string => part !== null)
    .join(" · ");
  const title = `${t("assistant.subagents.title")}: ${summary || t("assistant.subagents.settings")} — ${t("assistant.subagents.hint")}`;

  return (
    <div className="relative shrink-0">
      <button
        ref={anchorRef}
        type="button"
        onClick={() => setOpen((was) => !was)}
        title={title}
        aria-label={`${t("assistant.subagents.title")}: ${summary || t("assistant.subagents.settings")}`}
        aria-haspopup="menu"
        aria-expanded={open}
        className={`flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-[11px] transition-colors ${
          chosen
            ? "bg-[color-mix(in_oklab,var(--cf-accent)_14%,transparent)] text-[var(--cf-accent)]"
            : "text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
        }`}
      >
        <Network size={13} />
        <span className={COMPOSER_CHIP_LABEL}>{summary || t("assistant.subagents.title")}</span>
      </button>

      <ComposerMenu anchor={anchorRef} open={open} onClose={close} width={240}>
          <p className="px-2.5 pb-0.5 pt-1 text-[10.5px] uppercase tracking-wide text-[var(--cf-text-muted)]">{t("assistant.subagents.model")}</p>
          <p className="px-2.5 pb-1 text-[10.5px] leading-snug text-[var(--cf-text-muted)]">{t("assistant.subagents.modelHint")}</p>
          <Option label={t("assistant.subagents.settings")} checked={value?.model === undefined} onPick={() => onPick({ ...value, model: undefined })} />
          {SUBAGENT_MODEL_CHOICES.map((model) => (
            <Option key={model} label={modelLabel(model)} checked={value?.model === model} onPick={() => onPick({ ...value, model })} />
          ))}
          <div className="my-1 border-t border-[var(--cf-border)]" />
          <p className="px-2.5 pb-1 pt-0.5 text-[10.5px] uppercase tracking-wide text-[var(--cf-text-muted)]">{t("assistant.subagents.max")}</p>
          <Option label={t("assistant.subagents.settings")} checked={value?.max === undefined} onPick={() => onPick({ ...value, max: undefined })} />
          <div className="flex flex-wrap gap-1 px-2.5 pb-1.5 pt-0.5">
            {SUBAGENT_MAX_CHOICES.map((max) => (
              <button
                key={max}
                type="button"
                role="menuitemradio"
                aria-checked={value?.max === max}
                onClick={() => onPick({ ...value, max })}
                className={`h-6 min-w-6 rounded-md px-1.5 text-[11.5px] tabular-nums ${
                  value?.max === max
                    ? "bg-[color-mix(in_oklab,var(--cf-accent)_14%,transparent)] text-[var(--cf-accent)]"
                    : "text-[var(--cf-text)] hover:bg-[var(--cf-surface-2)]"
                }`}
              >
                {maxLabel(max)}
              </button>
            ))}
          </div>
      </ComposerMenu>
    </div>
  );
}

function Option({ label, checked, onPick }: { label: string; checked: boolean; onPick: () => void }) {
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={checked}
      onClick={onPick}
      className="flex w-full items-center justify-between gap-2 px-2.5 py-1 text-left text-[12px] hover:bg-[var(--cf-surface-2)]"
    >
      <span>{label}</span>
      {checked && <Check size={12} className="shrink-0 text-[var(--cf-accent)]" />}
    </button>
  );
}
