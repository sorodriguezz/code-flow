/**
 * The consumer groups of a Kafka cluster, read while someone is looking at them.
 *
 * Every reading is two sign-ins to the broker (the group requests and the latest offsets), so
 * nothing here runs for a page nobody sees: the list is re-read every half minute and the open
 * group every ten seconds only while «Mensajería» is the page on screen and the window is
 * visible, and coming back to either reads at once. Two consecutive readings are what tells a
 * growing lag from a large one (`lib/messaging/lag`).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useUiStore } from "../../state/uiStore";
import { GROUP_POLL_MS, LIST_POLL_MS, mergeGroup, remember, type LagHistory } from "../../lib/messaging/lag";
import { messagingGetConsumerGroup, messagingListConsumerGroups, type MessagingConsumerGroups } from "../../lib/tauri/messagingCommands";

/** Runs `tick` at once and every `ms` while `active`, skipping the turns the window is hidden for
 * and catching up the moment it shows again. A new `subject` starts over, with a reading at once. */
function usePoll(tick: () => void, ms: number, active: boolean, subject: string) {
  const ref = useRef(tick);
  ref.current = tick;
  useEffect(() => {
    if (!active) return;
    let last = 0;
    const run = () => {
      if (document.visibilityState !== "visible") return;
      last = Date.now();
      ref.current();
    };
    const shown = () => {
      if (Date.now() - last >= ms) run();
    };
    run();
    const id = window.setInterval(run, ms);
    document.addEventListener("visibilitychange", shown);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", shown);
    };
  }, [ms, active, subject]);
}

export interface ConsumerGroupsState {
  reading: MessagingConsumerGroups | null;
  /** Why the list could not be read at all. */
  error: string;
  loading: boolean;
  history: LagHistory;
  refresh: () => void;
}

/**
 * `listed`: the list is on screen (the groups of the cluster, or the groups of a topic).
 * `openGroup`: the group whose detail is on screen, re-read on its own, more often.
 */
export function useConsumerGroups(connectionId: string, listed: boolean, openGroup: string): ConsumerGroupsState {
  const onScreen = useUiStore((s) => s.activeView === "api");
  const [reading, setReading] = useState<MessagingConsumerGroups | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [history, setHistory] = useState<LagHistory>({});
  // What is being asked, so an answer for a connection that is no longer the open one is dropped
  // and two turns never overlap on a slow broker.
  const current = useRef(connectionId);
  const busy = useRef({ list: false, group: false });

  useEffect(() => {
    current.current = connectionId;
    busy.current = { list: false, group: false };
    setReading(null);
    setError("");
    setLoading(false);
    setHistory({});
  }, [connectionId]);

  const loadList = useCallback(async () => {
    if (!connectionId || busy.current.list) return;
    busy.current.list = true;
    setLoading(true);
    try {
      const fresh = await messagingListConsumerGroups(connectionId);
      if (current.current !== connectionId) return;
      setReading(fresh);
      setHistory((had) => remember(had, fresh.groups, fresh.readAt));
      setError("");
    } catch (e) {
      if (current.current !== connectionId) return;
      setError(String(e));
    } finally {
      if (current.current === connectionId) {
        busy.current.list = false;
        setLoading(false);
      }
    }
  }, [connectionId]);

  const loadGroup = useCallback(async () => {
    // While the list itself is being read the group comes with it.
    if (!connectionId || !openGroup || busy.current.group || busy.current.list) return;
    busy.current.group = true;
    try {
      const fresh = await messagingGetConsumerGroup(connectionId, openGroup);
      if (current.current !== connectionId) return;
      setReading((had) => mergeGroup(had, fresh));
      setHistory((had) => remember(had, fresh.groups, fresh.readAt));
    } catch {
      // The list's own reading says what is wrong; a missed turn of this one is only a missed turn.
    } finally {
      if (current.current === connectionId) busy.current.group = false;
    }
  }, [connectionId, openGroup]);

  const live = onScreen && Boolean(connectionId);
  usePoll(() => void loadList(), LIST_POLL_MS, live && listed, connectionId);
  usePoll(() => void loadGroup(), GROUP_POLL_MS, live && Boolean(openGroup), `${connectionId}\n${openGroup}`);

  return { reading, error, loading, history, refresh: () => void loadList() };
}
