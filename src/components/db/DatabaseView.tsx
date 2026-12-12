import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ChevronUp,
  Copy,
  Database,
  FileCode2,
  LayoutList,
  Loader2,
  Network,
  Plus,
  Settings2,
  Table2,
  X,
} from "lucide-react";
import { ApiModal, GhostButton, PrimaryButton } from "../api/ApiModal";
import { buttonClass, iconButtonClass, Kbd } from "../common/Button";
import { docStripClass, docTabClass } from "../common/recipes";
import { Segmented } from "../common/Segmented";
import { Tooltip } from "../common/Tooltip";
import { HostKeyDialog } from "../common/HostKeyDialog";
import { DbExplorer } from "./DbExplorer";
import { DataFilesPanel } from "./datafiles/DataFilesPanel";
import { SqlConsolePanel } from "./SqlConsolePanel";
import { useDbModelSweep } from "./DocumentsView";
import { DataTabPanel } from "./DataTabPanel";
import { RecordsModal } from "./RecordsModal";
import { DdlPanel } from "./DdlPanel";
import { DocumentEditorModal } from "./DocumentEditorModal";
import { DiagramPanel } from "./DiagramPanel";
import { SchemaPanel } from "./SchemaPanel";
import { ConnectionModal } from "./ConnectionModal";
import { ImportConnectionDialog, ShareConnectionDialog } from "./ConnectionShareDialogs";
import { ImportCsvModal } from "./ImportCsvModal";
import { ParamsModal, SnippetsModal } from "./ConsoleModals";
import { SessionsModal } from "./SessionsModal";
import { ObjectSearchModal } from "./ObjectSearchModal";
import { TableDesignerModal } from "./TableDesignerModal";
import { BackupModal } from "./BackupModal";
import { FakeDataModal } from "./FakeDataModal";
import { SchemaCompareModal } from "./SchemaCompareModal";
import { ObjectFilterModal } from "./TableFilterModal";
import { DriverMenu, menuAnchor } from "./DriverMenu";
import { DriverDownloadDialog } from "./DriverDownloadDialog";
import { CARD, ToolbarButton, nodeIcon } from "./dbChrome";
import { EngineBadge } from "./DbLogo";
import {
  ensureDbStoreLoaded,
  parseSpec,
  pendingCount,
  transactionKey,
  useDbStore,
  type DbTab,
} from "../../state/dbStore";
import { useDbModalStore } from "../../state/dbModalStore";
import { useUiStore } from "../../state/uiStore";
import { DRAG_THRESHOLD, preventMiddleClickAutoscroll, setDragCursor } from "../../lib/pointerDrag";
import { useRowHoverStore } from "../../state/rowHoverStore";
import { useShortcutChord } from "../../lib/useShortcutHint";
import { useShortcutHandlers } from "../../lib/shortcutHandlers";
import { cycleId } from "./shortcutTargets";
import { confirmAction } from "../../state/confirmStore";
import { translate, useT } from "../../state/languageStore";
import { decodeBinary, extensionFor, hexDump, imageType, toBase64 } from "../../lib/db/binaryValue";
import { apiSaveBinaryFile } from "../../lib/tauri/apiCommands";
import { useToastStore } from "../../state/toastStore";
import { recordModel } from "../../lib/db/engineModel";
import { ENVIRONMENT_COLOR, type DbKind } from "../../types/database";
import { driverEngineInfo, effectiveDriver, rowDriverId } from "../../lib/db/drivers";
import { useDriverStore } from "../../state/driverStore";

/**
 * The database workspace's shell: explorer, tab strip, and whichever panel the active tab wants.
 *
 * It lives inside the API view rather than as a main tab of its own, because both are
 * **workspace-scoped**: a collection describes a service and a connection describes that service's
 * database, and neither changes when you click a different repository. Putting the database next to
 * Graph/Changes/Editor would imply it followed the repo — the same reason the API client isn't there
 * (see the note at the top of `TabBar`).
 */
export function DatabaseView() {
  const tabs = useDbStore((s) => s.tabs);
  const activeTabId = useDbStore((s) => s.activeTabId);
  // «Archivos de datos» takes the main area while its section is the one showing: files are not
  // connections, so they are not tabs among the connections' (see `DataFilesPanel`).
  const showingFiles = useDbStore((s) => s.section === "files");
  useDbModelSweep(useMemo(() => tabs.map((tab) => tab.id), [tabs]));
  const modal = useDbModalStore((s) => s.modal);
  const closeModal = useDbModalStore((s) => s.closeDbModal);
  const activeView = useUiStore((s) => s.activeView);
  const apiWorkspace = useUiStore((s) => s.apiWorkspace);

  useEffect(() => {
    void ensureDbStoreLoaded();
    // The drivers too: a connection made with a driver of the user's own is named and drawn from
    // its settings, and the explorer shows it before any dialog has had a reason to read them.
    void useDriverStore.getState().load();
  }, []);

  // The backend owns the sessions and opens and closes them without asking: every command dials
  // lazily, and the idle sweep expires. `ensureDbStoreLoaded` can't re-read that — it short-circuits
  // on the workspace it already loaded — so the view asks directly whenever it comes back into
  // sight. Both directions of drift matter, and the awkward one is a live session drawn as
  // disconnected: the row's menu then offers *Connect*, and the command that would release the
  // session isn't reachable at all. (The hide/show cycle is covered separately, by the
  // `app:foreground` listener in `dbStore`.)
  useEffect(() => {
    if (activeView !== "api" || apiWorkspace !== "database") return;
    void useDbStore.getState().syncConnected();
  }, [activeView, apiWorkspace]);

  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? null;

  /**
   * ⌘W closes the tab on show, and ⌃Tab / ⌃⇧Tab walk the strip.
   *
   * ⌘W used to be a `window` listener here, and it never ran: `editor.closeTab` is a registered
   * command bound ahead of this lazily-mounted view, and the listener bailed on the
   * `defaultPrevented` the dispatcher left behind. A handler for the same command, tied to this
   * view's element, is asked first whenever the database is what is on screen — and declines (the
   * key goes on to the editor) when there is no tab to close or a dialog is in front of it.
   */
  const rootRef = useRef<HTMLDivElement>(null);
  const activeDbTab = (): DbTab | null => {
    if (useDbModalStore.getState().modal !== null) return null;
    const store = useDbStore.getState();
    // While «Archivos de datos» has the screen the tabs are out of sight: ⌘W must not close one.
    if (store.section === "files") return null;
    return store.tabs.find((entry) => entry.id === store.activeTabId) ?? null;
  };
  const cycleTab = (step: 1 | -1) => {
    const store = useDbStore.getState();
    if (store.section === "files") return false;
    const next = cycleId(store.tabs.map((tab) => tab.id), store.activeTabId, step);
    if (!next) return false;
    store.setActiveTab(next);
  };
  useShortcutHandlers(
    {
      "editor.closeTab": () => {
        const tab = activeDbTab();
        if (!tab) return false;
        void closeTabSafely(tab);
      },
      "db.nextTab": () => cycleTab(1),
      "db.prevTab": () => cycleTab(-1),
    },
    { root: rootRef },
  );

  return (
    <>
      <div ref={rootRef} className="flex min-h-0 flex-1 overflow-hidden">
        <DbExplorer />

        <div className={`flex min-w-0 flex-1 flex-col overflow-hidden ${CARD}`}>
          {tabs.length > 0 && !showingFiles && <DbTabStrip />}
          <div className="min-h-0 flex-1">
            {showingFiles ? (
              <DataFilesPanel />
            ) : activeTab === null ? (
              <DbEmptyState />
            ) : activeTab.kind === "console" ? (
              <SqlConsolePanel tab={activeTab} />
            ) : activeTab.kind === "data" ? (
              <DataTabPanel tab={activeTab} />
            ) : activeTab.kind === "diagram" ? (
              <DiagramPanel tab={activeTab} />
            ) : activeTab.kind === "schema" ? (
              <SchemaPanel tab={activeTab} />
            ) : (
              <DdlPanel tab={activeTab} />
            )}
          </div>
          <DbExportsBar />
          <SqlLogPanel />
        </div>
      </div>

      {(modal?.kind === "newConnection" ||
        modal?.kind === "connection" ||
        modal?.kind === "connections" ||
        modal?.kind === "drivers") && (
        <ConnectionModal
          connectionId={modal.kind === "connection" ? modal.connectionId : null}
          newDriver={modal.kind === "newConnection" ? modal.driver : null}
          newGroup={modal.kind === "newConnection" ? modal.group ?? "" : ""}
          initialDriver={modal.kind === "drivers" ? modal.driverId ?? "" : undefined}
          onClose={closeModal}
        />
      )}
      {modal?.kind === "shareConnection" && <ShareFromTree connectionId={modal.connectionId} onClose={closeModal} />}
      {modal?.kind === "importConnection" && (
        <ImportConnectionDialog
          // Keyed on the text so a second link opened from outside while this is up replaces it.
          key={modal.text ?? ""}
          initialText={modal.text}
          group={modal.group}
          onImported={(id) => useDbStore.getState().selectConnection(id)}
          onClose={closeModal}
        />
      )}
      {/* Outside the modal slot on purpose: it opens *over* the connection dialog, from a failed
          test, and that dialog has to still be there when the key is trusted and the test reruns. */}
      <HostKeyDialog />
      {/* The same, for "this driver's files aren't downloaded": the test that asked reruns once
          they are. */}
      <DriverDownloadDialog />
      {modal?.kind === "objectFilter" && (
        <ObjectFilterModal
          connectionId={modal.connectionId}
          target={modal.target}
          onClose={closeModal}
        />
      )}
      {modal?.kind === "cell" && <CellModal modal={modal} onClose={closeModal} />}
      {modal?.kind === "importCsv" && (
        <ImportCsvModal
          connectionId={modal.connectionId}
          node={modal.node}
          columns={(() => {
            const tab = tabs.find((entry) => entry.id === modal.tabId);
            return tab?.kind === "data" ? tab.columns : [];
          })()}
          onClose={closeModal}
          onImported={() => void useDbStore.getState().loadData(modal.tabId)}
        />
      )}
      {modal?.kind === "document" && (
        <DocumentEditorModal modal={modal} onClose={closeModal} />
      )}
      {modal?.kind === "records" && <RecordsModal modal={modal} onClose={closeModal} />}
      {modal?.kind === "preview" && <PreviewModal modal={modal} onClose={closeModal} />}
      {modal?.kind === "params" && <ParamsModal params={modal.params} onRun={modal.onRun} onClose={closeModal} />}
      {modal?.kind === "snippets" && <SnippetsModal draft={modal.draft} onClose={closeModal} />}
      {modal?.kind === "sessions" && (
        <SessionsModal connectionId={modal.connectionId} database={modal.database} onClose={closeModal} />
      )}
      {modal?.kind === "objectSearch" && <ObjectSearchModal onClose={closeModal} />}
      {modal?.kind === "tableDesigner" && (
        <TableDesignerModal connectionId={modal.connectionId} node={modal.node} onClose={closeModal} />
      )}
      {modal?.kind === "backup" && (
        <BackupModal
          connectionId={modal.connectionId}
          database={modal.database}
          kind={connectionKind(modal.connectionId)}
          mode={modal.mode}
          onClose={closeModal}
        />
      )}
      {modal?.kind === "fakeData" && (
        <FakeDataModal
          connectionId={modal.connectionId}
          node={modal.node}
          onClose={closeModal}
          onOpenInConsole={(sql) => {
            useDbStore
              .getState()
              .newConsole(modal.connectionId, modal.node.database ?? undefined, modal.node.schema ?? undefined, sql);
            closeModal();
          }}
        />
      )}
      {modal?.kind === "schemaCompare" && (
        <SchemaCompareModal
          initial={{ connectionId: modal.connectionId, database: modal.database, schema: modal.schema }}
          onClose={closeModal}
          onOpenInConsole={(connectionId, database, sql) => {
            useDbStore.getState().newConsole(connectionId, database ?? undefined, undefined, sql);
            closeModal();
          }}
        />
      )}
    </>
  );
}

/** A connection's engine, for the dialogs that take it as a prop. */
function connectionKind(connectionId: string): DbKind {
  return useDbStore.getState().connections.find((c) => c.id === connectionId)?.kind ?? "postgres";
}

/**
 * Closes a tab, asking first when doing so would lose something.
 *
 * A module function rather than a hook, because the tab strip, the keyboard shortcut and a middle
 * click all need it — hence `translate` instead of `useT`, which is the documented use for it.
 */
async function closeTabSafely(tab: DbTab) {
  const store = useDbStore.getState();
  // Staged edits exist nowhere but this tab: closing it is the one action that can silently discard
  // work the user can see on screen.
  if (tab.kind === "data") {
    const staged = pendingCount(tab);
    if (staged > 0) {
      const confirmed = await confirmAction(
        translate("db.discardEditsOnClose", { n: String(staged), name: tab.name }),
      );
      if (!confirmed) return;
    }
  }
  if (tab.kind === "console" && tab.dirty && tab.body.trim()) {
    if (!(await confirmAction(translate("db.closeDirtyConsole", { name: tab.name })))) return;
  }
  // The last console on a session that is inside a transaction: closing it would leave the
  // transaction — and whatever it has locked — open with nothing on screen to end it, and the idle
  // sweep deliberately never closes such a session. So the tab ends it on the way out.
  if (tab.kind === "console") {
    const key = transactionKey(tab);
    const open = store.transactions[key];
    const sharing = store.tabs.some(
      (other) => other.id !== tab.id && other.kind === "console" && transactionKey(other) === key,
    );
    if (open && open !== "none" && !sharing) {
      const confirmed = await confirmAction(
        translate("db.txOpenOnClose", { name: tab.name }),
        true,
        translate("db.txRollback"),
      );
      if (!confirmed) return;
      await store.endTransaction(tab.id, "rollback");
    }
  }
  store.closeTab(tab.id);
}

// ---------------------------------------------------------------------------
// Tab strip
// ---------------------------------------------------------------------------

function DbTabStrip() {
  const t = useT();
  const tabs = useDbStore((s) => s.tabs);
  const activeTabId = useDbStore((s) => s.activeTabId);
  const connections = useDbStore((s) => s.connections);
  const driverSettings = useDriverStore((s) => s.settings);
  const store = useDbStore.getState();

  // Which connection a tab belongs to is only ambiguous when more than one is open — and then it
  // is the most important thing on the tab, because `order_items` on staging and the same table on
  // production are the same string. So the name rides along only when it disambiguates something;
  // with a single connection it would be the same label repeated on every tab.
  const manyConnections = new Set(tabs.map((tab) => tab.connectionId)).size > 1;

  // Every tab the same width, the way a browser's are, rather than each one sized to its own name.
  // Table names run from `users` to `order_line_item_archive_2024`, and letting them set the
  // width means the strip's geometry changes every time you open one — the tab you were aiming for
  // has moved by the time you click. A fixed width costs a little space on the short names and buys
  // a strip whose positions hold still; the full name is in the tooltip either way. Two connections
  // put a second label on every tab, so the size that fits is a strip-wide answer, not a per-tab one.
  const width = manyConnections ? "w-[220px]" : "w-[180px]";

  // ── Reordering by drag, as the editor's strip does ────────────────────────────────────────
  // Pointer events by hand: Tauri's native drag handler swallows HTML5 drag-and-drop (see
  // `lib/pointerDrag`). Hover is tracked in JS for the same reason the editor's is — WebKit keeps
  // the hover flag on every tab a hand-rolled drag sweeps across (`rowHoverStore`).
  const stripRef = useRef<HTMLDivElement>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  /** Set when a press turned into a drag, so the click after `pointerup` doesn't select the tab. */
  const suppressClickRef = useRef(false);
  const [dragging, setDragging] = useState<{ id: string; x: number; y: number } | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
  const hoveredKey = useRowHoverStore((s) => s.key);

  /** The gap nearest the pointer: before the first tab whose midpoint is right of it, or the end. */
  const gapAt = (clientX: number): number => {
    const els = Array.from(stripRef.current?.querySelectorAll<HTMLElement>("[data-cf-dbtab]") ?? []);
    const index = els.findIndex((el) => {
      const rect = el.getBoundingClientRect();
      return clientX < rect.left + rect.width / 2;
    });
    return index < 0 ? els.length : index;
  };

  const beginDrag = (e: React.PointerEvent<HTMLDivElement>, tabId: string) => {
    // Left button only; the middle one closes a tab.
    if (e.button !== 0) return;
    const from = { x: e.clientX, y: e.clientY };
    let started = false;
    let gap: number | null = null;
    const onMove = (ev: PointerEvent) => {
      if (!started) {
        if (Math.hypot(ev.clientX - from.x, ev.clientY - from.y) < DRAG_THRESHOLD) return;
        started = true;
        suppressClickRef.current = true;
        setDragCursor(true);
        setDragging({ id: tabId, x: ev.clientX, y: ev.clientY });
      }
      // The label moves directly, not through state: a re-render per pointer move would stutter.
      if (ghostRef.current) ghostRef.current.style.transform = `translate(${ev.clientX + 12}px, ${ev.clientY + 12}px)`;
      // Only over the strip (with some slack above and below): let go elsewhere and nothing moves.
      const rect = stripRef.current?.getBoundingClientRect();
      const near = rect && ev.clientY >= rect.top - 24 && ev.clientY <= rect.bottom + 24;
      const next = near ? gapAt(ev.clientX) : null;
      if (next !== gap) {
        gap = next;
        setDropAt(next);
      }
    };
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      if (!started) return;
      setDragCursor(false);
      setDragging(null);
      setDropAt(null);
      // A cancelled gesture lands nowhere.
      if (ev.type === "pointerup" && gap !== null) useDbStore.getState().moveTab(tabId, gap);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  // Where the bar is drawn: the gaps either side of the dragged tab would leave it where it is, so
  // they show nothing rather than promising a move.
  const draggedIndex = dragging ? tabs.findIndex((tab) => tab.id === dragging.id) : -1;
  const shownDrop = dropAt !== null && dropAt !== draggedIndex && dropAt !== draggedIndex + 1 ? dropAt : null;
  const dropBar = <div className="my-1 w-0.5 shrink-0 rounded-full bg-[var(--cf-accent-fill)]" />;
  const draggedTab = dragging ? tabs.find((tab) => tab.id === dragging.id) : null;

  // The app's document tabs: the active one takes the sheet's colour and melts into the panel under
  // it, the rest sit on the sunken strip — the same strip the editor's files and the API client's
  // requests are drawn on, so an open query reads as an open document.
  return (
    <div ref={stripRef} className={docStripClass}>
      {tabs.map((tab, index) => {
        const connection = connections.find((c) => c.id === tab.connectionId);
        const driver = connection ? effectiveDriver(rowDriverId(connection), driverSettings) : null;
        const engine = connection ? driverEngineInfo(driver, connection.kind) : null;
        const active = tab.id === activeTabId;
        const Icon =
          tab.kind === "console"
            ? FileCode2
            : tab.kind === "ddl"
              ? nodeIcon("routine")
              : tab.kind === "diagram"
                ? Network
                : tab.kind === "schema"
                  ? LayoutList
                  : Table2;
        const dirty =
          (tab.kind === "console" && tab.dirty) ||
          (tab.kind === "data" && pendingCount(tab) > 0);
        const hoverKey = `dbtab:${tab.id}`;
        const hovered = !active && !dragging && hoveredKey === hoverKey;
        return (
          <Fragment key={tab.id}>
          {shownDrop === index && dropBar}
          <div
            data-cf-dbtab={tab.id}
            onPointerDown={(e) => beginDrag(e, tab.id)}
            onPointerEnter={() => useRowHoverStore.getState().enter(hoverKey)}
            onPointerLeave={() => useRowHoverStore.getState().leave(hoverKey)}
            onClick={() => {
              // Swallows the click the browser fires after a drag's `pointerup`.
              if (suppressClickRef.current) {
                suppressClickRef.current = false;
                return;
              }
              store.setActiveTab(tab.id);
            }}
            // Always in the tooltip, even when the strip has room to say it: hovering is how you
            // check "which server am I about to run this on" without moving the mouse to the
            // toolbar.
            title={connection ? `${connection.name} · ${tab.name}` : tab.name}
            // Cancels the middle button's *default* (Windows/Linux autoscroll) so the `auxclick`
            // below is all that press does — see `preventMiddleClickAutoscroll`.
            // The left button's default is press-and-sweep text selection, which a drag must not do;
            // preventing it here rather than on `pointerdown` keeps the click that follows.
            onMouseDown={(e) => {
              if (e.button === 0) e.preventDefault();
              else preventMiddleClickAutoscroll(e);
            }}
            onAuxClick={(e) => {
              // Middle click closes, like every other tab strip in the app.
              if (e.button === 1) void closeTabSafely(tab);
            }}
            className={docTabClass(active, `${width} relative cursor-default select-none ${hovered ? "cf-row-hover" : ""} ${
              dragging?.id === tab.id ? "opacity-40" : ""
            }`).replace(/(^|\s)hover:\S+/g, "$1")}
          >
            {/* The connection's environment as the tab's top edge: production is the one tab you
                must not mistake for another, and the strip is where you choose. Full width and
                painted over the active tab's accent bar (it comes later in the DOM) — an inset,
                rounded hairline on top of that bar left the accent showing at both ends, a two-tone
                edge that read as a rendering glitch. On the active tab the environment *is* the
                top edge; the sheet colour and the melt into the panel already say which is active. */}
            {(() => {
              const env = connection ? parseSpec(connection)?.environment : "";
              return env === "dev" || env === "test" || env === "prod" ? (
                <span
                  aria-hidden
                  className={`pointer-events-none absolute inset-x-0 top-0 h-[2px] ${active ? "" : "opacity-60"}`}
                  style={{ background: ENVIRONMENT_COLOR[env] }}
                />
              ) : null;
            })()}
            {connection && engine && <EngineBadge kind={connection.kind} driver={driver} label={engine.label} />}
            <Icon size={14} className="shrink-0 text-[var(--cf-text-faint)]" />
            {/* Italic as well as the dot: unsaved is never said by a colour alone. */}
            <span className={`min-w-0 flex-1 truncate ${dirty ? "italic" : ""}`}>{tab.name}</span>
            {manyConnections && connection && (
              <span className="min-w-0 max-w-[80px] shrink truncate text-[11px] text-[var(--cf-text-faint)]">
                {connection.name}
              </span>
            )}
            {/* One slot for two marks: the unsaved dot at rest, the close button on hover (and on
                the active tab when there is nothing unsaved to show). Sharing the slot keeps every
                tab's name the same width whatever state it is in. */}
            <span className="relative flex h-[22px] w-[22px] shrink-0 items-center justify-center">
              {dirty && (
                <span
                  title={t("db.unsaved")}
                  aria-label={t("db.unsaved")}
                  className="h-[7px] w-[7px] rounded-full bg-[var(--cf-accent-fill)] group-hover/doctab:hidden"
                />
              )}
              <button
                // A press on the close button is not the start of a drag.
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  void closeTabSafely(tab);
                }}
                title={t("db.closeTab")}
                aria-label={t("db.closeTab")}
                className={iconButtonClass({
                  size: "xs",
                  className: `absolute inset-0 ${
                    active && !dirty ? "" : "opacity-0"
                  } group-hover/doctab:opacity-100 focus-visible:opacity-100`,
                })}
              >
                <X size={13} />
              </button>
            </span>
          </div>
          </Fragment>
        );
      })}
      {shownDrop === tabs.length && dropBar}
      {/* Portalled to `body` so the strip's `overflow` can't clip it, and `pointer-events-none` so
          it never sits between the pointer and the tabs it is measured against. */}
      {dragging &&
        draggedTab &&
        createPortal(
          <div
            ref={ghostRef}
            style={{ transform: `translate(${dragging.x + 12}px, ${dragging.y + 12}px)` }}
            className="pointer-events-none fixed left-0 top-0 z-[100] flex max-w-[260px] items-center gap-1.5 rounded-md border border-[var(--cf-accent)] bg-[var(--cf-surface-raised)] px-2 py-1 text-[12px] text-[var(--cf-text)] shadow-[var(--cf-shadow)]"
          >
            <span className="truncate">{draggedTab.name}</span>
          </div>,
          document.body,
        )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Empty state
// ---------------------------------------------------------------------------

/**
 * No tab open: the buttons, and nothing else.
 *
 * It used to be the app's empty-state box — a cylinder, a heading and a sentence — above the same
 * buttons. The sentence ("pick a table in the explorer, or open a console") only restated them, so it
 * rides the primary button's tooltip now, where it is there for whoever wonders and costs nobody
 * else a line.
 */
function DbEmptyState() {
  const t = useT();
  const chord = useShortcutChord();
  const connections = useDbStore((s) => s.connections);
  const openModal = useDbModalStore((s) => s.openDbModal);
  const store = useDbStore.getState();
  const [driverMenu, setDriverMenu] = useState<{ x: number; y: number } | null>(null);
  const newConsoleChord = chord("db.newConsole");
  const connectionsChord = chord("db.connections");

  return (
    <div className="flex h-full min-h-0 flex-wrap items-center justify-center gap-2 p-6">
      {connections.length === 0 ? (
        <Tooltip label={t("db.newConnection")} description={t("db.noConnectionsInWorkspace")}>
          <button
            onClick={(e) => setDriverMenu(menuAnchor(e))}
            className={buttonClass({ variant: "primary" })}
          >
            <Plus size={14} />
            {t("db.newConnection")}
          </button>
        </Tooltip>
      ) : (
        <>
          <Tooltip
            label={t("db.newConsole")}
            description={t("db.openHint")}
            trailing={newConsoleChord ? <Kbd>{newConsoleChord}</Kbd> : undefined}
          >
            <button
              onClick={() => store.newConsole(connections[0].id)}
              className={buttonClass({ variant: "primary" })}
            >
              <FileCode2 size={14} />
              {t("db.newConsole")}
            </button>
          </Tooltip>
          <button
            onClick={(e) => setDriverMenu(menuAnchor(e))}
            className={buttonClass({ variant: "secondary" })}
          >
            <Plus size={14} />
            {t("db.newConnection")}
          </button>
          {/* The whole set, for when the connections exist and it's one of them that needs
              changing — the same dialog the explorer's gear opens. */}
          <Tooltip
            label={t("db.dataSources")}
            trailing={connectionsChord ? <Kbd>{connectionsChord}</Kbd> : undefined}
          >
            <button
              onClick={() => openModal({ kind: "connections" })}
              className={buttonClass({ variant: "secondary" })}
            >
              <Settings2 size={14} />
              {t("db.manageConnections")}
            </button>
          </Tooltip>
        </>
      )}

      {driverMenu && (
        <DriverMenu
          x={driverMenu.x}
          y={driverMenu.y}
          onPick={(driver) => openModal({ kind: "newConnection", driver })}
          onManage={() => openModal({ kind: "drivers" })}
          onImport={() => openModal({ kind: "importConnection" })}
          onClose={() => setDriverMenu(null)}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Small modals
// ---------------------------------------------------------------------------

/**
 * One cell's whole value.
 *
 * Exists because a 28px row cannot show a JSON document, a long text column or a stack trace — and
 * truncating one in a grid is how you end up editing what you can't see. Editable when the grid is.
 */
function CellModal({
  modal,
  onClose,
}: {
  modal: { column: string; value: string | null; editable: boolean; onSave?: (value: string | null) => void };
  onClose: () => void;
}) {
  const t = useT();
  const isNull = modal.value === null;
  // A `jsonb` column arrives as the server rendered it, which is one line however deep the document
  // is — readable as a value, unreadable as a structure. Indenting it is the whole reason to open a
  // big value in a window instead of squinting at the cell.
  const formatted = useMemo(() => prettyJson(modal.value), [modal.value]);
  // Bytes — `\x…`, `0x…`, `X'…'` — are shown for what they are: an image as an image, anything else
  // as a hex dump, and either can be saved as the file it is. See `lib/db/binaryValue`.
  const bytes = useMemo(() => (modal.value ? decodeBinary(modal.value) : null), [modal.value]);
  const image = bytes ? imageType(bytes) : null;
  const imageUrl = useMemo(() => (bytes && image ? URL.createObjectURL(new Blob([bytes], { type: image })) : null), [bytes, image]);
  useEffect(() => () => {
    if (imageUrl) URL.revokeObjectURL(imageUrl);
  }, [imageUrl]);
  type View = "formatted" | "raw" | "image" | "hex";
  const [view, setView] = useState<View>(image ? "image" : bytes ? "hex" : "formatted");
  const shown =
    isNull
      ? "NULL"
      : view === "hex" && bytes
        ? hexDump(bytes)
        : view === "formatted" && formatted
          ? formatted
          : (modal.value ?? "");
  const options: { value: View; label: string }[] = bytes
    ? [
        ...(image ? [{ value: "image" as const, label: t("db.cellImage") }] : []),
        { value: "hex", label: t("db.cellHex") },
        { value: "raw", label: t("db.rawValue") },
      ]
    : formatted
      ? [
          { value: "formatted", label: t("db.formatJson") },
          { value: "raw", label: t("db.rawValue") },
        ]
      : [];

  const saveBytes = async () => {
    if (!bytes) return;
    const saved = await apiSaveBinaryFile(`${modal.column}.${extensionFor(bytes)}`, toBase64(bytes)).catch(() => null);
    if (saved) useToastStore.getState().pushToast(t("db.exported", { path: saved }), "success");
  };

  return (
    <ApiModal
      icon={Table2}
      title={modal.column}
      subtitle={
        isNull
          ? "NULL"
          : bytes
            ? t("db.bytesN", { n: bytes.length.toLocaleString() })
            : t("db.charactersN", { n: String(modal.value?.length ?? 0) })
      }
      width="max-w-3xl"
      height="h-[78vh]"
      onClose={onClose}
      toolbar={
        // Only where there is a choice to make: on a plain value the pair would be two buttons that
        // render the same text.
        options.length > 0 ? (
          <Segmented size="sm" layoutId="cf-db-cell-format" value={view} onChange={(next) => setView(next as View)} options={options} />
        ) : undefined
      }
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          {bytes && <GhostButton onClick={() => void saveBytes()}>{t("db.saveAsFile")}</GhostButton>}
          {/* What's on screen, not what was in the cell: having just asked for the indented form,
              being handed the one-liner back would be a surprise. */}
          <GhostButton onClick={() => void navigator.clipboard.writeText(shown)}>
            {t("db.copy")}
          </GhostButton>
          <GhostButton onClick={onClose}>{t("common.close")}</GhostButton>
        </div>
      }
    >
      {/* `ApiModal`'s body brings no padding or scroll of its own — see the note in
          `ConnectionModal`. Here the `<pre>` is the scroll container. */}
      <div className="min-h-0 flex-1 overflow-hidden p-4">
        {view === "image" && imageUrl ? (
          <div className="flex h-full items-center justify-center overflow-auto rounded-lg border border-[var(--cf-border)] bg-[var(--cf-sunken)] p-3">
            <img src={imageUrl} alt={modal.column} className="max-h-full max-w-full object-contain" />
          </div>
        ) : (
          <pre
            className={`h-full overflow-auto rounded-lg border border-[var(--cf-border)] bg-[var(--cf-sunken)] px-3 py-2.5 font-mono text-[12px] leading-[1.6] ${
              view === "hex" ? "whitespace-pre" : "whitespace-pre-wrap break-words"
            } ${isNull ? "italic text-[var(--cf-text-faint)]" : "text-[var(--cf-text)]"}`}
          >
            {shown}
          </pre>
        )}
      </div>
    </ApiModal>
  );
}

/** The indented form of a value that is JSON, or `null` for one that isn't — which is most of them,
 * so the check is a cheap look at the first character before anything is parsed. The size cap is
 * there because a `jsonb` column can hold a document far larger than anyone will read, and
 * re-serializing it would block the window to produce something nobody scrolls to the end of. */
const JSON_FORMAT_LIMIT = 2_000_000;

function prettyJson(value: string | null): string | null {
  const trimmed = value?.trim();
  if (!trimmed || trimmed.length > JSON_FORMAT_LIMIT) return null;
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return null;
  try {
    const indented = JSON.stringify(JSON.parse(trimmed), null, 2);
    // A scalar wrapped in nothing (`{}`, `[]`) comes back unchanged; offering to "format" it is an
    // offer to do nothing.
    return indented === trimmed ? null : indented;
  } catch {
    return null;
  }
}


/**
 * The statements the workspace ran, hidden until asked for.
 *
 * Everything in this view sends SQL nobody typed — opening a table, turning a page, sorting a
 * column, applying an edit — and until now the only trace of it was the rows that came back. This
 * is the answer to "what did that click actually run?", which is the question you ask when a grid
 * shows something you didn't expect, and the thing you copy into a ticket when it shows something
 * wrong.
 *
 * Collapsed to a single strip by default: it is a tool for the moment you doubt the UI, not
 * something to spend screen on the rest of the time. What it shows comes back *from the server
 * side of each call*, so it can't drift from what really ran.
 */
/**
 * The exports writing every row to a file, while they run: the file, the rows so far, and a way to
 * stop. Apart from the tab that started one, because the tab can be closed or left and the export
 * carries on — it reads on a session of its own. Nothing is drawn when nothing is running.
 */
function DbExportsBar() {
  const t = useT();
  const exports = useDbStore((s) => s.exports);
  if (exports.length === 0) return null;
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-[var(--cf-border)] px-3 py-1">
      {exports.map((job) => (
        <span key={job.runId} className="flex items-center gap-1.5 text-[11.5px] text-[var(--cf-text-muted)]">
          <Loader2 size={11} className="animate-spin" />
          <span className="max-w-[200px] truncate text-[var(--cf-text)]" title={job.label}>
            {job.label}
          </span>
          <span className="tabular-nums">{t("db.exportingRows", { rows: job.rows.toLocaleString() })}</span>
          <ToolbarButton onClick={() => void useDbStore.getState().cancelExport(job.runId)} title={t("db.cancel")}>
            <X size={11} />
          </ToolbarButton>
        </span>
      ))}
    </div>
  );
}

function SqlLogPanel() {
  const t = useT();
  const entries = useDbStore((s) => s.sqlLog);
  const clear = useDbStore((s) => s.clearSqlLog);
  /** Only to name each line's count in its own engine's noun — see the `counts` lookup below. */
  const connections = useDbStore((s) => s.connections);
  const [open, setOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  // Pinned to the newest line while it is open, the way a log pane behaves.
  useEffect(() => {
    if (!open) return;
    const element = listRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [open, entries]);

  return (
    <div className="shrink-0 border-t border-[var(--cf-border)]">
      <div className="flex h-8 items-center gap-2 px-3">
        <button
          type="button"
          onClick={() => setOpen((current) => !current)}
          aria-expanded={open}
          className="flex h-6 items-center gap-1.5 text-[12px] text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]"
        >
          <ChevronUp
            size={14}
            className={`transition-transform ${open ? "rotate-180" : ""}`}
          />
          {t("db.sqlLog")}
          <span className="tabular-nums text-[var(--cf-text-faint)]">({entries.length})</span>
        </button>
        {open && entries.length > 0 && (
          <button
            type="button"
            onClick={clear}
            className={buttonClass({ variant: "ghost", size: "sm", className: "ml-auto" })}
          >
            {t("db.clear")}
          </button>
        )}
      </div>
      {/* A well inside the sheet, like every log in the app: the statements are something to read
          back, not a part of the page. */}
      {open && (
        <div
          ref={listRef}
          className="max-h-48 overflow-auto border-t border-[var(--cf-border)] bg-[var(--cf-sunken)]"
        >
          {entries.length === 0 ? (
            <p className="px-3 py-2 text-[12px] text-[var(--cf-text-faint)]">{t("db.sqlLogEmpty")}</p>
          ) : (
            entries.map((entry) => (
              <div
                key={entry.id}
                className="flex items-start gap-2.5 border-b border-[var(--cf-border)] px-3 py-1 last:border-b-0"
              >
                <span className="shrink-0 pt-[5px] font-mono text-[11px] tabular-nums text-[var(--cf-text-faint)]">
                  {new Date(entry.at).toLocaleTimeString()}
                </span>
                <span className="shrink-0 pt-[5px] text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--cf-text-faint)]">
                  {entry.source}
                </span>
                <span
                  className={`min-w-0 flex-1 whitespace-pre-wrap break-words pt-[3px] font-mono text-[12px] ${
                    entry.error ? "text-[var(--cf-danger)]" : "text-[var(--cf-text)]"
                  }`}
                >
                  {entry.sql || t("db.sqlLogNoStatement")}
                  {entry.error && `\n${entry.error}`}
                </span>
                <ToolbarButton
                  onClick={() => void navigator.clipboard.writeText(entry.sql)}
                  title={t("db.copy")}
                >
                  <Copy size={13} />
                </ToolbarButton>
                <span className="shrink-0 whitespace-nowrap pt-[5px] text-[11px] tabular-nums text-[var(--cf-text-faint)]">
                  {[
                    entry.durationMs === null ? null : `${entry.durationMs} ms`,
                    entry.rows === null
                      ? null
                      : // Per entry, not per workspace: this log mixes every connection the
                        // session touched, so one line can be rows and the next documents.
                        t(
                          recordModel(
                            connections.find((c) => c.id === entry.connectionId)?.kind ??
                              "postgres",
                          ).counts.n,
                          { n: String(entry.rows) },
                        ),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}

/**
 * What a batch of staged edits is about to do, before it does it.
 *
 * This is the step that makes the data editor trustworthy: the grid can be misread, a click can land
 * on the wrong row, and the only defence is showing the operations in words and asking. The backend
 * returns the statements it actually ran afterwards, so the two can be compared.
 */
function PreviewModal({
  modal,
  onClose,
}: {
  modal: { title: string; statements: string[]; onConfirm: () => void; warning?: string };
  onClose: () => void;
}) {
  const t = useT();
  return (
    <ApiModal
      icon={Database}
      title={modal.title}
      subtitle={t("db.applySubtitle")}
      width="max-w-xl"
      onClose={onClose}
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <GhostButton onClick={onClose}>{t("common.cancel")}</GhostButton>
          <PrimaryButton
            onClick={() => {
              modal.onConfirm();
              onClose();
            }}
          >
            {t("db.apply")}
          </PrimaryButton>
        </div>
      }
    >
      <ul className="min-h-0 flex-1 space-y-1.5 overflow-auto p-4">
        {modal.warning && (
          <li className="rounded-md border border-[var(--cf-danger)]/50 bg-[var(--cf-danger)]/[0.08] px-2.5 py-1.5 text-[12px] font-medium text-[var(--cf-danger)]">
            {modal.warning}
          </li>
        )}
        {modal.statements.map((statement, index) => (
          <li
            key={index}
            className="rounded-md border border-[var(--cf-border)] bg-[var(--cf-sunken)] px-2.5 py-1.5 font-mono text-[12px] text-[var(--cf-text)]"
          >
            {statement}
          </li>
        ))}
      </ul>
    </ApiModal>
  );
}

/** The share dialog for a connection in the tree — gone, with the dialog, if the row is deleted. */
function ShareFromTree({ connectionId, onClose }: { connectionId: string; onClose: () => void }) {
  const row = useDbStore((s) => s.connections.find((c) => c.id === connectionId) ?? null);
  useEffect(() => {
    if (!row) onClose();
  }, [row, onClose]);
  return row ? <ShareConnectionDialog row={row} onClose={onClose} /> : null;
}
