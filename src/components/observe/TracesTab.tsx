/**
 * The traces of a service — slowest first, the failed ones marked — and the one picked as a
 * cascade: each span under the one that called it, placed along the trace's length, coloured by
 * the service it ran in.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, ChevronRight, Copy, Loader2 } from "lucide-react";
import { Checkbox } from "../common/Checkbox";
import { rowClass } from "../common/recipes";
import { SLOTS, formatDuration, seriesColor, slotsOf, waterfall } from "../../lib/observe/model";
import { observeGetTrace, observeSearchTraces, type ObserveTrace, type ObserveTraceSummary } from "../../lib/tauri/observeCommands";
import { useLanguageStore, useT } from "../../state/languageStore";

export function TracesTab({ sourceId, service, minutes, tick, onTraces }: { sourceId: string; service: string; minutes: number; tick: number; onTraces: (traces: ObserveTraceSummary[]) => void }) {
  const t = useT();
  const locale = useLanguageStore((s) => s.language);
  const [found, setFound] = useState<ObserveTraceSummary[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [trace, setTrace] = useState<ObserveTrace | null>(null);
  const [traceError, setTraceError] = useState("");
  const [reading, setReading] = useState(false);
  const report = useRef(onTraces);
  report.current = onTraces;

  useEffect(() => {
    if (!service.trim()) {
      setFound([]);
      return;
    }
    let alive = true;
    setBusy(true);
    setError("");
    observeSearchTraces(sourceId, service, minutes, failed)
      .then((answer) => {
        if (!alive) return;
        setFound(answer);
        report.current(answer);
        setPicked((current) => (current && answer.some((one) => one.id === current) ? current : (answer[0]?.id ?? null)));
      })
      .catch((why) => {
        if (!alive) return;
        setFound([]);
        setError(String(why));
        report.current([]);
      })
      .finally(() => alive && setBusy(false));
    return () => {
      alive = false;
    };
  }, [sourceId, service, minutes, tick, failed]);

  useEffect(() => {
    if (!picked) {
      setTrace(null);
      return;
    }
    let alive = true;
    setReading(true);
    setTraceError("");
    observeGetTrace(sourceId, picked)
      .then((answer) => alive && setTrace(answer))
      .catch((why) => {
        if (!alive) return;
        setTrace(null);
        setTraceError(String(why));
      })
      .finally(() => alive && setReading(false));
    return () => {
      alive = false;
    };
  }, [sourceId, picked]);

  const slowest = Math.max(1e-6, ...found.map((one) => one.durationMs));

  if (!service.trim()) return <p className="px-1 py-8 text-center text-[12px] text-[var(--cf-text-faint)]">{t("observe.pickService")}</p>;

  return (
    <div className="flex min-h-0 flex-1 gap-3">
      <div className="flex w-[300px] shrink-0 flex-col gap-2">
        <label className="flex items-center gap-2 text-[12px] text-[var(--cf-text-muted)]">
          <Checkbox checked={failed} onChange={setFailed} />
          {t("observe.traces.failedOnly")}
          {busy && <Loader2 size={13} className="ml-auto animate-spin" />}
        </label>
        {error && <p className="rounded-md bg-[var(--cf-sunken)] px-3 py-2 text-[12px] text-[var(--cf-text-muted)]">{error}</p>}
        <div className={`min-h-[200px] flex-1 overflow-auto transition-opacity duration-150 ${busy ? "opacity-60" : ""}`}>
          {found.length === 0 && !busy && !error && <p className="py-8 text-center text-[12px] text-[var(--cf-text-faint)]">{t("observe.traces.none")}</p>}
          {found.map((one) => (
            <button key={one.id} type="button" onClick={() => setPicked(one.id)} className={rowClass(picked === one.id, "!items-stretch flex-col !gap-1 py-1.5")}>
              <span className="flex min-w-0 items-center gap-1.5">
                {one.error && <AlertCircle size={12} className="shrink-0 text-[var(--cf-danger)]" aria-label={t("observe.traces.failed")} />}
                <span className="min-w-0 flex-1 truncate text-[12.5px]">{one.root || one.service || one.id.slice(0, 12)}</span>
                <span className="shrink-0 text-[12px] font-semibold" style={{ fontVariantNumeric: "tabular-nums" }}>
                  {formatDuration(one.durationMs, locale)}
                </span>
              </span>
              {/* How long it took beside the slowest one found: a length, read against its track. */}
              <span className="h-1 w-full overflow-hidden rounded-full bg-[color-mix(in_oklab,var(--cf-series-1)_18%,transparent)]">
                <span className="block h-full rounded-full bg-[var(--cf-series-1)]" style={{ width: `${Math.max(1.5, (one.durationMs / slowest) * 100)}%` }} />
              </span>
              <span className="flex items-center gap-1.5 text-[11px] text-[var(--cf-text-faint)]">
                <span>{new Date(one.startedMs).toLocaleTimeString(locale, { hour12: false })}</span>
                {one.spans !== null && <span>· {t("observe.traces.spans", { count: one.spans })}</span>}
                {one.error && <span className="text-[var(--cf-text-muted)]">· {t("observe.traces.failed")}</span>}
              </span>
            </button>
          ))}
        </div>
      </div>
      <div className="flex min-w-0 flex-1 flex-col border-l border-[var(--cf-border)] pl-3">
        {traceError && <p className="rounded-md bg-[var(--cf-sunken)] px-3 py-2 text-[12px] text-[var(--cf-text-muted)]">{traceError}</p>}
        {reading && !trace && (
          <div className="flex items-center justify-center gap-2 py-8 text-[12px] text-[var(--cf-text-muted)]">
            <Loader2 size={13} className="animate-spin" />
            {t("observe.loading")}
          </div>
        )}
        {trace && <Waterfall trace={trace} busy={reading} />}
        {!trace && !reading && !traceError && <p className="py-8 text-center text-[12px] text-[var(--cf-text-faint)]">{t("observe.traces.pick")}</p>}
      </div>
    </div>
  );
}

export function Waterfall({ trace, busy }: { trace: ObserveTrace; busy: boolean }) {
  const t = useT();
  const locale = useLanguageStore((s) => s.language);
  const [open, setOpen] = useState<string | null>(null);
  const rows = useMemo(() => waterfall(trace), [trace]);
  const slots = useMemo(() => slotsOf(trace.spans.map((span) => span.service)), [trace]);
  const services = [...slots.entries()];
  const named = services.filter(([, slot]) => slot < SLOTS);
  const marks = [0, 0.25, 0.5, 0.75, 1];

  return (
    <div className={`flex min-h-0 flex-1 flex-col transition-opacity duration-150 ${busy ? "opacity-60" : ""}`}>
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1 pb-2 text-[12px] text-[var(--cf-text-muted)]">
        <span className="text-[13px] font-semibold text-[var(--cf-text)]">{formatDuration(trace.durationMs, locale)}</span>
        <span>{t("observe.traces.spans", { count: trace.spans.length })}</span>
        <button type="button" onClick={() => void navigator.clipboard.writeText(trace.id)} className="flex items-center gap-1 font-mono text-[11px] text-[var(--cf-text-faint)] hover:text-[var(--cf-text)]" aria-label={t("observe.traces.copyId")}>
          {trace.id.slice(0, 16)}… <Copy size={11} />
        </button>
        {trace.cut && <span className="text-[var(--cf-text-faint)]">{t("observe.traces.cut", { count: trace.spans.length })}</span>}
      </header>
      {services.length > 1 && (
        <div className="flex flex-wrap gap-x-3 gap-y-0.5 pb-2 text-[11px] text-[var(--cf-text-muted)]">
          {named.map(([name, slot]) => (
            <span key={name} className="flex items-center gap-1.5">
              <span className="h-2 w-2 shrink-0 rounded-[2px]" style={{ background: seriesColor(slot) }} />
              {name || t("observe.traces.noService")}
            </span>
          ))}
          {services.length > named.length && (
            <span className="flex items-center gap-1.5">
              <span className="h-2 w-2 shrink-0 rounded-[2px]" style={{ background: seriesColor(SLOTS) }} />
              {t("observe.traces.others", { count: services.length - named.length })}
            </span>
          )}
        </div>
      )}
      <div className="grid grid-cols-[minmax(160px,38%)_1fr_68px] border-b border-[var(--cf-border)] pb-1 text-[10px] text-[var(--cf-text-faint)]" style={{ fontVariantNumeric: "tabular-nums" }}>
        <span />
        <span className="relative h-3">
          {marks.map((share) => (
            <span key={share} className="absolute top-0" style={share === 1 ? { right: 0 } : { left: `${share * 100}%`, transform: share ? "translateX(-50%)" : undefined }}>
              {share === 0 ? "0" : formatDuration(trace.durationMs * share, locale)}
            </span>
          ))}
        </span>
        <span />
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {trace.spans.map((span, i) => {
          const row = rows[i];
          const slot = slots.get(span.service) ?? SLOTS;
          const expanded = open === span.id;
          return (
            <div key={`${span.id}-${i}`}>
              <button
                type="button"
                aria-expanded={expanded}
                title={`${span.service} · ${span.name} · ${formatDuration(span.durationMs, locale)}`}
                onClick={() => setOpen(expanded ? null : span.id)}
                className="grid w-full grid-cols-[minmax(160px,38%)_1fr_68px] items-center rounded-[4px] py-[3px] text-left text-[12px] outline-none hover:bg-[var(--cf-hover)] focus-visible:bg-[var(--cf-hover)]"
              >
                <span className="flex min-w-0 items-center gap-1.5 pr-2" style={{ paddingLeft: Math.min(span.depth, 12) * 12 }}>
                  <ChevronRight size={11} className={`shrink-0 text-[var(--cf-text-faint)] transition-transform duration-100 ${expanded ? "rotate-90" : ""}`} />
                  <span className="h-2 w-2 shrink-0 rounded-[2px]" style={{ background: seriesColor(slot) }} />
                  <span className="min-w-0 truncate text-[var(--cf-text)]">{span.name}</span>
                  {span.error && <AlertCircle size={12} className="shrink-0 text-[var(--cf-danger)]" aria-label={t("observe.traces.failed")} />}
                </span>
                <span className="relative h-4">
                  {marks.slice(1, -1).map((share) => (
                    <span key={share} className="absolute inset-y-[-3px] w-px bg-[var(--cf-border)]" style={{ left: `${share * 100}%` }} />
                  ))}
                  <span className="absolute top-[4px] h-2 min-w-[2px] rounded-[3px]" style={{ left: `${row.left}%`, width: `${row.width}%`, background: seriesColor(slot) }} />
                </span>
                {/* In a column of its own: beside the bar it would land on the next bar, or on the name. */}
                <span className="pl-2 text-right text-[11px] text-[var(--cf-text-muted)]" style={{ fontVariantNumeric: "tabular-nums" }}>
                  {formatDuration(span.durationMs, locale)}
                </span>
              </button>
              {expanded && (
                <dl className="mb-1 ml-6 grid grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5 rounded-md bg-[var(--cf-sunken)] px-3 py-2 font-mono text-[11px]">
                  <dt className="text-[var(--cf-text-faint)]">service</dt>
                  <dd className="min-w-0 break-words text-[var(--cf-text)]">{span.service || "—"}</dd>
                  <dt className="text-[var(--cf-text-faint)]">start</dt>
                  <dd className="text-[var(--cf-text)]">+{formatDuration(span.offsetMs, locale)}</dd>
                  {span.attributes.map(([key, value]) => (
                    <div key={key} className="contents">
                      <dt className="text-[var(--cf-text-faint)]">{key}</dt>
                      <dd className="min-w-0 break-words text-[var(--cf-text)]">{value}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
