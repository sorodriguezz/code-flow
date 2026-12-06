import { useEffect, useMemo, useState } from "react";
import { useT } from "../../state/languageStore";
import { useLinksStore } from "../../state/linksStore";
import { linksSearch } from "../../lib/tauri/linksCommands";
import { KIND_ICON, KIND_LABEL } from "../../lib/links/labels";
import type { TranslationKey } from "../../lib/i18n/translations";
import type { LinkCard, LinkHint, LinkKind } from "../../types/links";
import { fieldClass } from "../common/recipes";

/**
 * Linking by hand: a search by name over everything the workspace holds, narrowed by kind. One
 * click links — the link shows on both things, and is taken away from either.
 */

const FILTERS: { id: string; label: TranslationKey; kinds: LinkKind[] | null }[] = [
  { id: "all", label: "links.filter.all", kinds: null },
  { id: "story", label: "links.filter.story", kinds: ["story", "backlog"] },
  { id: "design", label: "links.filter.design", kinds: ["design", "diagram"] },
  { id: "ticket", label: "links.filter.ticket", kinds: ["ticket"] },
  { id: "code", label: "links.filter.code", kinds: ["branch", "pr", "commit", "repo", "pipeline_run", "task", "chain", "team_run", "flow"] },
  { id: "note", label: "links.filter.note", kinds: ["note", "meeting", "doc"] },
  { id: "chat", label: "links.filter.chat", kinds: ["chat", "artifact"] },
  { id: "api", label: "links.filter.api", kinds: ["api_collection", "api_request", "db_connection"] },
];

/** The kinds that live on a board or a host: the link keeps what they were called when linked. */
const NAMED_OUTSIDE: ReadonlySet<LinkKind> = new Set(["ticket", "branch", "pr", "commit", "pipeline_run"]);

export function LinkPicker({
  target,
  workspaceId,
  exclude,
  hint,
  onDone,
}: {
  target: string;
  workspaceId: string;
  /** References already tied to the target. */
  exclude: ReadonlySet<string>;
  /** What this screen calls the target, when it is a ticket, a branch or a pull request. */
  hint?: LinkHint;
  onDone: () => void;
}) {
  const t = useT();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [found, setFound] = useState<LinkCard[] | null>(null);

  useEffect(() => {
    let stale = false;
    const kinds = FILTERS.find((f) => f.id === filter)?.kinds ?? null;
    const timer = window.setTimeout(() => {
      linksSearch(query.trim(), kinds, workspaceId)
        .then((cards) => !stale && setFound(cards))
        .catch(() => !stale && setFound([]));
    }, 140);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [query, filter, workspaceId]);

  const shown = useMemo(() => (found ?? []).filter((card) => card.ref !== target && !exclude.has(card.ref)).slice(0, 14), [found, target, exclude]);

  const link = async (card: LinkCard) => {
    const bHint = NAMED_OUTSIDE.has(card.kind) ? { title: card.title, url: card.url } : undefined;
    if (await useLinksStore.getState().add(target, card.ref, workspaceId, { aHint: hint, bHint })) onDone();
  };

  return (
    <div className="flex flex-col gap-1.5">
      <input
        autoFocus
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onDone();
          }
          if (event.key === "Enter" && shown[0]) void link(shown[0]);
        }}
        placeholder={t("links.addPlaceholder")}
        aria-label={t("links.add")}
        className={fieldClass({ size: "sm", className: "w-full" })}
      />
      <div className="flex flex-wrap gap-1" role="group" aria-label={t("links.add")}>
        {FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            aria-pressed={filter === f.id}
            onClick={() => setFilter(f.id)}
            className={`h-[22px] rounded-full border px-2 text-[11px] outline-none transition-colors focus-visible:shadow-[0_0_0_2px_var(--cf-accent-line)] ${
              filter === f.id
                ? "border-[var(--cf-accent-line)] bg-[var(--cf-accent-soft)] text-[var(--cf-accent)]"
                : "border-[var(--cf-border)] text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
            }`}
          >
            {t(f.label)}
          </button>
        ))}
      </div>
      {!query.trim() && shown.length > 0 && <p className="px-1 text-[10.5px] text-[var(--cf-text-faint)]">{t("links.addRecent")}</p>}
      <ul className="max-h-[220px] overflow-y-auto">
        {shown.map((card) => {
          const Icon = KIND_ICON[card.kind];
          return (
            <li key={card.ref}>
              <button
                type="button"
                onClick={() => void link(card)}
                className="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left outline-none hover:bg-[var(--cf-hover)] focus-visible:shadow-[inset_0_0_0_2px_var(--cf-accent-line)]"
              >
                <Icon size={13} className="shrink-0 text-[var(--cf-text-muted)]" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12px] text-[var(--cf-text)]">{card.title}</span>
                  <span className="block truncate text-[10.5px] text-[var(--cf-text-muted)]">
                    {[t(KIND_LABEL[card.kind]), card.subtitle, card.state].filter(Boolean).join(" · ")}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
        {found !== null && shown.length === 0 && <li className="px-1.5 py-1 text-[11px] text-[var(--cf-text-muted)]">{t("links.addNone")}</li>}
      </ul>
    </div>
  );
}
