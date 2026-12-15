import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

/** How a chat's `!` run ended — `chat_shell_cmd::ChatShellResult`. */
export interface ChatShellResult {
  /** `null` when it was stopped or killed by a signal. */
  code: number | null;
  /** The end of what it printed, credentials masked. */
  output: string;
  millis: number;
  stopped: boolean;
  redacted: number;
}

/** Runs `command` in `repoPath` to the end; `chat-shell:output` carries its output while it runs. */
export const chatShellRun = (runId: string, repoPath: string, command: string) =>
  invoke<ChatShellResult>("chat_shell_run", { runId, repoPath, command });

/** Stops a run and everything it started. */
export const chatShellStop = (runId: string) => invoke<void>("chat_shell_stop", { runId });

export const onChatShellOutput = (f: (event: { runId: string; chunk: string }) => void): Promise<UnlistenFn> =>
  listen<{ runId: string; chunk: string }>("chat-shell:output", (e) => f(e.payload));

/** A chat's `?pregunta`: the quick-ask box opens with it and sends it. */
export const quickAskAsk = (text: string) => invoke<string>("quick_ask_ask", { text });

/** `/btw`: a question on the side of a conversation, answered apart from it by the conversation's own
 *  engine — nothing is written to the conversation, and a running turn goes on. `context` is the
 *  conversation's end as the chat shows it. Cancelled with `cancelAiRun(runId)`. */
export const chatSideQuestion = (args: {
  context: string;
  question: string;
  provider: string | null;
  model: string | null;
  runId: string;
  workspaceId: string | null;
}) => invoke<string>("chat_side_question", args);
