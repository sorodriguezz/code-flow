import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CircleX, Copy, Info, Navigation, Trash2, X } from "lucide-react";
import { iconButtonClass } from "../common/Button";
import { chipClass, fieldClass, segItemClass, segTrackClass, tabCountClass, underlineTabClass } from "../common/recipes";
import {
  browserDevlog,
  browserDevlogClear,
  browserDevlogDetail,
  type DevConsoleEntry,
  type DevRequest,
  type DevRequestDetail,
} from "../../lib/tauri/browserCommands";
import { writeClipboardText } from "../../lib/clipboard";
import { useT } from "../../state/languageStore";

/** How often the open panel asks for what the page did. */
const POLL_MS = 1000;

type View = "network" | "console";
type NetFilter = "all" | "api" | "failed";
type ConsoleFilter = "all" | "warn" | "error";

/**
 * «Red y consola» — the bottom of «Navegador», under the page: what the tab on screen requested and
 * logged, as a browser's Network and Console panels list them. The page's own recorder
 * (`browser_page/agent.js`) is the source, the same one the agents read with `browser_network` and
 * `browser_console`, so what is here is what they see (minus the masking they get).
 *
 * The system's inspector (`Inspeccionar`) has more — the elements, the sources, every header of every
 * request — and this is not a replacement for it: it is the part worth having beside the page
 * without a second window, and the part a model can be asked about.
 *
 * Drawn in the bar's webview: the page above it is a native view laid to end where this begins
 * (`browser_layout`'s `bottom`).
 */
export function DevPanel({ tabId, height, onResize, onClose }: { tabId: number | null; height: number; onResize: (height: number) => void; onClose: () => void }) {
  const t = useT();
  const [view, setView] = useState<View>("network");
  const [requests, setRequests] = useState<DevRequest[]>([]);
  const [entries, setEntries] = useState<DevConsoleEntry[]>([]);
  const [query, setQuery] = useState("");
  const [netFilter, setNetFilter] = useState<NetFilter>("all");
  const [consoleFilter, setConsoleFilter] = useState<ConsoleFilter>("all");
  const [selected, setSelected] = useState<string | null>(null);
  const cursor = useRef({ since: 0, epoch: 0 });

  // A tab of its own: start over when the tab on screen changes.
  useEffect(() => {
    cursor.current = { since: 0, epoch: -1 };
    setRequests([]);
    setEntries([]);
    setSelected(null);
  }, [tabId]);

  const poll = useCallback(async () => {
    if (tabId === null) return;
    const change = await browserDevlog(tabId, cursor.current.since, cursor.current.epoch).catch(() => null);
    if (!change) return;
    cursor.current = { since: change.version, epoch: change.epoch };
    const fold = <T extends { key: string }>(held: T[], incoming: T[]): T[] => {
      if (change.reset) return incoming;
      if (incoming.length === 0) return held;
      const byKey = new Map(held.map((item, index) => [item.key, index]));
      const next = [...held];
      for (const item of incoming) {
        const at = byKey.get(item.key);
        if (at === undefined) next.push(item);
        else next[at] = item;
      }
      return next.slice(-1000);
    };
    setRequests((held) => fold(held, change.requests));
    setEntries((held) => fold(held, change.console));
  }, [tabId]);

  useEffect(() => {
    void poll();
    const timer = window.setInterval(() => void poll(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [poll]);

  const clear = () => {
    if (tabId === null) return;
    setSelected(null);
    void browserDevlogClear(tabId).then(poll);
  };

  const errors = entries.filter((entry) => entry.level === "error").length;
  const failed = requests.filter(isFailed).length;
  const needle = query.trim().toLowerCase();
  const shownRequests = useMemo(
    () =>
      requests.filter(
        (r) => (!needle || r.url.toLowerCase().includes(needle)) && (netFilter === "all" || (netFilter === "api" ? isApi(r) : isFailed(r))),
      ),
    [requests, needle, netFilter],
  );
  const shownEntries = useMemo(
    () =>
      entries.filter(
        (e) =>
          (!needle || e.text.toLowerCase().includes(needle)) &&
          (consoleFilter === "all" || e.level === "error" || (consoleFilter === "warn" && e.level === "warn") || e.level === "navigation"),
      ),
    [entries, needle, consoleFilter],
  );

  // The top edge drags the panel's height. The press is captured, so the drag keeps coming while the
  // pointer is over the page's own view above.
  const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = height;
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const move = (e: PointerEvent) => onResize(clampHeight(startHeight + (startY - e.clientY)));
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
  };

  return (
    <div className="relative flex shrink-0 flex-col border-t border-[var(--cf-border)] bg-[var(--cf-surface)]" style={{ height }}>
      <div onPointerDown={startResize} className="absolute inset-x-0 -top-[3px] h-[6px] cursor-row-resize" aria-hidden />
      <div className="flex h-9 shrink-0 items-stretch gap-3 border-b border-[var(--cf-border)] pl-3 pr-1.5">
        <button onClick={() => setView("network")} className={underlineTabClass(view === "network")}>
          {t("browser.dev.network")}
          <span className={tabCountClass}>{requests.length}</span>
          {view === "network" && <span className="absolute inset-x-0 bottom-0 h-[2px] bg-[var(--cf-accent)]" />}
        </button>
        <button onClick={() => setView("console")} className={underlineTabClass(view === "console")}>
          {t("browser.dev.console")}
          {errors > 0 ? <span className={chipClass("bad", "h-4 px-1.5 text-[10.5px]")}>{errors}</span> : <span className={tabCountClass}>{entries.length}</span>}
          {view === "console" && <span className="absolute inset-x-0 bottom-0 h-[2px] bg-[var(--cf-accent)]" />}
        </button>
        <div className="flex min-w-0 flex-1 items-center justify-end gap-1.5">
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={view === "network" ? t("browser.dev.filterNetwork") : t("browser.dev.filterConsole")}
            spellCheck={false}
            className={fieldClass({ size: "sm", className: "w-[200px] font-mono text-[11.5px]" })}
          />
          {view === "network" ? (
            <div className={segTrackClass()}>
              {(["all", "api", "failed"] as const).map((value) => (
                <button key={value} onClick={() => setNetFilter(value)} className={segItemClass(netFilter === value, { size: "sm" })}>
                  {value === "all" ? t("browser.dev.all") : value === "api" ? "Fetch/XHR" : `${t("browser.dev.failed")}${failed ? ` ${failed}` : ""}`}
                </button>
              ))}
            </div>
          ) : (
            <div className={segTrackClass()}>
              {(["all", "warn", "error"] as const).map((value) => (
                <button key={value} onClick={() => setConsoleFilter(value)} className={segItemClass(consoleFilter === value, { size: "sm" })}>
                  {value === "all" ? t("browser.dev.all") : value === "warn" ? t("browser.dev.warnings") : t("browser.dev.errors")}
                </button>
              ))}
            </div>
          )}
          <button onClick={clear} title={t("browser.dev.clear")} aria-label={t("browser.dev.clear")} className={iconButtonClass({ size: "sm" })}>
            <Trash2 size={13} />
          </button>
          <button onClick={onClose} title={t("common.close")} aria-label={t("common.close")} className={iconButtonClass({ size: "sm" })}>
            <X size={13} />
          </button>
        </div>
      </div>
      <div className="flex min-h-0 flex-1">
        {view === "network" ? (
          <>
            <NetworkList requests={shownRequests} selected={selected} onSelect={setSelected} />
            {selected && tabId !== null && <RequestDetail tabId={tabId} requestKey={selected} onClose={() => setSelected(null)} />}
          </>
        ) : (
          <ConsoleList entries={shownEntries} />
        )}
      </div>
    </div>
  );
}

export function clampHeight(height: number): number {
  return Math.round(Math.max(140, Math.min(height, window.innerHeight * 0.7)));
}

export function isFailed(request: DevRequest): boolean {
  return request.state === "failed" || request.status >= 400;
}

export function isApi(request: DevRequest): boolean {
  return request.kind === "fetch" || request.kind === "xhr";
}

export function formatSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** The last part of an address, the way a Network panel names a row, and the rest beside it. */
export function splitAddress(url: string): { name: string; rest: string } {
  try {
    const parsed = new URL(url);
    const parts = parsed.pathname.split("/").filter(Boolean);
    const name = (parts[parts.length - 1] ?? parsed.host) + parsed.search;
    return { name, rest: `${parsed.host}${parsed.pathname}` };
  } catch {
    return { name: url, rest: "" };
  }
}

function statusTone(request: DevRequest): string {
  if (request.state === "pending") return "text-[var(--cf-text-faint)]";
  if (isFailed(request)) return "text-[var(--cf-danger)]";
  if (request.status >= 300) return "text-[var(--cf-warning)]";
  return "text-[var(--cf-text-muted)]";
}

function NetworkList({ requests, selected, onSelect }: { requests: DevRequest[]; selected: string | null; onSelect: (key: string) => void }) {
  const t = useT();
  const end = useRef<HTMLDivElement | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  // Follows the newest row, unless the user scrolled up to read an older one.
  useEffect(() => {
    const el = box.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 40) end.current?.scrollIntoView({ block: "end" });
  }, [requests.length]);
  if (requests.length === 0) return <Empty text={t("browser.dev.noRequests")} />;
  return (
    <div ref={box} className={`min-w-0 overflow-auto ${selected ? "w-1/2 border-r border-[var(--cf-border)]" : "flex-1"}`}>
      <table className="w-full table-fixed border-collapse text-[11.5px]">
        <thead className="sticky top-0 z-[1] bg-[var(--cf-sunken)] text-left text-[10.5px] uppercase tracking-wide text-[var(--cf-text-faint)]">
          <tr>
            <th className="w-[58px] px-2 py-1 font-semibold">{t("browser.dev.status")}</th>
            <th className="w-[58px] px-1 py-1 font-semibold">{t("browser.dev.method")}</th>
            <th className="px-1 py-1 font-semibold">{t("browser.dev.name")}</th>
            {!selected && <th className="w-[84px] px-1 py-1 font-semibold">{t("browser.dev.type")}</th>}
            {!selected && <th className="w-[72px] px-1 py-1 text-right font-semibold">{t("browser.dev.size")}</th>}
            <th className="w-[64px] px-2 py-1 text-right font-semibold">{t("browser.dev.time")}</th>
          </tr>
        </thead>
        <tbody>
          {requests.map((request) => {
            const { name, rest } = splitAddress(request.url);
            const active = request.key === selected;
            return (
              <tr
                key={request.key}
                onClick={() => onSelect(request.key)}
                title={request.url}
                className={`cursor-default border-b border-[var(--cf-border)] ${active ? "bg-[var(--cf-accent-soft)]" : "hover:bg-[var(--cf-hover)]"}`}
              >
                <td className={`px-2 py-[3px] font-mono tabular-nums ${statusTone(request)}`}>
                  {request.state === "pending" ? "…" : request.state === "failed" ? t("browser.dev.failedShort") : request.status || "—"}
                </td>
                <td className="px-1 py-[3px] font-mono text-[var(--cf-text-muted)]">{request.method}</td>
                <td className="truncate px-1 py-[3px]">
                  <span className={isFailed(request) ? "text-[var(--cf-danger)]" : "text-[var(--cf-text)]"}>{name}</span>
                  <span className="ml-2 text-[var(--cf-text-faint)]">{rest}</span>
                </td>
                {!selected && <td className="truncate px-1 py-[3px] text-[var(--cf-text-muted)]">{request.kind}</td>}
                {!selected && <td className="px-1 py-[3px] text-right font-mono tabular-nums text-[var(--cf-text-muted)]">{formatSize(request.size)}</td>}
                <td className="px-2 py-[3px] text-right font-mono tabular-nums text-[var(--cf-text-muted)]">{request.duration != null ? `${request.duration} ms` : "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div ref={end} />
    </div>
  );
}

function RequestDetail({ tabId, requestKey, onClose }: { tabId: number; requestKey: string; onClose: () => void }) {
  const t = useT();
  const [detail, setDetail] = useState<DevRequestDetail | null>(null);
  const [view, setView] = useState<"headers" | "response" | "request">("headers");
  useEffect(() => {
    let live = true;
    const load = () =>
      void browserDevlogDetail(tabId, requestKey)
        .then((value) => live && setDetail(value))
        .catch(() => undefined);
    load();
    // A pending request fills in as it completes.
    const timer = window.setInterval(load, POLL_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [tabId, requestKey]);
  if (!detail) return null;
  const body = view === "response" ? detail.responseBody : detail.requestBody;
  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <div className="flex h-8 shrink-0 items-stretch gap-3 border-b border-[var(--cf-border)] pl-3 pr-1">
        {(["headers", "response", "request"] as const).map((value) => (
          <button key={value} onClick={() => setView(value)} className={underlineTabClass(view === value, "text-[12px]")}>
            {t(`browser.dev.tab.${value}`)}
            {view === value && <span className="absolute inset-x-0 bottom-0 h-[2px] bg-[var(--cf-accent)]" />}
          </button>
        ))}
        <div className="flex-1" />
        <button onClick={() => void writeClipboardText(detail.url).catch(() => undefined)} title={t("browser.dev.copyUrl")} aria-label={t("browser.dev.copyUrl")} className={`${iconButtonClass({ size: "sm" })} self-center`}>
          <Copy size={12} />
        </button>
        <button onClick={onClose} title={t("common.close")} aria-label={t("common.close")} className={`${iconButtonClass({ size: "sm" })} self-center`}>
          <X size={12} />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-3 text-[11.5px]">
        {view === "headers" ? (
          <>
            <Section title={t("browser.dev.general")} rows={{ URL: detail.url, [t("browser.dev.method")]: detail.method, [t("browser.dev.status")]: detail.state === "failed" ? `${t("browser.dev.failed")} — ${detail.error ?? ""}` : `${detail.status} ${detail.statusText ?? ""}`, [t("browser.dev.type")]: detail.kind }} />
            <Section title={t("browser.dev.responseHeaders")} rows={detail.responseHeaders} empty={isApi(detail) ? undefined : t("browser.dev.headersOnlyApi")} />
            <Section title={t("browser.dev.requestHeaders")} rows={detail.requestHeaders} empty={isApi(detail) ? undefined : t("browser.dev.headersOnlyApi")} />
          </>
        ) : body ? (
          <pre className="select-text whitespace-pre-wrap break-all font-mono text-[11.5px] text-[var(--cf-text)]">{pretty(body)}</pre>
        ) : (
          <p className="text-[var(--cf-text-faint)]">{isApi(detail) ? t("browser.dev.noBody") : t("browser.dev.headersOnlyApi")}</p>
        )}
      </div>
    </div>
  );
}

function pretty(body: string): string {
  const trimmed = body.trimStart();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      return JSON.stringify(JSON.parse(body), null, 2);
    } catch {
      return body;
    }
  }
  return body;
}

function Section({ title, rows, empty }: { title: string; rows?: Record<string, string>; empty?: string }) {
  const entries = Object.entries(rows ?? {});
  return (
    <section className="mb-3">
      <h4 className="mb-1 text-[10.5px] font-semibold uppercase tracking-wide text-[var(--cf-text-faint)]">{title}</h4>
      {entries.length === 0 ? (
        <p className="text-[var(--cf-text-faint)]">{empty ?? "—"}</p>
      ) : (
        <dl className="grid grid-cols-[minmax(110px,auto)_1fr] gap-x-3 gap-y-0.5">
          {entries.map(([name, value]) => (
            <div key={name} className="contents">
              <dt className="font-mono text-[var(--cf-text-muted)]">{name}</dt>
              <dd className="select-text break-all font-mono text-[var(--cf-text)]">{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

function ConsoleList({ entries }: { entries: DevConsoleEntry[] }) {
  const t = useT();
  const end = useRef<HTMLDivElement | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = box.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 40) end.current?.scrollIntoView({ block: "end" });
  }, [entries.length]);
  if (entries.length === 0) return <Empty text={t("browser.dev.noConsole")} />;
  return (
    <div ref={box} className="min-w-0 flex-1 overflow-auto font-mono text-[11.5px]">
      {entries.map((entry) => {
        const tone =
          entry.level === "error"
            ? "bg-[color-mix(in_oklab,var(--cf-danger)_8%,transparent)] text-[var(--cf-danger)]"
            : entry.level === "warn"
              ? "bg-[color-mix(in_oklab,var(--cf-warning)_9%,transparent)] text-[var(--cf-warning)]"
              : entry.level === "navigation"
                ? "text-[var(--cf-blue)]"
                : "text-[var(--cf-text)]";
        const Icon = entry.level === "error" ? CircleX : entry.level === "warn" ? AlertTriangle : entry.level === "navigation" ? Navigation : Info;
        return (
          <div key={entry.key} className={`flex gap-2 border-b border-[var(--cf-border)] px-3 py-[3px] ${tone}`}>
            <Icon size={12} className="mt-[2px] shrink-0 opacity-80" />
            <span className="min-w-0 flex-1 select-text whitespace-pre-wrap break-words">{entry.text}</span>
            <span className="shrink-0 tabular-nums text-[var(--cf-text-faint)]">{new Date(entry.at).toLocaleTimeString()}</span>
          </div>
        );
      })}
      <div ref={end} />
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return <div className="flex flex-1 items-center justify-center p-4 text-center text-[12px] text-[var(--cf-text-faint)]">{text}</div>;
}
