import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { AlertTriangle, CheckCircle2, CircleDashed, XCircle } from "lucide-react";
import {
  hdpApproveProfile,
  hdpRepoStandards,
  hdpResetStandard,
  hdpRevokeProfile,
  hdpRunChecks,
  hdpSaveStandard,
  hdpSetEnabled,
  hdpSetRepoStandard,
  hdpStandardTemplate,
  hdpStandards,
  hdpStatus,
  hdpWriteProfile,
  type HdpChecksSummary,
  type HdpRepositoryStatus,
  type HdpWorkspaceStatus,
  type RepoStandards,
  type Standard,
} from "../../lib/tauri/harnessCommands";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { useT } from "../../state/languageStore";
import { pushErrorToast } from "../../state/toastStore";
import { confirmAction } from "../../state/confirmStore";
import { Checkbox } from "../common/Checkbox";
import { Select } from "../common/Select";
import { buttonClass } from "../common/Button";
import { takeArchRulesRequest } from "../../lib/quality/archRules";
import { ArchRulesEditor } from "./ArchRulesEditor";

const fail = (e: unknown) => pushErrorToast(String(e));

const heading = "text-[12px] font-semibold uppercase tracking-wide text-[var(--cf-text-muted)]";
const muted = "text-[11.5px] text-[var(--cf-text-muted)]";
const pre = "max-h-[320px] overflow-auto whitespace-pre-wrap rounded bg-[var(--cf-bg-subtle)] p-2 font-mono text-[11px] leading-snug text-[var(--cf-text)]";

/**
 * «HDP» in «Herramientas de IA»: the engineering standards an agent codes by and the checks that
 * judge its change, optional per workspace or per repository. Everything here is a person's
 * decision no agent can take: turning it on, which standards a repository uses, what a standard
 * says, and approving the checks.
 */
export function HdpSettings() {
  const t = useT();
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const [status, setStatus] = useState<HdpWorkspaceStatus | null>(null);

  const reload = useCallback(async () => {
    if (!workspaceId) return;
    const s = await hdpStatus(workspaceId);
    if (useWorkspaceStore.getState().activeWorkspaceId !== workspaceId) return;
    setStatus(s);
  }, [workspaceId]);

  useEffect(() => {
    setStatus(null);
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

  return (
    <section className="space-y-5">
      <p className="max-w-[72ch] text-[12px] leading-snug text-[var(--cf-text-muted)]">{t("hdp.hint")}</p>

      <label className="flex items-start gap-2.5">
        <span className="mt-[1px]">
          <Checkbox checked={status.workspaceOn} onChange={(next) => void hdpSetEnabled(workspaceId, null, next ? "on" : "off").catch(fail)} />
        </span>
        <span className="text-[12.5px] text-[var(--cf-text)]">
          {t("hdp.workspaceOn")}
          <span className="mt-0.5 block text-[11.5px] text-[var(--cf-text-muted)]">{t("hdp.workspaceOnHint")}</span>
        </span>
      </label>

      <div className="space-y-3">
        <h3 className={heading}>{t("hdp.repositories")}</h3>
        {status.repositories.length === 0 && <p className="text-[12px] text-[var(--cf-text-muted)]">{t("hdp.noRepositories")}</p>}
        {status.repositories.map((repo) => (
          <RepositoryRow key={repo.projectId} workspaceId={workspaceId} repo={repo} />
        ))}
      </div>

      <Library />
    </section>
  );
}

type RepoTab = "standards" | "structure" | "checks" | "architecture";

const TAB_LABEL = { standards: "hdp.tabStandards", structure: "hdp.tabStructure", checks: "hdp.tabChecks", architecture: "hdp.tabArchitecture" } as const;

function RepositoryRow({ workspaceId, repo }: { workspaceId: string; repo: HdpRepositoryStatus }) {
  const t = useT();
  const row = useRef<HTMLDivElement>(null);
  // «Reglas de este repositorio» in Arquitectura leads here, onto this repository's rules.
  const [tab, setTab] = useState<RepoTab | null>(() => (takeArchRulesRequest(repo.projectId) ? "architecture" : null));
  useEffect(() => {
    if (tab === "architecture") row.current?.scrollIntoView({ block: "nearest" });
    // Only where the row opened on its rules: a tab the person picks must not move the page.
  }, []);
  const own = repo.source === "repository" ? (repo.enabled ? "on" : "off") : "inherit";
  return (
    <div ref={row} className="rounded-md border border-[var(--cf-border)] p-3">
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
        <>
          <div className="mt-2 flex gap-1">
            {(["standards", "structure", "checks", "architecture"] as const).map((id) => (
              <button
                key={id}
                className={buttonClass({ size: "sm", variant: tab === id ? "secondary" : "ghost" })}
                aria-expanded={tab === id}
                onClick={() => setTab(tab === id ? null : id)}
              >
                {t(TAB_LABEL[id])}
                {id === "architecture" && repo.architectureRules > 0 ? ` · ${repo.architectureRules}` : ""}
              </button>
            ))}
          </div>
          {tab === "standards" || tab === "structure" ? <RepoStandardsView projectId={repo.projectId} tab={tab} /> : null}
          {tab === "checks" && <ChecksView repo={repo} />}
          {tab === "architecture" && <ArchRulesEditor projectId={repo.projectId} repository={repo.repository} />}
        </>
      )}
      {!repo.enabled && tab === "architecture" && (
        <>
          <p className={`mt-2 ${muted}`}>{t("hdp.arch.offHint")}</p>
          <ArchRulesEditor projectId={repo.projectId} repository={repo.repository} />
        </>
      )}
    </div>
  );
}

function RepoStandardsView({ projectId, tab }: { projectId: string; tab: "standards" | "structure" }) {
  const t = useT();
  const [data, setData] = useState<RepoStandards | null>(null);
  const load = useCallback(() => void hdpRepoStandards(projectId).then(setData).catch(fail), [projectId]);
  useEffect(() => {
    load();
    const off = listen("harness:changed", load);
    return () => {
      void off.then((stop) => stop());
    };
  }, [load]);
  if (!data) return <p className={`mt-2 ${muted}`}>{t("hdp.loading")}</p>;

  if (tab === "structure") {
    return (
      <div className="mt-2 space-y-1.5">
        <p className={muted}>{t("hdp.structureHint")}</p>
        {data.structure ? <pre className={pre}>{data.structure}</pre> : <p className={muted}>{t("hdp.structureEmpty")}</p>}
      </div>
    );
  }
  return (
    <div className="mt-2 space-y-2 text-[12px]">
      {data.stack.length > 0 && (
        <p className={muted}>
          {t("hdp.stack")}: {data.stack.join(" · ")}
        </p>
      )}
      <ul className="space-y-1">
        {data.standards.map((s) => (
          <li key={s.id} className="flex items-start gap-2">
            <span className="mt-[1px]">
              <Checkbox checked={s.on} onChange={(next) => void hdpSetRepoStandard(projectId, s.id, next).catch(fail)} />
            </span>
            <span className="min-w-0">
              <span className="text-[var(--cf-text)]">{s.title}</span> <OriginBadge origin={s.origin} />
              <span className={`block ${muted}`}>{s.description}</span>
            </span>
          </li>
        ))}
      </ul>
      {(data.ruleFiles.length > 0 || data.repoSkills.length > 0) && (
        <div className="rounded bg-[var(--cf-bg-subtle)] p-2">
          <p className="text-[var(--cf-text)]">{t("hdp.repoRules")}</p>
          {data.ruleFiles.length > 0 && <p className={muted}>{data.ruleFiles.join(", ")}</p>}
          {data.repoSkills.map((s) => (
            <p key={s.id} className={muted}>
              <span className="font-mono">{s.id}</span> — {s.description}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

function OriginBadge({ origin, edited }: { origin: string; edited?: boolean }) {
  const t = useT();
  const label = edited ? t("hdp.originEdited") : origin === "hdp" ? "HDP" : origin === "codeflow" ? "CodeFlow" : t("hdp.originCustom");
  return <span className="rounded border border-[var(--cf-border)] px-1 text-[10px] text-[var(--cf-text-muted)]">{label}</span>;
}

function ChecksView({ repo }: { repo: HdpRepositoryStatus }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<HdpChecksSummary | null>(null);
  const profileState = repo.error ? "error" : !repo.text ? "missing" : repo.approved ? "approved" : "pending";
  const approve = async () => {
    const ok = await confirmAction(t("hdp.approveBody", { repo: repo.repository }), false, t("hdp.approve"));
    if (ok) await hdpApproveProfile(repo.projectId, repo.digest);
  };
  const run = () => {
    setRunning(true);
    setResult(null);
    void hdpRunChecks(repo.projectId)
      .then(setResult)
      .catch(fail)
      .finally(() => setRunning(false));
  };
  return (
    <div className="mt-2 space-y-2 text-[12px]">
      <p className={muted}>{t("hdp.checksHint")}</p>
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
            <>
              <button className={buttonClass({ size: "sm" })} disabled={running} onClick={run}>
                {running ? t("hdp.verifying") : t("hdp.runChecks")}
              </button>
              <button className={buttonClass({ size: "sm", variant: "ghost" })} onClick={() => void hdpRevokeProfile(repo.projectId).catch(fail)}>
                {t("hdp.revoke")}
              </button>
            </>
          )}
          {(repo.text || repo.proposal) && (
            <button className={buttonClass({ size: "sm", variant: "ghost" })} onClick={() => setOpen(!open)}>
              {open ? t("hdp.hideProfile") : t("hdp.showProfile")}
            </button>
          )}
        </span>
      </div>
      {(repo.text || repo.proposal) && <p className={muted}>{repo.location === "repository" ? t("hdp.locationRepository") : t("hdp.locationCodeflow")}</p>}
      {open && <pre className={pre}>{repo.text || repo.proposal}</pre>}
      {result && (
        <div className="rounded bg-[var(--cf-bg-subtle)] p-2">
          <p className="font-medium text-[var(--cf-text)]">{result.verdict}</p>
          {result.findings.slice(0, 6).map((f, i) => (
            <p key={i} className={muted}>
              {f.check}: {f.message}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

/** Every standard, to read, edit, reset or add one of the person's own. */
function Library() {
  const t = useT();
  const [list, setList] = useState<Standard[]>([]);
  const [editing, setEditing] = useState<{ text: string; replacing: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const load = useCallback(() => void hdpStandards().then(setList).catch(fail), []);
  useEffect(() => {
    load();
    const off = listen("harness:changed", load);
    return () => {
      void off.then((stop) => stop());
    };
  }, [load]);

  const save = () => {
    if (!editing) return;
    setError(null);
    void hdpSaveStandard(editing.text, editing.replacing)
      .then(() => setEditing(null))
      .catch((e: unknown) => setError(String(e)));
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <h3 className={heading}>{t("hdp.library")}</h3>
        <button
          className={`ml-auto ${buttonClass({ size: "sm" })}`}
          onClick={() => void hdpStandardTemplate().then((text) => setEditing({ text, replacing: null })).catch(fail)}
        >
          {t("hdp.newStandard")}
        </button>
      </div>
      <p className={muted}>{t("hdp.libraryHint")}</p>

      {editing && (
        <div className="space-y-1.5 rounded-md border border-[var(--cf-border)] p-2">
          <textarea
            className="h-[360px] w-full resize-y rounded border border-[var(--cf-border)] bg-[var(--cf-bg)] p-2 font-mono text-[11.5px] leading-snug text-[var(--cf-text)]"
            value={editing.text}
            spellCheck={false}
            onChange={(e) => setEditing({ ...editing, text: e.target.value })}
          />
          {error && <p className="text-[11.5px] text-[var(--cf-danger,#dc2626)]">{error}</p>}
          <div className="flex justify-end gap-1.5">
            <button className={buttonClass({ size: "sm", variant: "ghost" })} onClick={() => setEditing(null)}>
              {t("hdp.cancelEdit")}
            </button>
            <button className={buttonClass({ size: "sm", variant: "primary" })} onClick={save}>
              {t("hdp.saveStandard")}
            </button>
          </div>
        </div>
      )}

      <ul className="divide-y divide-[var(--cf-border)] rounded-md border border-[var(--cf-border)]">
        {list.map((s) => (
          <li key={s.id} className="p-2 text-[12px]">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[var(--cf-text)]">{s.title}</span>
              <OriginBadge origin={s.origin} edited={s.edited} />
              <span className={muted}>{s.applies.join(", ")}</span>
              <span className="ml-auto flex gap-1">
                <button className={buttonClass({ size: "sm", variant: "ghost" })} onClick={() => setOpen(open === s.id ? null : s.id)}>
                  {open === s.id ? t("hdp.hideProfile") : t("hdp.view")}
                </button>
                <button className={buttonClass({ size: "sm", variant: "ghost" })} onClick={() => setEditing({ text: s.text, replacing: s.id })}>
                  {t("hdp.edit")}
                </button>
                {s.edited && (
                  <button className={buttonClass({ size: "sm", variant: "ghost" })} onClick={() => void hdpResetStandard(s.id).catch(fail)}>
                    {t("hdp.restore")}
                  </button>
                )}
                {!s.builtin && (
                  <button
                    className={buttonClass({ size: "sm", variant: "ghost" })}
                    onClick={() =>
                      void confirmAction(t("hdp.deleteStandard", { title: s.title }), true, t("hdp.delete")).then((ok) => (ok ? hdpResetStandard(s.id) : undefined)).catch(fail)
                    }
                  >
                    {t("hdp.delete")}
                  </button>
                )}
              </span>
            </div>
            <p className={muted}>{s.description}</p>
            {open === s.id && <pre className={`mt-1.5 ${pre}`}>{s.body}</pre>}
          </li>
        ))}
      </ul>
    </div>
  );
}
