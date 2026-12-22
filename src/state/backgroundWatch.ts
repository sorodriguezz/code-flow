import { runningTasks, waitOf } from "../lib/backgroundTasks";
import { useAiRunStore } from "./aiRunStore";
import { notify, resolveNotification, type NotificationSource } from "./notificationStore";

const EVERY_MS = 15_000;
const keyOf = (runId: string) => `background-limit:${runId}`;

/** The chat a run belongs to, by where its row leads; `null` for a run that is not a chat's. */
function sourceOf(runId: string): NotificationSource | null {
  const kind = useAiRunStore.getState().aboutByRun[runId]?.target?.select?.kind;
  if (kind === "chatAppConversation") return "chatApp";
  return kind === "chatConversation" || kind === "workspaceChat" ? "chat" : null;
}

/**
 * Tells the user when a chat's process is about to be stopped for giving no news — the tray over
 * the composer asks too, but only whoever has that chat open sees it. The row is withdrawn once the
 * wait is extended, the process speaks or the run ends. Main window only; returns its cleanup.
 */
export function watchBackgroundLimits(): () => void {
  const told = new Set<string>();
  const check = () => {
    const { active, backgroundByRun, engineByRun, aboutByRun } = useAiRunStore.getState();
    const due = new Set<string>();
    for (const [runId, state] of Object.entries(backgroundByRun)) {
      if (!active[runId] || !waitOf(state, engineByRun[runId]?.idleLimitSecs ?? null, Date.now()).last) continue;
      const source = sourceOf(runId);
      if (!source) continue;
      due.add(runId);
      if (told.has(runId)) continue;
      told.add(runId);
      const about = aboutByRun[runId];
      notify({
        source,
        titleKey: "notifications.backgroundLimit",
        detail: runningTasks(state).map((task) => task.label).join(" · "),
        target: about?.target,
        workspaceId: about?.workspaceId ?? null,
        status: "action",
        key: keyOf(runId),
      });
    }
    for (const runId of told) {
      if (due.has(runId)) continue;
      told.delete(runId);
      resolveNotification(keyOf(runId));
    }
  };
  const timer = window.setInterval(check, EVERY_MS);
  return () => window.clearInterval(timer);
}
