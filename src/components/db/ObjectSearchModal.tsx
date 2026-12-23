import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2, Search } from "lucide-react";
import { nodeIcon } from "./dbChrome";
import { useDbStore } from "../../state/dbStore";
import { useT } from "../../state/languageStore";
import { indexConnection, score, type FoundObject } from "../../lib/db/objectSearch";
import { type DbNodeRef } from "../../types/database";

/**
 * Go to any table, view, collection or routine of the connected servers by typing part of its name —
 * the explorer's own search only looks at what is already expanded.
 */
export function ObjectSearchModal({ onClose }: { onClose: () => void }) {
  const t = useT();
  const connected = useDbStore((s) => s.connected);
  const connections = useDbStore((s) => s.connections);
  const [query, setQuery] = useState("");
  const [objects, setObjects] = useState<FoundObject[]>([]);
  const [pending, setPending] = useState(0);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    input.current?.focus();
    const ids = connected.filter((id) => connections.some((c) => c.id === id));
    setPending(ids.length);
    let alive = true;
    for (const id of ids) {
      void indexConnection(id)
        .then((found) => {
          if (alive) setObjects((current) => [...current.filter((o) => o.connectionId !== id), ...found]);
        })
        .catch(() => {})
        .finally(() => alive && setPending((n) => n - 1));
    }
    return () => {
      alive = false;
    };
    // Read once per opening: the index is what the dialog was opened against.
  }, []);

  const results = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return objects.slice(0, 100);
    return objects
      .map((object) => ({ object, score: score(object.name, needle) }))
      .filter((entry): entry is { object: FoundObject; score: number } => entry.score !== null)
      .sort((a, b) => a.score - b.score)
      .slice(0, 100)
      .map((entry) => entry.object);
  }, [objects, query]);

  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const open = (object: FoundObject) => {
    const store = useDbStore.getState();
    const node: DbNodeRef = { kind: object.kind, database: object.database, schema: object.schema, name: object.name };
    if (object.kind === "routine" || object.kind === "sequence") void store.openDdl(object.connectionId, node, object.name);
    else store.openData(object.connectionId, node, object.name);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-start justify-center bg-black/30 pt-[12vh]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[60vh] w-[min(640px,calc(100vw-32px))] flex-col overflow-hidden rounded-xl border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] shadow-[var(--cf-shadow)]">
        <div className="flex items-center gap-2 border-b border-[var(--cf-border)] px-3 py-2">
          <Search size={14} className="text-[var(--cf-text-muted)]" />
          <input
            ref={input}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("db.objectSearchPlaceholder")}
            spellCheck={false}
            className="min-w-0 flex-1 bg-transparent text-[13px] text-[var(--cf-text)] outline-none placeholder:text-[var(--cf-text-muted)]"
            onKeyDown={(e) => {
              if (e.key === "Escape") onClose();
              else if (e.key === "ArrowDown") {
                e.preventDefault();
                setActive((n) => Math.min(results.length - 1, n + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive((n) => Math.max(0, n - 1));
              } else if (e.key === "Enter" && results[active]) {
                e.preventDefault();
                open(results[active]);
              }
            }}
          />
          {pending > 0 && <Loader2 size={13} className="animate-spin text-[var(--cf-text-muted)]" />}
        </div>
        <div ref={list} className="min-h-0 flex-1 overflow-auto py-1">
          {connected.length === 0 ? (
            <p className="px-3 py-3 text-[12px] text-[var(--cf-text-muted)]">{t("db.objectSearchNoConnections")}</p>
          ) : results.length === 0 && pending === 0 ? (
            <p className="px-3 py-3 text-[12px] text-[var(--cf-text-muted)]">{t("db.noMatches")}</p>
          ) : (
            results.map((object, index) => {
              const Icon = nodeIcon(object.kind);
              const connection = connections.find((c) => c.id === object.connectionId);
              return (
                <button
                  key={`${object.connectionId}|${object.database}|${object.schema}|${object.kind}|${object.name}`}
                  data-index={index}
                  type="button"
                  onMouseEnter={() => setActive(index)}
                  onClick={() => open(object)}
                  className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-[12.5px] ${
                    index === active ? "bg-[var(--cf-accent-soft)]" : ""
                  }`}
                >
                  <Icon size={13} className="shrink-0 text-[var(--cf-text-muted)]" />
                  <span className="min-w-0 truncate text-[var(--cf-text)]">{object.name}</span>
                  <span className="ml-auto min-w-0 shrink truncate text-[11px] text-[var(--cf-text-faint)]">
                    {[connection?.name, object.database, object.schema !== object.database ? object.schema : null]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </button>
              );
            })
          )}
        </div>
        <div className="border-t border-[var(--cf-border)] px-3 py-1 text-[10.5px] text-[var(--cf-text-faint)]">
          {t("db.objectSearchHint", { n: String(objects.length) })}
        </div>
      </div>
    </div>
  );
}
