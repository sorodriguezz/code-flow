/**
 * What a contract makes of a collection's requests, as a list: the ones that do not satisfy it
 * first, then the ones it does not describe, then the rest (folded), and at the end the
 * operations no request exercises. The same shape as a comparison's list (`ContractChanges`), so
 * the two modes of the dialog read alike.
 */
import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { chipClass } from "../common/recipes";
import { useT } from "../../state/languageStore";
import { FORMAT_LABEL, USAGE_LABEL, USAGE_TONE, byState, shortRev } from "../../lib/contract/model";
import type { ContractCollectionCheck, UsageState } from "../../lib/tauri/contractCommands";

type Section = UsageState | "unused";

export function ContractUsage({ check }: { check: ContractCollectionCheck }) {
  const t = useT();
  const { usage } = check;
  // What needs a look is open; what is fine, or is only on the record, is folded until asked for.
  const [open, setOpen] = useState<Record<Section, boolean>>({ unsatisfied: true, undescribed: true, satisfied: false, skipped: false, unused: usage.unused.length <= 12 });
  const groups = byState(usage.requests);
  const toggle = (section: Section) => setOpen((current) => ({ ...current, [section]: !current[section] }));

  return (
    <div className="flex flex-col gap-2" data-testid="contract-usage">
      <div className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--cf-text-muted)]">
        <span className={chipClass("neutral")}>{FORMAT_LABEL[check.format]}</span>
        {check.from && <span className="min-w-0 truncate font-mono text-[11.5px]">{shortRev(check.from)}</span>}
        <span className="flex-1" />
        <span className={chipClass(usage.exercised === usage.operations ? "ok" : "neutral")}>{t("contract.usage.coverage", { exercised: usage.exercised, operations: usage.operations })}</span>
        {groups
          .filter((group) => group.state !== "skipped")
          .map((group) => (
            <span key={group.state} className={chipClass(USAGE_TONE[group.state])}>
              {group.requests.length} {t(USAGE_LABEL[group.state]).toLowerCase()}
            </span>
          ))}
      </div>

      {usage.requests.length === 0 && <p className="text-[12px] text-[var(--cf-text-muted)]">{t("contract.usage.empty")}</p>}

      {groups.map(({ state, requests }) => (
        <section key={state}>
          <button
            type="button"
            className="flex w-full items-center gap-1.5 py-0.5 text-left text-[11.5px] font-medium text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]"
            aria-expanded={open[state]}
            onClick={() => toggle(state)}
          >
            {open[state] ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            <span className={chipClass(USAGE_TONE[state])}>{t(USAGE_LABEL[state])}</span>
            <span>{requests.length}</span>
          </button>
          {open[state] && (
            <ul className="mt-1 flex flex-col gap-1.5">
              {requests.map((request) => (
                <li key={request.id} className="rounded-md border border-[var(--cf-border)] px-2.5 py-1.5">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <span className="text-[12px] font-medium text-[var(--cf-text)]">{request.name}</span>
                    <span className="min-w-0 break-all font-mono text-[11.5px] text-[var(--cf-text-muted)]">{request.sent}</span>
                    {request.operation && request.operation !== request.sent && <span className="min-w-0 break-all font-mono text-[11px] text-[var(--cf-text-faint)]">→ {request.operation}</span>}
                  </div>
                  {request.problems.length > 0 && (
                    <ul className="mt-1 flex flex-col gap-0.5">
                      {request.problems.map((problem, index) => (
                        <li key={`${problem.rule}-${problem.at}-${index}`} className="text-[12px] text-[var(--cf-text-muted)]">
                          {problem.at && <span className="break-all font-mono text-[11.5px] text-[var(--cf-text)]">{problem.at}: </span>}
                          {problem.message}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}

      {usage.operations > 0 && (
        <section>
          {usage.unused.length === 0 ? (
            <p className="text-[12px] text-[var(--cf-text-muted)]">{t("contract.usage.allUsed")}</p>
          ) : (
            <>
              <button
                type="button"
                className="flex w-full items-center gap-1.5 py-0.5 text-left text-[11.5px] font-medium text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]"
                aria-expanded={open.unused}
                onClick={() => toggle("unused")}
              >
                {open.unused ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                <span className={chipClass("neutral")}>{t("contract.usage.unused")}</span>
                <span>{usage.unused.length}</span>
              </button>
              {open.unused && (
                <div className="mt-1 rounded-md border border-[var(--cf-border)] px-2.5 py-1.5">
                  <p className="text-[12px] text-[var(--cf-text-muted)]">{t("contract.usage.unusedHint")}</p>
                  <ul className="mt-1 flex flex-col gap-0.5">
                    {usage.unused.map((label) => (
                      <li key={label} className="break-all font-mono text-[11.5px] text-[var(--cf-text)]">
                        {label}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </section>
      )}

      <p className="text-[11px] text-[var(--cf-text-faint)]">{t("contract.usage.variables")}</p>
      {!check.run && <p className="text-[11px] text-[var(--cf-text-faint)]">{t("contract.usage.notKept")}</p>}
    </div>
  );
}
