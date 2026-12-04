import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { ShieldAlert } from "lucide-react";
import { hdpRaiseBudget, hdpTasks, hdpUnverified, hdpVerify, type HdpTask } from "../../lib/tauri/harnessCommands";
import { useT } from "../../state/languageStore";
import { pushErrorToast } from "../../state/toastStore";
import { buttonClass } from "../common/Button";

/**
 * Above a chat's composer, only where HDP is on: the task this conversation opened that has no
 * passing verification of the files as they are now. The agent is told to verify before saying it
 * is done; this is the person's view of the same fact, with the button to verify it themselves.
 * Asked again after every turn (`sending` goes false) and whenever HDP's state changes.
 */
export function HdpTaskBanner({ workspaceId, conversationId, sending }: { workspaceId: string | null; conversationId: string; sending: boolean }) {
  const t = useT();
  const [task, setTask] = useState<HdpTask | null>(null);
  /** The conversation's task stopped because its budget is spent — said before anything else. */
  const [blocked, setBlocked] = useState<HdpTask | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!workspaceId || sending) return;
    let live = true;
    const ask = () => {
      void hdpUnverified(workspaceId, conversationId)
        .then((found) => live && setTask(found))
        .catch(() => live && setTask(null));
      void hdpTasks(workspaceId, conversationId)
        .then((cards) => live && setBlocked(cards.find((c) => c.task.status === "blocked")?.task ?? null))
        .catch(() => live && setBlocked(null));
    };
    ask();
    const off = listen<{ workspaceId?: string }>("harness:changed", (event) => {
      if (!event.payload.workspaceId || event.payload.workspaceId === workspaceId) ask();
    });
    return () => {
      live = false;
      void off.then((stop) => stop());
    };
  }, [workspaceId, conversationId, sending]);

  if (sending) return null;
  if (blocked) {
    return (
      <div className="mb-1.5 flex items-center gap-2 rounded-lg border border-[var(--cf-border)] px-2.5 py-1.5 text-[12px] text-[var(--cf-text-muted)]">
        <ShieldAlert size={13} className="shrink-0 text-[var(--cf-danger,#dc2626)]" />
        <span className="min-w-0 flex-1 truncate" title={blocked.objective}>
          {t("hdp.chatBlocked", { task: blocked.ref })}
        </span>
        <button
          disabled={busy}
          className={buttonClass({ size: "sm" })}
          onClick={() => {
            const raw = window.prompt(t("hdp.raisePrompt"), String(blocked.budgetTokens * 2));
            const tokens = raw ? Number.parseInt(raw, 10) : NaN;
            if (!Number.isFinite(tokens)) return;
            setBusy(true);
            void hdpRaiseBudget(blocked.id, tokens)
              .catch((e: unknown) => pushErrorToast(String(e)))
              .finally(() => setBusy(false));
          }}
        >
          {t("hdp.raise")}
        </button>
      </div>
    );
  }
  if (!task) return null;
  return (
    <div className="mb-1.5 flex items-center gap-2 rounded-lg border border-[var(--cf-border)] px-2.5 py-1.5 text-[12px] text-[var(--cf-text-muted)]">
      <ShieldAlert size={13} className="shrink-0 text-[var(--cf-warning,#b45309)]" />
      <span className="min-w-0 flex-1 truncate" title={task.objective}>
        {t("hdp.chatUnverified", { task: task.ref })}
      </span>
      <button
        disabled={busy}
        className={buttonClass({ size: "sm" })}
        onClick={() => {
          setBusy(true);
          void hdpVerify(task.id)
            .catch((e: unknown) => pushErrorToast(String(e)))
            .finally(() => setBusy(false));
        }}
      >
        {busy ? t("hdp.verifying") : t("hdp.chatVerify")}
      </button>
    </div>
  );
}
