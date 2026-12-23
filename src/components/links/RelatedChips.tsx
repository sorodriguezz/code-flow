import { useEffect, useRef, useState } from "react";
import { Link2, Plus } from "lucide-react";
import { useT } from "../../state/languageStore";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { pushErrorToast } from "../../state/toastStore";
import { KIND_ICON, KIND_LABEL, howKey, titleOf } from "../../lib/links/labels";
import { openCard } from "../../lib/links/openRef";
import type { LinkHint, LinkNeighbor } from "../../types/links";
import { LinkPicker } from "./LinkPicker";
import { useLinks } from "./RelatedPanel";
import { useThreadViewStore } from "./threadViewStore";

/**
 * «Hilo» in one line, for a screen with no room for the panel — a pull request's header, a story's
 * card, a ticket's drawer: the first few things it is tied to, each a click away, the rest behind
 * «Ver recorrido», and «Vincular».
 */
export function RelatedChips({
  target,
  workspaceId,
  hint,
  hide,
  max = 4,
  compact = false,
  className = "",
}: {
  target: string;
  workspaceId?: string | null;
  hint?: LinkHint;
  /** Links this screen already shows its own way (`HIDE`). */
  hide?: (item: LinkNeighbor) => boolean;
  /** How many chips before the rest is folded into «+n más». */
  max?: number;
  /** One chip with how many there are, which opens the thread: for a header with a lot to say. */
  compact?: boolean;
  className?: string;
}) {
  const t = useT();
  const active = useWorkspaceStore((s) => s.activeWorkspaceId);
  const workspace = workspaceId ?? active;
  const { items, loaded } = useLinks(target, workspace, hide);
  const [adding, setAdding] = useState(false);
  const box = useRef<HTMLDivElement | null>(null);

  useEffect(() => setAdding(false), [target]);
  // A click anywhere else puts the picker away.
  useEffect(() => {
    if (!adding) return;
    const away = (event: MouseEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) setAdding(false);
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [adding]);

  if (!loaded) return null;
  const shown = compact ? [] : items.slice(0, max);
  const rest = compact ? 0 : items.length - shown.length;
  const showThread = () => useThreadViewStore.getState().show({ ref: target, workspaceId: workspace, hint });
  const chip =
    "inline-flex h-[22px] max-w-[220px] shrink-0 items-center gap-1 rounded-full border border-[var(--cf-border)] bg-[var(--cf-surface)] pl-1.5 pr-2 text-[11.5px] text-[var(--cf-text)] outline-none transition-colors hover:border-[var(--cf-accent-line)] hover:bg-[var(--cf-hover)] focus-visible:shadow-[0_0_0_2px_var(--cf-accent-line)]";

  return (
    <div ref={box} role="group" aria-label={t("links.title")} className={`relative flex min-w-0 flex-wrap items-center gap-1.5 ${className}`}>
      {compact ? (
        items.length > 0 && (
          <button type="button" className={chip} onClick={showThread} title={items.map((item) => titleOf(item.card, t)).join("\n")}>
            <Link2 size={11} className="shrink-0 text-[var(--cf-text-muted)]" aria-hidden />
            {t(items.length === 1 ? "links.countOne" : "links.count", { n: items.length })}
          </button>
        )
      ) : (
        <Link2 size={12} className="shrink-0 text-[var(--cf-text-faint)]" aria-hidden />
      )}
      {shown.map((item) => {
        const Icon = KIND_ICON[item.card.kind];
        return (
          <button
            key={`${item.card.ref}:${item.rel}`}
            type="button"
            className={chip}
            title={`${t(KIND_LABEL[item.card.kind])} · ${t(howKey(item))}`}
            onClick={() => void openCard(item.card).catch((error) => pushErrorToast(String(error)))}
          >
            <Icon size={11} className="shrink-0 text-[var(--cf-text-muted)]" aria-hidden />
            <span className="min-w-0 truncate">{titleOf(item.card, t)}</span>
          </button>
        );
      })}
      {rest > 0 && (
        <button type="button" className={`${chip} !pl-2 text-[var(--cf-text-muted)]`} onClick={showThread}>
          {t("links.more", { n: rest })}
        </button>
      )}
      <button
        type="button"
        disabled={!workspace}
        aria-expanded={adding}
        title={t("links.addHint")}
        onClick={() => setAdding((open) => !open)}
        className="inline-flex h-[22px] shrink-0 items-center gap-1 rounded-full border border-dashed border-[var(--cf-border-strong)] pl-1.5 pr-2 text-[11.5px] text-[var(--cf-text-muted)] outline-none transition-colors hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)] focus-visible:shadow-[0_0_0_2px_var(--cf-accent-line)] disabled:opacity-40"
      >
        <Plus size={11} aria-hidden />
        {t("links.add")}
      </button>
      {!compact && items.length > 0 && (
        <button type="button" onClick={showThread} title={t("links.threadHint")} className="shrink-0 rounded px-1 text-[11.5px] text-[var(--cf-accent)] outline-none hover:underline focus-visible:shadow-[0_0_0_2px_var(--cf-accent-line)]">
          {t("links.thread")}
        </button>
      )}
      {adding && workspace && (
        <div className="absolute left-0 top-full z-30 mt-1 w-[320px] max-w-[90vw] rounded-lg border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] p-2 shadow-[var(--cf-shadow)]">
          <LinkPicker target={target} workspaceId={workspace} exclude={new Set(items.map((item) => item.card.ref))} hint={hint} onDone={() => setAdding(false)} />
        </div>
      )}
    </div>
  );
}
