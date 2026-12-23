import { create } from "zustand";
import { qualityRecordApiRun } from "../../lib/tauri/qualityCommands";
import { useApiModalStore } from "../../state/apiModalStore";
import { useApiRuntimeStore } from "../../state/apiRuntimeStore";
import { useApiStore } from "../../state/apiStore";
import { translate } from "../../state/languageStore";
import { pushErrorToast, useToastStore } from "../../state/toastStore";
import { useUiStore } from "../../state/uiStore";
import { evaluateAssertions } from "../../lib/api/assertions";
import { writes } from "../../lib/api/preflight";
import type { SandboxScopes } from "../../lib/api/sandbox";
import { chainScripts, folderChain, runScriptChain, type ChainOwner } from "../../lib/api/scriptChain";
import { gateScripts, type GateResult, type ScriptRef } from "../../lib/api/scriptTrust";
import { resolveRequest, sendResolved } from "../../lib/api/send";
import type { VariableContext } from "../../lib/api/variables";
import { confirmProtectedWrite } from "./protectedEnv";
import { askScriptTrust } from "./ScriptTrustModal";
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
 * A collection run, apart from the window that starts it: closing that window leaves the run going,
 * and it says so when it ends. One at a time — two would interleave their writes to the same
 * variables — and it belongs to the workspace it was started in, so changing workspace ends it.
 */

export interface CollectionRun {
  collectionId: string | null;
  folderId: string | null;
  collectionName: string;
  /** Whether this run repeated only what had failed. */
  onlyFailed: boolean;
  progress: { done: number; total: number; label: string } | null;
  report: RunnerReport | null;
  capped: boolean;
  /** The variables as the run left them, for repeating what failed. */
  scopes: SandboxScopes | null;
}

const NO_RUN: CollectionRun = {
  collectionId: null,
  folderId: null,
  collectionName: "",
  onlyFailed: false,
  progress: null,
  report: null,
  capped: false,
  scopes: null,
};

export const useCollectionRunStore = create<CollectionRun>(() => NO_RUN);

export interface RunOptions {
  collectionId: string;
  folderId: string | null;
  /** The requests, in order. */
  requestIds: string[];
  iterations: number;
  delayMs: number;
  data: Record<string, string>[];
  persistVariables: boolean;
  stopOnError: boolean;
  /** Only these requests of these passes, instead of everything: «Repetir las que fallaron». */
  only?: { iteration: number; requestIds: string[] }[];
}

let active: { aborted: boolean; discarded: boolean } | null = null;

export function stopCollectionRun(): void {
  if (active) active.aborted = true;
}

/** Lets go of a finished run and the responses it kept. A run still going is left alone. */
export function clearCollectionRun(): void {
  if (!active) useCollectionRunStore.setState(NO_RUN);
}

export function itemFailed(item: RunnerResultItem): boolean {
  return item.error !== null || item.tests.some((test) => !test.passed);
}

/** What failed in a report, pass by pass, as `RunOptions.only` takes it. */
export function failedRounds(report: RunnerReport): { iteration: number; requestIds: string[] }[] {
  const rounds = new Map<number, string[]>();
  for (const item of report.items) {
    if (!itemFailed(item)) continue;
    const ids = rounds.get(item.iteration) ?? [];
    if (!ids.includes(item.requestId)) ids.push(item.requestId);
    rounds.set(item.iteration, ids);
  }
  return [...rounds].map(([iteration, requestIds]) => ({ iteration, requestIds }));
}

// Everything a run reads and writes is the loaded workspace's, and moving the client to a window of
// its own unloads it here too.
useApiStore.subscribe((state, previous) => {
  if (state.workspaceId === previous.workspaceId) return;
  if (active) {
    active.aborted = true;
    active.discarded = true;
    active = null;
    useApiRuntimeStore.getState().setRunnerRunning(false);
  }
  useCollectionRunStore.setState(NO_RUN);
});

export function showCollectionRun(): void {
  const { collectionId, folderId } = useCollectionRunStore.getState();
  if (!collectionId) return;
  useUiStore.getState().setActiveView("api");
  useUiStore.getState().setApiWorkspace("requests");
  useApiModalStore.getState().openApiModal({ kind: "runner", collectionId, folderId });
}

/** Said only when its window is closed: with it open, the results are already on screen. */
function announceIfUnseen(collectionId: string, folderId: string | null, report: RunnerReport): void {
  const { modal } = useApiModalStore.getState();
  if (modal?.kind === "runner" && modal.collectionId === collectionId && modal.folderId === folderId) return;
  const failed = report.items.filter(itemFailed).length;
  const name = useCollectionRunStore.getState().collectionName;
  useToastStore.getState().pushToast(
    failed > 0
      ? translate("api.runner.doneFailed", { name, failed, total: report.items.length })
      : translate("api.runner.doneOk", { name, total: report.items.length }),
    failed > 0 ? "warning" : "success",
    { action: { label: translate("api.runner.seeResults"), run: showCollectionRun }, lifetimeMs: 12_000 },
  );
}

/**
 * Hard ceiling on requests executed in one run. `postman.setNextRequest` can jump backwards, which
 * is what makes retry loops possible and also what makes an accidental infinite loop possible; a
 * runner that never returns is worse than one that stops and says so.
 */
export const EXECUTION_CAP = 2000;

/** A socket or gRPC request has no meaning in a batch run — there is nothing to assert on. */
export const RUNNABLE: ApiProtocol[] = ["http", "graphql"];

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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function startCollectionRun(options: RunOptions): Promise<boolean> {
  const { collectionId, folderId, iterations, delayMs, data, persistVariables, stopOnError } = options;
  const t = translate;
  if (useApiRuntimeStore.getState().runnerRunning) return false;
  const store = useApiStore.getState();
  const { folders, workspaceId } = store;
  const rowsById = new Map(store.requests.map((row) => [row.id, row]));
  const pick = (ids: string[]) => ids.map((id) => rowsById.get(id)).filter((row): row is ApiRequestRow => row !== undefined);
  const only = options.only ?? null;
  /** What each pass sends: every pass the same list, or — repeating what failed — each its own. */
  const rounds = only
    ? only.map((round) => ({ iteration: round.iteration, rows: pick(round.requestIds) })).filter((round) => round.rows.length > 0)
    : Array.from({ length: Math.max(1, Math.floor(iterations) || 1) }, (_, iteration) => ({ iteration, rows: pick(options.requestIds) }));
  const chosen = [...new Set(rounds.flatMap((round) => round.rows))];
  if (chosen.length === 0) {
    pushErrorToast(t("api.runner.noRequests"));
    return false;
  }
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
  if (gate === null) return false;
  const writing = chosen.filter((row) => {
    const spec = parseSpec(row);
    return writes(spec, spec.method);
  }).length;
  if (writing > 0 && !(await confirmProtectedWrite(t("api.runner.writes", { n: writing })))) return false;
  // Another run may have begun, or the workspace changed, while the questions were up.
  if (useApiRuntimeStore.getState().runnerRunning || useApiStore.getState().workspaceId !== workspaceId) return false;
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
    iterations: rounds.length,
    delayMs: Math.max(0, Math.floor(delayMs) || 0),
    data,
    persistVariables,
    stopOnError,
  };

  const control = { aborted: false, discarded: false };
  active = control;
  const last = useCollectionRunStore.getState();
  // Repeating what failed starts from the variables the run left: the token its first request got
  // is what the ones that failed were waiting for.
  const carried = only !== null && last.collectionId === collectionId && last.folderId === folderId ? last.scopes : null;
  const show = (patch: Partial<CollectionRun>) => {
    if (!control.discarded) useCollectionRunStore.setState(patch);
  };
  show({
    collectionId,
    folderId,
    collectionName: collection?.name ?? "",
    onlyFailed: only !== null,
    report: null,
    progress: null,
    capped: false,
  });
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
    environment: (carried?.environment ?? seed.environment).map((variable) => ({ ...variable })),
    collection: (carried?.collection ?? seed.collection).map((variable) => ({ ...variable })),
    global: (carried?.global ?? seed.global).map((variable) => ({ ...variable })),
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
  const estimate = rounds.reduce((n, round) => n + round.rows.length, 0);
  let executed = 0;
  let hitCap = false;

  const wait = async (ms: number) => {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      if (control.aborted) return;
      await sleep(Math.min(100, until - Date.now()));
    }
  };

  try {
    runLoop: for (const { iteration, rows } of rounds) {
      // Locals are per-iteration so two iterations can't contaminate each other; the environment,
      // collection and global scopes deliberately carry across the whole run.
      scopes = {
        ...scopes,
        local: {},
        data: config.data.length > 0 ? config.data[iteration % config.data.length] : {},
      };

      let index = 0;
      while (index < rows.length) {
        if (control.aborted) break runLoop;
        if (executed >= EXECUTION_CAP) {
          hitCap = true;
          break runLoop;
        }

        const row = rows[index];
        executed += 1;
        show({ progress: { done: executed, total: Math.max(estimate, executed), label: row.name } });

        const { item, next } = await execute(row, iteration);
        items.push(item);
        show({ report: {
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
        } });

        const failed = item.error !== null || item.tests.some((test) => !test.passed);
        if (config.stopOnError && failed) break runLoop;

        if (next !== null) {
          const target = rows.findIndex((candidate) => candidate.name === next);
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

  // The workspace changed under it: nothing here belongs to what is loaded now.
  if (control.discarded) return true;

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

  if (hitCap) {
    runtime.pushConsole({
      level: "warn",
      text: t("api.runner.capReached", { n: EXECUTION_CAP }),
      at: Date.now(),
    });
  }
  show({ report: finished, progress: null, capped: hitCap, scopes });
  // Without the captures, up to `CAPTURE_TOTAL_BUDGET` of response text: they stay with the run,
  // which goes when its results are closed.
  runtime.setRunnerReport({ ...finished, items: finished.items.map((item) => ({ ...item, capture: null })) });
  runtime.setRunnerRunning(false);
  active = null;
  announceIfUnseen(collectionId, folderId, finished);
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
  return true;
}
