import { useEffect, useMemo, useState } from "react";
import { Link, Link2, Plus, Waypoints, X } from "lucide-react";
import { useT } from "../../state/languageStore";
import { useLinksStore } from "../../state/linksStore";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { pushErrorToast, pushSuccessToast } from "../../state/toastStore";
import { writeClipboardText } from "../../lib/clipboard";
import { KIND_ICON, KIND_LABEL, STAGE_LABEL, canUnlink, howKey, titleOf } from "../../lib/links/labels";
import { openCard } from "../../lib/links/openRef";
import { deepLink } from "../../lib/links/refs";
import { LINK_STAGES, type LinkHint, type LinkNeighbor } from "../../types/links";
import { Skeleton } from "../common/Skeleton";
import { LinkPicker } from "./LinkPicker";
import { useThreadViewStore } from "./threadViewStore";

/**
 * «Hilo» — what the thing on screen is tied to, whatever kind of thing each is: the story a design
 * draws, the ticket a story was published as, the branch and pull request it is worked on, the
 * meeting a note came from, the chats that cited it.
 *
 * Some of it other apps already keep (a ticket's branch, a meeting's note) and is only read here;
 * some a chat left on its own (what it cited, what it made); the rest someone links by hand. One
 * list, grouped by where each thing sits on the way from an idea to shipped code.
 */

const EMPTY: LinkNeighbor[] = [];
const ICON_BUTTON =
  "grid h-6 w-6 shrink-0 place-items-center rounded-md text-[var(--cf-text-muted)] outline-none transition-colors hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)] focus-visible:shadow-[0_0_0_2px_var(--cf-accent-line)]";

/** Follows what `target` is tied to: read on arrival, and again whenever a link of its changes. */
export function useLinks(
  target: string | null,
  workspaceId: string | null,
  hide?: (item: LinkNeighbor) => boolean,
): { items: LinkNeighbor[]; loaded: boolean } {
  const entry = useLinksStore((s) => (target ? s.byRef[target] : undefined));
  useEffect(() => {
    if (target) void useLinksStore.getState().load(target, workspaceId);
  }, [target, workspaceId]);
  const all = entry?.items ?? EMPTY;
  const items = useMemo(() => (hide ? all.filter((item) => !hide(item)) : all), [all, hide]);
  return { items, loaded: entry?.loaded ?? false };
}

/** What a screen already shows of its own, so «Hilo» does not say it twice. Stable functions: they
 *  are compared by identity. */
export const HIDE = {
  /** Notas has «Relacionadas» for a note's own notes. */
  noteRelations: (item: LinkNeighbor) => item.rel === "derived" && item.via.startsWith("note_"),
  /** A story's card has «Ambiente» for its sandbox. */
  storySandbox: (item: LinkNeighbor) => item.rel === "derived" && item.via === "sandbox_story",
  /** A board card lists its own «Trabajo enlazado». */
  cardWork: (item: LinkNeighbor) => item.rel === "derived" && item.via === "backlog_work",
} as const;

export async function copyLink(target: string, message: string): Promise<void> {
  try {
    await writeClipboardText(deepLink(target));
    pushSuccessToast(message);
  } catch (error) {
    pushErrorToast(String(error));
  }
}

export function RelatedPanel({
  target,
  workspaceId,
  hint,
  hide,
  className = "",
}: {
  /** The thing on screen, as `kind:id`. */
  target: string;
  /** The workspace it is read from; the active one when left out. */
  workspaceId?: string | null;
  /** What this screen calls the thing, when it is a ticket, a branch or a pull request. */
  hint?: LinkHint;
  /** Links this screen already shows its own way (`HIDE`). */
  hide?: (item: LinkNeighbor) => boolean;
  className?: string;
}) {
  const t = useT();
  const active = useWorkspaceStore((s) => s.activeWorkspaceId);
  const workspace = workspaceId ?? active;
  const { items, loaded } = useLinks(target, workspace, hide);
  const [adding, setAdding] = useState(false);

  // A picker left open belongs to the thing it was opened on.
  useEffect(() => setAdding(false), [target]);

  const groups = useMemo(
    () => LINK_STAGES.map((stage) => ({ stage, items: items.filter((item) => item.card.stage === stage) })).filter((group) => group.items.length > 0),
    [items],
  );
  const linked = useMemo(() => new Set(items.map((item) => item.card.ref)), [items]);

  return (
    <div className={`flex min-h-0 flex-col ${className}`}>
      <div className="flex shrink-0 items-center gap-0.5 py-1 pl-3 pr-1.5">
        <p className="flex min-w-0 flex-1 items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wide text-[var(--cf-text-muted)]">
          <Link2 size={11} className="shrink-0" />
          <span className="truncate">{t("links.title")}</span>
          {items.length > 0 && <span className="tabular-nums opacity-70">{items.length}</span>}
        </p>
        <button type="button" className={ICON_BUTTON} title={t("links.threadHint")} aria-label={t("links.thread")} onClick={() => useThreadViewStore.getState().show({ ref: target, workspaceId: workspace, hint })}>
          <Waypoints size={13} />
        </button>
        <button type="button" className={ICON_BUTTON} title={t("links.copy")} aria-label={t("links.copy")} onClick={() => void copyLink(target, t("links.copied"))}>
          <Link size={13} />
        </button>
        <button
          type="button"
          disabled={!workspace}
          className={`${ICON_BUTTON} disabled:opacity-30 ${adding ? "bg-[var(--cf-accent-soft)] !text-[var(--cf-accent)]" : ""}`}
          title={t("links.addHint")}
          aria-label={t("links.add")}
          aria-expanded={adding}
          onClick={() => setAdding((open) => !open)}
        >
          <Plus size={13} />
        </button>
      </div>

      {adding && workspace && (
        <div className="shrink-0 px-2 pb-1.5">
          <LinkPicker target={target} workspaceId={workspace} exclude={linked} hint={hint} onDone={() => setAdding(false)} />
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {!loaded ? (
          <div className="space-y-1 px-1" aria-hidden>
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
          </div>
        ) : groups.length === 0 ? (
          <p className="px-1 text-[11px] leading-snug text-[var(--cf-text-muted)]">{t("links.empty")}</p>
        ) : (
          groups.map((group) => (
            <section key={group.stage} aria-label={t(STAGE_LABEL[group.stage])}>
              <p className="px-1 pb-0.5 pt-1.5 text-[10.5px] text-[var(--cf-text-faint)]">{t(STAGE_LABEL[group.stage])}</p>
              <ul className="space-y-0.5">
                {group.items.map((item) => (
                  <RelatedRow key={`${item.card.ref}:${item.rel}`} item={item} />
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </div>
  );
}

function RelatedRow({ item }: { item: LinkNeighbor }) {
  const t = useT();
  const Icon = KIND_ICON[item.card.kind];
  const removable = canUnlink(item);
  const takeAway = item.origin === "manual" || item.origin === "ai" ? t("links.remove") : t("links.dismiss");
  return (
    <li className="group relative">
      <button
        type="button"
        onClick={() => void openCard(item.card).catch((error) => pushErrorToast(String(error)))}
        title={removable ? undefined : t("links.keptElsewhere")}
        className="flex w-full items-start gap-2 rounded-md py-1.5 pl-1.5 pr-7 text-left outline-none transition-colors hover:bg-[var(--cf-hover)] focus-visible:shadow-[inset_0_0_0_2px_var(--cf-accent-line)]"
      >
        <Icon size={13} className="mt-[2px] shrink-0 text-[var(--cf-text-muted)]" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="min-w-0 break-words text-[12px] leading-snug text-[var(--cf-text)]">{titleOf(item.card, t)}</span>
            {item.card.state && (
              <span className="shrink-0 rounded-full bg-[var(--cf-accent-soft)] px-1.5 text-[10px] leading-[16px] text-[var(--cf-accent)]">{item.card.state}</span>
            )}
          </span>
          <span className="mt-0.5 block truncate text-[10.5px] text-[var(--cf-text-muted)]">
            {t(KIND_LABEL[item.card.kind])} · {t(howKey(item))}
          </span>
          {item.note && <span className="mt-0.5 line-clamp-2 block text-[11px] leading-snug text-[var(--cf-text-muted)]">{item.note}</span>}
        </span>
      </button>
      {removable && (
        <button
          type="button"
          onClick={() => void useLinksStore.getState().unlink(item)}
          title={takeAway}
          aria-label={`${takeAway}: ${item.card.title}`}
          className="absolute right-1 top-1 grid h-5 w-5 place-items-center rounded text-[var(--cf-text-muted)] opacity-0 outline-none transition-opacity hover:bg-[var(--cf-hover)] hover:text-[var(--cf-danger)] focus-visible:opacity-100 focus-visible:shadow-[0_0_0_2px_var(--cf-accent-line)] group-hover:opacity-100"
        >
          <X size={12} />
        </button>
      )}
    </li>
  );
}
