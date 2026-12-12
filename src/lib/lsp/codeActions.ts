import { applyEditPlan, defaultApplyDeps, planLspEdit } from "../workspaceEdit";
import { lspRespond } from "../tauri/commands";
import { useToastStore } from "../../state/toastStore";
import { useRepoStore } from "../../state/repoStore";
import { translate } from "../../state/languageStore";
import { capabilitiesOf, currentRepoPath, ownsServers, requestTo } from "./client";
import { relPathFromFileUri, type LspDiagnostic, type LspRange, type LspWorkspaceEdit } from "./protocol";

/**
 * Quick fixes, refactors and source actions from the project's language servers — and the edits a
 * server asks the editor to make.
 *
 * # Why the edit never goes to Monaco
 *
 * Monaco can apply a code action's `edit` itself, through the same standalone bulk-edit service that
 * refuses any file without a model (see `lib/workspaceEdit`). Most quick fixes stay in the file on
 * screen, but not all: an auto-import can add a line to a module nobody has open, and a Rust "move
 * to file" writes two. So every action reaches Monaco as a *command* (`cf.lsp.codeAction`) carrying
 * the server's own action, and running it applies the edit here — open tabs in their buffers (one
 * ⌘Z away), every other file through the checked write.
 */

export interface LspCommand {
  title: string;
  command: string;
  arguments?: unknown[];
}

export interface LspCodeAction {
  title: string;
  kind?: string;
  diagnostics?: LspDiagnostic[];
  isPreferred?: boolean;
  disabled?: { reason: string };
  edit?: LspWorkspaceEdit;
  command?: LspCommand;
  data?: unknown;
}

/** A `textDocument/codeAction` answer holds both shapes; a bare `Command` names its command with a
 *  string where a `CodeAction` nests one. */
export function isBareCommand(item: LspCodeAction | LspCommand): item is LspCommand {
  return typeof (item as LspCommand).command === "string";
}

// ---------------------------------------------------------------------------
// The raw diagnostics, per server
// ---------------------------------------------------------------------------
//
// A code-action request has to carry the diagnostics it is about, *as the server sent them*. Ruff
// keeps the fix itself in each diagnostic's `data`, and a diagnostic rebuilt from Monaco's marker has
// none — Ruff then answers with no fixes at all. So what each server published is kept here, by
// session and file.

const published = new Map<string, Map<string, LspDiagnostic[]>>();

export function rememberDiagnostics(sessionId: string, uri: string, diagnostics: LspDiagnostic[]): void {
  let files = published.get(sessionId);
  if (!files) {
    files = new Map();
    published.set(sessionId, files);
  }
  if (diagnostics.length === 0) files.delete(uri);
  else files.set(uri, diagnostics);
}

export function forgetDiagnostics(sessionId: string): void {
  published.delete(sessionId);
}

function before(a: LspRange["start"], b: LspRange["start"]): boolean {
  return a.line < b.line || (a.line === b.line && a.character < b.character);
}

/** Whether two ranges share at least a point — a caret on a diagnostic's last character counts. */
export function rangesTouch(a: LspRange, b: LspRange): boolean {
  return !before(a.end, b.start) && !before(b.end, a.start);
}

/** What `sessionId` published for `uri` that touches `range` — the `context.diagnostics` of a
 *  code-action request to that server. */
export function diagnosticsAt(sessionId: string, uri: string, range: LspRange): LspDiagnostic[] {
  return (published.get(sessionId)?.get(uri) ?? []).filter((diagnostic) => diagnostic.range && rangesTouch(diagnostic.range, range));
}

// ---------------------------------------------------------------------------
// Applying
// ---------------------------------------------------------------------------

/**
 * A server's `WorkspaceEdit`, applied: open tabs in their buffers, every other file on disk after a
 * restore point. Quiet when it went well — a quick fix is its own feedback — and a toast when some
 * file could not be changed. Resolves to whether anything was applied.
 */
export async function applyLspWorkspaceEdit(edit: LspWorkspaceEdit | null | undefined): Promise<boolean> {
  const repoPath = currentRepoPath();
  if (!edit || !repoPath) return false;
  const plan = planLspEdit(edit, (uri) => relPathFromFileUri(repoPath, uri));
  if (plan.files.length === 0) return false;
  const outcome = await applyEditPlan(plan, defaultApplyDeps(repoPath));
  if (outcome.conflicts.length > 0 || outcome.failed.length > 0) {
    const paths = [...outcome.conflicts, ...outcome.failed.map((failure) => failure.path)];
    useToastStore.getState().pushToast(translate("lsp.editIncomplete", { files: paths.join(", ") }), "error");
  }
  if (outcome.applied.some((file) => !file.inBuffer)) void useRepoStore.getState().refreshStatus();
  return outcome.applied.length > 0;
}

/** Runs a command on the server that offered it. Its edits, if any, come back as
 *  `workspace/applyEdit` — see `answerApplyEdit`. */
export async function executeServerCommand(sessionId: string, command: LspCommand): Promise<void> {
  await requestTo(sessionId, "workspace/executeCommand", { command: command.command, arguments: command.arguments });
}

/**
 * Carries out a code action the user picked: resolved first when the server sent it without its
 * edit (`codeAction/resolve`), then the edit, then the command — the order the protocol gives.
 */
export async function runCodeAction(sessionId: string, item: LspCodeAction | LspCommand): Promise<void> {
  if (isBareCommand(item)) {
    await executeServerCommand(sessionId, item);
    return;
  }
  let action = item;
  const provider = capabilitiesOf(sessionId)?.codeActionProvider as { resolveProvider?: boolean } | boolean | undefined;
  const canResolve = typeof provider === "object" && Boolean(provider?.resolveProvider);
  if (!action.edit && canResolve) {
    action = (await requestTo<LspCodeAction>(sessionId, "codeAction/resolve", action)) ?? action;
  }
  if (action.edit) await applyLspWorkspaceEdit(action.edit);
  if (action.command) await executeServerCommand(sessionId, action.command);
}

/**
 * The editor's answer to `workspace/applyEdit`. Only the window that owns the servers answers — a
 * floating editor joins them, receives the same event, and must not make the edit a second time.
 */
export async function answerApplyEdit(event: {
  session_id: string;
  id: unknown;
  params: { label?: string; edit?: unknown };
}): Promise<void> {
  if (!ownsServers()) return;
  let applied = false;
  try {
    applied = await applyLspWorkspaceEdit(event.params?.edit as LspWorkspaceEdit | undefined);
  } catch {
    applied = false;
  }
  await lspRespond(event.session_id, event.id, applied ? { applied: true } : { applied: false, failureReason: "not applied" }).catch(
    () => {},
  );
}
