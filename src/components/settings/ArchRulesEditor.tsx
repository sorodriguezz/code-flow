import { useCallback, useEffect, useId, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { CheckCircle2, CircleDashed, XCircle } from "lucide-react";
import {
  hdpApproveArchRules,
  hdpArchRules,
  hdpCheckArchRules,
  hdpProposeArchRules,
  hdpSaveArchRules,
  type ArchOutcome,
  type ArchProposal,
  type ArchRule,
  type ArchRuleSet,
  type ArchRulesStatus,
} from "../../lib/tauri/harnessCommands";
import {
  ARCH_KINDS,
  ARCH_KIND_LABEL,
  cleanRule,
  cleanRuleSet,
  describeRule,
  emptyRule,
  formatLayers,
  formatModules,
  joinList,
  mergeProposal,
  parseLayers,
  parseModules,
  ruleIssue,
  sameRules,
  splitList,
} from "../../lib/quality/archRules";
import { useT } from "../../state/languageStore";
import { pushErrorToast } from "../../state/toastStore";
import { confirmAction } from "../../state/confirmStore";
import { buttonClass } from "../common/Button";
import { Checkbox } from "../common/Checkbox";
import { Select } from "../common/Select";
import { chipClass, fieldClass } from "../common/recipes";

const fail = (e: unknown) => pushErrorToast(String(e));

const muted = "text-[11.5px] text-[var(--cf-text-muted)]";
const pre = "max-h-[320px] overflow-auto whitespace-pre-wrap rounded bg-[var(--cf-bg-subtle)] p-2 font-mono text-[11px] leading-snug text-[var(--cf-text)]";
const label = "block text-[11.5px] text-[var(--cf-text-muted)]";

/**
 * A repository's architecture rules, where its standards are set up: listed in plain words, with
 * a form to add, change or remove one, «Probar» to see what breaks before anything is saved, and
 * «Proponer desde el código» for a starting set read off the imports as they are. Saving is the
 * person's approval of the rules as written — the same decision as approving a quality profile.
 */
export function ArchRulesEditor({ projectId, repository }: { projectId: string; repository: string }) {
  const t = useT();
  const [status, setStatus] = useState<ArchRulesStatus | null>(null);
  const [draft, setDraft] = useState<ArchRuleSet>({ modules: {}, rules: [] });
  const [place, setPlace] = useState<"repository" | "codeflow">("codeflow");
  /** The rule in the form: its index in the draft, or -1 for one being added. */
  const [editing, setEditing] = useState<{ index: number; rule: ArchRule } | null>(null);
  const [modulesText, setModulesText] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<ArchOutcome | null>(null);
  const [proposal, setProposal] = useState<{ found: ArchProposal; ticked: string[] } | null>(null);
  const [busy, setBusy] = useState<"test" | "propose" | "save" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showFile, setShowFile] = useState(false);

  const adopt = useCallback((next: ArchRulesStatus) => {
    setStatus(next);
    setDraft(cleanRuleSet(next.rules));
    setPlace(next.location);
  }, []);

  // Approved rules whose file is gone are still checked: saving writes the file again.
  const dirty = status !== null && (!sameRules(draft, status.rules) || (status.text !== "" && place !== status.location) || (status.changed && status.text === ""));
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;

  useEffect(() => {
    let live = true;
    const load = () =>
      void hdpArchRules(projectId)
        .then((next) => {
          if (!live) return;
          // An edit in progress is not thrown away because something else changed.
          if (dirtyRef.current) setStatus(next);
          else adopt(next);
        })
        .catch(fail);
    load();
    const off = listen("harness:changed", load);
    return () => {
      live = false;
      void off.then((stop) => stop());
    };
  }, [projectId, adopt]);

  if (!status) return <p className={`mt-2 ${muted}`}>{t("hdp.loading")}</p>;

  const state = status.error ? "error" : status.changed || (status.text !== "" && !status.approved) ? "pending" : status.approved ? "approved" : "none";

  const test = () => {
    setBusy("test");
    setError(null);
    void hdpCheckArchRules(projectId, cleanRuleSet(draft))
      .then(setOutcome)
      .catch((e: unknown) => setError(String(e)))
      .finally(() => setBusy(null));
  };
  const propose = () => {
    setBusy("propose");
    setError(null);
    void hdpProposeArchRules(projectId)
      .then((found) => setProposal({ found, ticked: [] }))
      .catch((e: unknown) => setError(String(e)))
      .finally(() => setBusy(null));
  };
  const save = async () => {
    const body = draft.rules.length === 0 ? t("hdp.arch.saveEmptyBody", { repo: repository }) : t("hdp.arch.saveBody", { repo: repository, n: draft.rules.length });
    if (!(await confirmAction(body, false, t("hdp.arch.save")))) return;
    setBusy("save");
    setError(null);
    try {
      adopt(await hdpSaveArchRules(projectId, cleanRuleSet(draft), place));
      setOutcome(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  };
  const approve = async () => {
    if (!(await confirmAction(t("hdp.arch.approveBody", { repo: repository }), false, t("hdp.approve")))) return;
    await hdpApproveArchRules(projectId, status.digest);
    adopt(await hdpArchRules(projectId));
  };
  const keep = (index: number, rule: ArchRule) => {
    const rules = [...draft.rules];
    if (index < 0) rules.push(cleanRule(rule));
    else rules[index] = cleanRule(rule);
    setDraft({ ...draft, rules });
    setEditing(null);
    setOutcome(null);
  };
  const remove = (index: number) => {
    setDraft({ ...draft, rules: draft.rules.filter((_, i) => i !== index) });
    setOutcome(null);
  };
  const acceptProposal = () => {
    if (!proposal) return;
    setDraft(mergeProposal(draft, proposal.found, proposal.ticked, t("hdp.arch.proposedReason")));
    setProposal(null);
    setOutcome(null);
  };

  return (
    <div className="mt-2 space-y-2.5 text-[12px]">
      <p className={muted}>{t("hdp.arch.hint")}</p>

      <div className="flex flex-wrap items-center gap-2">
        {state === "approved" && <CheckCircle2 size={13} className="text-[var(--cf-success,#16a34a)]" aria-hidden />}
        {state === "pending" && <CircleDashed size={13} className="text-[var(--cf-warning,#b45309)]" aria-hidden />}
        {state === "error" && <XCircle size={13} className="text-[var(--cf-danger,#dc2626)]" aria-hidden />}
        <span className="text-[var(--cf-text)]" role="status">
          {state === "approved" && t("hdp.arch.approved", { by: status.approvedBy, n: status.rules.rules.length })}
          {state === "pending" && t(status.text === "" ? "hdp.arch.removed" : "hdp.arch.pending")}
          {state === "error" && t("hdp.arch.error", { error: status.error ?? "" })}
          {state === "none" && t("hdp.arch.none")}
        </span>
        <span className="ml-auto flex flex-wrap gap-1.5">
          <button type="button" className={buttonClass({ size: "sm" })} disabled={busy !== null} onClick={propose}>
            {busy === "propose" ? t("hdp.arch.proposing") : t("hdp.arch.propose")}
          </button>
          <button type="button" className={buttonClass({ size: "sm" })} disabled={busy !== null || draft.rules.length === 0} onClick={test}>
            {busy === "test" ? t("hdp.arch.testing") : t("hdp.arch.test")}
          </button>
          {state === "pending" && status.text !== "" && !dirty && (
            <button type="button" className={buttonClass({ size: "sm", variant: "primary" })} onClick={() => void approve().catch(fail)}>
              {t("hdp.approve")}
            </button>
          )}
        </span>
      </div>

      {draft.rules.length > 0 && (
        <ul className="divide-y divide-[var(--cf-border)] rounded-md border border-[var(--cf-border)]" aria-label={t("hdp.arch.rules")}>
          {draft.rules.map((rule, index) => (
            <li key={`${rule.name}-${index}`} className="p-2">
              {editing?.index === index ? (
                <RuleForm rule={editing.rule} others={draft.rules.filter((_, i) => i !== index)} onChange={(next) => setEditing({ index, rule: next })} onDone={() => keep(index, editing.rule)} onCancel={() => setEditing(null)} />
              ) : (
                <div className="flex flex-wrap items-start gap-2">
                  <span className="min-w-0 flex-1">
                    <span className="text-[var(--cf-text)]">{describeRule(rule, t)}</span>
                    <span className={`block ${muted}`}>
                      <span className="font-mono">{rule.name}</span>
                      {rule.reason ? ` — ${rule.reason}` : ""}
                    </span>
                  </span>
                  <span className={chipClass(rule.severity === "advisory" ? "neutral" : "warn")}>{t(rule.severity === "advisory" ? "hdp.arch.advisory" : "hdp.arch.blocking")}</span>
                  <span className="flex gap-1">
                    <button type="button" className={buttonClass({ size: "sm", variant: "ghost" })} onClick={() => setEditing({ index, rule })} aria-label={`${t("hdp.edit")} · ${rule.name}`}>
                      {t("hdp.edit")}
                    </button>
                    <button type="button" className={buttonClass({ size: "sm", variant: "ghost" })} onClick={() => remove(index)} aria-label={`${t("hdp.arch.remove")} · ${rule.name}`}>
                      {t("hdp.arch.remove")}
                    </button>
                  </span>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {editing?.index === -1 ? (
        <div className="rounded-md border border-[var(--cf-border)] p-2">
          <RuleForm rule={editing.rule} others={draft.rules} onChange={(next) => setEditing({ index: -1, rule: next })} onDone={() => keep(-1, editing.rule)} onCancel={() => setEditing(null)} />
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" className={buttonClass({ size: "sm" })} onClick={() => setEditing({ index: -1, rule: emptyRule("forbid") })}>
            {t("hdp.arch.add")}
          </button>
          <button type="button" className={buttonClass({ size: "sm", variant: "ghost" })} aria-expanded={modulesText !== null} onClick={() => setModulesText(modulesText === null ? formatModules(draft.modules) : null)}>
            {t("hdp.arch.modules", { n: Object.keys(draft.modules).length })}
          </button>
          {status.text !== "" && (
            <button type="button" className={buttonClass({ size: "sm", variant: "ghost" })} aria-expanded={showFile} onClick={() => setShowFile(!showFile)}>
              {showFile ? t("hdp.arch.hideFile") : t("hdp.arch.showFile")}
            </button>
          )}
        </div>
      )}

      {modulesText !== null && (
        <label className="block space-y-1">
          <span className={label}>{t("hdp.arch.modulesHint")}</span>
          <textarea
            className={`${fieldClass({ size: "sm" })} h-auto w-full resize-y py-1.5 font-mono`}
            rows={5}
            value={modulesText}
            spellCheck={false}
            onChange={(e) => {
              setModulesText(e.target.value);
              setDraft({ ...draft, modules: parseModules(e.target.value) });
              setOutcome(null);
            }}
          />
        </label>
      )}

      {showFile && status.text !== "" && <pre className={pre}>{status.text}</pre>}

      {proposal && <ProposalView proposal={proposal.found} ticked={proposal.ticked} onTick={(ticked) => setProposal({ ...proposal, ticked })} onAccept={acceptProposal} onDiscard={() => setProposal(null)} />}

      {error && (
        <p className="text-[11.5px] text-[var(--cf-danger,#dc2626)]" role="alert">
          {error}
        </p>
      )}

      {outcome && <OutcomeView outcome={outcome} />}

      {(dirty || draft.rules.length > 0) && (
        <div className="flex flex-wrap items-center gap-2 border-t border-[var(--cf-border)] pt-2">
          <span className="w-[230px]">
            <Select
              size="sm"
              ariaLabel={t("hdp.arch.placeLabel")}
              value={place}
              onChange={(value) => setPlace(value as "repository" | "codeflow")}
              options={[
                { value: "codeflow", label: t("hdp.arch.placeCodeflow") },
                { value: "repository", label: t("hdp.arch.placeRepository") },
              ]}
            />
          </span>
          <span className={`min-w-0 flex-1 ${muted}`}>{place === "repository" ? t("hdp.arch.placeRepositoryHint", { path: status.path }) : t("hdp.arch.placeCodeflowHint")}</span>
          {dirty && (
            <>
              <button type="button" className={buttonClass({ size: "sm", variant: "ghost" })} onClick={() => adopt(status)}>
                {t("hdp.arch.discard")}
              </button>
              <button type="button" className={buttonClass({ size: "sm", variant: "primary" })} disabled={busy !== null || editing !== null} onClick={() => void save()}>
                {busy === "save" ? t("hdp.arch.saving") : t("hdp.arch.save")}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function RuleForm({ rule, others, onChange, onDone, onCancel }: { rule: ArchRule; others: readonly ArchRule[]; onChange: (rule: ArchRule) => void; onDone: () => void; onCancel: () => void }) {
  const t = useT();
  const id = useId();
  // The lists are kept as typed while the form is open: «orders, » must not lose its comma mid-word.
  const [text, setText] = useState({ from: joinList(rule.from), to: joinList(rule.to), among: joinList(rule.among), layers: formatLayers(rule.layers) });
  const issue = ruleIssue(rule, others);
  const pair = rule.kind === "forbid" || rule.kind === "only";
  const field = fieldClass({ size: "sm", className: "w-full font-mono" });
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!issue) onDone();
      }}
    >
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="space-y-1" htmlFor={`${id}-name`}>
          <span className={label}>{t("hdp.arch.fieldName")}</span>
          <input id={`${id}-name`} className={field} value={rule.name} placeholder="orders-no-billing" spellCheck={false} onChange={(e) => onChange({ ...rule, name: e.target.value })} />
        </label>
        <div className="space-y-1">
          <span className={label}>{t("hdp.arch.fieldKind")}</span>
          <Select size="sm" ariaLabel={t("hdp.arch.fieldKind")} value={rule.kind} onChange={(value) => onChange({ ...rule, kind: value as ArchRule["kind"] })} options={ARCH_KINDS.map((kind) => ({ value: kind, label: t(ARCH_KIND_LABEL[kind]) }))} />
        </div>
      </div>
      {pair && (
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="space-y-1" htmlFor={`${id}-from`}>
            <span className={label}>{t(rule.kind === "forbid" ? "hdp.arch.fieldFromForbid" : "hdp.arch.fieldFromOnly")}</span>
            <input
              id={`${id}-from`}
              className={field}
              value={text.from}
              placeholder="orders, src/api/**"
              spellCheck={false}
              onChange={(e) => {
                setText({ ...text, from: e.target.value });
                onChange({ ...rule, from: splitList(e.target.value) });
              }}
            />
          </label>
          <label className="space-y-1" htmlFor={`${id}-to`}>
            <span className={label}>{t("hdp.arch.fieldTo")}</span>
            <input
              id={`${id}-to`}
              className={field}
              value={text.to}
              placeholder="billing"
              spellCheck={false}
              onChange={(e) => {
                setText({ ...text, to: e.target.value });
                onChange({ ...rule, to: splitList(e.target.value) });
              }}
            />
          </label>
        </div>
      )}
      {rule.kind === "acyclic" && (
        <label className="block space-y-1" htmlFor={`${id}-among`}>
          <span className={label}>{t("hdp.arch.fieldAmong")}</span>
          <input
            id={`${id}-among`}
            className={field}
            value={text.among}
            placeholder="orders, billing, shared"
            spellCheck={false}
            onChange={(e) => {
              setText({ ...text, among: e.target.value });
              onChange({ ...rule, among: splitList(e.target.value) });
            }}
          />
        </label>
      )}
      {rule.kind === "layers" && (
        <label className="block space-y-1" htmlFor={`${id}-layers`}>
          <span className={label}>{t("hdp.arch.fieldLayers")}</span>
          <textarea
            id={`${id}-layers`}
            className={`${field} h-auto resize-y py-1.5`}
            rows={4}
            value={text.layers}
            placeholder={"api\norders, billing\nshared"}
            spellCheck={false}
            onChange={(e) => {
              setText({ ...text, layers: e.target.value });
              onChange({ ...rule, layers: parseLayers(e.target.value) });
            }}
          />
        </label>
      )}
      <p className={muted}>{t("hdp.arch.fieldModulesHint")}</p>
      <div className="grid gap-2 sm:grid-cols-[1fr_180px]">
        <label className="space-y-1" htmlFor={`${id}-reason`}>
          <span className={label}>{t("hdp.arch.fieldReason")}</span>
          <input id={`${id}-reason`} className={fieldClass({ size: "sm", className: "w-full" })} value={rule.reason} onChange={(e) => onChange({ ...rule, reason: e.target.value })} />
        </label>
        <div className="space-y-1">
          <span className={label}>{t("hdp.arch.fieldSeverity")}</span>
          <Select
            size="sm"
            ariaLabel={t("hdp.arch.fieldSeverity")}
            value={rule.severity}
            onChange={(value) => onChange({ ...rule, severity: value === "advisory" ? "advisory" : "blocking" })}
            options={[
              { value: "blocking", label: t("hdp.arch.blocking") },
              { value: "advisory", label: t("hdp.arch.advisory") },
            ]}
          />
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        {issue && <span className={`mr-auto ${muted}`}>{t(issue)}</span>}
        <button type="button" className={buttonClass({ size: "sm", variant: "ghost" })} onClick={onCancel}>
          {t("hdp.cancelEdit")}
        </button>
        <button type="submit" className={buttonClass({ size: "sm", variant: "primary" })} disabled={issue !== null}>
          {t("hdp.arch.done")}
        </button>
      </div>
    </form>
  );
}

function ProposalView({ proposal, ticked, onTick, onAccept, onDiscard }: { proposal: ArchProposal; ticked: string[]; onTick: (ticked: string[]) => void; onAccept: () => void; onDiscard: () => void }) {
  const t = useT();
  const names = Object.keys(proposal.modules);
  return (
    <section className="space-y-2 rounded-md border border-[var(--cf-border)] bg-[var(--cf-bg-subtle)] p-2" aria-label={t("hdp.arch.proposal")}>
      <p className="font-medium text-[var(--cf-text)]">{t("hdp.arch.proposal")}</p>
      {names.length < 2 ? (
        <p className={muted}>{t("hdp.arch.proposalEmpty")}</p>
      ) : (
        <>
          <p className={muted}>{t("hdp.arch.proposalModules", { n: names.length, base: proposal.base || "/", names: names.join(", ") })}</p>
          {proposal.uses.length > 0 && (
            <p className={muted}>
              {t("hdp.arch.proposalUses")}{" "}
              {proposal.uses
                .slice(0, 12)
                .map(([from, to, files]) => `${from} → ${to} (${files})`)
                .join(" · ")}
            </p>
          )}
          {proposal.cycles.length > 0 && (
            <p className="text-[11.5px] text-[var(--cf-warning,#b45309)]">
              {t("hdp.arch.proposalCycles")} {proposal.cycles.map((cycle) => [...cycle, cycle[0]].join(" → ")).join(" · ")}
            </p>
          )}
          <ul className="space-y-1">
            {proposal.rules.map((rule) => (
              <li key={rule.name}>
                <label className="flex items-start gap-2">
                  <span className="mt-[1px]">
                    <Checkbox checked={ticked.includes(rule.name)} onChange={(on) => onTick(on ? [...ticked, rule.name] : ticked.filter((name) => name !== rule.name))} />
                  </span>
                  <span className="min-w-0">
                    <span className="text-[var(--cf-text)]">{describeRule(rule, t)}</span>
                    <span className={`block ${muted}`}>
                      <span className="font-mono">{rule.name}</span> · {t(rule.severity === "advisory" ? "hdp.arch.advisory" : "hdp.arch.blocking")}
                    </span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <p className={muted}>{t("hdp.arch.proposalHint")}</p>
        </>
      )}
      <div className="flex justify-end gap-1.5">
        <button type="button" className={buttonClass({ size: "sm", variant: "ghost" })} onClick={onDiscard}>
          {t("hdp.arch.proposalDiscard")}
        </button>
        {names.length >= 2 && (
          <button type="button" className={buttonClass({ size: "sm", variant: "primary" })} disabled={ticked.length === 0} onClick={onAccept}>
            {t("hdp.arch.proposalAccept", { n: ticked.length })}
          </button>
        )}
      </div>
    </section>
  );
}

function OutcomeView({ outcome }: { outcome: ArchOutcome }) {
  const t = useT();
  const languages = Object.entries(outcome.languages)
    .sort((a, b) => b[1] - a[1])
    .map(([language, files]) => `${language} ${files}`)
    .join(" · ");
  const total = outcome.violations.length + outcome.more;
  return (
    <section className="space-y-1.5 rounded-md bg-[var(--cf-bg-subtle)] p-2" aria-live="polite" aria-label={t("hdp.arch.test")}>
      <p className="font-medium text-[var(--cf-text)]">{total === 0 ? t("hdp.arch.testClean") : t("hdp.arch.testBroken", { n: total })}</p>
      <p className={muted}>
        {t("hdp.arch.testCovered", { files: outcome.files, imports: outcome.imports, ms: outcome.millis })}
        {languages ? ` · ${languages}` : ""}
        {outcome.unread > 0 ? ` · ${t("hdp.arch.testUnread", { n: outcome.unread })}` : ""}
      </p>
      {outcome.violations.length > 0 && (
        <ul className="max-h-[280px] space-y-1.5 overflow-auto">
          {outcome.violations.map((violation, index) => (
            <li key={index}>
              <span className="text-[var(--cf-text)]">{violation.message}</span>
              <span className={`block ${muted}`}>
                <span className="font-mono">
                  {violation.file}
                  {violation.line ? `:${violation.line}` : ""}
                </span>{" "}
                · <span className="font-mono">{violation.rule}</span> · {t(violation.severity === "advisory" ? "hdp.arch.advisory" : "hdp.arch.blocking")}
                {violation.reason ? ` · ${violation.reason}` : ""}
              </span>
              {violation.detail && <span className={`block whitespace-pre-wrap font-mono ${muted}`}>{violation.detail}</span>}
            </li>
          ))}
        </ul>
      )}
      {outcome.more > 0 && <p className={muted}>{t("hdp.arch.testMore", { n: outcome.more })}</p>}
    </section>
  );
}
