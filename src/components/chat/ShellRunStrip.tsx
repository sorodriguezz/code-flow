import { useEffect, useState } from "react";
import { Square, SquareTerminal, Loader2 } from "lucide-react";
import { formatMillis, type PrefixRepo } from "../../lib/chatPrefixes";
import { useChatShellStore, type ShellRun } from "../../state/chatShellStore";
import { useT } from "../../state/languageStore";
import { useTerminalStore } from "../../state/terminalStore";

const NO_RUNS: ShellRun[] = [];

/**
 * The commands this composer is running (`!`, `/test`, `/run`, `/diff`, a `/goal`'s check), above
 * the box: how long each has run, its last lines as they print, and Stop. «Abrir en terminal» runs
 * the same command again in the repository's terminal, for when it needs a person (a prompt, a TUI).
 */
export function ShellRunStrip({ tabKey, repos }: { tabKey: string; repos: readonly PrefixRepo[] }) {
  const runs = useChatShellStore((s) => s.runs[tabKey] ?? NO_RUNS);
  const t = useT();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (runs.length === 0) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [runs.length]);
  if (runs.length === 0) return null;
  return (
    <div className="mb-1.5 flex flex-col gap-1">
      {runs.map((run) => {
        const repo = repos.find((r) => r.path === run.repoPath);
        const tail = run.tail.trimEnd().split("\n").slice(-3).join("\n");
        return (
          <div key={run.id} className="rounded-lg border border-[color-mix(in_oklab,var(--cf-accent)_35%,var(--cf-border))] bg-[var(--cf-surface-raised)] px-2 py-1.5 text-[11px]">
            <div className="flex min-w-0 items-center gap-2">
              <Loader2 size={12} className="shrink-0 animate-spin text-[var(--cf-accent)]" aria-label={t("chat.shell.running")} />
              <span className="min-w-0 flex-1 truncate font-mono text-[var(--cf-text)]" title={run.command}>
                {run.label}
              </span>
              <span className="shrink-0 text-[var(--cf-text-muted)]">
                {run.repoName} · {formatMillis(Math.max(0, now - run.startedAt))}
              </span>
              {repo && (
                <button
                  type="button"
                  onClick={() => {
                    useChatShellStore.getState().stop(run.id);
                    useTerminalStore.getState().sendText(repo.id, repo.path, run.command);
                  }}
                  title={t("chat.shell.openInTerminalHint")}
                  className="flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
                >
                  <SquareTerminal size={11} />
                  {t("chat.shell.openInTerminal")}
                </button>
              )}
              <button
                type="button"
                onClick={() => useChatShellStore.getState().stop(run.id)}
                className="flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-danger)]"
              >
                <Square size={8} className="fill-current" />
                {t("chat.stop")}
              </button>
            </div>
            {tail && <pre className="mt-1 max-h-[54px] overflow-hidden whitespace-pre-wrap break-all font-mono text-[10.5px] leading-snug text-[var(--cf-text-muted)]">{tail}</pre>}
          </div>
        );
      })}
    </div>
  );
}
