import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { Network } from "lucide-react";
import { ProviderGlyph } from "../ai/ProviderGlyph";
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
        aria-haspopup="dialog"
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

      <ComposerMenu
        anchor={anchorRef}
        open={open}
        onClose={close}
        width={POPOVER_WIDTH}
        role="dialog"
        label={t("assistant.subagents.title")}
        className="cf-length-pop rounded-2xl px-3.5 pb-3.5 pt-3"
      >
        <div className="mb-2.5 flex items-center justify-between">
          <span className="text-[12.5px] font-semibold text-[var(--cf-text)]">{t("assistant.subagents.title")}</span>
          {caps.off && (
            <button
              type="button"
              role="switch"
              aria-checked={!shown.off}
              aria-label={t("assistant.subagents.on")}
              title={shown.off ? t("assistant.subagents.off") : t("assistant.subagents.on")}
              onClick={() => onPick({ ...value, off: shown.off ? undefined : true })}
              className="cf-sub-switch"
            />
          )}
        </div>

        <Constellation
          provider={provider}
          off={Boolean(shown.off)}
          max={caps.max ? shown.max : undefined}
          limited={caps.max}
          mark={shown.model === undefined ? "" : shown.model === "inherit" ? "=" : initialOf(modelLabel(shown.model))}
          inherit={shown.model === "inherit"}
          left={
            shown.off
              ? t("assistant.subagents.solo")
              : !caps.max
                ? ""
                : shown.max === undefined
                  ? unchosen
                  : shown.max === 0
                    ? t("assistant.subagents.noLimit")
                    : t("assistant.subagents.atOnce", { n: shown.max })
          }
          right={shown.off ? t("assistant.subagents.soloHint") : caps.model ? (shown.model === undefined ? unchosen : modelLabel(shown.model)) : ""}
        />

        {shown.off && <p className="cf-sub-rest mt-2.5">{t("assistant.subagents.offHint")}</p>}

        {!shown.off && caps.model && (
          <div className="cf-rise">
            <p className="mt-3 text-[11px] text-[var(--cf-text-muted)]">{t("assistant.subagents.model")}</p>
            <p className="mb-1.5 text-[10.5px] leading-snug text-[var(--cf-text-muted)]">{t("assistant.subagents.modelHint")}</p>
            <div className="flex max-h-[120px] flex-wrap gap-1.5 overflow-y-auto">
              <Pill label={unchosen} on={shown.model === undefined} onPick={() => pickModel(undefined)} />
              <Pill label={t("assistant.subagents.inherit")} on={shown.model === "inherit"} onPick={() => pickModel("inherit")} />
              {models.map((model) => (
                <Pill key={model} label={modelLabel(model)} on={shown.model === model} onPick={() => pickModel(model)} />
              ))}
            </div>
          </div>
        )}

        {!shown.off && caps.max && (
          <div className="cf-rise">
            <p className="mb-1 mt-3 text-[11px] text-[var(--cf-text-muted)]">{t("assistant.subagents.max")}</p>
            <MaxRuler
              value={shown.max}
              hubLabel={caps.settings ? t("assistant.subagents.hubSettings") : t("assistant.subagents.hubCli")}
              hubTitle={unchosen}
              label={t("assistant.subagents.max")}
              valueText={shown.max === undefined ? unchosen : maxLabel(shown.max)}
              onPick={(max) => onPick({ ...value, max })}
            />
          </div>
        )}
      </ComposerMenu>
    </div>
  );
}

const POPOVER_WIDTH = 300;
/** The ruler's stops, left to right: the counts, then «no limit» at the far end. */
const RULER: readonly number[] = [...SUBAGENT_MAX_CHOICES.filter((max) => max !== 0), 0];
/** As many satellites as run at once; «no limit» draws them all, an unchosen limit three dashed. */
const SATELLITES = 8;
const ORBIT_R = 50;

/** A model's mark on its satellite: the first letter of its name past a vendor prefix. */
function initialOf(label: string): string {
  return label.replace(/^(gpt|claude|gemini)[-\s]*/i, "").charAt(0).toUpperCase() || "·";
}

/**
 * The main agent in the middle and its sub-agents in orbit: as many as may run at once, each wearing
 * its model's initial. Off, they fall back into the middle. The elements stay put between choices,
 * so every change is a CSS transition of where each one sits (`.cf-sub-*` in `index.css`).
 */
function Constellation({
  provider,
  off,
  max,
  limited,
  mark,
  inherit,
  left,
  right,
}: {
  provider: string;
  off: boolean;
  max: number | undefined;
  /** Whether the engine has a limit at all; without one, three stand for "as many as it likes". */
  limited: boolean;
  mark: string;
  inherit: boolean;
  left: string;
  right: string;
}) {
  const unknown = !limited || max === undefined;
  const count = unknown ? 3 : max === 0 ? SATELLITES : max;
  return (
    <div className="cf-sub-scene" data-off={off || undefined} data-endless={!off && max === 0 ? "true" : undefined} aria-hidden>
      <span className="cf-sub-orbit" />
      <span className="cf-sub-core">
        <ProviderGlyph providerId={provider} size={18} />
      </span>
      {Array.from({ length: SATELLITES }, (_, i) => {
        const shown = !off && i < count;
        const angle = -Math.PI / 2 + (i * 2 * Math.PI) / count;
        const x = shown ? ORBIT_R * Math.cos(angle) : 0;
        const y = shown ? ORBIT_R * Math.sin(angle) : 0;
        return (
          <span
            key={i}
            className="cf-sub-sat"
            data-hidden={shown ? undefined : "true"}
            data-unknown={unknown && limited ? "true" : undefined}
            data-same={inherit ? "true" : undefined}
            style={{ "--x": `${x.toFixed(1)}px`, "--y": `${y.toFixed(1)}px`, "--i": i } as CSSProperties}
          >
            {unknown && limited ? "?" : mark}
          </span>
        );
      })}
      <span className="cf-sub-caption">
        <b>{left}</b>
        <span className="truncate">{right}</span>
      </span>
    </div>
  );
}

/** How many run at once: a ruler of the counts with a thumb that drags, and the round button
 *  beside it for what Settings (Claude) or the CLI says. A drag commits on release. */
function MaxRuler({
  value,
  hubLabel,
  hubTitle,
  label,
  valueText,
  onPick,
}: {
  value: number | undefined;
  hubLabel: string;
  hubTitle: string;
  label: string;
  valueText: string;
  onPick: (max: number | undefined) => void;
}) {
  const [dragging, setDragging] = useState<number | null>(null);
  const shown = dragging ?? (value === undefined ? -1 : RULER.indexOf(value));
  const last = RULER.length - 1;
  const at = (i: number) => `calc(8px + (100% - 16px) * ${i / last})`;
  const stopAt = (e: ReactPointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const frac = (e.clientX - rect.left - 8) / Math.max(1, rect.width - 16);
    return Math.max(0, Math.min(last, Math.round(frac * last)));
  };
  const pick = (i: number | null) => {
    const next = i === null ? undefined : RULER[i];
    if (next !== value) onPick(next);
  };
  return (
    <div className="flex items-center gap-3">
      <button
        type="button"
        className="cf-length-hub"
        data-on={shown < 0 ? "true" : undefined}
        aria-pressed={shown < 0}
        title={hubTitle}
        aria-label={hubTitle}
        onClick={() => pick(null)}
      >
        {hubLabel}
      </button>
      <div
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={RULER.length}
        aria-valuenow={shown + 1}
        aria-valuetext={valueText}
        data-dragging={dragging !== null ? "true" : undefined}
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
          let next: number | null | undefined;
          if (e.key === "ArrowRight" || e.key === "ArrowUp") next = Math.min(last, shown + 1);
          else if (e.key === "ArrowLeft" || e.key === "ArrowDown") next = shown <= 0 ? null : shown - 1;
          else if (e.key === "Home") next = null;
          else if (e.key === "End") next = last;
          if (next === undefined) return;
          e.preventDefault();
          pick(next);
        }}
      >
        <span className="cf-length-rail" />
        <span className="cf-length-fill" style={{ width: shown < 0 ? 0 : `calc((100% - 16px) * ${shown / last})`, opacity: shown < 0 ? 0 : 1 }} />
        {RULER.map((max, i) => (
          <span key={`d${max}`} className="cf-length-dot" data-lit={i <= shown ? "true" : undefined} style={{ left: at(i) }} />
        ))}
        {RULER.map((max, i) => (
          <span key={`t${max}`} className="cf-sub-tick" data-on={i === shown ? "true" : undefined} style={{ left: at(i) }}>
            {max === 0 ? "∞" : max}
          </span>
        ))}
        <span className="cf-length-thumb" data-gone={shown < 0 ? "true" : undefined} style={{ left: at(Math.max(0, shown)) }}>
          <span key={value ?? "none"} className="cf-length-ping" />
        </span>
      </div>
    </div>
  );
}

function Pill({ label, on, onPick }: { label: string; on: boolean; onPick: () => void }) {
  return (
    <button type="button" aria-pressed={on} onClick={onPick} className="cf-sub-pill">
      <span className="cf-sub-pill-dot" aria-hidden />
      {label}
    </button>
  );
}
