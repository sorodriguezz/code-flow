import type { ReactNode } from "react";
import { RunActivityChips, RunFileChips } from "../ai/AiRunLog";
import { ContextSources } from "../ai/ContextSources";
import type { TurnChangePart } from "../ai/TurnReview";
import type { ContextSource } from "../../lib/editorContext";
import type { AiRunLine } from "../../state/aiRunStore";
import { useT } from "../../state/languageStore";

/**
 * Whether a file the trace names is one the changes card already shows. The card lists paths
 * relative to their repository; a trace may say the same file absolutely or relatively.
 */
export function changedFileMatcher(parts: readonly TurnChangePart[] | undefined): ((path: string) => boolean) | undefined {
  if (!parts || parts.length === 0) return undefined;
  const changed: string[] = [];
  for (const part of parts) {
    const root = part.repoPath.replace(/[\\/]+$/, "");
    for (const path of part.paths) changed.push(path.replace(/\\/g, "/"), `${root}/${path}`.replace(/\\/g, "/"));
  }
  return (path) => {
    const p = path.replace(/\\/g, "/");
    return changed.some((c) => p === c || p.endsWith(`/${c}`));
  };
}

/**
 * Everything a finished turn drew on, behind the «N fuentes» of its stamp line (user, 2026-12-02:
 * «si no son archivos modificados deberían salir como las fuentes … para ocupar menos espacio»):
 *
 * - the context CodeFlow put in front of the engine;
 * - the files it read — and changed, when no changes card shows them — that the card does not;
 * - where else it went («Consultó»): notes, references, the web, commands…
 *
 * What it changed stays out, in the card under the answer: that is what you act on.
 */
export function TurnSources({
  context,
  trace,
  exclude,
  counts,
  density,
  projectId = null,
}: {
  context: ContextSource[] | null;
  trace?: AiRunLine[];
  exclude?: (path: string) => boolean;
  /** From `turnSourceCounts`, the same numbers the stamp line adds up — a group with none is left out. */
  counts: { files: number; consulted: number };
  density: "reading" | "panel";
  /** The chat's repository, when it has one: what a relative path opens in. */
  projectId?: string | null;
}) {
  const t = useT();
  return (
    <div className="cf-fade-in mt-1 flex flex-col gap-2 rounded-lg px-2.5 py-2 shadow-[inset_0_0_0_1px_var(--cf-border)]">
      {context && context.length > 0 && (
        <Group title={t("turnSources.context")}>
          <ContextSources sources={context} bare projectId={projectId} />
        </Group>
      )}
      {counts.files > 0 && (
        <Group title={t("turnSources.files")}>
          <RunFileChips lines={trace} exclude={exclude} density={density} bare projectId={projectId} />
        </Group>
      )}
      {counts.consulted > 0 && (
        <Group title={t("ai.activity.title")}>
          <RunActivityChips lines={trace} density={density} bare />
        </Group>
      )}
    </div>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1">
      <h4 className="m-0 text-[10.5px] font-semibold text-[var(--cf-text-muted)]">{title}</h4>
      {children}
    </section>
  );
}
