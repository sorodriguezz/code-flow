import { useEffect, useState } from "react";
import { GitFork, Info } from "lucide-react";
import { ApiModal } from "../../api/ApiModal";
import { buttonClass } from "../../common/Button";
import { Select } from "../../common/Select";
import { trialGoal, type ChatAlternatives } from "../../../lib/chatAlternatives";
import { launchTrial } from "../../../lib/agents/trial";
import { openInAgents, showAgentsView } from "../../../lib/agents/talk";
import { modelDisplayLabel, providerDisplayLabel } from "../../../lib/aiProviders";
import { useAgentsStore } from "../../../state/agentsStore";
import { useT } from "../../../state/languageStore";
import { pushErrorToast } from "../../../state/toastStore";
import { useCrewStore } from "../../crew/crewStore";

/** «Probar dos»: what will run, on which repository and with which agents, before anything does. */
export function TryTwoDialog({
  alternatives,
  asked,
  workspaceId,
  repos,
  onClose,
}: {
  alternatives: ChatAlternatives;
  asked: string;
  workspaceId: string;
  repos: readonly { id: string; name: string }[];
  onClose: () => void;
}) {
  const t = useT();
  const ready = useAgentsStore((s) => s.workspaceId === workspaceId && !s.loading);
  const roster = useAgentsStore((s) => s.roster);
  const agents = ready ? roster.filter((a) => a.enabled && a.provider && a.model) : [];
  const first = Math.max(0, alternatives.options.findIndex((o) => o.recommended));
  const [picked, setPicked] = useState<[number, number]>([first, first === 0 ? 1 : 0]);
  const [chosenAgents, setChosenAgents] = useState<[string, string]>(["", ""]);
  const [projectId, setProjectId] = useState(repos[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (useAgentsStore.getState().workspaceId !== workspaceId) void useAgentsStore.getState().setWorkspace(workspaceId);
  }, [workspaceId]);

  const agentAt = (side: 0 | 1) => agents.find((a) => a.id === chosenAgents[side]) ?? agents[side] ?? agents[0];
  const start = async () => {
    const pair = ([0, 1] as const).map((side) => ({ agent: agentAt(side), option: alternatives.options[picked[side]] }));
    if (busy || !projectId || pair.some((p) => !p.agent)) return;
    setBusy(true);
    try {
      const say = { build: t("iterate.try.goal"), context: t("iterate.try.context") };
      const batchId = await launchTrial(
        projectId,
        pair.map(({ agent, option }) => ({ agent, goal: trialGoal(alternatives, option, asked, say) })),
        { createTask: useAgentsStore.getState().create, sendTask: useAgentsStore.getState().send, newBatch: () => crypto.randomUUID() },
      );
      onClose();
      openInAgents({ kind: "race" as const, batchId }, (overlay) => useCrewStore.getState().open(overlay));
    } catch (error) {
      pushErrorToast(String(error));
      setBusy(false);
    }
  };

  const options = alternatives.options.map((option, i) => ({ value: String(i), label: option.title }));
  const agentOptions = agents.map((a) => ({ value: a.id, label: `${a.name} · ${providerDisplayLabel(a.provider, t)} ${modelDisplayLabel(a.provider, a.model, t)}` }));
  return (
    <ApiModal
      icon={GitFork}
      title={t("iterate.try.title")}
      width="max-w-xl"
      busy={busy}
      onClose={onClose}
      footer={
        <div className="flex w-full justify-end gap-2">
          <button type="button" disabled={busy} onClick={onClose} className={buttonClass({ variant: "ghost" })}>
            {t("common.cancel")}
          </button>
          {ready && agents.length === 0 ? (
            <button type="button" onClick={() => (onClose(), showAgentsView())} className={buttonClass({ variant: "primary" })}>
              {t("iterate.try.openAgents")}
            </button>
          ) : (
            <button type="button" disabled={busy || !ready || !projectId || picked[0] === picked[1]} onClick={() => void start()} className={buttonClass({ variant: "primary" })}>
              {t("iterate.try.start")}
            </button>
          )}
        </div>
      }
    >
      <div className="space-y-3 p-4 text-[13px] text-[var(--cf-text)]">
        <p className="leading-snug text-[var(--cf-text-muted)]">{t("iterate.try.intro")}</p>
        {ready && agents.length === 0 ? (
          <p role="alert">{t("iterate.try.noAgents")}</p>
        ) : (
          <>
            {repos.length > 1 && (
              <label className="block space-y-1">
                <span className="text-[12px] text-[var(--cf-text-muted)]">{t("iterate.try.repo")}</span>
                <Select value={projectId} onChange={setProjectId} options={repos.map((r) => ({ value: r.id, label: r.name }))} ariaLabel={t("iterate.try.repo")} className="w-full" />
              </label>
            )}
            {([0, 1] as const).map((side) => (
              <fieldset key={side} className="space-y-1.5 rounded-lg p-2.5 shadow-[inset_0_0_0_1px_var(--cf-border)]">
                <legend className="sr-only">{t("iterate.try.run", { n: side + 1 })}</legend>
                <p className="text-[12px] font-semibold">{t("iterate.try.run", { n: side + 1 })}</p>
                <Select
                  value={String(picked[side])}
                  onChange={(value) => setPicked((was) => (side === 0 ? [Number(value), was[1]] : [was[0], Number(value)]))}
                  options={options}
                  ariaLabel={t("iterate.try.alternative", { n: side + 1 })}
                  className="w-full"
                />
                <Select
                  value={agentAt(side)?.id ?? ""}
                  onChange={(value) => setChosenAgents((was) => (side === 0 ? [value, was[1]] : [was[0], value]))}
                  options={agentOptions}
                  loading={!ready}
                  ariaLabel={t("iterate.try.agent", { n: side + 1 })}
                  className="w-full"
                />
              </fieldset>
            ))}
          </>
        )}
        <p className="flex items-start gap-2 text-[12px] leading-snug text-[var(--cf-text-muted)]">
          <Info size={13} className="mt-0.5 shrink-0" />
          {t("iterate.try.note")}
        </p>
      </div>
    </ApiModal>
  );
}
