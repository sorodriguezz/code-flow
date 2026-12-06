/**
 * A service's log lines, newest first. The lines are asked with a text to look for; how bad each
 * is narrows what is on screen, without asking again. The LogQL that was asked is shown and can
 * be rewritten.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Search } from "lucide-react";
import { chipClass, fieldClass } from "../common/recipes";
import type { ChipTone } from "../common/recipes";
import { logMillis } from "../../lib/observe/model";
import { observeGetLogs, type ObserveLevel, type ObserveLogLine, type ObserveLogs } from "../../lib/tauri/observeCommands";
import { useLanguageStore, useT } from "../../state/languageStore";

const LEVELS: ObserveLevel[] = ["error", "warn", "info", "debug"];
const TONE: Record<ObserveLevel, ChipTone> = { error: "bad", warn: "warn", info: "info", debug: "neutral", "": "neutral" };

function moment(at: string, locale: string): string {
  const date = new Date(logMillis(at));
  return `${date.toLocaleTimeString(locale, { hour12: false })}.${String(date.getMilliseconds()).padStart(3, "0")}`;
}

export function LogsTab({ sourceId, service, minutes, tick, onLogs }: { sourceId: string; service: string; minutes: number; tick: number; onLogs: (logs: ObserveLogs | null) => void }) {
  const t = useT();
  const locale = useLanguageStore((s) => s.language);
  const [logs, setLogs] = useState<ObserveLogs | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [typed, setTyped] = useState("");
  const [contains, setContains] = useState("");
  // LogQL written by hand replaces the one made for the service, until it is cleared.
  const [query, setQuery] = useState("");
  const [typedQuery, setTypedQuery] = useState("");
  const [level, setLevel] = useState<ObserveLevel | null>(null);
  const report = useRef(onLogs);
  report.current = onLogs;

  useEffect(() => {
    if (!service.trim() && !query) {
      setLogs(null);
      return;
    }
    let alive = true;
    setBusy(true);
    setError("");
    observeGetLogs(sourceId, { service, query, contains, minutes, limit: 300 })
      .then((answer) => {
        if (!alive) return;
        setLogs(answer);
        setTypedQuery(answer.query);
        report.current(answer);
      })
      .catch((why) => {
        if (!alive) return;
        setLogs(null);
        setError(String(why));
        report.current(null);
      })
      .finally(() => alive && setBusy(false));
    return () => {
      alive = false;
    };
  }, [sourceId, service, minutes, tick, contains, query]);

  const counts = useMemo(() => {
    const out: Record<string, number> = {};
    for (const line of logs?.lines ?? []) out[line.level] = (out[line.level] ?? 0) + 1;
    return out;
  }, [logs]);
  const shown: ObserveLogLine[] = useMemo(() => (logs?.lines ?? []).filter((line) => level === null || line.level === level), [logs, level]);

  if (!service.trim() && !query) return <p className="px-1 py-8 text-center text-[12px] text-[var(--cf-text-faint)]">{t("observe.pickService")}</p>;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative flex min-w-[200px] flex-1 items-center">
          <Search size={12} className="pointer-events-none absolute left-2 text-[var(--cf-text-faint)]" />
          <input
            value={typed}
            placeholder={t("observe.logs.contains")}
            aria-label={t("observe.logs.contains")}
            onChange={(event) => setTyped(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") setContains(typed.trim());
            }}
            onBlur={() => setContains(typed.trim())}
            className={fieldClass({ size: "sm", className: "w-full !pl-7" })}
          />
        </label>
        <div className="flex items-center gap-1" role="group" aria-label={t("observe.logs.level")}>
          {LEVELS.filter((one) => counts[one]).map((one) => (
            <button key={one} type="button" aria-pressed={level === one} onClick={() => setLevel(level === one ? null : one)} className={`${chipClass(level === one ? TONE[one] : "neutral")} cursor-pointer ${level !== null && level !== one ? "opacity-60" : ""}`}>
              {one} <span style={{ fontVariantNumeric: "tabular-nums" }}>{counts[one]}</span>
            </button>
          ))}
        </div>
        {busy && <Loader2 size={13} className="animate-spin text-[var(--cf-text-muted)]" />}
      </div>
      <input
        value={typedQuery}
        spellCheck={false}
        placeholder={t("observe.logs.logql")}
        aria-label="LogQL"
        onChange={(event) => setTypedQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") setQuery(typedQuery.trim() === logs?.query && !query ? "" : typedQuery.trim());
        }}
        className={fieldClass({ size: "sm", className: "w-full font-mono !text-[11px]" })}
      />
      {error && <p className="rounded-md bg-[var(--cf-sunken)] px-3 py-2 text-[12px] text-[var(--cf-text-muted)]">{error}</p>}
      <div className={`min-h-[200px] flex-1 overflow-auto rounded-md border border-[var(--cf-border)] bg-[var(--cf-sunken)] transition-opacity duration-150 ${busy ? "opacity-60" : ""}`}>
        {shown.length === 0 && !busy && !error && <p className="py-8 text-center text-[12px] text-[var(--cf-text-faint)]">{t("observe.logs.none")}</p>}
        {shown.map((line, i) => (
          <div key={`${line.at}-${i}`} className="flex gap-2 border-b border-[var(--cf-border)] px-2 py-[3px] font-mono text-[11px] leading-[1.5] last:border-b-0">
            <span className="shrink-0 text-[var(--cf-text-faint)]" style={{ fontVariantNumeric: "tabular-nums" }}>
              {moment(line.at, locale)}
            </span>
            <span className={`${chipClass(TONE[line.level])} !h-4 w-[42px] justify-center !px-0 !text-[10px] ${line.level ? "" : "invisible"}`}>{line.level || "—"}</span>
            <span className="min-w-0 flex-1 whitespace-pre-wrap break-words text-[var(--cf-text)]">{line.line}</span>
          </div>
        ))}
      </div>
      {logs && <p className="text-[11px] text-[var(--cf-text-faint)]">{t("observe.logs.count", { shown: shown.length, total: logs.lines.length })}</p>}
    </div>
  );
}
