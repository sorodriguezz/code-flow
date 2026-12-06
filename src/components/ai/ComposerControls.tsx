import type { ReactNode } from "react";
import { ListChecks } from "lucide-react";
import { ChatModelPicker } from "./ChatModelPicker";
import { TurnAbilities } from "./TurnAbilities";
import { AnswerLengthPicker } from "../chat/AnswerLengthPicker";
import { ContextMeter, type ContextReading } from "../chat/ContextMeter";
import { EffortPicker } from "../chat/EffortPicker";
import { PermissionsPicker } from "../chat/PermissionsPicker";
import type { ChatPermissions } from "../../lib/chatPermissions";
import { useT } from "../../state/languageStore";

/**
 * The row under a panel chat's box: how the turn will run — the engine, its reasoning, the answer's
 * length, plan mode and permissions — and, at the far right, what the conversation already costs.
 * One row for the repository chat and the workspace chat, so a control added to one is in both.
 * Wraps on a narrow panel; the `@container` lets the chips drop their words before a row wraps.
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
  contextReading?: ContextReading;
  /** Chips only one of the chats has (the workspace chat's `/caveman` level), after the answer length. */
  extra?: ReactNode;
}) {
  const t = useT();
  return (
    <div className="@container mt-1 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 px-1">
      {/* Both panel chats replay the transcript into the engine a conversation moves to, so the
          provider is not locked once it has answered. */}
      <ChatModelPicker liveModel={liveModel} chatActive={chatActive} allowSwitch bound={{ provider, model, account }} onPick={onPickEngine} />
      {/* Right beside the engine: what this engine, in this mode, may do on the next turn. */}
      <TurnAbilities chat={chat} provider={provider} planMode={planMode} permissions={permissions} />
      {/* How hard it thinks, per conversation. */}
      <EffortPicker compact value={effort} supported={effortSupported} onPick={onEffort} />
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
        <span className="hidden @[26rem]:inline">{t("assistant.planMode")}</span>
      </button>
      {/* Restringido (destructive things ask) or Completo (nothing asks) — `lib/chatPermissions`. */}
      <PermissionsPicker value={permissions} planMode={planMode} onPick={onPermissions} />
      {contextReading && (
        <span className="ml-auto flex shrink-0 items-center">
          <ContextMeter reading={contextReading} />
        </span>
      )}
    </div>
  );
}
