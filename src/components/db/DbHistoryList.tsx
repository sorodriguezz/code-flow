import { useMemo, useState } from "react";
import { AlertTriangle, Search, Trash2, X } from "lucide-react";
import { iconButtonClass } from "../common/Button";
import { fieldClass, sectionLabelClass } from "../common/recipes";
import { Segmented } from "../common/Segmented";
import { Select } from "../common/Select";
import { Tooltip } from "../common/Tooltip";
import { AiGlyph } from "../common/AiGlyph";
import { dangerIconButtonClass, formatCount, formatDuration } from "./dbChrome";
import { recordModel } from "../../lib/db/engineModel";
import { dayKey, groupHistory, historyDate, type HistoryDay, type HistoryFilter, type HistoryLine } from "../../lib/db/historyGroups";
import { openFromHistory, useDbStore } from "../../state/dbStore";
import { confirmAction } from "../../state/confirmStore";
import { useLanguageStore, useT } from "../../state/languageStore";

/**
 * Every statement that ran, newest first, by day and with its time.
 *
 * Failed statements are kept and marked, not hidden — a statement that errored is the one most worth
 * finding again, because it is about to be fixed and re-run. The same statement run several times in
 * a row is one line that says how many. Clicking a line writes it into the console already open on
 * its connection rather than running it: re-running a `DELETE` on click would be the worst possible
 * interpretation of "I want to look at this again".
 */
export function DbHistoryList() {
  const t = useT();
  const language = useLanguageStore((s) => s.language);
  const history = useDbStore((s) => s.history);
  const connections = useDbStore((s) => s.connections);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<HistoryFilter>("all");
  const [connectionId, setConnectionId] = useState("");
  const store = useDbStore.getState();

  const days = useMemo(() => groupHistory(history, { query, filter, connectionId }), [history, query, filter, connectionId]);
  /** The connections that ran something, deleted ones included: their statements are still here. */
  const used = useMemo(() => {
    const names = new Map<string, string>();
    for (const entry of history) if (!names.has(entry.connection_id)) names.set(entry.connection_id, entry.connection_name || "—");
    return [...names.entries()];
  }, [history]);

  const dayName = (day: HistoryDay) => {
    if (!day.date) return t("db.historyNoDate");
    const today = new Date();
    const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
    if (day.key === dayKey(today)) return t("db.historyToday");
    if (day.key === dayKey(yesterday)) return t("db.historyYesterday");
    return day.date.toLocaleDateString(language, {
      weekday: "long",
      day: "numeric",
      month: "long",
      ...(day.date.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }),
    });
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1 pb-2 pl-3.5 pr-2">
        <div className="relative min-w-0 flex-1">
          <Search
            size={13}
            className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[var(--cf-text-faint)]"
          />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("db.searchHistory")}
            aria-label={t("db.searchHistory")}
            className={fieldClass({ size: "sm", className: "w-full select-text pl-7 pr-7" })}
          />
          {query && (
            <button
              onClick={() => setQuery("")}
              title={t("db.clearSearch")}
              aria-label={t("db.clearSearch")}
              className={iconButtonClass({
                size: "xs",
                className: "absolute right-0.5 top-1/2 -translate-y-1/2",
              })}
            >
              <X size={13} />
            </button>
          )}
        </div>
        <Tooltip label={t("db.clearHistory")}>
          <button
            type="button"
            onClick={async () => {
              if (await confirmAction(t("db.clearHistoryConfirm"))) void store.clearHistory();
            }}
            disabled={history.length === 0}
            aria-label={t("db.clearHistory")}
            className={dangerIconButtonClass({ size: "sm" })}
          >
            <Trash2 size={15} />
          </button>
        </Tooltip>
      </div>

      {history.length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 pb-2 pl-3.5 pr-2">
          <Segmented
            size="sm"
            layoutId="cf-db-history-filter"
            value={filter}
            onChange={(next) => setFilter(next as HistoryFilter)}
            options={[
              { value: "all", label: t("db.historyAll") },
              { value: "errors", label: t("db.historyErrors") },
            ]}
          />
          {used.length > 1 && (
            <Select
              size="sm"
              className="min-w-[110px] flex-1"
              ariaLabel={t("db.historyConnection")}
              value={connectionId}
              onChange={setConnectionId}
              options={[{ value: "", label: t("db.historyAnyConnection") }, ...used.map(([value, label]) => ({ value, label }))]}
            />
          )}
        </div>
      )}

      {days.length === 0 ? (
        // The state in one faint line — there is nothing to do about an empty history but run
        // something, which happens elsewhere.
        <p className="flex min-h-0 flex-1 items-center justify-center px-4 text-center text-[12px] text-[var(--cf-text-faint)]">
          {history.length === 0 ? t("db.noHistory") : t("db.historyNoMatch")}
        </p>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto px-2 pb-2.5">
          {days.map((day) => (
            <div key={day.key || "none"} role="group" aria-label={dayName(day)}>
              <div className={`${sectionLabelClass} normal-case tracking-normal first-letter:uppercase`}>
                <span className="min-w-0 flex-1 truncate first-letter:uppercase">{dayName(day)}</span>
              </div>
              {day.lines.map((line) => (
                <Line key={line.entry.id} line={line} exists={connections.some((c) => c.id === line.entry.connection_id)} />
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Line({ line, exists }: { line: HistoryLine; exists: boolean }) {
  const t = useT();
  const language = useLanguageStore((s) => s.language);
  // The engine the statement ran on, not the workspace's default: a list mixing Postgres and Mongo
  // would otherwise call both of them rows.
  const kind = useDbStore((s) => s.connections.find((c) => c.id === line.entry.connection_id)?.kind) ?? "postgres";
  const { entry, ids } = line;
  const date = historyDate(entry.ran_at);
  return (
    <div className="group relative rounded-md px-2 py-1.5 hover:bg-[var(--cf-hover)]">
      <button
        onClick={() => openFromHistory(entry)}
        // A connection that has been deleted can't host a console, so the entry becomes a record to
        // read rather than one to reopen.
        disabled={!exists}
        title={exists ? entry.statement : t("db.connectionGone")}
        // Room on the right for the delete button, which floats over the entry's corner rather than
        // taking a line of its own under every statement.
        className="w-full pr-6 text-left disabled:cursor-default"
      >
        <span className="flex items-center gap-1.5">
          {entry.error && <AlertTriangle size={13} className="shrink-0 text-[var(--cf-danger)]" />}
          <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-[var(--cf-text)]">
            {entry.statement.replace(/\s+/g, " ").trim()}
          </span>
        </span>
        <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[var(--cf-text-faint)]">
          {date && (
            <span className="shrink-0 tabular-nums">{date.toLocaleTimeString(language, { hour: "2-digit", minute: "2-digit" })}</span>
          )}
          {ids.length > 1 && (
            <span className="shrink-0 rounded-full border border-[var(--cf-border)] px-1.5 tabular-nums">{t("db.historyTimes", { n: String(ids.length) })}</span>
          )}
          {entry.source === "ai" && (
            <span className="flex shrink-0 items-center" title={t("db.history.byAi")} aria-label={t("db.history.byAi")}>
              <AiGlyph name="sparkles" size={11} still />
            </span>
          )}
          <span className="truncate">{entry.connection_name || "—"}</span>
          {entry.database_name && <span className="truncate">· {entry.database_name}</span>}
          <span className="ml-auto shrink-0 tabular-nums">{formatDuration(entry.duration_ms)}</span>
          {!entry.error && (
            <span className="shrink-0 tabular-nums">· {t(recordModel(kind).counts.n, { n: formatCount(entry.row_count) })}</span>
          )}
        </span>
      </button>
      {entry.error && <p className="mt-0.5 line-clamp-3 break-words text-[11px] text-[var(--cf-danger)]">{entry.error}</p>}
      <span className="absolute right-1 top-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
        <Tooltip label={t("db.deleteEntry")}>
          <button
            type="button"
            onClick={() => ids.forEach((id) => void useDbStore.getState().deleteHistory(id))}
            aria-label={t("db.deleteEntry")}
            className={dangerIconButtonClass()}
          >
            <Trash2 size={13} />
          </button>
        </Tooltip>
      </span>
    </div>
  );
}
