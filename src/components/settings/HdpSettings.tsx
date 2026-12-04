import { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { AlertTriangle, CheckCircle2, CircleDashed, ShieldCheck, XCircle } from "lucide-react";
import {
  hdpApproveProfile,
  hdpDependencyCheck,
  hdpRaiseBudget,
  hdpReleaseUncertain,
  hdpRevokeProfile,
  hdpSetEnabled,
  hdpSetTaskStatus,
  hdpStatus,
  hdpSystem,
  hdpTasks,
  hdpVerify,
  hdpWriteProfile,
  type HdpDependencyDecision,
  type HdpRepositoryStatus,
  type HdpSystem,
  type HdpTaskCard,
  type HdpWorkspaceStatus,
} from "../../lib/tauri/harnessCommands";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { useT } from "../../state/languageStore";
import type { TranslationKey } from "../../lib/i18n/translations";
import { pushErrorToast } from "../../state/toastStore";
import { confirmAction } from "../../state/confirmStore";
import { Checkbox } from "../common/Checkbox";
import { Select } from "../common/Select";
import { buttonClass } from "../common/Button";
import { fieldClass } from "../common/recipes";

const fail = (e: unknown) => pushErrorToast(String(e));

/**
 * «HDP» in «Herramientas de IA»: governed engineering, optional per workspace or per repository.
 * Everything here is a person's decision that no agent can take: turning it on, approving a
 * repository's quality profile, raising a task's budget, releasing what is uncertain. The same
 * repository files work with HDP on its own (`.harness/quality.yaml`, `apiVersion: hdp.io/v1`);
 * approvals and evidence do not travel between the two.
 */
export function HdpSettings() {
  const t = useT();
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const [status, setStatus] = useState<HdpWorkspaceStatus | null>(null);
  const [tasks, setTasks] = useState<HdpTaskCard[]>([]);
  const [system, setSystem] = useState<HdpSystem | null>(null);

  const reload = useCallback(async () => {
    if (!workspaceId) return;
    const [s, list] = await Promise.all([hdpStatus(workspaceId), hdpTasks(workspaceId)]);
    if (useWorkspaceStore.getState().activeWorkspaceId !== workspaceId) return;
    setStatus(s);
    setTasks(list);
  }, [workspaceId]);

  useEffect(() => {
    setStatus(null);
    setTasks([]);
    setSystem(null);
    void reload().catch(fail);
    const off = listen<{ workspaceId?: string }>("harness:changed", (event) => {
      if (!event.payload.workspaceId || event.payload.workspaceId === workspaceId) void reload().catch(fail);
    });
    return () => {
      void off.then((stop) => stop());
    };
  }, [workspaceId, reload]);

  if (!workspaceId) return <p className="text-[12px] text-[var(--cf-text-muted)]">{t("settings.skillsSelectWorkspace")}</p>;
  if (!status) return null;

  const anyOn = status.repositories.some((r) => r.enabled);

  return (
    <section className="space-y-5">
      <p className="max-w-[68ch] text-[12px] leading-snug text-[var(--cf-text-muted)]">{t("hdp.hint")}</p>

      <label className="flex items-start gap-2.5">
        <span className="mt-[1px]">
          <Checkbox
            checked={status.workspaceOn}
            onChange={(next) => void hdpSetEnabled(workspaceId, null, next ? "on" : "off").catch(fail)}
          />
        </span>
        <span className="text-[12.5px] text-[var(--cf-text)]">
          {t("hdp.workspaceOn")}
          <span className="mt-0.5 block text-[11.5px] text-[var(--cf-text-muted)]">{t("hdp.workspaceOnHint")}</span>
        </span>
      </label>

      <div className="space-y-3">
        <h3 className="text-[12px] font-semibold uppercase tracking-wide text-[var(--cf-text-muted)]">{t("hdp.repositories")}</h3>
        {status.repositories.length === 0 && <p className="text-[12px] text-[var(--cf-text-muted)]">{t("hdp.noRepositories")}</p>}
        {status.repositories.map((repo) => (
          <RepositoryRow key={repo.projectId} workspaceId={workspaceId} repo={repo} />
        ))}
      </div>

      {anyOn && (
        <>
          <div className="space-y-2">
            <h3 className="text-[12px] font-semibold uppercase tracking-wide text-[var(--cf-text-muted)]">{t("hdp.tasks")}</h3>
            {tasks.length === 0 && <p className="text-[12px] text-[var(--cf-text-muted)]">{t("hdp.noTasks")}</p>}
            {tasks.map((card) => (
              <TaskCard key={card.task.id} card={card} />
            ))}
          </div>

          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <h3 className="text-[12px] font-semibold uppercase tracking-wide text-[var(--cf-text-muted)]">{t("hdp.system")}</h3>
              <button className={buttonClass({ size: "sm", variant: "ghost" })} onClick={() => void hdpSystem(workspaceId).then(setSystem).catch(fail)}>
                {system ? t("hdp.systemRefresh") : t("hdp.systemShow")}
              </button>
            </div>
            {system && <SystemView system={system} />}
          </div>

          <DependencyCheck />
        </>
      )}
    </section>
  );
}

function RepositoryRow({ workspaceId, repo }: { workspaceId: string; repo: HdpRepositoryStatus }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const own = repo.source === "repository" ? (repo.enabled ? "on" : "off") : "inherit";
  const profileState = repo.error ? "error" : !repo.text ? "missing" : repo.approved ? "approved" : "pending";
  const approve = async () => {
    const ok = await confirmAction(t("hdp.approveBody", { repo: repo.repository }), false, t("hdp.approve"));
    if (ok) await hdpApproveProfile(repo.projectId, repo.digest);
  };
  return (
    <div className="rounded-md border border-[var(--cf-border)] p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[13px] font-medium text-[var(--cf-text)]">{repo.repository}</span>
        <span className="text-[11px] text-[var(--cf-text-muted)]">{repo.enabled ? t("hdp.stateOn") : t("hdp.stateOff")}</span>
        <span className="ml-auto w-[170px]">
          <Select
            size="sm"
            value={own}
            onChange={(value) => void hdpSetEnabled(workspaceId, repo.projectId, value as "on" | "off" | "inherit").catch(fail)}
            options={[
              { value: "inherit", label: t("hdp.inherit") },
              { value: "on", label: t("hdp.forceOn") },
              { value: "off", label: t("hdp.forceOff") },
            ]}
          />
        </span>
      </div>

      {repo.standaloneHdp && (
        <p className="mt-2 flex items-start gap-1.5 text-[11.5px] text-[var(--cf-warning,#b45309)]">
          <AlertTriangle size={13} className="mt-[1px] shrink-0" />
          {t("hdp.standalone")}
        </p>
      )}

      {repo.enabled && (
        <div className="mt-2 space-y-2 text-[12px]">
          <div className="flex flex-wrap items-center gap-2">
            {profileState === "approved" && <CheckCircle2 size={13} className="text-[var(--cf-success,#16a34a)]" />}
            {profileState === "pending" && <CircleDashed size={13} className="text-[var(--cf-warning,#b45309)]" />}
            {(profileState === "missing" || profileState === "error") && <XCircle size={13} className="text-[var(--cf-danger,#dc2626)]" />}
            <span className="text-[var(--cf-text)]">
              {profileState === "approved" && t("hdp.profileApproved", { by: repo.approval?.approvedBy ?? "", checks: repo.checks.length })}
              {profileState === "pending" && t("hdp.profilePending")}
              {profileState === "missing" && t("hdp.profileMissing")}
              {profileState === "error" && t("hdp.profileError", { error: repo.error ?? "" })}
            </span>
            <span className="ml-auto flex gap-1.5">
              {profileState === "missing" && repo.proposal && (
                <button className={buttonClass({ size: "sm" })} onClick={() => void hdpWriteProfile(repo.projectId).catch(fail)}>
                  {t("hdp.writeProposal")}
                </button>
              )}
              {profileState === "pending" && (
                <button className={buttonClass({ size: "sm", variant: "primary" })} onClick={() => void approve().catch(fail)}>
                  {t("hdp.approve")}
                </button>
              )}
              {profileState === "approved" && (
                <button className={buttonClass({ size: "sm", variant: "ghost" })} onClick={() => void hdpRevokeProfile(repo.projectId).catch(fail)}>
                  {t("hdp.revoke")}
                </button>
              )}
              {(repo.text || repo.proposal) && (
                <button className={buttonClass({ size: "sm", variant: "ghost" })} onClick={() => setOpen(!open)}>
                  {open ? t("hdp.hideProfile") : t("hdp.showProfile")}
                </button>
              )}
            </span>
          </div>
          {open && (
            <pre className="max-h-[320px] overflow-auto rounded bg-[var(--cf-bg-subtle)] p-2 font-mono text-[11px] leading-snug text-[var(--cf-text)]">
              {repo.text || repo.proposal}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

const RISK: Record<string, TranslationKey> = {
  low: "hdp.riskLow",
  medium: "hdp.riskMedium",
  high: "hdp.riskHigh",
  critical: "hdp.riskCritical",
};

const STATUS: Record<HdpTaskCard["task"]["status"], TranslationKey> = {
  open: "hdp.statusOpen",
  verified: "hdp.statusVerified",
  delivered: "hdp.statusDelivered",
  cancelled: "hdp.statusCancelled",
  blocked: "hdp.statusBlocked",
};

const DECISION: Record<HdpDependencyDecision["decision"], TranslationKey> = {
  admitted: "hdp.decisionAdmitted",
  rejected: "hdp.decisionRejected",
  blocked: "hdp.decisionBlocked",
};

const VERDICT_TONE: Record<string, string> = {
  passed: "text-[var(--cf-success,#16a34a)]",
  failed: "text-[var(--cf-danger,#dc2626)]",
  error: "text-[var(--cf-warning,#b45309)]",
};

/** One governed task: its verdict, whether the evidence still describes the files, and its budget. */
export function TaskCard({ card }: { card: HdpTaskCard }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [details, setDetails] = useState(false);
  const { task, budget, evidence } = card;
  const verdict = evidence.verification?.status;
  const run = (work: () => Promise<unknown>) => {
    setBusy(true);
    void work()
      .catch(fail)
      .finally(() => setBusy(false));
  };
  const raise = () => {
    const raw = window.prompt(t("hdp.raisePrompt"), String(task.budgetTokens * 2));
    const tokens = raw ? Number.parseInt(raw, 10) : NaN;
    if (Number.isFinite(tokens)) run(() => hdpRaiseBudget(task.id, tokens));
  };
  const results = evidence.verification?.report?.results ?? [];
  return (
    <div className="rounded-md border border-[var(--cf-border)] p-3 text-[12px]">
      <div className="flex flex-wrap items-center gap-2">
        <ShieldCheck size={13} className="text-[var(--cf-text-muted)]" />
        <span className="font-mono text-[11.5px] text-[var(--cf-text-muted)]">{task.ref}</span>
        <span className="min-w-0 flex-1 truncate text-[var(--cf-text)]" title={task.objective}>
          {task.objective}
        </span>
        <span className="text-[11px] text-[var(--cf-text-muted)]">
          T{task.tier} · R{task.scopeTier} · {task.risk in RISK ? t(RISK[task.risk]) : task.risk}
        </span>
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-3 text-[11.5px]">
        <span className={verdict ? VERDICT_TONE[verdict] : "text-[var(--cf-text-muted)]"}>
          {verdict ? verdict.toUpperCase() : t("hdp.notVerified")}
          {verdict && (evidence.current ? ` · ${t("hdp.evidenceCurrent")}` : ` · ${t("hdp.evidenceStale")}`)}
        </span>
        <span className="text-[var(--cf-text-muted)]">{t(STATUS[task.status])}</span>
        {task.budgetTokens > 0 && (
          <span className="text-[var(--cf-text-muted)]">
            {t("hdp.budget", { used: budget.consumed.toLocaleString(), total: budget.budget.toLocaleString() })}
            {budget.uncertain > 0 && ` · ${t("hdp.uncertain", { n: budget.uncertain.toLocaleString() })}`}
          </span>
        )}
        <span className="ml-auto flex gap-1.5">
          {task.status !== "cancelled" && (
            <button disabled={busy} className={buttonClass({ size: "sm" })} onClick={() => run(() => hdpVerify(task.id))}>
              {busy ? t("hdp.verifying") : t("hdp.verify")}
            </button>
          )}
          {task.budgetTokens > 0 && (
            <button disabled={busy} className={buttonClass({ size: "sm", variant: "ghost" })} onClick={raise}>
              {t("hdp.raise")}
            </button>
          )}
          {budget.uncertain > 0 && (
            <button disabled={busy} className={buttonClass({ size: "sm", variant: "ghost" })} onClick={() => run(() => hdpReleaseUncertain(task.id))}>
              {t("hdp.release")}
            </button>
          )}
          {task.status === "open" && (
            <button disabled={busy} className={buttonClass({ size: "sm", variant: "danger-ghost" })} onClick={() => run(() => hdpSetTaskStatus(task.id, "cancelled"))}>
              {t("hdp.cancel")}
            </button>
          )}
          {results.length > 0 && (
            <button className={buttonClass({ size: "sm", variant: "ghost" })} onClick={() => setDetails(!details)}>
              {details ? t("hdp.hideDetails") : t("hdp.details")}
            </button>
          )}
        </span>
      </div>
      {details && (
        <ul className="mt-2 space-y-1">
          {results.map((r, i) => (
            <li key={`${r.policy}-${r.repository ?? ""}-${i}`}>
              <span className={VERDICT_TONE[r.status] ?? "text-[var(--cf-text-muted)]"}>{r.status}</span>{" "}
              <span className="font-mono text-[11px] text-[var(--cf-text)]">{r.policy}</span>
              {r.repository && <span className="text-[var(--cf-text-muted)]"> · {r.repository}</span>}
              {r.findings.slice(0, 3).map((f, j) => (
                <div key={j} className="ml-4 text-[11px] text-[var(--cf-text-muted)]">
                  {f.file ? `${f.file}${f.line ? `:${f.line}` : ""} — ` : ""}
                  {f.message}
                </div>
              ))}
              {r.output && r.status !== "passed" && (
                <pre className="ml-4 mt-1 max-h-[180px] overflow-auto rounded bg-[var(--cf-bg-subtle)] p-1.5 font-mono text-[10.5px]">{r.output}</pre>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SystemView({ system }: { system: HdpSystem }) {
  const t = useT();
  const { graph } = system;
  return (
    <div className="space-y-2 text-[12px]">
      <p className="text-[var(--cf-text-muted)]">{t("hdp.order", { order: system.order.join(" → ") || "—" })}</p>
      {graph.relations.length === 0 ? (
        <p className="text-[var(--cf-text-muted)]">{t("hdp.noRelations")}</p>
      ) : (
        <table className="w-full text-left text-[11.5px]">
          <thead className="text-[var(--cf-text-muted)]">
            <tr>
              <th className="py-1 font-normal">{t("hdp.from")}</th>
              <th className="py-1 font-normal">{t("hdp.to")}</th>
              <th className="py-1 font-normal">{t("hdp.kind")}</th>
              <th className="py-1 font-normal">{t("hdp.source")}</th>
            </tr>
          </thead>
          <tbody>
            {graph.relations.map((r, i) => (
              <tr key={i} className="border-t border-[var(--cf-border)]">
                <td className="py-1">{r.from}</td>
                <td className="py-1">{r.to}</td>
                <td className="py-1">{r.contract ? `${r.kind} · ${r.contract}` : r.kind}</td>
                <td className="py-1 font-mono text-[10.5px] text-[var(--cf-text-muted)]">{r.source}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {graph.contracts.length > 0 && (
        <div>
          <h4 className="mb-1 text-[11.5px] font-medium text-[var(--cf-text)]">{t("hdp.contracts")}</h4>
          {graph.contracts.map((c) => {
            const versions = system.versions.find((v) => v.contract === c.id)?.versions ?? [];
            return (
              <div key={c.id} className="text-[11.5px] text-[var(--cf-text-muted)]">
                <span className="font-mono text-[var(--cf-text)]">{c.id}</span> · {c.provider} → {c.consumers.join(", ") || "—"} ·{" "}
                {t("hdp.versions", { n: versions.length })}
              </div>
            );
          })}
        </div>
      )}
      {graph.gaps.length > 0 && (
        <ul className="list-disc pl-5 text-[11px] text-[var(--cf-text-muted)]">
          {graph.gaps.map((gap, i) => (
            <li key={i}>{gap}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** `dependency_check` by hand: the same admission an agent gets before adding a package. */
function DependencyCheck() {
  const t = useT();
  const [pkg, setPkg] = useState("");
  const [busy, setBusy] = useState(false);
  const [decision, setDecision] = useState<HdpDependencyDecision | null>(null);
  const check = () => {
    if (!pkg.trim()) return;
    setBusy(true);
    void hdpDependencyCheck(pkg.trim())
      .then(setDecision)
      .catch(fail)
      .finally(() => setBusy(false));
  };
  return (
    <div className="space-y-2">
      <h3 className="text-[12px] font-semibold uppercase tracking-wide text-[var(--cf-text-muted)]">{t("hdp.admission")}</h3>
      <div className="flex gap-2">
        <input
          className={fieldClass({ size: "sm", className: "max-w-[320px] flex-1 font-mono" })}
          placeholder="npm:zod@4.1.0"
          value={pkg}
          onChange={(e) => setPkg(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && check()}
        />
        <button disabled={busy || !pkg.trim()} className={buttonClass({ size: "sm" })} onClick={check}>
          {t("hdp.check")}
        </button>
      </div>
      {decision && (
        <div className="text-[12px]">
          <span className={decision.decision === "admitted" ? VERDICT_TONE.passed : decision.decision === "rejected" ? VERDICT_TONE.failed : VERDICT_TONE.error}>
            {t(DECISION[decision.decision])}
          </span>{" "}
          <span className="font-mono text-[11.5px]">{decision.package}</span>
          {decision.license && <span className="text-[var(--cf-text-muted)]"> · {decision.license}</span>}
          {decision.recommended && <span className="text-[var(--cf-text-muted)]"> · {t("hdp.recommended", { v: decision.recommended })}</span>}
          <ul className="mt-1 list-disc pl-5 text-[11.5px] text-[var(--cf-text-muted)]">
            {decision.reasons.map((r, i) => (
              <li key={i}>{r}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
