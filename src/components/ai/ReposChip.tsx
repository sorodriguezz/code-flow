import { useRef, useState } from "react";
import { FolderGit2, Lock } from "lucide-react";
import { useDismiss } from "./docParts";
import { popoverClass } from "../common/recipes";
import { reposReady, type RepoRow } from "../../lib/wsChatRepos";
import { useT } from "../../state/languageStore";

/**
 * «n repos» — which repositories a chat can see and change.
 *
 * Two shapes, one chip:
 *
 * - The workspace chat's (no `locked`): every repository of the workspace, all ticked by default;
 *   `scope` is the project ids it was limited to, `null` for all. Nothing ticked is refused.
 * - A repository's chat (`locked`: its own project id): its own repository always ticked and
 *   never untickable, marked «este chat»; the rest unticked by default. `scope` is the *other*
 *   repositories added to it — `null` or `[]` for none.
 *
 * Shows `ready/total` in the warning colour when a folder is gone or is no repository; the popover
 * lists every repository with its branch and state. Opens on click or Enter/Space, closes on
 * Escape or a click outside.
 */
export function ReposChip({
  rows,
  total,
  scope,
  onScope,
  locked,
}: {
  rows: RepoRow[];
  total: number;
  scope: string[] | null;
  onScope: (ids: string[] | null) => void;
  locked?: string;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, open, () => setOpen(false));
  const own = locked ? rows.find((row) => row.id === locked) : undefined;
  const isChecked = (id: string) => (locked ? id === locked || (scope ?? []).includes(id) : !scope || scope.includes(id));
  const picked = rows.filter((row) => isChecked(row.id));
  // A repository's chat speaks only of what it was given: a folder gone among the others is not its
  // problem until it is added.
  const ready = locked ? reposReady(picked) : reposReady(rows);
  const problems = (locked ? picked.length : rows.length) - ready;
  const n = rows.length > 0 ? rows.length : total;
  const label = locked
    ? picked.length > 1
      ? t("assistant.repoChatReposExtra", { repo: own?.name ?? "", extra: picked.length - 1, on: picked.length, n })
      : t("assistant.repoChatReposOwn", { repo: own?.name ?? "", n })
    : problems > 0
      ? t("assistant.wsChatReposPartial", { on: ready, n: rows.length })
      : scope && picked.length < rows.length
        ? t("assistant.wsChatReposScoped", { on: picked.length, n: rows.length })
        : t("assistant.wsChatRepos", { n });
  const toggle = (id: string) => {
    if (id === locked) return;
    if (locked) {
      const current = scope ?? [];
      const next = current.includes(id) ? current.filter((x) => x !== id) : [...current, id];
      onScope(next.length > 0 ? next : null);
      return;
    }
    const current = scope ?? rows.map((row) => row.id);
    const next = current.includes(id) ? current.filter((x) => x !== id) : [...current, id];
    // Everything ticked is «all»; nothing ticked would answer about nothing, so it is refused.
    if (next.length === 0) return;
    onScope(next.length === rows.length ? null : next);
  };
  const reset = locked ? (scope ?? []).length > 0 : !!scope;
  return (
    // A flex box, so the button inside shrinks with it and its label truncates. As a plain block the
    // box shrank and the button kept its width, painting «10 repos» under the plan badge beside it
    // (user report, 2026-11-23).
    <div ref={ref} className="relative flex min-w-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${label}. ${t("assistant.wsChatReposOpen")}`}
        title={problems > 0 ? t("assistant.wsChatReposProblem") : locked ? t("assistant.repoChatReposHint") : t("assistant.wsChatHint")}
        className={`inline-flex min-w-0 max-w-full items-center gap-1 rounded-md px-1 py-0.5 hover:bg-[var(--cf-hover)] ${
          problems > 0 ? "text-[var(--cf-warning)]" : locked ? "text-[var(--cf-text)]" : "text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]"
        }`}
      >
        <FolderGit2 size={11} className="shrink-0" />
        <span className="truncate">{label}</span>
      </button>
      {open && (
        <div role="dialog" aria-label={t("assistant.wsChatReposTitle")} className={`absolute left-0 top-full z-40 mt-1 max-h-72 w-72 max-w-[85vw] overflow-y-auto ${popoverClass}`}>
          {rows.length === 0 && <p className="px-2.5 py-2 text-[12px] text-[var(--cf-text-faint)]">{t("assistant.wsChatReposNone")}</p>}
          {rows.map((row) => {
            const own = row.id === locked;
            return (
              <label
                key={row.id}
                className={`flex items-start gap-2 px-2.5 py-1.5 text-[12px] ${own ? "cursor-default" : "cursor-pointer hover:bg-[var(--cf-hover)]"}`}
              >
                <input
                  type="checkbox"
                  checked={isChecked(row.id)}
                  disabled={own || row.state === "missing"}
                  onChange={() => toggle(row.id)}
                  className="mt-0.5 shrink-0"
                />
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate text-[var(--cf-text)]" title={row.path}>{row.name}</span>
                    {own && (
                      <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-[var(--cf-hover)] px-1.5 text-[10px] text-[var(--cf-text-muted)]" title={t("assistant.repoChatOwnHint")}>
                        <Lock size={8} />
                        {t("assistant.repoChatOwn")}
                      </span>
                    )}
                  </span>
                  <span
                    className={`block truncate text-[11px] ${row.state === "ok" ? "text-[var(--cf-text-muted)]" : "text-[var(--cf-warning)]"}`}
                  >
                    {row.state === "missing"
                      ? t("assistant.wsChatRepoMissing")
                      : row.state === "notRepo"
                        ? t("assistant.wsChatRepoNotGit")
                        : row.branch || row.path}
                  </span>
                </span>
              </label>
            );
          })}
          {locked && rows.length > 1 && (
            <p className="border-t border-[var(--cf-border)] px-2.5 py-1.5 text-[11px] leading-snug text-[var(--cf-text-faint)]">{t("assistant.repoChatReposNote")}</p>
          )}
          {reset && (
            <button
              type="button"
              onClick={() => onScope(null)}
              className="w-full border-t border-[var(--cf-border)] px-2.5 py-1.5 text-left text-[11.5px] text-[var(--cf-accent)] hover:underline"
            >
              {locked ? t("assistant.repoChatReposOnlyOwn") : t("assistant.wsChatReposAll")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
