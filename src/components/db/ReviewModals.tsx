import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, ArrowRight, Loader2, PencilLine, TerminalSquare } from "lucide-react";
import { ApiModal, GhostButton } from "../api/ApiModal";
import { buttonClass } from "../common/Button";
import { Segmented } from "../common/Segmented";
import { EnvironmentChip, useConnectionEnvironment } from "./EnvironmentChip";
import { beginStatement } from "../../lib/db/affectedRows";
import { stagedChanges, type StagedCell, type StagedChange } from "../../lib/db/stagedChanges";
import { shortValue } from "../../lib/db/valueFilter";
import { dbCancel, dbPreviewEdits } from "../../lib/tauri/dbCommands";
import {
  buildEdits,
  countAffected,
  hasPrimaryKey,
  newRunId,
  pendingCount,
  transactionKey,
  useDbStore,
  type DbConsoleTab,
  type DbDataTab,
} from "../../state/dbStore";
import type { DbModal } from "../../state/dbModalStore";
import { useT } from "../../state/languageStore";
import { engineInfo } from "../../types/database";

/** Which server this is about, in the header of both questions. */
function Where({ connectionId }: { connectionId: string }) {
  const name = useDbStore((s) => s.connections.find((c) => c.id === connectionId)?.name ?? "");
  const environment = useConnectionEnvironment(connectionId);
  return (
    <span className="mr-1 flex min-w-0 items-center gap-1.5 text-[12px] text-[var(--cf-text-muted)]">
      <span className="max-w-[180px] truncate" title={name}>
        {name}
      </span>
      <EnvironmentChip environment={environment} />
    </span>
  );
}

/** Rows drawn before the list says how many more there are: past this nobody is reading them. */
const LISTED = 200;

/**
 * What a batch of staged edits is about to do, before it does it: every value as it is and as it
 * will be, or the exact statements — the ones the backend builds for the write itself.
 */
export function ChangesModal({ modal, onClose }: { modal: Extract<DbModal, { kind: "preview" }>; onClose: () => void }) {
  const t = useT();
  const tab = useDbStore((s) => s.tabs.find((entry) => entry.id === modal.tabId));
  if (tab?.kind !== "data") return null;
  return <Changes tab={tab} modal={modal} onClose={onClose} t={t} />;
}

function Changes({
  tab,
  modal,
  onClose,
  t,
}: {
  tab: DbDataTab;
  modal: Extract<DbModal, { kind: "preview" }>;
  onClose: () => void;
  t: ReturnType<typeof useT>;
}) {
  const [view, setView] = useState<"changes" | "sql">("changes");
  const [saving, setSaving] = useState(false);
  const [sql, setSql] = useState<{ statements: string[] | null; error: string | null }>({ statements: null, error: null });
  const changes = useMemo(() => stagedChanges(tab), [tab]);
  const isSql = useDbStore((s) => {
    const kind = s.connections.find((c) => c.id === tab.connectionId)?.kind;
    return kind ? engineInfo(kind).sql : true;
  });

  useEffect(() => {
    let live = true;
    dbPreviewEdits(tab.connectionId, tab.node, buildEdits(tab))
      .then((statements) => live && setSql({ statements, error: null }))
      .catch((e) => live && setSql({ statements: null, error: String(e) }));
    return () => {
      live = false;
    };
  }, [tab.connectionId, tab.node, tab.pending, tab.deleted, tab.inserted, tab.replaced, tab.insertedDocs]);

  const text = (sql.statements ?? []).map((statement) => (isSql ? `${statement.replace(/;\s*$/, "")};` : statement)).join("\n");
  const apply = async () => {
    setSaving(true);
    const saved = await useDbStore.getState().applyEdits(tab.id, modal.reload !== false);
    setSaving(false);
    // On an error the edits are still staged and so is this list: the message says which one it was.
    if (!saved) return;
    modal.onDone?.(true);
    onClose();
  };

  const count = pendingCount(tab);
  return (
    <ApiModal
      icon={PencilLine}
      title={count === 1 ? t("db.changesTitleOne") : t("db.changesTitle", { n: String(count) })}
      subtitle={tab.name}
      width="max-w-2xl"
      busy={saving}
      onClose={onClose}
      toolbar={
        <>
          <Where connectionId={tab.connectionId} />
          <Segmented
            size="sm"
            layoutId="cf-db-changes-view"
            value={view}
            onChange={(next) => setView(next as "changes" | "sql")}
            options={[
              { value: "changes", label: t("db.changesView") },
              { value: "sql", label: isSql ? "SQL" : t("db.changesStatements") },
            ]}
          />
        </>
      }
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          {text && <GhostButton onClick={() => void navigator.clipboard.writeText(text)}>{isSql ? t("db.copySql") : t("db.copy")}</GhostButton>}
          <span className="flex-1" />
          <GhostButton onClick={onClose} disabled={saving}>
            {t("common.cancel")}
          </GhostButton>
          <button type="button" autoFocus onClick={() => void apply()} disabled={saving || changes.length === 0} className={buttonClass({ variant: "primary" })}>
            {saving && <Loader2 size={13} className="animate-spin" />}
            {t("db.apply")}
          </button>
        </div>
      }
    >
      <div className="min-h-0 flex-1 space-y-2 overflow-auto p-4">
        {tab.columns.length > 0 && !hasPrimaryKey(tab) && (
          <p className="flex items-start gap-2 text-[12px] leading-snug text-[var(--cf-text)]">
            <AlertTriangle size={14} className="mt-px shrink-0 text-[var(--cf-warning)]" />
            {t("db.noPrimaryKeyWarning")}
          </p>
        )}
        {view === "sql" ? (
          sql.error ? (
            <p className="whitespace-pre-wrap break-words text-[12px] text-[var(--cf-danger)]">{sql.error}</p>
          ) : sql.statements === null ? (
            <p className="flex items-center gap-2 text-[12px] text-[var(--cf-text-muted)]">
              <Loader2 size={13} className="animate-spin" />
              {t("db.loading")}
            </p>
          ) : (
            <pre className="whitespace-pre-wrap break-words rounded-lg border border-[var(--cf-border)] bg-[var(--cf-sunken)] px-3 py-2.5 font-mono text-[12px] leading-[1.6] text-[var(--cf-text)]">
              {text}
            </pre>
          )
        ) : (
          <>
            {changes.slice(0, LISTED).map((change, index) => (
              <Change key={index} change={change} t={t} />
            ))}
            {changes.length > LISTED && (
              <p className="text-[12px] text-[var(--cf-text-muted)]">{t("db.changesMore", { n: String(changes.length - LISTED) })}</p>
            )}
          </>
        )}
        <p className="pt-1 text-[12px] leading-snug text-[var(--cf-text-muted)]">{t(isSql ? "db.applySubtitle" : "db.applySubtitleEach")}</p>
      </div>
    </ApiModal>
  );
}

function Value({ value, tone }: { value: string | null; tone: "before" | "after" }) {
  return (
    <span
      title={value ?? "NULL"}
      className={`min-w-0 break-words font-mono text-[12px] ${value === null ? "italic" : ""} ${
        tone === "before" ? "text-[var(--cf-text-muted)] line-through decoration-[var(--cf-text-faint)]" : "text-[var(--cf-text)]"
      }`}
    >
      {shortValue(value, 160)}
    </span>
  );
}

function Change({ change, t }: { change: StagedChange; t: ReturnType<typeof useT> }) {
  const tone =
    change.kind === "delete" ? "var(--cf-danger)" : change.kind === "insert" ? "var(--cf-success)" : "var(--cf-warning)";
  // A deleted or a new row is told by a few of its values, not by a list of every column.
  const plain = change.kind === "update" ? [] : change.cells.slice(0, 6);
  return (
    <div className="rounded-lg border border-[var(--cf-border)] bg-[var(--cf-sunken)] px-3 py-2">
      <p className="flex items-center gap-2 text-[12px]">
        <span className="font-semibold" style={{ color: `color-mix(in oklab, ${tone} 75%, var(--cf-text))` }}>
          {t(`db.change.${change.kind}`)}
        </span>
        {change.row && <span className="min-w-0 truncate font-mono text-[var(--cf-text-muted)]">{change.row}</span>}
      </p>
      {change.kind === "update" && change.cells.length > 0 && (
        <div className="mt-1.5 grid grid-cols-[minmax(80px,auto)_minmax(0,1fr)] gap-x-3 gap-y-1">
          {change.cells.map((cell) => (
            <CellLine key={cell.column} cell={cell} />
          ))}
        </div>
      )}
      {plain.length > 0 && (
        <p className="mt-1 break-words text-[12px] text-[var(--cf-text-muted)]">
          {plain.map((cell, index) => (
            <span key={cell.column}>
              {index > 0 && " · "}
              {cell.column} <span className="font-mono text-[var(--cf-text)]">{shortValue(change.kind === "delete" ? cell.before : cell.after, 60)}</span>
            </span>
          ))}
          {change.cells.length > plain.length && " …"}
        </p>
      )}
      {change.document && (
        <div className={`mt-1.5 grid gap-2 ${change.document.before === null ? "" : "sm:grid-cols-2"}`}>
          {[change.document.before, change.document.after].map(
            (text, index) =>
              text !== null && (
                <pre
                  key={index}
                  className={`max-h-48 overflow-auto whitespace-pre-wrap break-words font-mono text-[11.5px] leading-[1.5] ${
                    index === 0 ? "text-[var(--cf-text-muted)]" : "text-[var(--cf-text)]"
                  }`}
                >
                  {text}
                </pre>
              ),
          )}
        </div>
      )}
    </div>
  );
}

function CellLine({ cell }: { cell: StagedCell }) {
  return (
    <>
      <span className="truncate text-[12px] text-[var(--cf-text-muted)]" title={cell.column}>
        {cell.column}
      </span>
      <span className="flex min-w-0 flex-wrap items-baseline gap-1.5">
        <Value value={cell.before} tone="before" />
        <ArrowRight size={11} className="shrink-0 self-center text-[var(--cf-text-faint)]" />
        <Value value={cell.after} tone="after" />
      </span>
    </>
  );
}

/**
 * The question before a console statement that writes on production, or that has no `WHERE`: the
 * statement itself and how many rows it would change, counted with a read of its own.
 */
export function ConfirmRunModal({ modal, onClose }: { modal: Extract<DbModal, { kind: "confirmRun" }>; onClose: () => void }) {
  const t = useT();
  const tab = useDbStore((s) => s.tabs.find((entry) => entry.id === modal.tabId)) as DbConsoleTab | undefined;
  const connection = useDbStore((s) => s.connections.find((c) => c.id === tab?.connectionId));
  const [rows, setRows] = useState<number | "counting" | null>("counting");
  const danger = modal.unguarded.length > 0;

  useEffect(() => {
    const store = useDbStore.getState();
    const target = store.tabs.find((entry) => entry.id === modal.tabId);
    const kind = store.connections.find((c) => c.id === target?.connectionId)?.kind;
    // Not while the console holds a transaction open: the count runs on another session, which
    // wouldn't see its rows and could sit waiting on its locks.
    if (target?.kind !== "console" || !kind || !engineInfo(kind).sql || (store.transactions[transactionKey(target)] ?? "none") !== "none") {
      setRows(null);
      return;
    }
    let live = true;
    let done = false;
    const runId = newRunId();
    countAffected(target, modal.statement, runId)
      .then((count) => live && setRows(count))
      .catch(() => live && setRows(null))
      .finally(() => {
        done = true;
      });
    return () => {
      live = false;
      if (!done) void dbCancel(runId).catch(() => {});
    };
  }, [modal]);

  const answer = (value: "run" | "hold") => {
    modal.onAnswer(value);
    onClose();
  };
  const counted = typeof rows === "number";
  if (!tab || !connection) return null;
  return (
    <ApiModal
      icon={TerminalSquare}
      title={
        counted
          ? rows === 1
            ? t("db.confirmRunRow")
            : t("db.confirmRunRows", { n: rows.toLocaleString() })
          : t("db.confirmRunTitle")
      }
      subtitle={rows === "counting" ? t("db.confirmRunCounting") : counted ? t("db.confirmRunCounted") : t("db.confirmRunUnknown")}
      width="max-w-xl"
      onClose={onClose}
      toolbar={<Where connectionId={connection.id} />}
      footer={
        <div className="flex w-full flex-wrap items-center justify-end gap-2">
          <button type="button" autoFocus={danger} onClick={onClose} className={buttonClass({ variant: "ghost" })}>
            {t("common.cancel")}
          </button>
          {modal.canHold && beginStatement(connection.kind) && (
            <button type="button" onClick={() => answer("hold")} title={t("db.confirmRunHoldHint")} className={buttonClass({ variant: "secondary" })}>
              {t("db.confirmRunHold")}
            </button>
          )}
          <button type="button" autoFocus={!danger} onClick={() => answer("run")} className={buttonClass({ variant: danger ? "danger" : "primary" })}>
            {t("db.confirmRunNow")}
          </button>
        </div>
      }
    >
      <div className="min-h-0 flex-1 space-y-3 overflow-auto p-4">
        {danger && (
          <p className="flex items-start gap-2 text-[12.5px] leading-snug text-[var(--cf-text)]">
            <AlertTriangle size={14} className="mt-0.5 shrink-0 text-[var(--cf-danger)]" />
            {t("db.confirmRunNoWhere")}
          </p>
        )}
        <pre className="max-h-[40vh] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-[var(--cf-border)] bg-[var(--cf-sunken)] px-3 py-2.5 font-mono text-[12px] leading-[1.6] text-[var(--cf-text)]">
          {modal.statement}
        </pre>
        {modal.canHold && <p className="text-[12px] leading-snug text-[var(--cf-text-muted)]">{t("db.confirmRunHoldHint")}</p>}
      </div>
    </ApiModal>
  );
}
