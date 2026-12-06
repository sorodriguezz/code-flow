/**
 * «Comparar contrato»: two versions of an OpenAPI, GraphQL or Protobuf contract, and what the new
 * one breaks for whoever was written against the old one.
 *
 * Three ways to name the two sides: two versions of a file in a repository (a branch, a tag or a
 * commit against the working copy or another revision), a file against what an address serves
 * today, or two pasted texts. The first two are kept as a run of «Estado del commit»; a paste is about no
 * repository, so it is not.
 *
 * Its second task reads one contract against a collection of the API client: which requests the
 * contract does not describe, which no longer satisfy it, which operations nobody exercises. The
 * contract is named the same three ways, and the requests are the collection's as the client
 * would send them now (`lib/contract/collection.ts`). A comparison can be handed a collection
 * too, and then each breaking change names the requests it reaches.
 */
import { useEffect, useMemo, useState } from "react";
import { FileDiff, Loader2, ShieldCheck } from "lucide-react";
import { ApiModal } from "./ApiModal";
import { ContractChanges, ContractTally } from "./ContractChanges";
import { ContractUsage } from "./ContractUsage";
import { buttonClass } from "../common/Button";
import { Segmented } from "../common/Segmented";
import { Select } from "../common/Select";
import { chipClass, fieldClass } from "../common/recipes";
import { EmptyState } from "../common/EmptyState";
import { useT } from "../../state/languageStore";
import { openCommitStatus } from "../../state/reviewerViewStore";
import { useApiStore } from "../../state/apiStore";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { listBranches } from "../../lib/tauri/commands";
import { sentOfCollection } from "../../lib/contract/collection";
import { FORMAT_LABEL, PASTE_NAME, reached, shortRev } from "../../lib/contract/model";
import {
  apiContractCheckCollection,
  apiContractCompare,
  apiContractCompareText,
  apiContractCompareUrl,
  apiContractListFiles,
  type ContractCollectionCheck,
  type ContractComparison,
  type ContractFile,
  type ContractFormat,
  type ContractSource,
} from "../../lib/tauri/contractCommands";

const NO_PROJECTS: never[] = [];
/** What the dialog does: two versions of a contract, or one contract against a collection. */
type Task = "compare" | "collection";
type Mode = "git" | "url" | "paste";
/** The working copy, as a choice among revisions. */
const WORKING = "";
/** No collection, as a choice among them. */
const NO_COLLECTION = "";

export function ContractModal({ onClose, collectionId }: { onClose: () => void; collectionId?: string }) {
  const t = useT();
  const collections = useApiStore((s) => s.collections);
  // Opened from a collection's menu, it is that collection's check.
  const [task, setTask] = useState<Task>(collectionId ? "collection" : "compare");
  const [collection, setCollection] = useState(collectionId ?? NO_COLLECTION);
  const [revision, setRevision] = useState(WORKING);
  const [contractText, setContractText] = useState("");
  const [check, setCheck] = useState<ContractCollectionCheck | null>(null);
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const projects = useWorkspaceStore((s) => (workspaceId ? s.projectsByWorkspace[workspaceId] : undefined) ?? NO_PROJECTS);
  const activeProjectId = useWorkspaceStore((s) => s.activeProjectId);
  const [projectId, setProjectId] = useState(() => (projects.some((p) => p.id === activeProjectId) ? activeProjectId : projects[0]?.id) ?? "");
  const project = projects.find((p) => p.id === projectId) ?? null;

  const [mode, setMode] = useState<Mode>(projects.length > 0 ? "git" : "paste");
  const [files, setFiles] = useState<ContractFile[] | null>(null);
  const [path, setPath] = useState("");
  const [revisions, setRevisions] = useState<string[]>([]);
  const [base, setBase] = useState("HEAD");
  const [head, setHead] = useState(WORKING);
  const [url, setUrl] = useState("");
  const [pasteFormat, setPasteFormat] = useState<ContractFormat>("openapi");
  const [oldText, setOldText] = useState("");
  const [newText, setNewText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<ContractComparison | null>(null);

  useEffect(() => {
    if (!project) return;
    let live = true;
    setFiles(null);
    setResult(null);
    setCheck(null);
    setError("");
    void apiContractListFiles(project.id)
      .then((found) => {
        if (!live) return;
        setFiles(found);
        setPath((current) => (found.some((file) => file.path === current) ? current : (found[0]?.path ?? "")));
      })
      .catch((e: unknown) => live && (setFiles([]), setError(String(e))));
    void listBranches(project.local_path)
      .then((list) => {
        if (!live) return;
        const names = list.map((branch) => branch.name);
        setRevisions(names);
        // The usual question is «what does my work break against the trunk».
        const trunk = ["origin/main", "main", "origin/master", "master", "origin/develop", "develop"].find((name) => names.includes(name));
        setBase(trunk ?? "HEAD");
      })
      .catch(() => live && setRevisions([]));
    return () => {
      live = false;
    };
  }, [project]);

  const revisionOptions = useMemo(() => {
    const names = ["HEAD", ...revisions.filter((name) => name !== "HEAD")];
    return names.map((name) => ({ value: name, label: name }));
  }, [revisions]);

  const checking = task === "collection";
  // A file of the repository is chosen in both tasks; against an address, only a comparison needs
  // one — a check reads the address itself.
  const needsFile = mode === "git" || (mode === "url" && !checking);
  const sidesReady = mode === "paste" ? oldText.trim() !== "" && newText.trim() !== "" : project !== null && path !== "" && (mode === "git" ? base.trim() !== "" : url.trim() !== "");
  const sourceReady = mode === "paste" ? contractText.trim() !== "" : mode === "url" ? url.trim() !== "" : project !== null && path !== "";
  const ready = checking ? collection !== NO_COLLECTION && sourceReady : sidesReady;
  const collectionName = collections.find((c) => c.id === collection)?.name ?? "";

  const compare = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError("");
    setResult(null);
    setCheck(null);
    try {
      const requests = collection === NO_COLLECTION ? null : await sentOfCollection(collection);
      if (checking) {
        const source: ContractSource =
          mode === "paste"
            ? { kind: "text", text: contractText, name: PASTE_NAME[pasteFormat] }
            : mode === "url"
              ? { kind: "url", url: url.trim(), projectId: project?.id ?? null }
              : { kind: "file", projectId, path, revision: revision || null };
        setCheck(await apiContractCheckCollection(collectionName, source, requests ?? []));
        return;
      }
      const answer =
        mode === "paste"
          ? await apiContractCompareText(oldText, newText, PASTE_NAME[pasteFormat], requests)
          : mode === "git"
            ? await apiContractCompare(projectId, path, base.trim(), head || null, requests)
            : await apiContractCompareUrl(projectId, path, url.trim(), null, requests);
      setResult(answer);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const kept = checking ? check?.run : result?.run;
  const openStatus = () => {
    onClose();
    // The run was kept on the repository chosen here, which need not be the one in view.
    if (kept?.projectId) useWorkspaceStore.getState().setActiveProject(kept.projectId);
    openCommitStatus("contract");
  };
  const clear = () => {
    setResult(null);
    setCheck(null);
    setError("");
  };
  const repos = result ? reached([result]) : [];

  return (
    <ApiModal
      icon={FileDiff}
      title={t("contract.title")}
      subtitle={t(checking ? "contract.subtitle.collection" : "contract.subtitle")}
      width="max-w-3xl"
      height="h-[80vh]"
      busy={busy}
      dismissOnBackdrop={mode !== "paste"}
      tourAnchor="contract-compare"
      onClose={onClose}
      toolbar={
        projects.length > 0 && mode !== "paste" ? (
          <div className="w-[200px]">
            <Select size="sm" value={projectId} onChange={setProjectId} options={projects.map((p) => ({ value: p.id, label: p.name }))} ariaLabel={t("contract.repo")} />
          </div>
        ) : undefined
      }
      footer={
        <>
          {kept && (
            <button type="button" onClick={openStatus} className={`mr-auto ${buttonClass({ variant: "ghost", size: "sm" })}`}>
              <ShieldCheck size={13} />
              {t("contract.openStatus")}
            </button>
          )}
          <button type="button" onClick={onClose} className={buttonClass({ variant: "ghost", size: "sm" })}>
            {t("common.close")}
          </button>
          <button type="button" onClick={() => void compare()} disabled={!ready || busy} className={buttonClass({ variant: "primary", size: "sm" })}>
            {busy && <Loader2 size={13} className="animate-spin" />}
            {t(checking ? "contract.check" : "contract.compare")}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-3 p-4">
        <Segmented<Task>
          layoutId="contract-task"
          size="sm"
          value={task}
          onChange={(next) => {
            setTask(next);
            // A check is always of some collection: the first one, until another is chosen.
            if (next === "collection" && collection === NO_COLLECTION && collections.length > 0) setCollection(collections[0].id);
            // Comparing against an address needs a file of a repository to compare with.
            if (next === "compare" && projects.length === 0) setMode("paste");
            clear();
          }}
          ariaLabel={t("contract.task.label")}
          options={[
            { value: "compare", label: t("contract.task.compare") },
            { value: "collection", label: t("contract.task.collection") },
          ]}
        />

        <label className="flex flex-col gap-1 text-[11.5px] text-[var(--cf-text-muted)]">
          {t("contract.collection")}
          <Select
            value={collection}
            onChange={(next) => {
              setCollection(next);
              clear();
            }}
            options={[...(checking ? [] : [{ value: NO_COLLECTION, label: t("contract.collection.none") }]), ...collections.map((c) => ({ value: c.id, label: c.name }))]}
            ariaLabel={t("contract.collection")}
          />
          <span className="text-[11px] text-[var(--cf-text-faint)]">{collections.length === 0 ? t("contract.collection.empty") : checking ? "" : t("contract.collection.hint")}</span>
        </label>

        <Segmented<Mode>
          layoutId="contract-mode"
          size="sm"
          value={mode}
          onChange={(next) => {
            setMode(next);
            clear();
          }}
          ariaLabel={t(checking ? "contract.source.label" : "contract.modeLabel")}
          options={[
            { value: "git", label: t(checking ? "contract.source.file" : "contract.mode.git"), disabled: projects.length === 0 },
            { value: "url", label: t(checking ? "contract.source.url" : "contract.mode.url"), disabled: !checking && projects.length === 0 },
            { value: "paste", label: t("contract.mode.paste") },
          ]}
        />

        {needsFile &&
          (files === null ? (
            <p className="flex items-center gap-2 text-[12px] text-[var(--cf-text-muted)]">
              <Loader2 size={13} className="animate-spin" />
              {t("contract.looking")}
            </p>
          ) : files.length === 0 ? (
            <EmptyState icon={FileDiff} title={t("contract.noFiles")} subtitle={t("contract.noFilesHint")} />
          ) : (
            <>
              <label className="flex flex-col gap-1 text-[11.5px] text-[var(--cf-text-muted)]">
                {t("contract.file")}
                <Select value={path} onChange={setPath} options={files.map((file) => ({ value: file.path, label: `${file.path} · ${FORMAT_LABEL[file.format]}` }))} ariaLabel={t("contract.file")} />
              </label>
              {mode === "git" && checking ? (
                <label className="flex flex-col gap-1 text-[11.5px] text-[var(--cf-text-muted)]">
                  {t("contract.revision")}
                  <Select value={revision} onChange={setRevision} options={[{ value: WORKING, label: t("contract.workingCopy") }, ...revisionOptions]} ariaLabel={t("contract.revision")} />
                </label>
              ) : mode === "git" ? (
                <div className="grid grid-cols-2 gap-3">
                  <label className="flex flex-col gap-1 text-[11.5px] text-[var(--cf-text-muted)]">
                    {t("contract.base")}
                    <Select value={base} onChange={setBase} options={revisionOptions} ariaLabel={t("contract.base")} />
                  </label>
                  <label className="flex flex-col gap-1 text-[11.5px] text-[var(--cf-text-muted)]">
                    {t("contract.head")}
                    <Select value={head} onChange={setHead} options={[{ value: WORKING, label: t("contract.workingCopy") }, ...revisionOptions]} ariaLabel={t("contract.head")} />
                  </label>
                </div>
              ) : (
                <label className="flex flex-col gap-1 text-[11.5px] text-[var(--cf-text-muted)]">
                  {t("contract.url")}
                  <input
                    className={fieldClass({ className: "w-full font-mono" })}
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && void compare()}
                    placeholder="https://api.example.com/openapi.json"
                    spellCheck={false}
                  />
                  <span className="text-[11px] text-[var(--cf-text-faint)]">{t("contract.urlHint")}</span>
                </label>
              )}
            </>
          ))}

        {mode === "url" && checking && (
          <label className="flex flex-col gap-1 text-[11.5px] text-[var(--cf-text-muted)]">
            {t("contract.checkUrl")}
            <input
              className={fieldClass({ className: "w-full font-mono" })}
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void compare()}
              placeholder="https://api.example.com/openapi.json"
              spellCheck={false}
            />
            <span className="text-[11px] text-[var(--cf-text-faint)]">{t("contract.checkUrlHint")}</span>
          </label>
        )}

        {mode === "paste" && checking && (
          <>
            <div className="w-[200px]">
              <Select
                size="sm"
                value={pasteFormat}
                onChange={(value) => setPasteFormat(value as ContractFormat)}
                options={(Object.keys(FORMAT_LABEL) as ContractFormat[]).map((format) => ({ value: format, label: FORMAT_LABEL[format] }))}
                ariaLabel={t("contract.format")}
              />
            </div>
            <label className="flex flex-col gap-1 text-[11.5px] text-[var(--cf-text-muted)]">
              {t("contract.pasteOne")}
              <textarea className="h-40 resize-y rounded-md border border-[var(--cf-field-border)] bg-[var(--cf-field)] p-2 font-mono text-[11.5px] text-[var(--cf-text)] outline-none focus:border-[var(--cf-accent)]" value={contractText} onChange={(e) => setContractText(e.target.value)} spellCheck={false} />
            </label>
          </>
        )}

        {mode === "paste" && !checking && (
          <>
            <div className="w-[200px]">
              <Select
                size="sm"
                value={pasteFormat}
                onChange={(value) => setPasteFormat(value as ContractFormat)}
                options={(Object.keys(FORMAT_LABEL) as ContractFormat[]).map((format) => ({ value: format, label: FORMAT_LABEL[format] }))}
                ariaLabel={t("contract.format")}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label className="flex flex-col gap-1 text-[11.5px] text-[var(--cf-text-muted)]">
                {t("contract.before")}
                <textarea className="h-40 resize-y rounded-md border border-[var(--cf-field-border)] bg-[var(--cf-field)] p-2 font-mono text-[11.5px] text-[var(--cf-text)] outline-none focus:border-[var(--cf-accent)]" value={oldText} onChange={(e) => setOldText(e.target.value)} spellCheck={false} />
              </label>
              <label className="flex flex-col gap-1 text-[11.5px] text-[var(--cf-text-muted)]">
                {t("contract.after")}
                <textarea className="h-40 resize-y rounded-md border border-[var(--cf-field-border)] bg-[var(--cf-field)] p-2 font-mono text-[11.5px] text-[var(--cf-text)] outline-none focus:border-[var(--cf-accent)]" value={newText} onChange={(e) => setNewText(e.target.value)} spellCheck={false} />
              </label>
            </div>
          </>
        )}

        {error && (
          <p role="alert" className="whitespace-pre-wrap rounded-md border border-[color-mix(in_oklab,var(--cf-danger)_40%,transparent)] px-2.5 py-2 text-[12px] text-[var(--cf-danger)]">
            {error}
          </p>
        )}

        {result && (
          <div className="flex flex-col gap-2 border-t border-[var(--cf-border)] pt-3">
            <div className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--cf-text-muted)]">
              {result.format && <span className={chipClass("neutral")}>{FORMAT_LABEL[result.format]}</span>}
              {result.base && (
                <span className="font-mono text-[11.5px]">
                  {shortRev(result.base)} → {result.head ? shortRev(result.head) : t("contract.workingCopy")}
                </span>
              )}
              <span className="flex-1" />
              <ContractTally tally={result.tally} />
            </div>
            {result.tally.breaking > 0 && (
              <p className="text-[12px] text-[var(--cf-text-muted)]">{repos.length > 0 ? t("contract.reaches", { list: repos.join(", ") }) : mode === "paste" ? "" : t("contract.reachesNone")}</p>
            )}
            {result.tally.breaking > 0 && collection !== NO_COLLECTION && result.affected.length === 0 && <p className="text-[12px] text-[var(--cf-text-muted)]">{t("contract.affectedNone", { name: collectionName })}</p>}
            <ContractChanges comparison={result} />
          </div>
        )}

        {check && (
          <div className="border-t border-[var(--cf-border)] pt-3">
            <ContractUsage check={check} />
          </div>
        )}
      </div>
    </ApiModal>
  );
}
