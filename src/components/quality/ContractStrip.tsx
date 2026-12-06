/**
 * In the pull request form: what the branch does to the API contracts it touches. Shown only
 * when it touches one. The check compares each changed contract with the commit the branch left
 * its target at, keeps the result as a run of «Estado del commit» — which is what puts «Contratos» in the
 * strip above — and says here what breaks and which repositories of the workspace still use it.
 * It informs; opening the pull request stays the person's call.
 */
import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, FileDiff } from "lucide-react";
import { ContractChanges, ContractTally } from "../api/ContractChanges";
import { useT } from "../../state/languageStore";
import { reached, tallyOf } from "../../lib/contract/model";
import { apiContractCheckBranch, type ContractBranchCheck } from "../../lib/tauri/contractCommands";

export function ContractStrip({ projectId, source, target }: { projectId: string; source: string; target: string }) {
  const t = useT();
  const [check, setCheck] = useState<ContractBranchCheck | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    setCheck(null);
    if (!source || !target || source === target) return;
    let live = true;
    // A repository with no contract answers with no files, and nothing is shown.
    void apiContractCheckBranch(projectId, target, source)
      .then((answer) => live && setCheck(answer))
      .catch(() => live && setCheck(null));
    return () => {
      live = false;
    };
  }, [projectId, source, target]);

  if (!check || check.files.length === 0) return null;
  const tally = tallyOf(check.files);
  const repos = reached(check.files);

  return (
    <div className="mb-3 rounded-md border border-[var(--cf-border)] px-2.5 py-2" data-testid="contract-strip">
      <button type="button" className="flex w-full items-center gap-1.5 text-left text-[12px] text-[var(--cf-text-muted)]" aria-expanded={open} onClick={() => setOpen((current) => !current)}>
        {open ? <ChevronDown size={12} className="shrink-0" /> : <ChevronRight size={12} className="shrink-0" />}
        <FileDiff size={12} className="shrink-0" />
        <span className="font-medium text-[var(--cf-text)]">{t("contract.pr.title")}</span>
        <span className="min-w-0 truncate font-mono text-[11px]">{check.files.map((file) => file.path.split("/").pop()).join(", ")}</span>
        <span className="flex-1" />
        <ContractTally tally={tally} />
      </button>
      {tally.breaking > 0 && repos.length > 0 && <p className="mt-1 text-[11.5px] text-[var(--cf-text-muted)]">{t("contract.reaches", { list: repos.join(", ") })}</p>}
      {open && (
        <div className="mt-2 flex max-h-64 flex-col gap-3 overflow-y-auto">
          {check.files.map((file) => (
            <div key={file.path}>
              {check.files.length > 1 && <div className="mb-1 font-mono text-[11.5px] text-[var(--cf-text)]">{file.path}</div>}
              {file.error ? <p className="text-[11.5px] text-[var(--cf-warning)]">{file.error}</p> : <ContractChanges comparison={file} dense />}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
