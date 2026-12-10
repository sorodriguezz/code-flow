import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Network } from "lucide-react";
import {
  CLAUDE_SUBAGENT_MODELS,
  SUBAGENT_MAX_CHOICES,
  choiceOn,
  hasChoice,
  subagentCaps,
  type ChatSubagents,
} from "../../lib/chatSubagents";
import { modelDisplayLabel } from "../../lib/aiProviders";
import { modelOptionsFor } from "../settings/modelPicker";
import { MODELS_MAX_AGE_MS, useAiModelsStore } from "../../state/aiModelsStore";
import { useT } from "../../state/languageStore";
import { ComposerMenu } from "./ComposerMenu";
import { COMPOSER_CHIP_LABEL } from "./composerChip";

const ALIAS_LABEL: Record<(typeof CLAUDE_SUBAGENT_MODELS)[number], string> = {
  haiku: "Haiku",
  sonnet: "Sonnet",
  opus: "Opus",
};

/**
 * The composer's «Subagentes», beside the permissions: whether this conversation's engine may start
 * sub-agents, the model they get when nothing names one, and how many may run at once — each only
 * where the engine has it (`subagentCaps`); an engine with none (agy) shows no selector. See
 * `lib/chatSubagents`. On Claude, «Como en Ajustes» leaves a list to Settings; on the others the
 * same row is the provider's own default. The chip shows what the conversation chose, and takes the
 * accent colour when it chose anything, so a turn that runs differently is visible.
 */
export function SubagentsPicker({
  provider,
  value,
  onPick,
}: {
  provider: string;
  value: ChatSubagents | undefined;
  onPick: (next: ChatSubagents) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const caps = subagentCaps(provider);
  const live = useAiModelsStore((s) => s.byProvider[provider]);
  const ensureModels = useAiModelsStore((s) => s.ensure);
  useEffect(() => {
    if (open && caps?.model === "provider") void ensureModels([provider], MODELS_MAX_AGE_MS);
  }, [open, caps?.model, provider, ensureModels]);
  if (!caps) return null;

  const shown = choiceOn(value, provider);
  const chosen = hasChoice(shown);
  const unchosen = caps.settings ? t("assistant.subagents.settings") : t("assistant.subagents.default");
  const models: string[] =
    caps.model === "aliases" ? [...CLAUDE_SUBAGENT_MODELS] : caps.model === "provider" ? modelOptionsFor(provider, live).map((o) => o.id) : [];
  const modelLabel = (model: string) => {
    if (model === "inherit") return t("assistant.subagents.inherit");
    if (model in ALIAS_LABEL && provider === "claude") return ALIAS_LABEL[model as keyof typeof ALIAS_LABEL];
    return modelDisplayLabel(provider, model, t);
  };
  const maxLabel = (max: number) => (max === 0 ? t("assistant.subagents.noLimit") : String(max));
  const summary = shown.off
    ? t("assistant.subagents.off")
    : [shown.model !== undefined ? modelLabel(shown.model) : null, shown.max !== undefined ? maxLabel(shown.max) : null]
        .filter((part): part is string => part !== null)
        .join(" · ");
  const title = `${t("assistant.subagents.title")}: ${summary || unchosen} — ${t("assistant.subagents.hint")}`;
  // A model is a model of this provider: the conversation's other choices stay as they are.
  const pickModel = (model: string | undefined) =>
    onPick({ ...value, model, modelProvider: model !== undefined && provider !== "claude" ? provider : undefined });

  return (
    <div className="relative shrink-0">
      <button
        ref={anchorRef}
        type="button"
        onClick={() => setOpen((was) => !was)}
        title={title}
        aria-label={`${t("assistant.subagents.title")}: ${summary || unchosen}`}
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

      <ComposerMenu anchor={anchorRef} open={open} onClose={close} width={260}>
        {caps.off && (
          <div className="flex gap-1 px-2.5 pb-1.5 pt-1.5">
            {[false, true].map((off) => (
              <button
                key={String(off)}
                type="button"
                role="menuitemradio"
                aria-checked={Boolean(shown.off) === off}
                onClick={() => onPick({ ...value, off: off || undefined })}
                className={`h-6 flex-1 rounded-md px-1.5 text-[11.5px] ${
                  Boolean(shown.off) === off
                    ? "bg-[color-mix(in_oklab,var(--cf-accent)_14%,transparent)] text-[var(--cf-accent)]"
                    : "text-[var(--cf-text)] hover:bg-[var(--cf-surface-2)]"
                }`}
              >
                {off ? t("assistant.subagents.off") : t("assistant.subagents.on")}
              </button>
            ))}
          </div>
        )}
        {!shown.off && caps.model && (
          <>
            {caps.off && <div className="my-1 border-t border-[var(--cf-border)]" />}
            <p className="px-2.5 pb-0.5 pt-1 text-[10.5px] uppercase tracking-wide text-[var(--cf-text-muted)]">{t("assistant.subagents.model")}</p>
            <p className="px-2.5 pb-1 text-[10.5px] leading-snug text-[var(--cf-text-muted)]">{t("assistant.subagents.modelHint")}</p>
            <Option label={unchosen} checked={shown.model === undefined} onPick={() => pickModel(undefined)} />
            <Option label={t("assistant.subagents.inherit")} checked={shown.model === "inherit"} onPick={() => pickModel("inherit")} />
            <div className="max-h-56 overflow-y-auto">
              {models.map((model) => (
                <Option key={model} label={modelLabel(model)} checked={shown.model === model} onPick={() => pickModel(model)} />
              ))}
            </div>
          </>
        )}
        {!shown.off && caps.max && (
          <>
            <div className="my-1 border-t border-[var(--cf-border)]" />
            <p className="px-2.5 pb-1 pt-0.5 text-[10.5px] uppercase tracking-wide text-[var(--cf-text-muted)]">{t("assistant.subagents.max")}</p>
            <Option label={unchosen} checked={shown.max === undefined} onPick={() => onPick({ ...value, max: undefined })} />
            <div className="flex flex-wrap gap-1 px-2.5 pb-1.5 pt-0.5">
              {SUBAGENT_MAX_CHOICES.map((max) => (
                <button
                  key={max}
                  type="button"
                  role="menuitemradio"
                  aria-checked={shown.max === max}
                  onClick={() => onPick({ ...value, max })}
                  className={`h-6 min-w-6 rounded-md px-1.5 text-[11.5px] tabular-nums ${
                    shown.max === max
                      ? "bg-[color-mix(in_oklab,var(--cf-accent)_14%,transparent)] text-[var(--cf-accent)]"
                      : "text-[var(--cf-text)] hover:bg-[var(--cf-surface-2)]"
                  }`}
                >
                  {maxLabel(max)}
                </button>
              ))}
            </div>
          </>
        )}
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
      <span className="min-w-0 truncate">{label}</span>
      {checked && <Check size={12} className="shrink-0 text-[var(--cf-accent)]" />}
    </button>
  );
}
