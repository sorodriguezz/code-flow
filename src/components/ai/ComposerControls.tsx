import type { ReactNode } from "react";
import { ListChecks } from "lucide-react";
import { ChatModelPicker } from "./ChatModelPicker";
import { TurnAbilities } from "./TurnAbilities";
import { AnswerLengthPicker } from "../chat/AnswerLengthPicker";
import { ContextMeter, type ContextReading } from "../chat/ContextMeter";
import { EffortPicker } from "../chat/EffortPicker";
import { PermissionsPicker } from "../chat/PermissionsPicker";
import { SubagentsPicker } from "../chat/SubagentsPicker";
import type { ChatPermissions } from "../../lib/chatPermissions";
import type { ChatSubagents } from "../../lib/chatSubagents";
import { useT } from "../../state/languageStore";
import { COMPOSER_CHIP_LABEL } from "../chat/composerChip";

/**
 * The row under a panel chat's box: how the turn will run — the engine, its reasoning, the answer's
 * length, plan mode, permissions and sub-agents — and, at the far right, what the conversation already costs.
 * One row for the repository chat and the workspace chat, so a control added to one is in both.
 * One line, in three groups: the engine (which truncates first), how the turn goes, and the meter.
 * The `@container` drops every chip's word at once (`COMPOSER_CHIP_LABEL`) instead of wrapping.
 */
export function ComposerControls({
  chat,
  provider,
  model,
  account,
  liveModel,
  chatActive,
  onPickEngine,
  effort,
  effortSupported,
  onEffort,
  planMode,
  onPlan,
  permissions,
  onPermissions,
  subagents,
  onSubagents,
  contextReading,
  extra,
}: {
  /** One repository's chat or the workspace's: what «Qué puede hacer este turno» describes. */
  chat: "repo" | "workspace";
  provider: string;
  model: string;
  account: string | null;
  /** The model the conversation last answered on, when it differs from the one bound. */
  liveModel: string | null;
  chatActive: boolean;
  onPickEngine: (provider: string, model: string, account?: string) => void;
  effort: string;
  effortSupported: boolean;
  onEffort: (level: string) => void;
  planMode: boolean;
  onPlan: (on: boolean) => void;
  permissions: ChatPermissions;
  onPermissions: (next: ChatPermissions) => void;
  subagents: ChatSubagents | undefined;
  onSubagents: (next: ChatSubagents) => void;
  contextReading?: ContextReading;
  /** Chips only one of the chats has (the workspace chat's `/caveman` level), after the answer length. */
  extra?: ReactNode;
}) {
  const t = useT();
  return (
    <div className="@container mt-1 flex min-w-0 items-center gap-1 px-1">
      {/* What runs the turn: the engine — which gives way first, truncating its model name — what it
          may do, and how hard it thinks. */}
      <div className="flex min-w-0 flex-1 items-center gap-1">
        <div className="flex min-w-0 shrink items-center">
          {/* Both panel chats replay the transcript into the engine a conversation moves to, so the
              provider is not locked once it has answered. */}
          <ChatModelPicker keyboardOpen liveModel={liveModel} chatActive={chatActive} allowSwitch bound={{ provider, model, account }} onPick={onPickEngine} />
        </div>
        <TurnAbilities chat={chat} provider={provider} planMode={planMode} permissions={permissions} />
        <EffortPicker compact value={effort} supported={effortSupported} onPick={onEffort} provider={provider} model={model} />
      </div>
      {/* How the turn goes: the answer's length, plan mode, permissions, sub-agents. One group, one
          rule for their words (`COMPOSER_CHIP_LABEL`), so the row stays one line. */}
      <div className="flex shrink-0 items-center gap-0.5 border-l border-[var(--cf-border)] pl-1">
        <AnswerLengthPicker compact />
        {extra}
        {/* Plan mode: read-only turns that answer with a plan, then «Ejecutar el plan». */}
        <button
          type="button"
          onClick={() => onPlan(!planMode)}
          aria-pressed={planMode}
          aria-label={t("assistant.planMode")}
          title={t("assistant.planModeHint")}
          className={`flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-[11px] ${
            planMode
              ? "bg-[color-mix(in_oklab,var(--cf-accent)_14%,transparent)] text-[var(--cf-accent)]"
              : "text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
          }`}
        >
          <ListChecks size={13} />
          <span className={COMPOSER_CHIP_LABEL}>{t("assistant.planMode")}</span>
        </button>
        {/* Restringido (destructive things ask) or Completo (nothing asks) — `lib/chatPermissions`. */}
        <PermissionsPicker value={permissions} planMode={planMode} onPick={onPermissions} />
        {/* The engine's sub-agents for this conversation, where it lets them be chosen. */}
        <SubagentsPicker provider={provider} value={subagents} onPick={onSubagents} />
      </div>
      {contextReading && (
        <span className="flex shrink-0 items-center pl-1">
          <ContextMeter reading={contextReading} />
        </span>
      )}
    </div>
  );
}
