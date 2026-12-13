import { listen } from "@tauri-apps/api/event";
import { flowsBridgeAnswer, flowsConfirmLink } from "../tauri/flowsCommands";
import { isMainWindow } from "../windowIdentity";
import type { DbSchemaDiagram } from "../../types/database";
import type { PrCommentThread } from "../../types/domain";

/**
 * The main window's half of `flows::bridge`: a run asks (`flows:ask`) for work that lives in this
 * webview and nowhere else, and this answers (`flows_bridge_answer`).
 *
 * Only the main window runs flows, so only it listens — one question, one answer. A run that stops
 * while a question is being worked on says so (`flows:ask-cancel`), and the handler's signal fires.
 */

type Ask = { id: string; kind: string; payload: unknown };
type Handler = (payload: unknown, signal: AbortSignal) => Promise<unknown>;

/** A schema as DBML — the one emitter (`lib/dbml/fromSchema.ts`), on the schema's own tables. */
export async function dbmlAnswer(payload: unknown): Promise<{ dbml: string; tables: number }> {
  const { diagram, title } = payload as { diagram: DbSchemaDiagram; title?: string };
  const [{ schemaToDbml }, { ownTablesOnly }] = await Promise.all([import("../dbml/fromSchema"), import("../db/erLayout")]);
  const own = ownTablesOnly(diagram);
  return { dbml: schemaToDbml(own, title || undefined), tables: own.tables.length };
}

/** The PR panel's decision comment for a saved review run (`decisionCommentForRun`). */
export async function decisionCommentAnswer(payload: unknown): Promise<string> {
  const { runId, decision } = payload as { runId: string; decision: "approve" | "request_changes" | "close" };
  const [{ getReviewRun }, { decisionCommentForRun }] = await Promise.all([import("../tauri/commands"), import("../parseAnalysis")]);
  const run = await getReviewRun(runId);
  if (!run) throw new Error("That review run is no longer saved");
  return decisionCommentForRun(run, decision, new Date().toISOString().slice(0, 10));
}

/** What "Resolver con IA" and "Responder con IA" tell a model: a saved run's findings as fix
 *  prompts, and comment threads as fix prompts and as conversations — the PR panel's own wording. */
export async function prPromptsAnswer(payload: unknown): Promise<{
  findings: { id: string; prompt: string; severity: string; title: string; location: string | null }[];
  threads: { id: number; fixPrompt: string; conversation: string; location: string | null }[];
}> {
  const { runId, findingIds, threads, extra } = payload as { runId: string | null; findingIds: string[]; threads: PrCommentThread[]; extra?: string };
  const [{ getReviewRun }, analysis, threadText] = await Promise.all([
    import("../tauri/commands"),
    import("../parseAnalysis"),
    import("../prThreadText"),
  ]);
  let findings: Awaited<ReturnType<typeof prPromptsAnswer>>["findings"] = [];
  if (runId && findingIds.length > 0) {
    const run = await getReviewRun(runId);
    if (!run) throw new Error("That review run is no longer saved");
    const wanted = new Set(findingIds);
    findings = analysis
      .parseAnalysis(run.review_md)
      .findings.filter((f) => wanted.has(f.id))
      .map((f) => ({
        id: f.id,
        prompt: analysis.withExtraInstructions(analysis.formatFindingAsFixPrompt(f), extra ?? ""),
        severity: f.severity,
        title: f.subtitle,
        location: f.location ? analysis.locationLabel(f.location) : null,
      }));
  }
  return {
    findings,
    threads: (threads ?? []).map((thread) => ({
      id: thread.id,
      fixPrompt: analysis.withExtraInstructions(threadText.threadFixPrompt(thread), extra ?? ""),
      conversation: threadText.threadAsText(thread),
      location: threadText.threadLocation(thread),
    })),
  };
}

/** The commands that change the Services list. A window that clicks them re-reads the list itself
 *  (`servicesStore`); a model calling them through `app.invoke` does not, so the panel kept showing
 *  the list as it was until a reload (2026-11-24: "y por qué no lo veo acá?"). */
export const SERVICE_LIST_COMMANDS = new Set([
  "create_service",
  "update_service",
  "delete_service",
  "create_service_group",
  "rename_service_group",
  "delete_service_group",
]);

/** What the window would have re-read after making the call itself. Never fails the call: the
 *  command already ran, and a list that refreshes late is not the model's error to report. */
async function afterAppInvoke(command: string, args: Record<string, unknown>): Promise<void> {
  if (command.startsWith("flows_")) return afterFlowCommand(command, args);
  if (!SERVICE_LIST_COMMANDS.has(command)) return;
  try {
    const [{ useServicesStore }, { useWorkspaceStore }] = await Promise.all([
      import("../../state/servicesStore"),
      import("../../state/workspaceStore"),
    ]);
    const workspaceId = useWorkspaceStore.getState().activeWorkspaceId;
    if (workspaceId) await useServicesStore.getState().load(workspaceId);
  } catch {
    // The next load (opening the panel, switching workspace) reads it.
  }
}

/**
 * A flow the model changed, put on screen: the flow it saved replaces the open canvas when the user
 * has nothing unsaved there (`reloadShared` — the path a teammate's version takes; with unsaved
 * edits the next save conflicts and asks), and the tree re-reads after anything that renames,
 * moves, creates or deletes one. Without it the editor kept the old document and its autosave
 * would have written it back over the model's change.
 */
async function afterFlowCommand(command: string, args: Record<string, unknown>): Promise<void> {
  if (FLOW_READS.test(command)) return;
  try {
    const { useFlowsStore } = await import("../../state/flowsStore");
    const store = useFlowsStore.getState();
    const id = typeof args.id === "string" ? args.id : typeof args.flowId === "string" ? args.flowId : null;
    if (command === "flows_save_flow" && id) await store.reloadShared(id);
    else await store.refresh();
  } catch {
    // The next load (opening the flow, switching workspace) reads it.
  }
}

/** The flow commands that change nothing on screen: reads, runs and their logs. */
const FLOW_READS = /^flows_(get|list|load|node_catalog|connectors|connector_options|context|metrics|failed_runs|active_runs|armed_names|preview|trigger_status|run|retry_run|cancel_run|tests_|table_rows|tables_list|version_content|webhook_base|mcp_info|missing_programs|ai_|local_models|chat_assistants|cli_command|published_nodes|run_)/;

const handlers: Record<string, Handler> = {
  "dbml.fromSchema": dbmlAnswer,
  "pr.decisionComment": decisionCommentAnswer,
  "pr.prompts": prPromptsAnswer,
  /** A saved request of the API client, by the API client's own path (`lib/api/savedRequest.ts`). */
  "api.request": async (payload, signal) => {
    const { runSavedRequest } = await import("../api/savedRequest");
    return runSavedRequest(payload as Parameters<typeof runSavedRequest>[0], signal);
  },
  /** One of the app's own commands, for a chat's model (`app_gateway`: `app_call`). Which commands
   *  and with what arguments is decided there — the risk, the scope, the user's yes; this only
   *  makes the call the window would make. */
  "app.invoke": async (payload) => {
    const { command, args } = payload as { command: string; args: Record<string, unknown> };
    const { invoke } = await import("@tauri-apps/api/core");
    const answer = await invoke(command, args ?? {});
    await afterAppInvoke(command, args ?? {});
    return answer;
  },
  /** A saved request as a complete curl line, nothing sent (`api_request_curl`). */
  "api.curl": async (payload) => {
    const { curlSavedRequest } = await import("../api/savedRequest");
    return curlSavedRequest(payload as Parameters<typeof curlSavedRequest>[0]);
  },
  /** A whole collection, in the runner's order (`app.apiCollection`). */
  "api.collection": async (payload, signal) => {
    const { runSavedCollection } = await import("../api/savedRequest");
    return runSavedCollection(payload as Parameters<typeof runSavedCollection>[0], signal);
  },
};

const running = new Map<string, AbortController>();
let started = false;

async function answer(ask: Ask): Promise<void> {
  const handler = handlers[ask.kind];
  if (!handler) {
    await flowsBridgeAnswer(ask.id, false, null, `This window cannot answer "${ask.kind}" — restart CodeFlow`).catch(() => {});
    return;
  }
  const controller = new AbortController();
  running.set(ask.id, controller);
  try {
    const value = await handler(ask.payload, controller.signal);
    if (!controller.signal.aborted) await flowsBridgeAnswer(ask.id, true, value ?? null, null);
  } catch (error) {
    if (!controller.signal.aborted) await flowsBridgeAnswer(ask.id, false, null, String(error instanceof Error ? error.message : error)).catch(() => {});
  } finally {
    running.delete(ask.id);
  }
}

/** Starts listening, once, in the main window — wherever Flujos' background pieces start. */
export function startFlowsBridge(): void {
  if (started || !isMainWindow()) return;
  started = true;
  void listen<Ask>("flows:ask", ({ payload }) => void answer(payload));
  void listen<{ id: string }>("flows:ask-cancel", ({ payload }) => running.get(payload.id)?.abort());
  // `codeflow --flow <name>` for a flow set to ask first: the person at the window says yes.
  void listen<{ flowId: string; nodeId: string; name: string; item: unknown }>("flows:link-ask", ({ payload }) => void confirmLink(payload));
}

/** A run asked for from outside, confirmed here — the trigger's «Preguntar antes» is on. */
async function confirmLink(ask: { flowId: string; nodeId: string; name: string; item: unknown }): Promise<void> {
  const { confirmAction, useConfirmStore } = await import("../../state/confirmStore");
  const { translate } = await import("../../state/languageStore");
  const { notify, registerNotificationAction, resolveNotification } = await import("../../state/notificationStore");
  const { useWorkspaceStore } = await import("../../state/workspaceStore");
  const flow = (await import("../../state/flowsStore")).useFlowsStore.getState().flows.find((f) => f.id === ask.flowId);
  const flowName = flow?.name ?? ask.name;
  const answer = confirmAction(translate("flows.link.ask", { flow: flowName, name: ask.name }), false, translate("flows.link.run"));
  // The dialog only reaches someone at this window; the row reaches them anywhere, and its buttons
  // answer this dialog — and only this one, if another has taken its place since.
  const dialog = useConfirmStore.getState().request;
  const key = `flowLink:${ask.flowId}:${ask.nodeId}:${++linkAsks}`;
  linkDialogs.set(key, dialog);
  if (!linkActionsRegistered) {
    linkActionsRegistered = true;
    const respond = (yes: boolean) => (_item: unknown, action: { data?: Record<string, string> }) => {
      const asked = action.data?.key ? linkDialogs.get(action.data.key) : undefined;
      const confirm = useConfirmStore.getState();
      if (asked && confirm.request === asked) confirm.respond(yes);
    };
    registerNotificationAction("flowLinkRun", respond(true));
    registerNotificationAction("flowLinkCancel", respond(false));
  }
  notify({
    source: "flows",
    workspaceId: flow?.workspace_id ?? useWorkspaceStore.getState().activeWorkspaceId,
    titleKey: "notifications.needs.flowLink",
    params: { flow: flowName },
    detail: `codeflow --flow ${ask.name}`,
    status: "action",
    key,
    target: { view: "flows" },
    actions: [
      { id: "flowLinkRun", labelKey: "flows.link.run", primary: true, data: { key } },
      { id: "flowLinkCancel", labelKey: "common.cancel", data: { key } },
    ],
  });
  const ok = await answer;
  linkDialogs.delete(key);
  resolveNotification(key);
  if (ok) await flowsConfirmLink(ask.flowId, ask.nodeId, ask.item).catch(() => {});
}

/** Each link question's dialog, by its row's key — see `confirmLink`. */
const linkDialogs = new Map<string, unknown>();
let linkAsks = 0;
let linkActionsRegistered = false;
