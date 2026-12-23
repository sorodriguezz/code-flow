import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MutableRefObject, type ReactNode } from "react";
import { Columns3, Loader2 } from "lucide-react";
import { buttonClass } from "../common/Button";
import { rowClass, sectionLabelClass } from "../common/recipes";
import { EngineBadge } from "./DbLogo";
import { EnvironmentChip, useConnectionEnvironment } from "./EnvironmentChip";
import { nodeIcon } from "./dbChrome";
import { driverEngineInfo, effectiveDriver, rowDriverId } from "../../lib/db/drivers";
import { matchAt, rankMatches, type SearchSection } from "../../lib/db/explorerSearch";
import { forgetIndex, indexColumns, indexConnection, type FoundColumn, type FoundObject } from "../../lib/db/objectSearch";
import { openConsoleOn, useDbStore } from "../../state/dbStore";
import { useDriverStore } from "../../state/driverStore";
import { useT } from "../../state/languageStore";
import type { DbConnectionRow, DbNodeRef } from "../../types/database";

const LIMIT: Record<SearchSection, number> = { connections: 20, tables: 60, columns: 60, routines: 40 };

type Hit =
  | { kind: "connection"; text: string; row: DbConnectionRow }
  | { kind: "object"; text: string; object: FoundObject }
  | { kind: "column"; text: string; column: FoundColumn };

const refOf = (object: FoundObject): DbNodeRef => ({ kind: object.kind, database: object.database, schema: object.schema, name: object.name });

/**
 * The explorer's search: connections, tables and views, columns and routines of every connected
 * server — not only what the tree has open. What is not connected is named at the end, with the
 * button that connects it, instead of being missing without a word.
 */
export function ExplorerSearch({
  query,
  keys,
  onOpened,
}: {
  query: string;
  /** Filled with what ↑, ↓ and Enter do, for the search box that has the focus. */
  keys: MutableRefObject<((e: KeyboardEvent) => void) | null>;
  onOpened?: () => void;
}) {
  const t = useT();
  const connections = useDbStore((s) => s.connections);
  const connected = useDbStore((s) => s.connected);
  const connecting = useDbStore((s) => s.connecting);
  const children = useDbStore((s) => s.children);
  const [objects, setObjects] = useState<Record<string, FoundObject[]>>({});
  const [columns, setColumns] = useState<Record<string, FoundColumn[]>>({});
  const [reading, setReading] = useState(0);
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);

  const live = useMemo(() => connections.filter((c) => connected.includes(c.id)).map((c) => c.id), [connections, connected]);
  const liveKey = live.join("|");
  // One letter matches nearly every column of a server: they are read from the second one on.
  const wantsColumns = query.trim().length >= 2;
  useEffect(() => {
    let alive = true;
    const run = <T,>(work: Promise<T>, keep: (value: T) => void) => {
      setReading((n) => n + 1);
      void work
        .then((value) => alive && keep(value))
        .catch(() => {})
        .finally(() => alive && setReading((n) => n - 1));
    };
    setReading(0);
    for (const id of live) {
      run(indexConnection(id), (found) => setObjects((current) => ({ ...current, [id]: found })));
      if (wantsColumns) run(indexColumns(id), (found) => setColumns((current) => ({ ...current, [id]: found })));
    }
    return () => {
      alive = false;
    };
  }, [liveKey, wantsColumns]);

  const sections = useMemo(() => {
    const order = new Map(connections.map((row) => [row.id, row]));
    const all = live.flatMap((id) => objects[id] ?? []);
    // What the tree already has open counts too: it is there before the catalog finishes reading.
    const seen = new Set(all.map((object) => `${object.connectionId}|${object.schema ?? object.database}|${object.name}`));
    for (const [key, nodes] of Object.entries(children)) {
      const connectionId = key.split("|")[0];
      if (!order.has(connectionId)) continue;
      for (const node of nodes) {
        if (node.kind !== "table" && node.kind !== "view" && node.kind !== "collection") continue;
        const id = `${connectionId}|${node.schema ?? node.database}|${node.name}`;
        if (seen.has(id)) continue;
        seen.add(id);
        all.push({ connectionId, database: node.database, schema: node.schema, name: node.name, kind: node.kind });
      }
    }
    const isRoutine = (object: FoundObject) => object.kind === "routine" || object.kind === "sequence";
    const asObject = (object: FoundObject): Hit => ({ kind: "object", text: object.name, object });
    const found: { id: SearchSection; items: Hit[]; total: number }[] = [
      { id: "connections", ...rankMatches(connections.map((row): Hit => ({ kind: "connection", text: row.name, row })), query, LIMIT.connections) },
      { id: "tables", ...rankMatches(all.filter((object) => !isRoutine(object)).map(asObject), query, LIMIT.tables) },
      {
        id: "columns",
        ...rankMatches(
          wantsColumns ? live.flatMap((id) => columns[id] ?? []).map((column): Hit => ({ kind: "column", text: column.column, column })) : [],
          query,
          LIMIT.columns,
        ),
      },
      { id: "routines", ...rankMatches(all.filter(isRoutine).map(asObject), query, LIMIT.routines) },
    ];
    return found.filter((section) => section.items.length > 0);
  }, [connections, live, objects, columns, children, query, wantsColumns]);

  const flat = useMemo(() => sections.flatMap((section) => section.items), [sections]);
  const current = Math.min(active, flat.length - 1);
  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    list.current?.querySelector(`[data-hit="${current}"]`)?.scrollIntoView({ block: "nearest" });
  }, [current]);

  const open = (hit: Hit) => {
    const store = useDbStore.getState();
    if (hit.kind === "connection") openConsoleOn(hit.row.id);
    else if (hit.kind === "column") store.openData(hit.column.connectionId, refOf(hit.column), hit.column.name, "", hit.column.column);
    else if (hit.object.kind === "routine" || hit.object.kind === "sequence") {
      void store.openDdl(hit.object.connectionId, refOf(hit.object), hit.object.name);
    } else store.openData(hit.object.connectionId, refOf(hit.object), hit.object.name);
    onOpened?.();
  };

  keys.current = (e) => {
    // An IME is choosing a candidate with these same keys.
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setActive(Math.max(0, Math.min(flat.length - 1, current + (e.key === "ArrowDown" ? 1 : -1))));
    } else if (e.key === "Enter" && flat[current]) {
      e.preventDefault();
      open(flat[current]);
    }
  };

  const away = connections.filter((row) => !connected.includes(row.id));
  const joining = away.some((row) => connecting.includes(row.id));
  const connectAll = async () => {
    // One at a time: several sign-in windows at once is how the wrong password lands in the wrong one.
    for (const row of away) {
      forgetIndex(row.id);
      await useDbStore.getState().connect(row.id);
    }
  };

  let index = -1;
  return (
    <div ref={list} className="min-h-0 flex-1 overflow-auto px-2 pb-2.5">
      {sections.map((section) => (
        <div key={section.id} role="group" aria-label={t(`db.search.${section.id}`)}>
          <div className={sectionLabelClass}>
            <span className="min-w-0 flex-1 truncate">{t(`db.search.${section.id}`)}</span>
            <span className="shrink-0 font-medium tabular-nums">
              {section.total > section.items.length ? `${section.items.length} / ${section.total.toLocaleString()}` : section.total}
            </span>
          </div>
          {section.items.map((hit) => {
            index += 1;
            const at = index;
            return (
              <HitRow key={`${section.id}-${at}`} hit={hit} at={at} active={at === current} query={query} connections={connections} onOpen={() => open(hit)} />
            );
          })}
        </div>
      ))}
      {flat.length === 0 && reading === 0 && (
        <p className="px-4 py-4 text-center text-[12px] text-[var(--cf-text-faint)]">{t("db.searchNothing")}</p>
      )}
      {reading > 0 && (
        <p className="flex items-center gap-2 px-2 py-2 text-[12px] text-[var(--cf-text-faint)]">
          <Loader2 size={12} className="animate-spin" />
          {t("db.searchReading")}
        </p>
      )}
      {away.length > 0 && (
        <div className="mt-1 border-t border-[var(--cf-border)] px-2 pt-2 text-[12px] leading-snug text-[var(--cf-text-muted)]">
          <p className="break-words">
            {t("db.searchAway", {
              names: away.slice(0, 4).map((row) => row.name).join(", ") + (away.length > 4 ? ` +${away.length - 4}` : ""),
            })}
          </p>
          <button type="button" disabled={joining} onClick={() => void connectAll()} className={buttonClass({ variant: "secondary", size: "sm", className: "mt-1.5" })}>
            {joining && <Loader2 size={12} className="animate-spin" />}
            {t("db.searchConnect")}
          </button>
        </div>
      )}
    </div>
  );
}

function Highlighted({ text, query }: { text: string; query: string }): ReactNode {
  const at = matchAt(text, query);
  const size = query.trim().length;
  if (at < 0 || size === 0) return text;
  return (
    <>
      {text.slice(0, at)}
      <mark className="rounded-[2px] bg-[color-mix(in_oklab,var(--cf-warning)_35%,transparent)] text-inherit">{text.slice(at, at + size)}</mark>
      {text.slice(at + size)}
    </>
  );
}

function HitRow({
  hit,
  at,
  active,
  query,
  connections,
  onOpen,
}: {
  hit: Hit;
  at: number;
  active: boolean;
  query: string;
  connections: DbConnectionRow[];
  onOpen: () => void;
}) {
  const driverSettings = useDriverStore((s) => s.settings);
  const connectionId = hit.kind === "connection" ? hit.row.id : hit.kind === "column" ? hit.column.connectionId : hit.object.connectionId;
  const environment = useConnectionEnvironment(connectionId);
  const row = connections.find((c) => c.id === connectionId);
  const place = hit.kind === "connection" ? null : hit.kind === "column" ? hit.column : hit.object;
  const path = place
    ? [row?.name, hit.kind === "column" ? null : place.database, place.schema !== place.database ? place.schema : null, hit.kind === "column" ? place.name : null]
        .filter(Boolean)
        .join(" / ")
    : "";
  const driver = row ? effectiveDriver(rowDriverId(row), driverSettings) : null;
  const Icon = hit.kind === "column" ? Columns3 : hit.kind === "object" ? nodeIcon(hit.object.kind) : null;
  return (
    <button type="button" data-hit={at} onClick={onOpen} title={[path, hit.text].filter(Boolean).join(" / ")} className={rowClass(active, "py-1.5")}>
      {Icon ? (
        <Icon size={14} className="shrink-0 text-[var(--cf-text-faint)]" />
      ) : (
        row && <EngineBadge kind={row.kind} driver={driver} label={driverEngineInfo(driver, row.kind).label} size={14} />
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] text-[var(--cf-text)]">
          <Highlighted text={hit.text} query={query} />
          {hit.kind === "column" && <span className="ml-1.5 text-[11px] text-[var(--cf-text-faint)]">{hit.column.type}</span>}
        </span>
        {path && <span className="block truncate text-[11px] text-[var(--cf-text-faint)]">{path}</span>}
      </span>
      <EnvironmentChip environment={environment} />
    </button>
  );
}
