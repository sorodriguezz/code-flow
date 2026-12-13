import { useEffect, useRef, useState } from "react";
import { Loader2, X } from "lucide-react";
import { AiSparkles } from "../common/AiGlyph";
import { inlineEditWithAi } from "../../lib/tauri/commands";
import { isCancellation, newRunId, useAiRunStore } from "../../state/aiRunStore";
import { RunEngineChip } from "../ai/AiRunLog";
import { ChatModelPicker } from "../ai/ChatModelPicker";
import { pushErrorToast } from "../../state/toastStore";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { viewOnScreen } from "../../lib/notifyOnScreen";
import { notify } from "../../state/notificationStore";
import { useT } from "../../state/languageStore";
import type { InlineEditOutcome } from "./EditorPane";
import { buttonClass } from "../common/Button";

/** Ctrl+I: describe the change in words, and the selected code is rewritten in place.
 *
 * The replacement lands in the editor's own buffer as a normal edit — one Ctrl+Z away from being
 * undone, and unsaved until the user decides otherwise. That's the deliberate difference from
 * "fix with AI", which lets an agent write to disk: this one never leaves the editor, so it can
 * be routed to any provider (a local model included) and carries no risk to the working tree.
 */
export function InlineEditWidget({
  editNonce,
  filePath,
  fileContent,
  selection,
  workspaceId,
  onApply,
  onRunningChange,
  onClose,
}: {
  /**
   * Which Ctrl+I this widget is showing, handed straight back to `onApply`.
   *
   * The editor cannot tell two requests in the same file apart by anything else, and it has to:
   * pressing Ctrl+I again while a rewrite is still running is an ordinary thing to do — the input
   * here is disabled for the duration, so carrying on in the code is the only thing left — and the
   * first reply would otherwise be applied to the second selection.
   */
  editNonce: number;
  filePath: string;
  fileContent: string;
  selection: string;
  /**
   * The workspace the file being rewritten lives in — the pane's own `project.workspace_id`.
   *
   * A prop rather than a read of whichever workspace is active when the reply lands, which is the
   * difference between a run the status bar can attribute and one it files wherever the user
   * happens to be standing. A rewrite over a large selection outlives a workspace switch easily,
   * and that run is precisely the one whose home nobody can reconstruct afterwards.
   */
  workspaceId: string;
  /**
   * Applies the rewrite, and answers what became of it.
   *
   * The editor refuses a reply whose file — or whose request — has moved on since Ctrl+I, and a
   * refusal must not be reported as a success. `applied-offscreen` is the third answer and the
   * reason this is not a boolean: the rewrite landed in the buffer, but the user has since left the
   * editor, so nothing on their screen changed and they have to be told in words.
   */
  onApply: (replacement: string, editNonce: number) => InlineEditOutcome;
  /**
   * Whether a rewrite is in flight, told to the pane as it changes.
   *
   * The pane needs it for exactly one decision: whether leaving the editor for another view should
   * abandon this request or let it finish. A widget with nothing running is just a text box and can
   * be dropped with its tracked range; one that is waiting on a model is work the user asked for,
   * and throwing it away because they went to look at something else is the bug this reports.
   */
  onRunningChange?: (running: boolean) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [instruction, setInstruction] = useState("");
  const [running, setRunning] = useState(false);
  const runIdRef = useRef<string | null>(null);
  // The same id as the ref, kept in state so the "working" line can name the engine and model the
  // run reported. This edit is the one most likely to be routed somewhere unexpected — it's the
  // task that can run on a fast local model — so which one answered is worth saying.
  const [runId, setRunId] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // The model menu opened from the ✨ takes Escape first: dismissing the list of engines must
      // not throw away the instruction being written.
      if (document.querySelector('[role="menu"]')) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const submit = async () => {
    const text = instruction.trim();
    if (!text || running) return;
    const runId = newRunId("inline");
    runIdRef.current = runId;
    setRunId(runId);
    // The run's row names no target: the notification centre's `select.kind` has no vocabulary for
    // a file in an editor group. The workspace is stamped here, before the request goes out, and is
    // the same value both notifications below carry however long the answer takes.
    useAiRunStore.getState().start(runId, { kindKey: "agents.liveKindInline", detail: filePath, workspaceId });
    // Where the rows below lead: the repository's editor — a target cannot name the file itself.
    const projectId = useWorkspaceStore.getState().activeProjectId ?? undefined;
    const target = { view: "editor" as const, projectId };
    setRunning(true);
    onRunningChange?.(true);
    try {
      const replacement = await inlineEditWithAi(filePath, fileContent, selection, text, runId, workspaceId);
      // The editor refuses a rewrite whose file is no longer the one on screen, or whose request
      // has been superseded by a later Ctrl+I — see `applyInlineEdit`; `editNonce` is what names
      // this request to it, read out of the closure this call started in rather than off a later
      // render. Reporting a refusal as finished would put a success in the panel for an edit that
      // no buffer ever received, and send the user looking for a change that is not there.
      const outcome = onApply(replacement, editNonce);
      onClose();
      // The shortest-lived run of the lot, and the one most likely to land while the user is still
      // watching — but an edit over a large selection can take a while, and closing the widget on
      // apply means there is nothing left on screen to say it worked.
      //
      // Applied in the buffer on screen, the change appearing is the news: a record, no card. Landed
      // in a buffer nobody is looking at — Ctrl+I, then another view while the model worked — the
      // row's own card is what makes it arrive (it used to add a toast as well: two cards).
      notify({
        source: "editor",
        workspaceId,
        titleKey:
          outcome === "refused" ? "notifications.inlineEditDiscarded" : "notifications.inlineEditDone",
        status: outcome === "refused" ? "info" : "success",
        detail: filePath,
        target,
        seenHere: outcome === "applied" && viewOnScreen("editor"),
      });
    } catch (e) {
      if (!isCancellation(e)) {
        // One card: the toast while the editor is in front (the row then only records it), the
        // row's own when the user has gone elsewhere.
        const seen = viewOnScreen("editor");
        if (seen) pushErrorToast(String(e));
        notify({
          source: "editor",
          workspaceId,
          titleKey: "notifications.inlineEditFailed",
          status: "error",
          detail: filePath,
          target,
          seenHere: seen,
        });
      }
    } finally {
      useAiRunStore.getState().finish(runId);
      setRunning(false);
      onRunningChange?.(false);
      runIdRef.current = null;
    }
  };

  const stop = () => {
    const runId = runIdRef.current;
    if (runId) void useAiRunStore.getState().cancel(runId);
  };

  const selectionLines = selection.split("\n").length;

  return (
    <div className="absolute inset-x-3 top-3 z-20 rounded-lg border border-[var(--cf-accent)] bg-[var(--cf-surface)] shadow-[var(--cf-shadow)]">
      <div className="flex items-center gap-2 px-2.5 py-1.5">
        {/* The ✨ is the door to the engine: the chat's model menu on the `inline` row — the one
            Settings shows — so the model that rewrites the selection is picked where it is asked. */}
        <ChatModelPicker
          task="inline"
          variant="icon"
          liveModel={null}
          chatActive={false}
          title={t("editor.inlineEditModelHint")}
        >
          <AiSparkles size={13} />
        </ChatModelPicker>
        <input
          autoFocus
          value={instruction}
          onChange={(e) => setInstruction(e.target.value)}
          onKeyDown={(e) => {
            // An IME composing (Japanese, Chinese, accented input) confirms with Enter — not a send.
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void submit();
            }
          }}
          disabled={running}
          placeholder={t("editor.inlineEditPlaceholder", { n: selectionLines })}
          className="min-w-0 flex-1 bg-transparent text-[12px] outline-none disabled:opacity-60"
        />
        {running ? (
          <button
            onClick={stop}
            className="shrink-0 rounded-md border border-[var(--cf-border)] px-1.5 py-0.5 text-[11px] text-[var(--cf-text-muted)] hover:text-[var(--cf-danger)]"
          >
            {t("ai.stop")}
          </button>
        ) : (
          <button
            onClick={() => void submit()}
            disabled={!instruction.trim()}
            className={buttonClass({ variant: "primary", size: "sm" })}
          >
            {t("editor.inlineEditApply")}
          </button>
        )}
        <button onClick={onClose} className="shrink-0 text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]">
          <X size={13} />
        </button>
      </div>
      {running && (
        <div className="flex items-center gap-1.5 border-t border-[var(--cf-border)] px-2.5 py-1 text-[11px] text-[var(--cf-text-muted)]">
          <Loader2 size={11} className="shrink-0 animate-spin" />
          <span className="shrink-0">{t("ai.working")}</span>
          <RunEngineChip runId={runId ?? undefined} />
        </div>
      )}
    </div>
  );
}
