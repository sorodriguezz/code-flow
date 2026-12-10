import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { ShieldAlert, X } from "lucide-react";
import {
  hdpAcceptIncomplete,
  hdpDismissTurnCheck,
  hdpProfileStatus,
  hdpTurnCheck,
  type HdpRuleVerdict,
  type HdpTurnCheck,
  type HdpTurnCoverage,
} from "../../lib/tauri/harnessCommands";
import { useT } from "../../state/languageStore";

const VIOLATED: HdpRuleVerdict["state"] = "verified-failed";
const PARTIAL: HdpRuleVerdict["state"] = "partial";
const LIVE_CHANGES = new Set(["new", "worsened"]);
const INCOMPLETE = "incomplete";
const LIST_SEPARATOR = ", ";
const FAILED_STATES = new Set(["failed", "error"]);
const TEXT_ONLY: HdpTurnCoverage["hold"] = "text-only";

function rulesToReview(check: HdpTurnCheck | null): HdpRuleVerdict[] {
  const verdicts = check?.rules?.verdicts ?? [];
  return verdicts.filter((verdict) => {
    const live = verdict.findings.some((finding) => LIVE_CHANGES.has(finding.change));
    return verdict.state === VIOLATED || (verdict.state === PARTIAL && live);
  });
}

function missingOf(coverage: HdpTurnCoverage | null): string[] {
  const state = coverage?.coverage;
  return state && state.state === INCOMPLETE ? state.missing : [];
}

/**
 * Above a chat's composer, only where HDP is on: how the normative profile reached the last turn
 * when not every obligation fitted (and, in strict mode, the way to continue anyway), and what
 * CodeFlow found after the last turn that changed files — new files out of the repository's
 * layout, approved checks that failed, rules the change may break. The next turn is told the
 * findings once (`harness::evidence::turn_note`); this is the person's view of them. Asked again
 * after every turn (`sending` goes false) and whenever HDP's state changes.
 */
export function HdpTurnBanner({ conversationId, sending }: { conversationId: string; sending: boolean }) {
  const t = useT();
  const [check, setCheck] = useState<HdpTurnCheck | null>(null);
  const [coverage, setCoverage] = useState<HdpTurnCoverage | null>(null);
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    if (sending) return;
    let live = true;
    const ask = () => {
      void hdpTurnCheck(conversationId)
        .then((found) => live && setCheck(found))
        .catch(() => live && setCheck(null));
      void hdpProfileStatus(conversationId)
        .then((found) => live && setCoverage(found))
        .catch(() => live && setCoverage(null));
    };
    ask();
    const off = listen<{ conversationId?: string }>("harness:changed", (event) => {
      const mine = !event.payload.conversationId || event.payload.conversationId === conversationId;
      if (mine) ask();
    });
    return () => {
      live = false;
      void off.then((stop) => stop());
    };
  }, [conversationId, sending]);

  if (sending) return null;
  const missing = missingOf(coverage);
  const missingText = missing.join(LIST_SEPARATOR);
  const breached = coverage?.breached ?? [];
  const coverageBanner = coverage && (missing.length > 0 || breached.length > 0) && (
    <div className="mb-1.5 rounded-lg border border-[var(--cf-border)] px-2.5 py-1.5 text-[12px] text-[var(--cf-text-muted)]">
      <div className="flex items-start gap-2">
        <ShieldAlert size={13} className="mt-0.5 shrink-0 text-[var(--cf-warning,#b45309)]" />
        <div className="min-w-0 flex-1 space-y-1">
          <p>
            {coverage.writesHeld
              ? t("hdp.coverageHeld", { repo: coverage.project })
              : coverage.acceptedIncomplete
                ? t("hdp.coverageAccepted", { missing: missingText })
                : t("hdp.coverageIncomplete", { repo: coverage.project, missing: missingText })}
          </p>
          {coverage.hold === TEXT_ONLY && <p className="text-[11.5px]">{t("hdp.coverageTextOnly")}</p>}
          {breached.length > 0 && <p className="text-[11.5px] text-[var(--cf-text)]">{t("hdp.coverageBreached", { files: breached.join(LIST_SEPARATOR) })}</p>}
          {coverage.writesHeld && (
            <>
              <p className="text-[11.5px]">{t("hdp.coverageMissing", { missing: missingText })}</p>
              {confirming ? (
                <div className="space-y-1">
                  <p className="text-[11.5px] text-[var(--cf-text)]">{t("hdp.coverageConfirm", { missing: missingText })}</p>
                  <div className="flex gap-1.5">
                    <button
                      className="rounded border border-[var(--cf-border)] px-2 py-0.5 text-[11.5px] text-[var(--cf-text)] hover:bg-[var(--cf-hover)]"
                      onClick={() => {
                        setConfirming(false);
                        setCoverage(null);
                        void hdpAcceptIncomplete(conversationId, true);
                      }}
                    >
                      {t("hdp.coverageConfirmYes")}
                    </button>
                    <button className="rounded px-2 py-0.5 text-[11.5px] hover:bg-[var(--cf-hover)]" onClick={() => setConfirming(false)}>
                      {t("hdp.coverageConfirmNo")}
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  className="rounded border border-[var(--cf-border)] px-2 py-0.5 text-[11.5px] text-[var(--cf-text)] hover:bg-[var(--cf-hover)]"
                  title={t("hdp.coverageContinueHint")}
                  onClick={() => setConfirming(true)}
                >
                  {t("hdp.coverageContinue")}
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
  if (!check) return coverageBanner || null;
  const failed = FAILED_STATES.has(check.checks);
  const rules = rulesToReview(check);
  const summary = [
    check.layout.length > 0 ? t("hdp.turnLayout", { n: check.layout.length }) : null,
    failed ? t("hdp.turnChecks", { status: check.checks.toUpperCase() }) : null,
    rules.length > 0 ? t("hdp.turnRules", { n: rules.length }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <>
      {coverageBanner}
      <div className="mb-1.5 rounded-lg border border-[var(--cf-border)] px-2.5 py-1.5 text-[12px] text-[var(--cf-text-muted)]">
        <div className="flex items-center gap-2">
          <ShieldAlert size={13} className="shrink-0 text-[var(--cf-warning,#b45309)]" />
          <button className="min-w-0 flex-1 truncate text-left" onClick={() => setOpen(!open)} title={t("hdp.turnDetails")}>
            {t("hdp.turnFound", { repo: check.repository })} {summary}
          </button>
          <button
            className="shrink-0 rounded p-0.5 hover:bg-[var(--cf-hover)]"
            aria-label={t("hdp.turnDismiss")}
            title={t("hdp.turnDismiss")}
            onClick={() => {
              setCheck(null);
              void hdpDismissTurnCheck(conversationId);
            }}
          >
            <X size={12} />
          </button>
        </div>
        {open && (
          <div className="mt-1.5 space-y-1 pl-5 text-[11.5px]">
            {check.layout.map((f) => (
              <p key={f.file}>
                <span className="font-mono text-[var(--cf-text)]">{f.file}</span> {f.message}
              </p>
            ))}
            {failed && <pre className="whitespace-pre-wrap font-mono text-[11px]">{check.failures}</pre>}
            {rules.map((verdict) => {
              const first = verdict.findings.find((finding) => LIVE_CHANGES.has(finding.change));
              const place = first?.file ? `${first.file}${first.line ? `:${first.line}` : ""}` : "";
              const notRun = verdict.notRun.join(LIST_SEPARATOR);
              return (
                <div key={verdict.rule}>
                  <p>
                    <span className="font-mono text-[var(--cf-text)]">{verdict.rule}</span> {verdict.severity} —{" "}
                    {verdict.state === VIOLATED ? t("hdp.ruleViolated") : t("hdp.rulePossible")}
                    {place && <span className="font-mono"> {place}</span>}
                  </p>
                  <p className="pl-3">{verdict.statement}</p>
                  {first?.excerpt && <pre className="whitespace-pre-wrap pl-3 font-mono text-[11px]">{first.excerpt}</pre>}
                  {notRun && <p className="pl-3">{t("hdp.ruleNotRun", { verifiers: notRun })}</p>}
                </div>
              );
            })}
            <p>{t("hdp.turnNext")}</p>
          </div>
        )}
      </div>
    </>
  );
}
