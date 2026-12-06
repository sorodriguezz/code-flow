/**
 * What a contract comparison found, as a list: what breaks first, then what is worth knowing,
 * then what is safe (folded by default). Under a change that removed something, the repositories
 * of the workspace that still write its name, and — when the comparison was handed a collection —
 * the requests of it the change reaches. Shared by the API client's dialog and the pull request
 * form.
 */
import { useState } from "react";
import { ChevronDown, ChevronRight, FolderGit2 } from "lucide-react";
import { chipClass } from "../common/recipes";
import { useT } from "../../state/languageStore";
import { LEVEL_LABEL, LEVEL_TONE, byLevel, consumersOf, reachedBy } from "../../lib/contract/model";
import type { ContractComparison, ContractLevel } from "../../lib/tauri/contractCommands";

export function ContractTally({ tally }: { tally: ContractComparison["tally"] }) {
  const t = useT();
  const parts: [ContractLevel, number][] = [
    ["breaking", tally.breaking],
    ["info", tally.info],
    ["safe", tally.safe],
  ];
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {parts
        .filter(([, count]) => count > 0)
        .map(([level, count]) => (
          <span key={level} className={chipClass(LEVEL_TONE[level])}>
            {count} {t(LEVEL_LABEL[level]).toLowerCase()}
          </span>
        ))}
      {tally.breaking + tally.info + tally.safe === 0 && <span className={chipClass("ok")}>{t("contract.same")}</span>}
    </span>
  );
}

export function ContractChanges({ comparison, dense = false }: { comparison: ContractComparison; dense?: boolean }) {
  const t = useT();
  // What is safe is on the record, not in the way: folded until asked for.
  const [open, setOpen] = useState<Record<ContractLevel, boolean>>({ breaking: true, info: true, safe: false });
  const groups = byLevel(comparison.changes);
  if (groups.length === 0) return <p className="text-[12px] text-[var(--cf-text-muted)]">{t("contract.sameHint")}</p>;

  return (
    <div className="flex flex-col gap-2" data-testid="contract-changes">
      {groups.map(({ level, changes }) => (
        <section key={level}>
          <button
            type="button"
            className="flex w-full items-center gap-1.5 py-0.5 text-left text-[11.5px] font-medium text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]"
            aria-expanded={open[level]}
            onClick={() => setOpen((current) => ({ ...current, [level]: !current[level] }))}
          >
            {open[level] ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            <span className={chipClass(LEVEL_TONE[level])}>{t(LEVEL_LABEL[level])}</span>
            <span>{changes.length}</span>
          </button>
          {open[level] && (
            <ul className={`mt-1 flex flex-col ${dense ? "gap-1" : "gap-1.5"}`}>
              {changes.map((change, index) => {
                const users = consumersOf(change, comparison.consumers);
                const requests = reachedBy(change, comparison.affected);
                return (
                  <li key={`${change.rule}-${change.at}-${index}`} className="rounded-md border border-[var(--cf-border)] px-2.5 py-1.5">
                    {change.at && <div className="break-all font-mono text-[11.5px] text-[var(--cf-text)]">{change.at}</div>}
                    <div className="text-[12px] text-[var(--cf-text-muted)]">{change.message}</div>
                    {requests.length > 0 && (
                      <div className="mt-1.5 border-t border-[var(--cf-border)] pt-1.5" data-testid="contract-affected">
                        <div className="text-[11.5px] text-[var(--cf-text-muted)]">{t("contract.affected")}</div>
                        <ul className="mt-0.5 flex flex-col gap-0.5">
                          {requests.map((request) => (
                            <li key={request.id} className="flex items-center gap-2 text-[11.5px]">
                              <span className="shrink-0 font-medium text-[var(--cf-text)]">{request.name}</span>
                              <span className="min-w-0 truncate font-mono text-[11px] text-[var(--cf-text-faint)]">{request.sent}</span>
                              <span className={chipClass(request.fails ? "bad" : "neutral")}>{t(request.fails ? "contract.affected.fails" : "contract.affected.uses")}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {users.map((user) => (
                      <div key={user.projectId} className="mt-1.5 border-t border-[var(--cf-border)] pt-1.5">
                        <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--cf-text)]">
                          <FolderGit2 size={11} className="shrink-0 text-[var(--cf-warning)]" />
                          <span className="font-medium">{user.projectName}</span>
                          <span className="text-[var(--cf-text-muted)]">{t("contract.stillUses", { term: user.term })}</span>
                        </div>
                        <ul className="mt-0.5">
                          {user.hits.map((hit) => (
                            <li key={`${hit.path}:${hit.line}`} className="flex gap-2 font-mono text-[11px] text-[var(--cf-text-muted)]">
                              <span className="shrink-0">
                                {hit.path}:{hit.line}
                              </span>
                              <span className="min-w-0 truncate text-[var(--cf-text-faint)]">{hit.text}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ))}
    </div>
  );
}
