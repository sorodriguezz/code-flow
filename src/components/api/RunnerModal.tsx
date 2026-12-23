import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, FileSpreadsheet, GripVertical, Play, RotateCw, Square, X } from "lucide-react";
import { buttonClass, iconButtonClass } from "../common/Button";
import { Checkbox } from "../common/Checkbox";
import { fieldClass } from "../common/recipes";
import { Segmented } from "../common/Segmented";
import { Tooltip } from "../common/Tooltip";
import { ApiModal, GhostButton, PrimaryButton } from "./ApiModal";
import { MethodBadge } from "./CollectionTree";
import { RunnerResults } from "./RunnerResults";
import {
  EXECUTION_CAP,
  RUNNABLE,
  clearCollectionRun,
  failedRounds,
  itemFailed,
  startCollectionRun,
  stopCollectionRun,
  useCollectionRunStore,
  type RunOptions,
} from "./collectionRun";
import { DRAG_THRESHOLD, setDragCursor } from "../../lib/pointerDrag";
import { useApiStore } from "../../state/apiStore";
import { useApiModalStore } from "../../state/apiModalStore";
import { useApiRuntimeStore } from "../../state/apiRuntimeStore";
import { pushErrorToast, useToastStore } from "../../state/toastStore";
import { useT } from "../../state/languageStore";
import { useScriptTrustPrompt } from "./ScriptTrustModal";
import { apiPickFile, apiReadTextFile, apiSaveFile } from "../../lib/tauri/apiCommands";
import type { ApiFolder, ApiRequestRow } from "../../types/api";

const DATA_EXTENSIONS = ["csv", "json", "tsv", "txt"];

/**
 * Requests directly under a node come before its subfolders' contents. Folders and requests carry
 * independent `sort_order` sequences within the same parent, so there is no single truth to
 * interleave them by; this order at least keeps a collection's root-level setup requests (log in,
 * seed) ahead of everything nested, and the list is drag-reorderable regardless.
 */
function flattenRequests(
  folders: ApiFolder[],
  requests: ApiRequestRow[],
  collectionId: string,
  rootFolderId: string | null,
): ApiRequestRow[] {
  const out: ApiRequestRow[] = [];
  const seen = new Set<string>();

  const visit = (parentId: string | null) => {
    out.push(
      ...requests
        .filter(
          (r) =>
            r.collection_id === collectionId &&
            r.folder_id === parentId &&
            RUNNABLE.includes(r.protocol),
        )
        .sort((a, b) => a.sort_order - b.sort_order),
    );
    for (const folder of folders
      .filter((f) => f.collection_id === collectionId && f.parent_id === parentId)
      .sort((a, b) => a.sort_order - b.sort_order)) {
      if (seen.has(folder.id)) continue;
      seen.add(folder.id);
      visit(folder.id);
    }
  };

  visit(rootFolderId);
  return out;
}

// ---------------------------------------------------------------------------
// Data files
// ---------------------------------------------------------------------------

/**
 * RFC 4180 CSV: double quotes escape delimiters, `""` is a literal quote, and a quoted field may
 * span newlines. `split(",")` corrupts every export that contains an address or a JSON column, so
 * this walks the text one character at a time instead.
 */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let i = 0;

  while (i < text.length) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i += 1;
        continue;
      }
      // A CRLF inside a quoted field becomes a plain newline, so the value matches what a
      // spreadsheet shows rather than carrying a stray carriage return into the request.
      if (ch === "\r" && text[i + 1] === "\n") {
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (ch === '"') {
      quoted = true;
      i += 1;
      continue;
    }
    if (ch === ",") {
      row.push(field);
      field = "";
      i += 1;
      continue;
    }
    if (ch === "\r") {
      i += 1;
      continue;
    }
    if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      i += 1;
      continue;
    }
    field += ch;
    i += 1;
  }
  // A file that doesn't end in a newline still has one last field and one last row.
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function jsonRows(parsed: unknown): Record<string, string>[] {
  const list = Array.isArray(parsed) ? parsed : [parsed];
  return list.map((entry) => {
    const row: Record<string, string> = {};
    if (entry !== null && typeof entry === "object") {
      for (const [key, value] of Object.entries(entry as Record<string, unknown>)) {
        row[key] =
          typeof value === "string"
            ? value
            : value === null || value === undefined
              ? ""
              : JSON.stringify(value);
      }
    }
    return row;
  });
}

function csvRows(text: string): Record<string, string>[] {
  const table = parseCsv(text);
  if (table.length === 0) return [];
  const headers = table[0].map((header) => header.trim());
  return table
    .slice(1)
    .filter((cells) => cells.some((cell) => cell.trim() !== ""))
    .map((cells) => {
      const row: Record<string, string> = {};
      headers.forEach((header, index) => {
        if (header) row[header] = cells[index] ?? "";
      });
      return row;
    });
}

function parseDataFile(text: string, path: string): Record<string, string>[] {
  const trimmed = text.trim();
  const looksJson = /\.json$/i.test(path) || trimmed.startsWith("[") || trimmed.startsWith("{");
  if (looksJson) return jsonRows(JSON.parse(trimmed));
  return csvRows(text);
}

// ---------------------------------------------------------------------------

function moveInList(list: string[], id: string, target: number): string[] {
  const current = list.indexOf(id);
  if (current < 0) return list;
  const without = list.filter((entry) => entry !== id);
  // Removing the dragged row first shifts every later slot down by one.
  const insert = target > current ? target - 1 : target;
  without.splice(Math.max(0, Math.min(insert, without.length)), 0, id);
  return without;
}

export function RunnerModal({
  collectionId,
  folderId,
  onClose,
}: {
  collectionId: string;
  folderId: string | null;
  onClose: () => void;
}) {
  const t = useT();
  const folders = useApiStore((s) => s.folders);
  const requests = useApiStore((s) => s.requests);
  const collectionName = useApiStore(
    (s) => s.collections.find((c) => c.id === collectionId)?.name ?? "",
  );
  const anyRunning = useApiRuntimeStore((s) => s.runnerRunning);
  // The run on show is this collection's; another one going elsewhere only keeps this from starting.
  const ours = useCollectionRunStore((s) => s.collectionId === collectionId && s.folderId === folderId);
  const current = useCollectionRunStore();
  const running = anyRunning && ours;
  const report = ours ? current.report : null;
  const progress = ours ? current.progress : null;
  const capped = ours && current.capped;
  const failed = report ? report.items.filter(itemFailed).length : 0;
  // The trust question is a dialog of its own on top of this one, and `ApiModal`'s Escape listener
  // is window-wide: without locking this one while it is up, one Escape would close both.
  const asking = useScriptTrustPrompt((s) => s.request !== null);
  const pushToast = useToastStore((s) => s.pushToast);

  const candidates = useMemo(
    () => flattenRequests(folders, requests, collectionId, folderId),
    [folders, requests, collectionId, folderId],
  );
  const byId = useMemo(() => new Map(candidates.map((row) => [row.id, row])), [candidates]);

  const [order, setOrder] = useState<string[]>(() => candidates.map((row) => row.id));
  /** Unchecked rows. Tracking the exclusions means a newly-imported request is included by default. */
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [iterations, setIterations] = useState(1);
  const [delayMs, setDelayMs] = useState(0);
  const [persistVariables, setPersistVariables] = useState(false);
  const [stopOnError, setStopOnError] = useState(false);
  const [data, setData] = useState<Record<string, string>[]>([]);
  const [dataPath, setDataPath] = useState<string | null>(null);
  const [view, setView] = useState<"setup" | "results">(ours ? "results" : "setup");

  const orderRef = useRef(order);
  orderRef.current = order;

  // Keeps the manual order alive across tree reloads: known ids stay put, new ones land at the end.
  useEffect(() => {
    setOrder((previous) => {
      const known = new Set(candidates.map((row) => row.id));
      const kept = previous.filter((id) => known.has(id));
      const added = candidates.filter((row) => !kept.includes(row.id)).map((row) => row.id);
      return added.length === 0 && kept.length === previous.length ? previous : [...kept, ...added];
    });
  }, [candidates]);

  // Closing leaves a run going («Seguir en segundo plano»); one that ended goes with its window, and
  // so do the responses it kept.
  // Decided a tick later: a remount is not a close.
  useEffect(
    () => () => {
      setTimeout(() => {
        if (useApiModalStore.getState().modal?.kind !== "runner") clearCollectionRun();
      }, 0);
    },
    [],
  );

  const selectedIds = order.filter((id) => !excluded.has(id));
  const allSelected = selectedIds.length === order.length && order.length > 0;

  const toggleAll = () =>
    setExcluded(allSelected ? new Set(order) : new Set());

  const toggleOne = (id: string) =>
    setExcluded((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  // ---------- drag reorder ----------

  const [dragId, setDragId] = useState<string | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);

  const beginDrag = useCallback((e: React.PointerEvent<HTMLElement>, id: string) => {
    if (e.button !== 0) return;
    const from = { x: e.clientX, y: e.clientY };
    let started = false;

    /** Insertion slot under the pointer: before or after the row it's over, by which half. */
    const slotAt = (x: number, y: number): number | null => {
      const row = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-cf-runid]");
      const overId = row?.dataset.cfRunid;
      if (!row || overId === undefined) return null;
      const at = orderRef.current.indexOf(overId);
      if (at < 0) return null;
      const rect = row.getBoundingClientRect();
      return y > rect.top + rect.height / 2 ? at + 1 : at;
    };

    const onMove = (ev: PointerEvent) => {
      if (!started) {
        if (Math.hypot(ev.clientX - from.x, ev.clientY - from.y) < DRAG_THRESHOLD) return;
        started = true;
        setDragCursor(true);
        setDragId(id);
      }
      setDropIndex(slotAt(ev.clientX, ev.clientY));
    };

    const onUp = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      if (!started) return;
      const target = slotAt(ev.clientX, ev.clientY);
      setDragCursor(false);
      setDragId(null);
      setDropIndex(null);
      if (target !== null) setOrder((previous) => moveInList(previous, id, target));
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }, []);

  // ---------- data file ----------

  const pickData = async () => {
    const path = await apiPickFile(DATA_EXTENSIONS).catch((e: unknown) => {
      pushErrorToast(String(e));
      return null;
    });
    if (!path) return;
    try {
      const rows = parseDataFile(await apiReadTextFile(path), path);
      setData(rows);
      setDataPath(path);
      // One iteration per row is what a data file means; the field stays editable afterwards.
      if (rows.length > 0) setIterations(rows.length);
    } catch (e) {
      pushErrorToast(t("api.runner.dataFailed", { error: String(e) }));
    }
  };

  // ---------- the run ----------

  const start = async (only?: RunOptions["only"]) => {
    // The view changes when the run really begins: a question answered «no» leaves the setup as it was.
    const begun = startCollectionRun({
      collectionId,
      folderId,
      requestIds: selectedIds,
      iterations,
      delayMs,
      data,
      persistVariables,
      stopOnError,
      only,
    });
    const stop = useApiRuntimeStore.subscribe((state) => {
      if (state.runnerRunning) setView("results");
    });
    await begun;
    stop();
  };

  const exportReport = async () => {
    if (!report) return;
    try {
      // Captures are dropped from the file on purpose: this is a test report, and folding up to
      // 8 MB of response bodies into it turns a document you can diff between runs into a dump.
      const path = await apiSaveFile(
        `${collectionName || "collection"}-run.json`,
        JSON.stringify(
          { ...report, items: report.items.map(({ capture: _capture, ...item }) => item) },
          null,
          2,
        ),
      );
      if (path) pushToast(t("api.export.done", { path }), "success");
    } catch (e) {
      pushErrorToast(t("api.toast.exportFailed", { error: String(e) }));
    }
  };

  const passedAssertions = report ? report.totalAssertions - report.failedAssertions : 0;

  return (
    <ApiModal
      icon={Play}
      title={t("api.runner.title")}
      subtitle={collectionName}
      // The results view carries a metric strip, a list and a response pane side by side; setup is
      // two columns of form. Sizing both to the wider one would leave the setup pane mostly empty.
      width={view === "results" ? "max-w-6xl" : "max-w-4xl"}
      height="h-[80vh]"
      busy={asking}
      onClose={onClose}
      toolbar={
        // Two views of the same run — the segmented control. One runner is open at a time, so a
        // fixed `layoutId` can't meet a second copy of itself.
        <Segmented
          size="sm"
          layoutId="cf-api-runner-view"
          value={view}
          onChange={setView}
          options={[
            { value: "setup", label: t("api.runner.setup") },
            { value: "results", label: t("api.runner.results") },
          ]}
        />
      }
      footer={
        <>
          <span className="mr-auto min-w-0 truncate text-[12px] tabular-nums text-[var(--cf-text-muted)]">
            {progress
              ? `${t("api.runner.progress", { done: progress.done, total: progress.total })} · ${progress.label}`
              : report
                ? t("api.runner.summary", {
                    requests: report.totalRequests,
                    passed: passedAssertions,
                    total: report.totalAssertions,
                  })
                : anyRunning
                  ? t("api.runner.otherRunning", { name: current.collectionName })
                  : ""}
          </span>
          {report && !running && (
            <GhostButton onClick={() => void exportReport()}>
              <Download size={14} />
              {t("api.runner.exportResults")}
            </GhostButton>
          )}
          {report && !running && failed > 0 && (
            <GhostButton onClick={() => void start(failedRounds(report))} disabled={anyRunning}>
              <RotateCw size={14} />
              {t("api.runner.rerunFailed", { n: failed })}
            </GhostButton>
          )}
          {running ? (
            <>
              <GhostButton onClick={onClose}>{t("api.runner.background")}</GhostButton>
              <PrimaryButton danger onClick={stopCollectionRun}>
                <Square size={14} />
                {t("api.runner.stop")}
              </PrimaryButton>
            </>
          ) : (
            <PrimaryButton onClick={() => void start()} disabled={selectedIds.length === 0 || anyRunning}>
              <Play size={14} />
              {t("api.runner.run")}
            </PrimaryButton>
          )}
        </>
      }
    >
      {view === "setup" ? (
        <div className="flex min-h-0 flex-1">
          {/* Ordered request list */}
          <div className="flex min-w-0 flex-1 flex-col border-r border-[var(--cf-border)]">
            <div className="flex h-9 shrink-0 items-center gap-2 border-b border-[var(--cf-border)] px-3">
              <Checkbox checked={allSelected} onChange={toggleAll} />
              <span className="text-[12px] text-[var(--cf-text)]">{t("api.runner.selectAll")}</span>
              <span className="ml-auto text-[11px] text-[var(--cf-text-faint)]">
                {t("api.runner.reorderHint")}
              </span>
            </div>

            <div className="min-h-0 flex-1 overflow-auto">
              {order.length === 0 && (
                <p className="px-3 py-3 text-[12px] text-[var(--cf-text-muted)]">{t("api.noRequests")}</p>
              )}
              {order.map((id, index) => {
                const row = byId.get(id);
                if (!row) return null;
                return (
                  <div key={id} data-cf-runid={id}>
                    {dropIndex === index && dragId !== null && (
                      <div className="mx-2 h-[2px] rounded bg-[var(--cf-accent-fill)]" />
                    )}
                    {/* Hairline rows, the verb in the tree's own badge — this list is a pointer at
                        requests the same way the tree is, so it wears the tree's column. */}
                    <div
                      className={`flex h-8 items-center gap-2 border-b border-[var(--cf-border)] pl-1.5 pr-3 ${
                        dragId === id ? "opacity-40" : "hover:bg-[var(--cf-hover)]"
                      }`}
                    >
                      <Tooltip label={t("api.runner.reorderHint")}>
                        <span
                          onPointerDown={(e) => beginDrag(e, id)}
                          className="inline-flex h-[22px] w-[18px] shrink-0 cursor-grab items-center justify-center rounded text-[var(--cf-text-faint)] hover:text-[var(--cf-text-muted)]"
                        >
                          <GripVertical size={13} />
                        </span>
                      </Tooltip>
                      <Checkbox checked={!excluded.has(id)} onChange={() => toggleOne(id)} />
                      <MethodBadge protocol={row.protocol} method={row.method} />
                      <span className="min-w-0 flex-1 truncate text-[13px] text-[var(--cf-text)]">
                        {row.name}
                      </span>
                      <span className="min-w-0 max-w-[45%] truncate font-mono text-[11px] text-[var(--cf-text-faint)]">
                        {row.url}
                      </span>
                    </div>
                    {dropIndex === index + 1 && dragId !== null && index === order.length - 1 && (
                      <div className="mx-2 h-[2px] rounded bg-[var(--cf-accent-fill)]" />
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Run settings — the inspector tone, so the list reads as the page and this as its side. */}
          <div className="w-[248px] shrink-0 overflow-auto bg-[color-mix(in_oklab,var(--cf-sunken)_55%,var(--cf-surface))] px-4 py-3.5">
            <label className="mb-1.5 block text-[12px] font-medium text-[var(--cf-text-muted)]">
              {t("api.runner.iterations")}
            </label>
            <input
              type="number"
              value={String(iterations)}
              onChange={(e) => setIterations(Number(e.target.value))}
              className={fieldClass({ size: "sm", className: "w-full tabular-nums" })}
            />

            <label className="mb-1.5 mt-3.5 block text-[12px] font-medium text-[var(--cf-text-muted)]">
              {t("api.runner.delay")}
            </label>
            <input
              type="number"
              value={String(delayMs)}
              onChange={(e) => setDelayMs(Number(e.target.value))}
              className={fieldClass({ size: "sm", className: "w-full tabular-nums" })}
            />

            <label className="mb-1.5 mt-3.5 block text-[12px] font-medium text-[var(--cf-text-muted)]">
              {t("api.runner.dataFile")}
            </label>
            {dataPath === null ? (
              <button onClick={() => void pickData()} className={buttonClass({ variant: "secondary", size: "sm" })}>
                <FileSpreadsheet size={13} />
                {t("api.import.pickFile")}
              </button>
            ) : (
              <div className="rounded-md border border-[var(--cf-border)] bg-[var(--cf-surface)] py-1.5 pl-2.5 pr-1">
                <div className="flex items-center gap-1.5">
                  <FileSpreadsheet size={13} className="shrink-0 text-[var(--cf-accent)]" />
                  <span className="min-w-0 flex-1 truncate font-mono text-[12px]" title={dataPath}>
                    {dataPath.split(/[\\/]/).pop()}
                  </span>
                  <Tooltip label={t("api.runner.removeData")}>
                    <button
                      onClick={() => {
                        setData([]);
                        setDataPath(null);
                      }}
                      aria-label={t("api.runner.removeData")}
                      className={iconButtonClass({ size: "xs" })}
                    >
                      <X size={13} />
                    </button>
                  </Tooltip>
                </div>
                <p className="text-[11px] tabular-nums text-[var(--cf-text-faint)]">
                  {t("api.runner.dataRows", { n: data.length })}
                </p>
              </div>
            )}

            <label className="mt-5 flex cursor-pointer items-start gap-2">
              <Checkbox checked={persistVariables} onChange={setPersistVariables} className="mt-px" />
              <span className="text-[13px] leading-snug text-[var(--cf-text)]">
                {t("api.runner.persistVariables")}
              </span>
            </label>

            <label className="mt-2.5 flex cursor-pointer items-start gap-2">
              <Checkbox checked={stopOnError} onChange={setStopOnError} className="mt-px" />
              <span className="text-[13px] leading-snug text-[var(--cf-text)]">{t("api.runner.stopOnError")}</span>
            </label>
          </div>
        </div>
      ) : (
        <RunnerResults
          report={report}
          running={running}
          capped={capped}
          cappedMessage={t("api.runner.capReached", { n: EXECUTION_CAP })}
          onlyFailed={ours && current.onlyFailed}
          onOpenRequest={(id) => {
            useApiStore.getState().openRequest(id);
            onClose();
          }}
        />
      )}
    </ApiModal>
  );
}
