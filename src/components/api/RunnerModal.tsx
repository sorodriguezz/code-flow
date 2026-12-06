import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { qualityRecordApiRun } from "../../lib/tauri/qualityCommands";
import { Download, FileSpreadsheet, GripVertical, Play, Square, X } from "lucide-react";
import { buttonClass, iconButtonClass } from "../common/Button";
import { Checkbox } from "../common/Checkbox";
import { fieldClass } from "../common/recipes";
import { Segmented } from "../common/Segmented";
import { Tooltip } from "../common/Tooltip";
import { ApiModal, GhostButton, PrimaryButton } from "./ApiModal";
import { MethodBadge } from "./CollectionTree";
import { RunnerResults } from "./RunnerResults";
import { DRAG_THRESHOLD, setDragCursor } from "../../lib/pointerDrag";
import { useApiStore } from "../../state/apiStore";
import { useApiRuntimeStore } from "../../state/apiRuntimeStore";
import { pushErrorToast, useToastStore } from "../../state/toastStore";
import { useT } from "../../state/languageStore";
import { resolveRequest, sendResolved } from "../../lib/api/send";
import type { SandboxScopes } from "../../lib/api/sandbox";
import { chainScripts, folderChain, runScriptChain, type ChainOwner } from "../../lib/api/scriptChain";
import { gateScripts, type GateResult, type ScriptRef } from "../../lib/api/scriptTrust";
import { askScriptTrust, useScriptTrustPrompt } from "./ScriptTrustModal";
import type { VariableContext } from "../../lib/api/variables";
import { apiPickFile, apiReadTextFile, apiSaveFile } from "../../lib/tauri/apiCommands";
import { evaluateAssertions } from "../../lib/api/assertions";
import { defaultRequestSpec } from "../../types/api";
import type {
  ApiFolder,
  ApiProtocol,
  ApiRequestRow,
  ApiRequestSpec,
  ApiResponse,
  HttpResponse,
  ResolvedBody,
  ResolvedRequest,
  RunnerCapture,
  RunnerConfig,
  RunnerReport,
  RunnerResultItem,
} from "../../types/api";

/**
 * Hard ceiling on requests executed in one run. `postman.setNextRequest` can jump backwards, which
 * is what makes retry loops possible and also what makes an accidental infinite loop possible; a
 * runner that never returns is worse than one that stops and says so.
 */
const EXECUTION_CAP = 2000;

/** A socket or gRPC request has no meaning in a batch run — there is nothing to assert on. */
const RUNNABLE: ApiProtocol[] = ["http", "graphql"];

const DATA_EXTENSIONS = ["csv", "json", "tsv", "txt"];

/**
 * How much of one response body the report keeps, and how much of them all it keeps together.
 *
 * The results pane shows the response of whichever row is selected, so the run has to hold them —
 * but a long run against a chatty API would otherwise pin its entire traffic in memory for the
 * sake of a pane that displays one body at a time. Past the total budget the run stops retaining
 * bodies and says so on the row rather than showing an empty one.
 */
const CAPTURE_BODY_LIMIT = 128 * 1024;
const CAPTURE_TOTAL_BUDGET = 8 * 1024 * 1024;

function parseSpec(row: ApiRequestRow): ApiRequestSpec {
  const fallback = defaultRequestSpec(row.protocol);
  try {
    return { ...fallback, ...(JSON.parse(row.spec) as Partial<ApiRequestSpec>) };
  } catch {
    return fallback;
  }
}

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

/**
 * Folder names from the run's root down to the request, outermost first.
 *
 * It stops at `rootFolderId` because a run started on a folder is already scoped to it: repeating
 * that folder on every row would spend the breadcrumb's width saying the thing the title bar
 * already says. `seen` is the same cycle guard `flattenRequests` carries — a corrupted `parent_id`
 * chain must not hang the results view.
 */
function folderPathOf(
  folders: ApiFolder[],
  folderId: string | null,
  rootFolderId: string | null,
): string[] {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const seen = new Set<string>();
  const out: string[] = [];
  let current = folderId;
  while (current !== null && current !== rootFolderId && !seen.has(current)) {
    seen.add(current);
    const folder = byId.get(current);
    if (folder === undefined) break;
    out.unshift(folder.name);
    current = folder.parent_id;
  }
  return out;
}

/**
 * The request body as text for the detail pane. A multipart or file body has no textual form on
 * the wire that would mean anything here, so it's summarised by its parts rather than faked.
 */
function bodyPreview(body: ResolvedBody): string {
  switch (body.kind) {
    case "text":
      return body.text;
    case "urlencoded":
      return body.pairs.map(([key, value]) => `${key}=${value}`).join("&");
    case "formdata":
      return body.parts
        .map((part) => `${part.name}: ${part.file_path ?? part.value ?? ""}`)
        .join("\n");
    case "file":
      return body.path;
    default:
      return "";
  }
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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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
  const running = useApiRuntimeStore((s) => s.runnerRunning);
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
  const [view, setView] = useState<"setup" | "results">("setup");
  const [progress, setProgress] = useState<{ done: number; total: number; label: string } | null>(null);
  const [report, setReport] = useState<RunnerReport | null>(null);
  const [capped, setCapped] = useState(false);

  const abortRef = useRef(false);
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

  // A run that outlives its modal has nothing to report to; stopping is the honest teardown.
  useEffect(
    () => () => {
      abortRef.current = true;
      useApiRuntimeStore.getState().setRunnerRunning(false);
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

  const run = async () => {
    const chosen = selectedIds
      .map((id) => byId.get(id))
      .filter((row): row is ApiRequestRow => row !== undefined);
    if (chosen.length === 0) {
      pushErrorToast(t("api.runner.noRequests"));
      return;
    }

    const store = useApiStore.getState();
    const runtime = useApiRuntimeStore.getState();
    const { settings, cookies, activeEnvironmentId } = store;

    /**
     * Every row's script chain, planned once, before the gate — and these exact arrays are what the
     * run executes. Re-deriving them per request would read the tree as it is *then*, and a shared
     * collection's pull landing mid-run could swap in a script the gate never saw.
     */
    const collection = store.collections.find((candidate) => candidate.id === collectionId) ?? null;
    const plans = new Map<string, { pre: ScriptRef[]; post: ScriptRef[] }>();
    for (const row of chosen) {
      const spec = parseSpec(row);
      const owner: ChainOwner = {
        collection,
        folders: folderChain(store.folders, row.folder_id),
        request: { name: row.name, preScript: spec.preScript, postScript: spec.postScript },
      };
      plans.set(row.id, { pre: chainScripts(owner, "pre"), post: chainScripts(owner, "post") });
    }
    let gate: GateResult | null;
    try {
      // Asked once for the whole run, listing every untrusted script in it.
      gate = await gateScripts(
        [...plans.values()].flatMap((plan) => [...plan.pre, ...plan.post]),
        (untrusted) => askScriptTrust(untrusted, "run"),
      );
    } catch (e) {
      pushErrorToast(String(e));
      gate = null;
    }
    if (gate === null) return;
    const allows = gate.allows;

    const seed = store.variableContext(collectionId);
    const environmentName =
      store.environments.find(
        (candidate) => candidate.id === activeEnvironmentId && !candidate.is_global,
      )?.name ?? null;

    const config: RunnerConfig = {
      collectionId,
      folderId,
      requestIds: chosen.map((row) => row.id),
      iterations: Math.max(1, Math.floor(iterations) || 1),
      delayMs: Math.max(0, Math.floor(delayMs) || 0),
      data,
      persistVariables,
      stopOnError,
    };

    abortRef.current = false;
    setCapped(false);
    setReport(null);
    setView("results");
    runtime.setRunnerReport(null);
    runtime.setRunnerRunning(true);
    if (gate.skipped.length > 0) {
      runtime.pushConsole({
        level: "warn",
        text: t("api.trust.skipped", { n: gate.skipped.length }),
        at: Date.now(),
      });
    }

    const scriptFailure = ({ ref, error }: { ref: ScriptRef; error: string }) =>
      t("api.scripts.error", {
        where: `${ref.owner} · ${t(ref.phase === "pre" ? "api.entity.preRequest" : "api.entity.postResponse")}`,
        error,
      });

    /**
     * The one mutable piece of the whole run. Every script's writes land here and the next request
     * resolves against it — a token fetched in request 1 being visible to request 2 is the reason
     * a runner exists at all.
     */
    let scopes: SandboxScopes = {
      local: {},
      data: {},
      environment: seed.environment.map((variable) => ({ ...variable })),
      collection: seed.collection.map((variable) => ({ ...variable })),
      global: seed.global.map((variable) => ({ ...variable })),
    };

    /** Response text retained so far, against `CAPTURE_TOTAL_BUDGET`. */
    let captured = 0;

    const execute = async (
      row: ApiRequestRow,
      iteration: number,
    ): Promise<{ item: RunnerResultItem; next: string | null }> => {
      const spec = parseSpec(row);
      const ctx: VariableContext = {
        local: scopes.local,
        data: scopes.data,
        environment: scopes.environment,
        collection: scopes.collection,
        global: scopes.global,
      };
      const item: RunnerResultItem = {
        iteration,
        requestId: row.id,
        name: row.name,
        folderPath: folderPathOf(folders, row.folder_id, folderId),
        method: spec.method,
        url: spec.url,
        status: null,
        durationMs: 0,
        sizeBytes: 0,
        tests: [],
        error: null,
        capture: null,
      };

      let resolved: ResolvedRequest;
      try {
        // Refreshed against the run's own scopes, so a token variable a previous request's script
        // just wrote is what the refresh sees.
        const refreshError = await store.refreshExpiredOAuth2({ requestId: row.id }, ctx);
        if (refreshError !== null) {
          runtime.pushConsole({
            level: "warn",
            text: t("api.auth.refreshFailed", { error: refreshError }),
            at: Date.now(),
          });
        }
        resolved = await resolveRequest(spec, ctx, store.effectiveAuthChain(row.id), settings, cookies);
      } catch (e) {
        return { item: { ...item, error: String(e) }, next: null };
      }
      item.method = resolved.method;
      item.url = resolved.url;
      // Filled in the moment the request exists, so a row that never got a response still shows
      // what it tried to send — which is the half of the exchange that explains most failures.
      const capture: RunnerCapture = {
        statusText: "",
        requestHeaders: resolved.headers,
        requestBody: bodyPreview(resolved.body),
        responseHeaders: [],
        responseBody: "",
        bodyNotice: null,
      };
      item.capture = capture;

      let next: string | null = null;
      const plan = plans.get(row.id) ?? { pre: [], post: [] };

      // Collection → folders → request. A failing setup script stops here: this request is not
      // sent, which is what the runner has always done with a broken pre-request script.
      const pre = await runScriptChain(plan.pre.filter(allows), { request: resolved, scopes }, { stopOnError: true });
      scopes = pre.scopes;
      next = pre.nextRequest;
      item.tests = [...pre.tests];
      for (const line of pre.console) runtime.pushConsole(line);
      if (pre.errors.length > 0) return { item: { ...item, error: scriptFailure(pre.errors[0]) }, next };

      const sentAt = Date.now();
      let http: HttpResponse;
      try {
        http = await sendResolved(resolved);
      } catch (e) {
        return { item: { ...item, error: String(e), durationMs: Date.now() - sentAt }, next };
      }

      item.status = http.status;
      item.durationMs = http.duration_ms;
      item.sizeBytes = http.size_bytes;
      // A body cut short (the deadline, a dropped connection) still gets its tests run on what
      // arrived — but the row says it was cut short, rather than passing as a complete exchange.
      if (http.interrupted) item.error = http.interrupted;

      // The no-code asserts read the response alone, so they hold whatever the scripts do next.
      item.tests = [...item.tests, ...evaluateAssertions(spec.assertions, http)];

      capture.statusText = http.status_text;
      capture.responseHeaders = http.headers;
      const binary = http.body_base64 !== null && http.body_base64 !== "";
      if (binary) {
        capture.bodyNotice = "binary";
      } else if (captured >= CAPTURE_TOTAL_BUDGET) {
        capture.bodyNotice = http.body_text === "" ? null : "dropped";
      } else {
        const clipped = http.body_text.length > CAPTURE_BODY_LIMIT;
        capture.responseBody = clipped ? http.body_text.slice(0, CAPTURE_BODY_LIMIT) : http.body_text;
        capture.bodyNotice = clipped ? "truncated" : null;
        captured += capture.responseBody.length;
      }

      const runnablePost = plan.post.filter(allows);
      if (runnablePost.length > 0) {
        const response: ApiResponse = {
          ...http,
          tests: [],
          consoleLines: [],
          visualizer: null,
          error: null,
        };
        // Every test script runs even when an earlier one threw: a broken collection-level check
        // must not hide the request's own assertions.
        const post = await runScriptChain(runnablePost, { request: resolved, response, scopes });
        scopes = post.scopes;
        item.tests = [...item.tests, ...post.tests];
        if (post.nextRequest !== null) next = post.nextRequest;
        for (const line of post.console) runtime.pushConsole(line);
        if (post.errors.length > 0) return { item: { ...item, error: scriptFailure(post.errors[0]) }, next };
      }

      return { item, next };
    };

    const items: RunnerResultItem[] = [];
    const startedAt = Date.now();
    const estimate = config.iterations * chosen.length;
    let executed = 0;
    let hitCap = false;

    const wait = async (ms: number) => {
      const until = Date.now() + ms;
      while (Date.now() < until) {
        if (abortRef.current) return;
        await sleep(Math.min(100, until - Date.now()));
      }
    };

    try {
      runLoop: for (let iteration = 0; iteration < config.iterations; iteration += 1) {
        // Locals are per-iteration so two iterations can't contaminate each other; the environment,
        // collection and global scopes deliberately carry across the whole run.
        scopes = {
          ...scopes,
          local: {},
          data: config.data.length > 0 ? config.data[iteration % config.data.length] : {},
        };

        let index = 0;
        while (index < chosen.length) {
          if (abortRef.current) break runLoop;
          if (executed >= EXECUTION_CAP) {
            hitCap = true;
            break runLoop;
          }

          const row = chosen[index];
          executed += 1;
          setProgress({ done: executed, total: Math.max(estimate, executed), label: row.name });

          const { item, next } = await execute(row, iteration);
          items.push(item);
          setReport({
            startedAt,
            finishedAt: Date.now(),
            iterations: config.iterations,
            environmentName,
            items: [...items],
            totalRequests: items.length,
            totalAssertions: items.reduce((n, entry) => n + entry.tests.length, 0),
            failedAssertions: items.reduce(
              (n, entry) => n + entry.tests.filter((test) => !test.passed).length,
              0,
            ),
          });

          const failed = item.error !== null || item.tests.some((test) => !test.passed);
          if (config.stopOnError && failed) break runLoop;

          if (next !== null) {
            const target = chosen.findIndex((candidate) => candidate.name === next);
            if (target >= 0) {
              index = target;
            } else {
              runtime.pushConsole({
                level: "warn",
                text: t("api.runner.unknownNext", { name: next }),
                at: Date.now(),
              });
              index += 1;
            }
          } else {
            index += 1;
          }

          if (config.delayMs > 0) await wait(config.delayMs);
        }
      }
    } catch (e) {
      pushErrorToast(String(e));
    }

    const finished: RunnerReport = {
      startedAt,
      finishedAt: Date.now(),
      iterations: config.iterations,
      environmentName,
      items,
      totalRequests: items.length,
      totalAssertions: items.reduce((n, entry) => n + entry.tests.length, 0),
      failedAssertions: items.reduce(
        (n, entry) => n + entry.tests.filter((test) => !test.passed).length,
        0,
      ),
    };

    if (config.persistVariables) {
      const after = useApiStore.getState();
      const globals = after.environments.find((environment) => environment.is_global);
      if (globals) {
        await after.updateEnvironment({ ...globals, variables: JSON.stringify(scopes.global) });
      }
      const environment = after.environments.find(
        (candidate) => candidate.id === activeEnvironmentId && !candidate.is_global,
      );
      if (environment) {
        await after.updateEnvironment({
          ...environment,
          variables: JSON.stringify(scopes.environment),
        });
      }
      const collection = after.collections.find((candidate) => candidate.id === collectionId);
      if (collection) {
        await after.updateCollection({
          ...collection,
          variables: JSON.stringify(scopes.collection),
        });
      }
    }

    setCapped(hitCap);
    if (hitCap) {
      runtime.pushConsole({
        level: "warn",
        text: t("api.runner.capReached", { n: EXECUTION_CAP }),
        at: Date.now(),
      });
    }
    setReport(finished);
    setProgress(null);
    // Without the captures, which are up to `CAPTURE_TOTAL_BUDGET` — 8 MB — of response text. The
    // results pane and its body viewer render from `report` above, which is local state and goes
    // when the modal does; the store's copy is a cross-mount handle nothing reads the bodies from,
    // and holding them there pinned that 8 MB for the rest of the session. Same projection
    // `exportReport` builds below, and for a version of the same reason.
    runtime.setRunnerReport({ ...finished, items: finished.items.map((item) => ({ ...item, capture: null })) });
    runtime.setRunnerRunning(false);
    // Kept with the rest of what was verified («Estado del commit»): until 3.0 the report lived in this
    // window and went with it unless it was exported. Names, statuses and what each test said —
    // never the exchange itself. A collection belongs to a workspace, not to a repository.
    const ran = useApiStore.getState().collections.find((candidate) => candidate.id === collectionId);
    if (ran && finished.items.length > 0) {
      void qualityRecordApiRun(
        ran.workspace_id,
        null,
        ran.name,
        finished.items.map((item) => ({
          request: [...item.folderPath, item.name].join(" / "),
          method: item.method,
          status: item.status,
          error: item.error ?? "",
          tests: item.tests.map((test) => ({ name: test.name, passed: test.passed, error: test.error ?? "" })),
        })),
      ).catch(() => {});
    }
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
      busy={running || asking}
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
                : ""}
          </span>
          {report && !running && (
            <GhostButton onClick={() => void exportReport()}>
              <Download size={14} />
              {t("api.runner.exportResults")}
            </GhostButton>
          )}
          {running ? (
            <PrimaryButton danger onClick={() => (abortRef.current = true)}>
              <Square size={14} />
              {t("api.runner.stop")}
            </PrimaryButton>
          ) : (
            <PrimaryButton onClick={() => void run()} disabled={selectedIds.length === 0}>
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
        />
      )}
    </ApiModal>
  );
}
