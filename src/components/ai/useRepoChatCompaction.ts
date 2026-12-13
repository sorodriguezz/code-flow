import { useCallback, useEffect, useRef, useState } from "react";
import { repoChatCompact, repoChatCompaction, repoChatUncompact, type RepoChatCompaction } from "../../lib/tauri/commands";
import { newRunId, useAiRunStore } from "../../state/aiRunStore";
import { pushErrorToast } from "../../state/toastStore";
import { notify } from "../../state/notificationStore";
import { errorDetail, windowVisible } from "../../lib/notifyGaps";

/**
 * A repository conversation's compaction, for its context meter: whether a summary stands in for
 * its earlier turns, and the two things the meter can do about it.
 *
 * Claude compacts inside its own session (`/compact`, sent as a turn) and is not handled here. On
 * every other engine the app compacts: the engine writes a summary once, and the conversation's
 * next question opens a fresh session that is told the summary and the turns since — the backend
 * decides that from what is on disk, so nothing here has to drop a session.
 *
 * Read again when a turn ends: an engine that keeps no session is compacted on the way by the turn
 * itself once its conversation no longer fits what it is told every time.
 */
export function useRepoChatCompaction(opts: {
  projectId: string;
  conversationId: string;
  workspaceId: string | null;
  title: string;
  engine: { provider: string; model: string; account?: string | null } | null | undefined;
  /** A turn of this conversation is running. */
  sending: boolean;
  /** Whether the conversation has anything on disk to compact. */
  hasTurns: boolean;
}) {
  const { projectId, conversationId, workspaceId, title, engine, sending, hasTurns } = opts;
  const [compaction, setCompaction] = useState<RepoChatCompaction | null>(null);
  const [compacting, setCompacting] = useState(false);
  // Whether the conversation's meter is still on screen when the summary lands — writing one reads
  // the whole conversation and can outlast the user's stay on it.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (sending || !hasTurns) return;
    let live = true;
    repoChatCompaction(conversationId)
      .then((found) => live && setCompaction(found))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [conversationId, sending, hasTurns]);

  const compact = useCallback(async () => {
    if (compacting || sending) return;
    const runId = newRunId("chat");
    setCompacting(true);
    useAiRunStore.getState().start(runId, {
      kindKey: "chat.compacting",
      detail: title,
      target: { openAiPanel: true, projectId, select: { kind: "chatConversation", id: conversationId } },
      workspaceId,
    });
    const base = {
      source: "chat" as const,
      workspaceId,
      target: { openAiPanel: true, projectId, select: { kind: "chatConversation" as const, id: conversationId } },
      key: `compact:${conversationId}`,
    };
    try {
      const done = await repoChatCompact(projectId, conversationId, engine ?? null, runId);
      if (mounted.current) setCompaction(done);
      notify({ ...base, titleKey: "notifications.gaps.chatCompacted", detail: title, status: "success", seenHere: mounted.current && windowVisible() });
    } catch (error) {
      const here = mounted.current && windowVisible();
      if (here) pushErrorToast(String(error));
      notify({ ...base, titleKey: "notifications.gaps.chatCompactFailed", detail: `${title} — ${errorDetail(error)}`, status: "error", seenHere: here });
    } finally {
      setCompacting(false);
      useAiRunStore.getState().finish(runId);
    }
  }, [compacting, sending, title, projectId, conversationId, workspaceId, engine]);

  const uncompact = useCallback(async () => {
    try {
      await repoChatUncompact(conversationId);
      setCompaction(null);
    } catch (error) {
      pushErrorToast(String(error));
    }
  }, [conversationId]);

  return { compaction, compacting, compact, uncompact };
}
