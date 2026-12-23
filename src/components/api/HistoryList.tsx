import { useMemo, useState } from "react";
import { History, Search, SearchX, Trash2, X } from "lucide-react";
import { EmptyState } from "../common/EmptyState";
import { Tooltip } from "../common/Tooltip";
import { Segmented } from "../common/Segmented";
import { iconButtonClass } from "../common/Button";
import { fieldClass, rowClass, sectionLabelClass } from "../common/recipes";
import { MethodBadge } from "./CollectionTree";
import { apiGetHistorySnapshot } from "../../lib/tauri/apiCommands";
import { useApiStore } from "../../state/apiStore";
import { useApiRuntimeStore } from "../../state/apiRuntimeStore";
import { confirmAction } from "../../state/confirmStore";
import { useLanguageStore, useT } from "../../state/languageStore";
import { riseDelay } from "../../lib/rise";
import { defaultRequestSpec } from "../../types/api";
import type { ApiHistoryEntry, ApiRequestSpec, ApiResponse } from "../../types/api";

/** What `api_history.snapshot` holds — enough to put the request *and* what came back on screen. */
interface HistorySnapshot {
  request: ApiRequestSpec;
  response: ApiResponse | null;
}

function parseSnapshot(raw: string): HistorySnapshot | null {
  try {
    const parsed = JSON.parse(raw) as Partial<HistorySnapshot>;
    return parsed.request ? { request: parsed.request, response: parsed.response ?? null } : null;
  } catch {
    return null;
  }
}

function statusColor(status: number | null): string {
  if (status === null) return "var(--cf-danger)";
  if (status < 300) return "var(--cf-success)";
  if (status < 400) return "var(--cf-warning)";
  return "var(--cf-danger)";
}

function formatDuration(ms: number | null): string {
  if (ms === null) return "";
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(2)} s`;
}

type Filter = "all" | "errors" | "request";

/** The scheme says nothing in a list; the host and the path are what tells two sends apart. */
function shortUrl(url: string): string {
  return url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
}

/** Newest first, split into runs of one calendar day. An unparseable timestamp keeps its entry
 * rather than dropping it — it just lands in a group of its own, labelled with the raw value. */
function groupByDay(entries: ApiHistoryEntry[]): { key: string; when: Date | null; items: ApiHistoryEntry[] }[] {
  const groups: { key: string; when: Date | null; items: ApiHistoryEntry[] }[] = [];
  for (const entry of entries) {
    const parsed = new Date(entry.created_at);
    const valid = !Number.isNaN(parsed.getTime());
    const key = valid ? parsed.toDateString() : entry.created_at;
    const last = groups[groups.length - 1];
    if (last?.key === key) last.items.push(entry);
    else groups.push({ key, when: valid ? parsed : null, items: [entry] });
  }
  return groups;
}

export function HistoryList() {
  const t = useT();
  const locale = useLanguageStore((s) => (s.language === "es" ? "es-ES" : "en-US"));
  const history = useApiStore((s) => s.history);
  const activeTabId = useApiStore((s) => s.activeTabId);
  const deleteHistory = useApiStore((s) => s.deleteHistory);
  const clearHistory = useApiStore((s) => s.clearHistory);

  // The request on screen, as primitives: a keystroke in it must not redraw the list.
  const activeRequestId = useApiStore((s) => {
    const tab = s.openTabs.find((open) => open.id === s.activeTabId);
    return tab?.requestId ?? tab?.fromHistory?.requestId ?? null;
  });
  const hasActive = useApiStore((s) => s.openTabs.some((open) => open.id === s.activeTabId));
  const activeSent = useApiRuntimeStore((s) => (activeTabId ? (s.responses[activeTabId]?.sent.url ?? null) : null));

  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");

  const shown = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return history.filter((entry) => {
      if (filter === "errors" && entry.status !== null && entry.status < 400) return false;
      if (filter === "request") {
        // One never saved has no id to go by: the address it was sent to stands in for it.
        const same = activeRequestId !== null ? entry.request_id === activeRequestId : activeSent !== null && entry.url === activeSent;
        if (!same) return false;
      }
      const text = `${entry.name} ${entry.method} ${entry.url} ${entry.status ?? "err"}`.toLowerCase();
      return words.every((word) => text.includes(word));
    });
  }, [history, query, filter, activeRequestId, activeSent]);
  const groups = useMemo(() => groupByDay(shown), [shown]);

  const dayLabel = (key: string, when: Date | null): string => {
    if (!when) return key;
    const today = new Date();
    const yesterday = new Date(today);
    yesterday.setDate(today.getDate() - 1);
    if (when.toDateString() === today.toDateString()) return t("api.history.today");
    if (when.toDateString() === yesterday.toDateString()) return t("api.history.yesterday");
    return when.toLocaleDateString(locale, { day: "numeric", month: "long", year: "numeric" });
  };

  /**
   * Re-opens an entry in the preview tab, which the next one opened takes over — reading ten sends
   * leaves one tab, not ten — until it is edited or kept. It deliberately does *not* re-point at the saved request
   * the send came from: the history row is a record of what was sent then, and reopening it must
   * not become a way to overwrite what that request says now.
   */
  const restore = async (entry: ApiHistoryEntry) => {
    // The list is loaded without snapshots — `apiListHistoryMeta` leaves them empty so that opening
    // the workspace doesn't parse every past send's request and response at once — so the blob for
    // *this* row is fetched on the click that needs it. A row that already carries one is one of the
    // last three sends of this session: `addHistory` keeps the snapshot on those and strips it from
    // everything behind them, so reopening what you just sent costs no round-trip while a session's
    // worth of history does not accumulate megabytes of response text nothing draws. A fetch that
    // fails leaves `raw` empty, and the tab opens with the method and the address alone.
    const raw = entry.snapshot || (await apiGetHistorySnapshot(entry.id).catch(() => null)) || "";
    const snapshot = parseSnapshot(raw);
    const tabId = useApiStore
      .getState()
      .openHistoryTab(
        { name: entry.name || entry.url, at: entry.created_at, requestId: entry.request_id },
        snapshot?.request ?? { ...defaultRequestSpec(entry.protocol), method: entry.method, url: entry.url },
      );
    if (snapshot?.response) useApiRuntimeStore.getState().setResponse(tabId, snapshot.response);
  };

  const clock = (at: string) => new Date(at).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });

  const clearAll = async () => {
    if (!(await confirmAction(t("api.history.clearConfirm"), true, t("api.settings.clearHistory")))) return;
    await clearHistory();
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className={`${sectionLabelClass} shrink-0 pl-3.5 pr-2 pt-1`}>
        <span className="min-w-0 flex-1 truncate">{t("api.history")}</span>
        <Tooltip label={t("api.settings.clearHistory")}>
          <button
            type="button"
            onClick={() => void clearAll()}
            disabled={history.length === 0}
            aria-label={t("api.settings.clearHistory")}
            // `iconButtonClass` with a danger hover, spelled out: its own hover ink would win a tie.
            className="inline-flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-md text-[var(--cf-text-muted)] transition-colors duration-100 hover:bg-[color-mix(in_oklab,var(--cf-danger)_10%,transparent)] hover:text-[var(--cf-danger)] disabled:pointer-events-none disabled:opacity-40"
          >
            <Trash2 size={15} />
          </button>
        </Tooltip>
      </div>

      {history.length > 0 && (
        <div className="flex shrink-0 flex-col gap-1.5 pb-1.5 pl-2.5 pr-2">
          <label
            className={fieldClass({
              size: "sm",
              className:
                "flex w-full cursor-text items-center gap-1.5 pl-2 pr-1 focus-within:border-[var(--cf-accent)] focus-within:shadow-[0_0_0_3px_color-mix(in_oklab,var(--cf-accent)_20%,transparent)]",
            })}
          >
            <Search size={14} className="shrink-0 text-[var(--cf-text-faint)]" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Escape" || !query) return;
                e.stopPropagation();
                setQuery("");
              }}
              placeholder={t("api.history.search")}
              aria-label={t("api.history.search")}
              className="h-full min-w-0 flex-1 bg-transparent text-[12px] text-[var(--cf-text)] outline-none placeholder:text-[var(--cf-text-faint)]"
            />
            {query && (
              <button type="button" onClick={() => setQuery("")} aria-label={t("api.clearSearch")} className={iconButtonClass({ size: "xs" })}>
                <X size={13} />
              </button>
            )}
          </label>
          <Segmented
            size="sm"
            full
            layoutId="cf-api-history-filter"
            ariaLabel={t("api.history.filter")}
            value={filter}
            onChange={setFilter}
            options={[
              { value: "all", label: t("api.history.all") },
              { value: "errors", label: t("api.history.errors") },
              { value: "request", label: t("api.history.thisRequest"), disabled: !hasActive && filter !== "request" },
            ]}
          />
        </div>
      )}

      {history.length === 0 ? (
        <EmptyState icon={History} title={t("api.noHistory")} />
      ) : shown.length === 0 ? (
        <EmptyState icon={SearchX} title={t("api.history.noneFound")} />
      ) : (
        <div className="min-h-0 flex-1 overflow-auto px-2 pb-2.5">
          {groups.map((group) => (
            <div key={group.key}>
              {/* Sticky, so it has to be opaque — in the explorer's own tone, not the sheet's. */}
              <div className={`${sectionLabelClass} sticky top-0 z-10 bg-[color-mix(in_oklab,var(--cf-sunken)_55%,var(--cf-surface))]`}>
                {dayLabel(group.key, group.when)}
              </div>
              {group.items.map((entry, at) => (
                <div
                  key={entry.id}
                  onClick={() => void restore(entry)}
                  title={entry.name ? `${entry.name}\n${entry.url}` : entry.url}
                  style={riseDelay(at)}
                  className={rowClass(false, "cf-rise group h-[42px] cursor-pointer pr-1")}
                >
                  <MethodBadge protocol={entry.protocol} method={entry.method} />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-[12.5px] leading-[17px] text-[var(--cf-text)]">{entry.name || shortUrl(entry.url)}</span>
                    <span className="truncate font-mono text-[11px] leading-[15px] text-[var(--cf-text-faint)]">
                      {entry.name && entry.name !== entry.url ? shortUrl(entry.url) : clock(entry.created_at)}
                    </span>
                  </span>
                  {/* The code is the word; the tint only helps it be found down the column. */}
                  <span
                    className="inline-flex h-[18px] shrink-0 items-center rounded-[5px] px-1.5 font-mono text-[11px] font-semibold tabular-nums"
                    style={{
                      color: statusColor(entry.status),
                      backgroundColor: `color-mix(in oklab, ${statusColor(entry.status)} 14%, transparent)`,
                    }}
                  >
                    {entry.status ?? "ERR"}
                  </span>
                  <span className="w-12 shrink-0 truncate text-right font-mono text-[11px] tabular-nums text-[var(--cf-text-faint)]">
                    {formatDuration(entry.duration_ms)}
                  </span>
                  <Tooltip label={t("api.delete")}>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void deleteHistory(entry.id);
                      }}
                      aria-label={t("api.delete")}
                      className="hidden h-[22px] w-[22px] shrink-0 items-center justify-center rounded-md text-[var(--cf-text-muted)] transition-colors duration-100 hover:bg-[var(--cf-hover)] hover:text-[var(--cf-danger)] group-hover:inline-flex"
                    >
                      <X size={13} />
                    </button>
                  </Tooltip>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
