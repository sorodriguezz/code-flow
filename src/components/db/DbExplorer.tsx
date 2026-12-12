import { useEffect, useMemo, useRef, useState } from "react";
import { useShortcutHandlers } from "../../lib/shortcutHandlers";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Copy,
  Filter,
  Eraser,
  FileCode2,
  Folder,
  FolderCode,
  FolderOpen,
  Globe,
  Layers,
  Grid2x2X,
  FolderPlus,
  Hash,
  KeyRound,
  LayoutList,
  Loader2,
  Network,
  Pencil,
  Play,
  Plug,
  PlugZap,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Share2,
  Table2,
  Trash2,
  Wand2,
  X,
  type LucideIcon,
  GitCompareArrows,
  PencilRuler,
  Dices,
  Activity,
  HardDriveDownload,
  HardDriveUpload,
  ArrowLeft,
  FilePlus2,
  FileSpreadsheet,
} from "lucide-react";
import { ContextMenu, type MenuItem } from "../common/ContextMenu";
import { ResizeHandle } from "../common/ResizeHandle";
import { CollapsedPanelBar, useCollapsiblePanel } from "../common/CollapsedPanelBar";
import { Segmented } from "../common/Segmented";
import { iconButtonClass } from "../common/Button";
import { Tooltip } from "../common/Tooltip";
import {
  explorerClass,
  explorerHeadClass,
  explorerTitleClass,
  fieldClass,
  rowClass,
  sectionLabelClass,
} from "../common/recipes";
import { ConnectionDot, ToolbarButton, nodeIcon } from "./dbChrome";
import { EngineBadge } from "./DbLogo";
import { DbHistoryList } from "./DbHistoryList";
import { DriverMenu, menuAnchor } from "./DriverMenu";
import { DataFilesSidebar, pickDataFile, pickDataFolder } from "./datafiles/DataFilesSidebar";
import { ensureDataFilesLoaded, useDataFilesStore } from "../../state/dataFilesStore";
import { DRIVER_CATALOG, driverEngineInfo, effectiveDriver, limitedSelect, rowDriverId } from "../../lib/db/drivers";
import { sqlKindOf, sqlPagingOf, useDriverStore } from "../../state/driverStore";
import { effectiveObjectFilter, schemaIsNarrowed } from "../../lib/db/objectFilter";
import { scopeMenuItems } from "../../lib/scopeMenu";
import {
  byEnvironment,
  groupConnections,
  nodeKey,
  parseSpec,
  UNGROUPED,
  useDbStore,
  type DbSidebarSection,
} from "../../state/dbStore";
import { sessionDialect } from "../../lib/db/sessionQueries";
import { AiAccessMark, EnvironmentChip, useConnectionAiAccess, useConnectionEnvironment, useConnectionMarkColumns } from "./EnvironmentChip";
import { backupSupported } from "../../lib/db/backup";
import { useDbModalStore } from "../../state/dbModalStore";
import { useDbDragStore } from "../../state/dbDragStore";
import { useDbObjectDragStore } from "../../state/dbObjectDragStore";
import { DRAG_THRESHOLD, setDragCursor } from "../../lib/pointerDrag";
import { useLayoutStore } from "../../state/layoutStore";
import { confirmAction } from "../../state/confirmStore";
import { useT } from "../../state/languageStore";
import { useShortcutChord } from "../../lib/useShortcutHint";
import type { TranslationKey } from "../../lib/i18n/translations";
import type { RowScope } from "../../types/domain";
import { dbChildren } from "../../lib/tauri/dbCommands";
import { riseDelay } from "../../lib/rise";
import { DataPartSwitch } from "./DataPartSwitch";
import { canDropContainer, canDropObjects, type SchemaContents } from "../../lib/db/dropObject";
import {
  createTemplate,
  objectReference,
  sqlTemplate,
  type SqlTemplate,
} from "../../lib/db/sqlTemplates";
import {
  ENVIRONMENT_COLOR,
  engineInfo,
  nodeRefOf,
  type DbConnectionRow,
  type DbConsole,
  type DbKind,
  type DbNode,
  type DbNodeKind,
  type DbNodeRef,
} from "../../types/database";

/**
 * What a schema's filter menu offers, in order.
 *
 * Tables first because that is the answer nine times in ten, and "everything" last because it is the
 * blunt one — a pattern written there covers the folders that have none of their own. The four
 * folders are exactly the ones the backend narrows in `filter_children`; column, index and key
 * folders hold parts of an object rather than objects, and filtering those by name is a list nobody
 * asks for.
 */
const FILTERABLE_FOLDERS: {
  folder: DbNodeKind | null;
  label: TranslationKey;
  separated?: boolean;
}[] = [
  { folder: "table_folder", label: "db.catTables" },
  { folder: "view_folder", label: "db.catViews" },
  { folder: "routine_folder", label: "db.catRoutines" },
  { folder: "sequence_folder", label: "db.catSequences" },
  { folder: null, label: "db.filterEverythingHere", separated: true },
];

/** The folder kinds a filter can sit on, for the "is this list narrowed?" lookup. */
const FOLDER_FILTER_KINDS = new Set<DbNodeKind>([
  "table_folder",
  "view_folder",
  "routine_folder",
  "sequence_folder",
]);

const WIDTH_MIN = 220;
const WIDTH_MAX = 520;

/** Beyond this the result list stops being a list; the query wants narrowing, not more scrolling. */
const MAX_RESULTS = 200;

/**
 * The database explorer: connections, and lazily what is inside them.
 *
 * The tree is **not** a model of the database — it is a cache of what the server last said was under
 * each node (see `dbStore`). Nothing derives structure from it, so a table created in a console
 * shows up as soon as its folder is refreshed, and there is no stale-tree state to reconcile.
 */

// ---------------------------------------------------------------------------
// One row
// ---------------------------------------------------------------------------

/** Where a depth-0 row's chevron starts, and how far each level steps in. */
const ROW_INSET = 6;
const INDENT = 12;
/** The left edge of a row's glyph at `depth` — where a note hanging under that row lines up: the
 * inset, the chevron (14px) and `rowClass`'s 8px gap. */
const noteInset = (depth: number) => ROW_INSET + depth * INDENT + 14 + 8;

function TreeRow({
  depth,
  at = 0,
  icon,
  name,
  detail,
  expandable,
  expanded,
  loading,
  active,
  onToggle,
  onOpen,
  onSelect,
  onKeyDown,
  onContextMenu,
  leading,
  badge,
  color,
  title,
  strong,
  drag,
  dropTarget,
  rowRef,
}: {
  /** The row's element, for a caller that registers shortcut handlers tied to it. */
  rowRef?: React.Ref<HTMLDivElement>;
  depth: number;
  /** Place among the rows it arrives with — all the entry animation needs to stagger. */
  at?: number;
  icon: React.ReactNode;
  name: string;
  /** Semibold name. Only a connection with a live session sets it — the weight is the word that
   * goes with the dot's fill, so "connected" is never said by the colour alone. */
  strong?: boolean;
  detail?: string;
  /** Hover text for the whole row, for what is worth keeping but not worth a line of its own. */
  title?: string;
  expandable: boolean;
  expanded: boolean;
  loading?: boolean;
  active?: boolean;
  onToggle: () => void;
  onOpen?: () => void;
  /** Single click. Only the connection rows take one — it is what the ordering arrows act on. */
  onSelect?: () => void;
  /** Keys the row itself doesn't handle. Nothing passes any today — `Alt`+arrows on a connection
   *  are registered commands (`db.moveConnectionUp`/`Down`) — but the hook stays for the next one. */
  onKeyDown?: (e: React.KeyboardEvent) => void;
  onContextMenu: (e: React.MouseEvent) => void;
  leading?: React.ReactNode;
  /** A mark after the name — today only "what is under here is filtered". After the name and not
   * before it so the names of sibling rows still line up. */
  badge?: React.ReactNode;
  color?: string;
  /** Pointer plumbing for the rows that can be dragged. Spread onto the row rather than handled
   * here, so a row that isn't draggable carries no handlers at all.
   *
   * Two kinds of row use it and they need different halves: a connection is dragged *and* dropped
   * onto, so it wires all four; a table is only ever dragged *out* — into a console — and wires the
   * first two. Hence every handler being optional. */
  drag?: {
    onPointerDown?: (e: React.PointerEvent) => void;
    onPointerMove?: (e: React.PointerEvent) => void;
    onPointerEnter?: () => void;
    onPointerUp?: () => void;
  };
  /** Drawn as the line a drop would land on. Omitted entirely by rows nothing lands on. */
  dropTarget?: boolean;
}) {
  return (
    <div
      ref={rowRef}
      role="treeitem"
      aria-expanded={expandable ? expanded : undefined}
      aria-selected={active}
      title={title}
      tabIndex={0}
      {...drag}
      // A click *selects*, it never expands: expanding is the chevron's job alone. A single click on
      // the row used to toggle, which made every attempt to point at a node fold or unfold it — and
      // on a slow connection, expanding is a round trip, so brushing past a schema went and fetched
      // it. Selecting costs nothing and reaches nothing.
      onClick={onSelect}
      // Falls back to the chevron's job only for a node that *has* one — a folder with no open
      // action of its own. On a leaf (a column, a key) there is nothing to expand, and calling
      // toggle there would send a fetch for children that cannot exist.
      onDoubleClick={() => {
        if (onOpen) onOpen();
        else if (expandable) onToggle();
      }}
      onContextMenu={onContextMenu}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          if (onOpen) onOpen();
          else if (expandable) onToggle();
        } else if (e.key === "ArrowRight" && expandable && !expanded) {
          e.preventDefault();
          onToggle();
        } else if (e.key === "ArrowLeft" && expandable && expanded) {
          e.preventDefault();
          onToggle();
        } else {
          onKeyDown?.(e);
        }
      }}
      style={{ paddingLeft: ROW_INSET + depth * INDENT, ...riseDelay(at) }}
      // The app's list row (`rowClass`) at the tree's 28px: the accent tint when selected, the
      // neutral one on hover, and the global focus ring rather than one of its own.
      //
      // The insertion point is the row's own top border rather than a floating line: the tree has
      // no spare pixels between rows, and a border that is transparent when idle keeps every row
      // exactly where it was — a drag that shifted the list under the pointer would move the target
      // out from under it.
      className={rowClass(
        Boolean(active),
        `cf-rise group h-7 cursor-default ${
          // Only the rows that can be dropped onto carry the border, transparent or not: giving it
          // to every row would add a pixel to each of the hundreds a schema can hold, for a line
          // that only ever draws on a connection. Keyed off `dropTarget` rather than off `drag`,
          // because a table row is draggable without being droppable — it would otherwise have
          // paid the pixel.
          dropTarget !== undefined
            ? dropTarget
              ? "border-t border-[var(--cf-accent)]"
              : "border-t border-transparent"
            : ""
        }`,
      )}
    >
      {/* The only thing that expands. `stopPropagation` so a double click here folds and unfolds
          rather than also firing the row's open action. */}
      <span
        onClick={(e) => {
          if (!expandable) return;
          e.stopPropagation();
          onToggle();
        }}
        onDoubleClick={(e) => e.stopPropagation()}
        // The *press* stops here too, and it has to: a draggable row captures the pointer on
        // `pointerdown`, and a captured pointer retargets the `click` to whatever holds the capture
        // — so the chevron's own click was being delivered to the row instead, and toggling never
        // ran. That left the connection rows with no way to expand at all: theirs is the one level
        // of the tree whose double click opens a console rather than falling back to the chevron.
        // The cost is that the chevron is not a drag handle, which is the right way round anyway.
        onPointerDown={(e) => e.stopPropagation()}
        aria-hidden={!expandable}
        className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center text-[var(--cf-text-faint)] ${
          expandable ? "cursor-pointer hover:text-[var(--cf-text)]" : ""
        }`}
      >
        {loading ? (
          <Loader2 size={12} className="animate-spin" />
        ) : expandable ? (
          expanded ? (
            <ChevronDown size={12} />
          ) : (
            <ChevronRight size={12} />
          )
        ) : null}
      </span>
      {leading}
      {/* Sized by what it holds: a 14px glyph for a node, the engine's 18px tile for a connection. */}
      <span
        className="flex min-w-3.5 shrink-0 items-center justify-center text-[var(--cf-text-faint)]"
        style={{ color }}
      >
        {icon}
      </span>
      {/* The row truncates as one line read from the right: the detail gives way first, all of it,
          and only then does the name start losing characters. Both used to shrink at once, so a
          narrow sidebar cut `ARC_AdmixtureRecAddi…` down to `ARC_AdmixtureRec…` while still
          spending half the row on its `User.ARC…` echo — the part you read the tree for went first.
          The detail's basis is 0 so it takes only what the name leaves over and never pushes on it;
          the name, at its own width, is the only thing left to shrink once that is gone. With no
          detail the name grows to fill the row, as before. */}
      <span
        className={`min-w-0 truncate text-[13px] text-[var(--cf-text)] ${
          detail ? "shrink" : "flex-1"
        } ${strong ? "font-semibold" : ""}`}
      >
        {name}
      </span>
      {badge}
      {detail && (
        <span className="min-w-0 flex-[1_1_0%] truncate text-right text-[11px] tabular-nums text-[var(--cf-text-faint)]">
          {detail}
        </span>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The lazy subtree
// ---------------------------------------------------------------------------


/**
 * A drag released over a row or a heading.
 *
 * One helper rather than the logic inlined at both call sites, because ending the drag is the part
 * that must happen whatever the drop turns out to be — including the drop onto itself, which is the
 * commonest one: a click that travelled five pixels.
 */
function useDbDrop() {
  const dropConnection = useDbStore((s) => s.dropConnection);
  const endDrag = useDbDragStore((s) => s.end);

  return (group: string, beforeConnectionId: string | null) => {
    const drag = useDbDragStore.getState().drag;
    endDrag();
    setDragCursor(false);
    if (!drag || drag.connectionId === beforeConnectionId) return;
    void dropConnection(drag.connectionId, group, beforeConnectionId);
  };
}

function NodeSubtree({
  connectionId,
  node,
  depth,
  at,
  parentRef,
  parentKey,
}: {
  connectionId: string;
  node: DbNode;
  depth: number;
  at: number;
  /** The node this one hangs under, so a drop can re-read the list the row disappears from.
   *  Threaded down rather than derived: "what is above me" is a fact the tree has and a
   *  `DbNodeRef` does not — a table's parent is a folder whose own name is `Tables`. */
  parentRef: DbNodeRef;
  parentKey: string;
}) {
  const t = useT();
  const nodeRef = useMemo(() => nodeRefOf(node), [node]);
  const key = nodeKey(connectionId, nodeRef);
  const expanded = useDbStore((s) => s.expanded.includes(key));
  const loading = useDbStore((s) => s.loadingNodes.includes(key));
  const children = useDbStore((s) => s.children[key]);
  const error = useDbStore((s) => s.nodeErrors[key]);
  const openModal = useDbModalStore((s) => s.openDbModal);
  const dragPress = useDbObjectDragStore((s) => s.press);
  const dragBegin = useDbObjectDragStore((s) => s.begin);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  /** The second menu: which statement to draft, once "Generate SQL" has been picked. */
  const [generateMenu, setGenerateMenu] = useState<{ x: number; y: number } | null>(null);
  /** The other second menu: which of a schema's folders to narrow. */
  const [filterMenu, setFilterMenu] = useState<{ x: number; y: number } | null>(null);
  /**
   * The connection's own row, for reading the filters off it.
   *
   * Subscribed to the *row*, with the parse outside the selector. `parseSpec` runs `JSON.parse` and
   * spreads defaults over it, so it hands back a new object every call — a selector that returned
   * one was a snapshot that never compared equal to itself, which is `useSyncExternalStore`'s
   * definition of an infinite loop. It took the whole tree down with "Maximum update depth exceeded"
   * as soon as one node mounted. `find` returns the row object itself, stable until the connection
   * is actually rewritten.
   */
  const connectionRow = useDbStore((s) => s.connections.find((c) => c.id === connectionId) ?? null);
  /** Whether this connection's console speaks SQL — which decides what the generator menu is even
   *  called, and which of its rows describe an operation this engine has. */
  const generatesSql = engineInfo(connectionRow?.kind ?? "postgres").sql;
  /** Which non-SQL dialect this connection speaks, for the menu labels and the starter statement. */
  const consoleLanguage = engineInfo(connectionRow?.kind ?? "postgres").consoleLanguage;
  /** The generator menu's name, on the row that opens it and over the menu itself: a Mongo
   *  collection's row offering "Generate SQL" named a language that connection does not speak. */
  const generateLabel = generatesSql
    ? t("db.generateSql")
    : consoleLanguage === "redis"
      ? t("db.generateRedis")
      : t("db.generateMql");
  /**
   * What is narrowing whatever this node lists, or `null` when nothing is.
   *
   * A tree that quietly shows nine of ninety tables is the worst thing this feature can do, and the
   * one question it leaves the user with — "is this everything?" — has no answer anywhere on screen.
   * This is that answer, on the row whose children are short.
   */
  const narrowing = useMemo(() => {
    const config = connectionRow ? parseSpec(connectionRow) : null;
    if (!config) return null;
    if (node.kind === "database" && !engineInfo(connectionRow?.kind ?? "postgres").databaseIsSchema) {
      // The pattern only. `schemas_filtered` says the tick-list *counts* as a filter, not that it
      // hides anything — with every schema ticked it hides nothing, and there is no way to tell from
      // here: the tree only knows the schemas that already survived it. Marking the row on that flag
      // put a badge on a list nothing was missing from, which is worse than no badge at all.
      const pattern = config.schema_filter.trim();
      return config.schema_filter_enabled && pattern ? pattern : null;
    }
    if (node.kind === "schema" || node.kind === "database") {
      if (!schemaIsNarrowed(config, node.name)) return null;
      // The pattern where one covers the whole schema. Where only some of its folders are narrowed
      // there is no single pattern to name, and saying which is the folder rows' own job.
      return effectiveObjectFilter(config, node.name, null) || t("db.narrowedInside");
    }
    if (FOLDER_FILTER_KINDS.has(node.kind) && node.schema) {
      return effectiveObjectFilter(config, node.schema, node.kind) || null;
    }
    return null;
  }, [connectionRow, node.kind, node.name, node.schema, t]);
  const Icon = nodeIcon(node.kind);

  const store = useDbStore.getState();
  const isRelation = node.kind === "table" || node.kind === "view" || node.kind === "collection";
  // Objects that are nothing but their definition. A routine has no rows and a sequence has one
  // number, so "open" can't mean the data grid for them — which is why they used to mean nothing at
  // all: no double-click, no menu, a name in the tree you could only look at.
  const isDefinition = node.kind === "routine" || node.kind === "sequence";
  // The level that *is* a schema, which differs by engine: a schema on the four SQL engines, and a
  // database on Mongo, which has no schema level at all. The same rule the diagram uses, hoisted
  // because the overview needs it too.
  //
  // MySQL and MariaDB join Mongo on the database side: their database *is* the schema, with the
  // folders straight under it, so the diagram, the objects and the filter all belong there.
  const rowEngine = engineInfo(
    useDbStore.getState().connections.find((c) => c.id === connectionId)?.kind ?? "postgres",
  );
  const databaseIsSchema = node.kind === "database" && rowEngine.databaseIsSchema;
  const isSchemaLike =
    node.kind === "schema" || (node.kind === "database" && (!rowEngine.sql || rowEngine.databaseIsSchema));

  const openData = () => {
    if (!isRelation) return;
    store.openData(connectionId, nodeRef, node.name);
  };

  const showDdl = () => void store.openDdl(connectionId, nodeRef, node.name);

  /** Every object of this schema side by side, with its type, dates, size and comment. */
  const showObjects = () => store.openSchema(connectionId, nodeRef, node.name);

  /**
   * Drops a generated statement into a new console.
   *
   * The columns come from the catalog, so this is async — and it is deliberately allowed to fail:
   * a connection that can't be read still gets a draft, with a marker where the column list would
   * have been, rather than nothing at all.
   */
  const generate = async (template: SqlTemplate) => {
    const row = useDbStore.getState().connections.find((c) => c.id === connectionId);
    if (!row) return;
    const kind = sqlKindOf(row);
    const columnNode: DbNodeRef = { ...nodeRef, kind: "column_folder" };
    const columns = await dbChildren(connectionId, columnNode).catch(() => [] as DbNode[]);
    // Straight to `dbChildren` rather than through `refreshNode`, so this is one of the few reads
    // that opens a session without the store noticing. See `syncConnected`.
    void store.syncConnected();
    store.newConsole(
      connectionId,
      node.database ?? undefined,
      node.schema ?? undefined,
      sqlTemplate(template, node, kind, columns.map((column) => column.name), sqlPagingOf(row)),
    );
  };

  /**
   * The engine's own kind, or `null` for a connection row that has gone.
   *
   * Read once here rather than through `connectionRow?.kind ?? "postgres"`, which is the fallback
   * the *labels* above use and is exactly wrong for a destructive action: quoting a name as
   * Postgres would on what is actually SQL Server is how a drop hits something else.
   */
  const engineKindOrNull = connectionRow?.kind ?? null;
  /** Whether this engine has drop-from-the-tree at all — see `canDropObjects`. */
  const droppable = engineKindOrNull !== null && canDropObjects(engineKindOrNull);

  /**
   * What is inside the schema about to be dropped.
   *
   * Read before the question is asked, not after it is answered: "drop this schema?" and "drop this
   * schema and the 14 tables in it?" are different questions, and only the second one can be
   * answered honestly. A read that fails still asks — with the vaguer wording — rather than
   * refusing an action because the count could not be fetched.
   */
  const readContents = async (): Promise<SchemaContents> => {
    const base = { database: node.database, schema: node.schema ?? node.name };
    // Mongo's container is the database and its children are collections, with no folder level in
    // between — so there is one read here and it is a different one.
    if (!generatesSql) {
      const collections = await dbChildren(connectionId, nodeRef).catch(() => [] as DbNode[]);
      return { tables: collections, views: [] };
    }
    const [tables, views] = await Promise.all([
      dbChildren(connectionId, { ...base, kind: "table_folder", name: "Tables" }).catch(
        () => [] as DbNode[],
      ),
      dbChildren(connectionId, { ...base, kind: "view_folder", name: "Views" }).catch(
        () => [] as DbNode[],
      ),
    ]);
    return { tables, views };
  };

  /** Asks, then drops. The confirmation is the safeguard here — there is no draft to read first. */
  const dropRelation = async () => {
    const message =
      node.kind === "view"
        ? t("db.dropViewConfirm", { name: node.name })
        : t("db.dropTableConfirm", { name: node.name });
    if (!(await confirmAction(message, true, t("db.dropConfirmLabel")))) return;
    await store.dropObject({
      connectionId,
      node,
      scope: "relation",
      parent: { ref: parentRef, key: parentKey },
    });
  };

  const dropContainer = async () => {
    const contents = await readContents();
    const count = contents.tables.length;
    const message = generatesSql
      ? t("db.dropSchemaConfirm", { name: node.name, count: String(count) })
      : t("db.dropDatabaseConfirm", { name: node.name, count: String(count) });
    if (!(await confirmAction(message, true, t("db.dropConfirmLabel")))) return;
    await store.dropObject({
      connectionId,
      node,
      scope: "container",
      contents,
      parent: { ref: parentRef, key: parentKey },
    });
  };

  const menuItems: MenuItem[] = [];
  if (isRelation) {
    menuItems.push({ label: t("db.openData"), icon: Table2, onClick: openData });
    menuItems.push({ label: t("db.showDdl"), icon: FileCode2, onClick: showDdl });
    menuItems.push({
      // The draft this opens is a `find()` on Mongo, so the row does not promise a SELECT.
      label: generatesSql
        ? t("db.selectRows")
        : consoleLanguage === "redis"
          ? t("db.scanKeysInConsole")
          : t("db.findDocuments"),
      icon: Play,
      onClick: () =>
        store.newConsole(
          connectionId,
          node.database ?? undefined,
          node.schema ?? undefined,
          selectStarFor(connectionId, node),
        ),
    });
    // Its own menu rather than eight more rows here: these are alternatives to each other and a
    // question of their own ("which statement?"), and folding them into the actions above would
    // bury "Open data" — the thing you actually came to do — under a wall of SQL verbs.
    menuItems.push({
      label: generateLabel,
      icon: Wand2,
      onClick: () => setGenerateMenu(menu),
    });
    // The table as a form, and rows to fill it with — SQL tables only: a view has no columns to
    // design, and a document store has no columns at all.
    if (generatesSql && node.kind === "table") {
      menuItems.push({
        label: t("db.design.open"),
        icon: PencilRuler,
        separated: true,
        onClick: () => openModal({ kind: "tableDesigner", connectionId, node: nodeRef }),
      });
      menuItems.push({
        label: t("db.fake.open"),
        icon: Dices,
        onClick: () => openModal({ kind: "fakeData", connectionId, node }),
      });
    }
  }
  if (isDefinition) {
    menuItems.push({ label: t("db.showDdl"), icon: FileCode2, onClick: showDdl });
  }
  if (isSchemaLike) {
    menuItems.push({ label: t("db.showObjects"), icon: LayoutList, onClick: showObjects });
  }
  if (node.kind === "database" || node.kind === "schema") {
    menuItems.push({
      label: t("db.newConsole"),
      icon: FileCode2,
      onClick: () =>
        store.newConsole(connectionId, node.database ?? undefined, node.schema ?? undefined),
    });
    // The diagram hangs off the level that *has* a shape to draw, which differs by engine: a schema
    // on the four SQL engines, and a database on Mongo, which has no schema level at all. Offering
    // it on a Mongo database rather than nowhere is the whole point — the collections and the
    // references between them are exactly what nobody can see from a tree.
    if (isSchemaLike) {
      menuItems.push({
        label: t("db.showDiagram"),
        icon: Network,
        onClick: () => store.openDiagram(connectionId, nodeRef, diagramLabel(node)),
      });
      if (generatesSql) {
        menuItems.push({
          label: t("db.compare.open"),
          icon: GitCompareArrows,
          onClick: () =>
            openModal({
              kind: "schemaCompare",
              connectionId,
              database: node.database,
              schema: node.kind === "schema" ? node.name : null,
            }),
        });
      }
    }
    // Creating, from the container you are pointing at. A draft in a console rather than a form:
    // a table is columns, types, keys and defaults, and a dialog that asked for all of that would
    // be a worse editor than the console next door — while the part that *is* worth automating,
    // qualifying the name with the right schema in the right quoting style, is done here.
    const engineKind = useDbStore.getState().connections.find((c) => c.id === connectionId)?.kind;
    if (engineKind) {
      menuItems.push({
        // The draft is `db.createCollection(…)` on Mongo, so the row says so — "New table here…"
        // over a Mongo database named something the engine has no word for.
        label: engineInfo(engineKind).sql ? t("db.createTable") : t("db.createCollection"),
        icon: Table2,
        separated: true,
        // On a SQL engine the designer, which writes the same CREATE TABLE from a form and shows it
        // before it runs; the draft in a console is one click on from there.
        onClick: () =>
          engineInfo(engineKind).sql
            ? openModal({ kind: "tableDesigner", connectionId, node: nodeRef })
            : store.newConsole(
            connectionId,
            node.database ?? undefined,
            node.schema ?? undefined,
            createTemplate("table", sqlKindOfConnection(connectionId) ?? engineKind, node.kind === "schema" || databaseIsSchema ? node.name : null),
          ),
      });
      // Only where a schema is a thing you can create: on Mongo it isn't, and under a schema the
      // answer to "new schema" is its database, not this node.
      if (node.kind === "database" && engineInfo(engineKind).sql && !engineInfo(engineKind).databaseIsSchema) {
        menuItems.push({
          label: t("db.createSchema"),
          icon: FolderPlus,
          onClick: () =>
            store.newConsole(
              connectionId,
              node.database ?? undefined,
              undefined,
              createTemplate("schema", sqlKindOfConnection(connectionId) ?? engineKind, null),
            ),
        });
      }
    }
  }
  /**
   * Filtering from the tree.
   *
   * One rule, all the way down: **you right-click the container and narrow what it holds.** A
   * database holds schemas, so that is where "which schemas are listed" belongs. A schema holds
   * tables and views and routines, so that is where those are narrowed — not on the folder rows
   * themselves, which you would have to expand the schema to reach in order to say something about
   * what is inside it.
   *
   * Which of a schema's folders is a *second* menu rather than four entries in this one, the same
   * shape "Generate SQL" uses two items above: the common answer is tables, and the other three are
   * one click further rather than three lines of noise on every schema's menu.
   *
   * The scope is the gesture, so the dialog itself never asks about it.
   */
  if (node.kind === "database" && !databaseIsSchema) {
    menuItems.push({
      label: t("db.filterMenu"),
      icon: Filter,
      separated: true,
      // On Mongo this level lists collections rather than schemas — the same filter, and the dialog
      // titles it in the engine's own word.
      onClick: () =>
        openModal({ kind: "objectFilter", connectionId, target: { kind: "schemas" } }),
    });
  } else if (node.kind === "schema" || databaseIsSchema) {
    menuItems.push({
      label: t("db.filterMenu"),
      icon: Filter,
      separated: true,
      // Anchored where the first menu was, so the second opens over it rather than wherever the
      // pointer drifted to while reading.
      onClick: () => setFilterMenu(menu),
    });
  }
  menuItems.push({
    label: t("db.copyName"),
    icon: Copy,
    onClick: () => void navigator.clipboard.writeText(qualifiedName(node)),
  });
  if (node.has_children) {
    menuItems.push({
      label: t("db.refresh"),
      icon: RefreshCw,
      onClick: () => void store.refreshNode(connectionId, nodeRef, key),
    });
  }
  /**
   * Dropping, from the tree.
   *
   * Last in the menu and marked as danger, which is the whole of its placement argument: every row
   * above this one is reversible or read-only, and the one that is not belongs at the far end where
   * nothing is reached on the way to something else. It is the only row in this menu that runs a
   * statement against the server without a console in between, which is why the confirmation names
   * the object and says what goes with it.
   *
   * Redis is excluded rather than served badly: its "tables" are keys, and `DEL` is already in the
   * generator menu under the name it actually has.
   */
  if (droppable && isRelation) {
    menuItems.push({
      label:
        node.kind === "view"
          ? t("db.dropView")
          : node.kind === "collection"
            ? t("db.dropCollection")
            : t("db.dropTable"),
      icon: Trash2,
      danger: true,
      separated: true,
      onClick: () => void dropRelation(),
    });
  } else if (droppable && isSchemaLike && engineKindOrNull !== null && canDropContainer(engineKindOrNull)) {
    menuItems.push({
      // Mongo has no schema level, so the container being dropped is the database — and the row
      // says the word that engine uses rather than one it has no concept of. MySQL's too: what it
      // drops is a database.
      label: generatesSql && !databaseIsSchema ? t("db.dropSchema") : t("db.dropDatabase"),
      icon: Trash2,
      danger: true,
      separated: true,
      onClick: () => void dropContainer(),
    });
  }

  return (
    <>
      <TreeRow
        depth={depth}
        at={at}
        /**
         * Dragging a relation out of the tree, to drop its name into a console.
         *
         * Only relations: a schema or a folder is not something a query names, and a column would
         * want a different reference than `schema.table` — worth having, but not by pretending it
         * is the same drag.
         *
         * The text is rendered here, at the press, rather than at the drop. The engine is known
         * here and the quoting rules live one import away in `sqlTemplates`; a console working it
         * out on release would be a second place in the app that knows how SQL Server spells a
         * quote. See `dbObjectDragStore`.
         */
        drag={
          isRelation
            ? {
                onPointerDown: (e) => {
                  // Left button only. A right-click opens the menu, and picking the row up under
                  // it would leave the tree dragging something the user never grabbed.
                  if (e.button !== 0) return;
                  const kind = sqlKindOfConnection(connectionId);
                  if (!kind) return;
                  e.currentTarget.setPointerCapture(e.pointerId);
                  dragPress(
                    {
                      connectionId,
                      text: objectReference(node, kind),
                      label: node.name,
                    },
                    e.clientX,
                    e.clientY,
                  );
                },
                onPointerMove: (e) => {
                  // No button held is a hover, whatever the store still remembers.
                  if (e.buttons === 0) return;
                  const origin = useDbObjectDragStore.getState().origin;
                  if (!origin || useDbObjectDragStore.getState().drag) return;
                  // The threshold is what keeps a click from being a one-pixel drag — without it
                  // every click on a table would arm a drop.
                  if (Math.hypot(e.clientX - origin.x, e.clientY - origin.y) < DRAG_THRESHOLD) return;
                  dragBegin();
                  // Capture is released so the console underneath receives its own pointer events;
                  // held, every move would keep reporting this row and no drop could be aimed.
                  e.currentTarget.releasePointerCapture(e.pointerId);
                },
              }
            : undefined
        }
        icon={<Icon size={14} />}
        name={node.name}
        detail={node.detail}
        badge={
          narrowing ? (
            <span
              // The pattern itself in the tooltip, because "filtered" alone leaves the next
              // question unanswered — you want to know *by what*, and then to go change it.
              title={t("db.narrowedBy", { pattern: narrowing })}
              aria-label={t("db.narrowedBy", { pattern: narrowing })}
              className="flex h-3.5 w-3.5 shrink-0 items-center justify-center text-[var(--cf-accent)]"
            >
              <Filter size={12} />
            </span>
          ) : undefined
        }
        expandable={node.has_children}
        expanded={expanded}
        loading={loading}
        onToggle={() => void store.toggleNode(connectionId, nodeRef, key)}
        onOpen={
          isRelation ? openData : isDefinition ? showDdl : isSchemaLike ? showObjects : undefined
        }
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
      />
      {expanded && error && (
        <p
          style={{ paddingLeft: noteInset(depth) }}
          className="flex items-start gap-1.5 py-1 pr-2 text-[12px] text-[var(--cf-danger)]"
        >
          <AlertTriangle size={13} className="mt-[2px] shrink-0" />
          <span className="min-w-0 break-words">{error}</span>
        </p>
      )}
      {expanded &&
        !error &&
        children?.map((child, index) => (
          <NodeSubtree
            key={child.id}
            connectionId={connectionId}
            node={child}
            depth={depth + 1}
            at={index}
            parentRef={nodeRef}
            parentKey={key}
          />
        ))}
      {expanded && !error && children?.length === 0 && (
        <p
          style={{ paddingLeft: noteInset(depth) }}
          className="py-1 text-[12px] text-[var(--cf-text-faint)]"
        >
          {t("db.empty")}
        </p>
      )}
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} items={menuItems} onClose={() => setMenu(null)} />
      )}
      {filterMenu && (
        <ContextMenu
          x={filterMenu.x}
          y={filterMenu.y}
          heading={t("db.filterMenu")}
          items={FILTERABLE_FOLDERS.map((entry) => ({
            label: t(entry.label),
            icon: Filter,
            separated: entry.separated,
            onClick: () =>
              openModal({
                kind: "objectFilter",
                connectionId,
                target: { kind: "objects", schema: node.name, folder: entry.folder },
              }),
          }))}
          onClose={() => setFilterMenu(null)}
        />
      )}
      {generateMenu && (
        <ContextMenu
          x={generateMenu.x}
          y={generateMenu.y}
          heading={generateLabel}
          items={GENERATED.filter(
            (entry) =>
              (!entry.appliesTo || entry.appliesTo.includes(node.kind)) &&
              (generatesSql || !entry.sqlOnly),
          ).map((entry) => ({
            label: t(
              // `generatesSql` already excludes "sql" here, but the compiler cannot see that
              // through the union, and narrowing it explicitly is what keeps the map's key type
              // honest rather than widening it to every language.
              generatesSql || consoleLanguage === "sql"
                ? entry.label
                : entry.altLabel?.[consoleLanguage] ?? entry.label,
            ),
            icon: entry.icon,
            separated: entry.separated,
            onClick: () => void generate(entry.template),
          }))}
          onClose={() => setGenerateMenu(null)}
        />
      )}
    </>
  );
}

/**
 * The statements the generator offers, grouped the way SQL itself is talked about: the ones that
 * read or change rows (DML), the ones that define the object (DDL), and the ones that say who may
 * touch it (DCL).
 *
 * Inside the DDL group the order is not alphabetical: `CREATE` first, then the two that destroy the
 * whole object. Being last in their group puts the most irreversible rows furthest from `SELECT` at
 * the top, which is where the pointer arrives.
 *
 * **The rows are named after what they produce, not after SQL.** A collection's menu offering
 * `SELECT COUNT(*)` and `CREATE TABLE` was describing statements Mongo cannot run: two of them
 * (`GRANT`/`REVOKE`) had no Mongo draft at all and fell through to a `find()`, which is a menu row
 * that quietly does something else. So `altLabel` renames the ones that exist elsewhere, and
 * `sqlOnly` removes the ones that do not.
 *
 * `altLabel` is keyed by *language* rather than being a single "the non-SQL name", because there
 * are now two non-SQL engines and `drop()` is not what Redis calls `DEL`. A row with no entry for
 * the language keeps its SQL name, which is only ever right for a row every engine spells the same.
 */
const GENERATED: {
  template: SqlTemplate;
  label: TranslationKey;
  /** What this row is called on each engine that has no SQL. Absent means the SQL name stands. */
  altLabel?: Partial<Record<"javascript" | "redis", TranslationKey>>;
  icon: LucideIcon;
  separated?: boolean;
  /** Node kinds the draft makes sense for. Absent means every relation this menu opens on. */
  appliesTo?: DbNodeKind[];
  /**
   * Hidden on engines with no SQL, because the operation itself does not exist there — not because
   * it is spelled differently. Mongo has no per-collection DDL (a collection appears when you write
   * to it) and no per-collection privileges (roles are granted on the `admin` database, to a user,
   * which is a different screen's job and not a draft about *this* object).
   */
  sqlOnly?: boolean;
}[] = [
  { template: "select", label: "db.sql.select", altLabel: { javascript: "db.mql.find", redis: "db.redis.scan" }, icon: Search },
  { template: "count", label: "db.sql.count", altLabel: { javascript: "db.mql.count", redis: "db.redis.dbsize" }, icon: Hash },
  { template: "insert", label: "db.sql.insert", altLabel: { javascript: "db.mql.insert", redis: "db.redis.set" }, icon: Plus },
  { template: "update", label: "db.sql.update", altLabel: { javascript: "db.mql.update", redis: "db.redis.hset" }, icon: Pencil },
  { template: "delete", label: "db.sql.delete", altLabel: { javascript: "db.mql.delete", redis: "db.redis.del" }, icon: Trash2 },
  { template: "create", label: "db.sql.create", icon: FileCode2, separated: true, sqlOnly: true },
  // Not offered on a view: a view holds no rows of its own, so `TRUNCATE` against one is an error
  // rather than a statement worth drafting. `DROP` is offered — it just becomes `DROP VIEW`.
  {
    template: "truncate",
    label: "db.sql.truncate",
    // `deleteMany({})` — the filterless delete that empties a collection and keeps it. Same intent
    // as TRUNCATE, and the draft says so in a comment above it.
    altLabel: { javascript: "db.mql.truncate", redis: "db.redis.empty" },
    icon: Eraser,
    appliesTo: ["table", "collection"],
  },
  // Not a trash can: lucide made `Trash` and `Trash2` one glyph, and this menu has DELETE above it.
  // Dropping is the whole object, so the mark is the table itself, crossed out.
  { template: "drop", label: "db.sql.drop", altLabel: { javascript: "db.mql.drop", redis: "db.redis.del" }, icon: Grid2x2X },
  { template: "grant", label: "db.sql.grant", icon: KeyRound, separated: true, sqlOnly: true },
  { template: "revoke", label: "db.sql.revoke", icon: KeyRound, sqlOnly: true },
];

/** `schema.table`, or just the name when there is no schema (Mongo). */
function qualifiedName(node: DbNode): string {
  return node.schema ? `${node.schema}.${node.name}` : node.name;
}

/** What a diagram tab is called. Qualified with the database, because two databases on the same
 * server routinely have a `public` schema and the tab strip has to tell them apart. */
function diagramLabel(node: DbNode): string {
  return node.database && node.kind === "schema" ? `${node.database}.${node.name}` : node.name;
}

/** The kind a connection's SQL is written in (`sqlKindOf`), or `null` for a row that has gone. */
function sqlKindOfConnection(connectionId: string): DbKind | null {
  const row = useDbStore.getState().connections.find((c) => c.id === connectionId);
  return row ? sqlKindOf(row) : null;
}

/** The starter statement "Select rows" drops into a new console. */
function selectStarFor(connectionId: string, node: DbNode): string {
  const connection = useDbStore.getState().connections.find((c) => c.id === connectionId);
  const language = connection ? engineInfo(connection.kind).consoleLanguage : "sql";
  if (language === "redis") {
    // A bounded scan, never `KEYS` — which the driver refuses anyway. The prefix is the key's own
    // namespace: `node.schema` holds it and `node.name` the last segment.
    const key = node.schema ? `${node.schema}:${node.name}` : node.name;
    return `SCAN 0 MATCH ${key}* COUNT 100`;
  }
  if (language === "javascript") {
    return `db.${node.name}.find({}).limit(50)`;
  }
  const target = qualifiedName(node);
  // `TOP` for IRIS and SQL Server, `FETCH FIRST` for Oracle, `LIMIT` for the rest: the console
  // runs this as-is, so it has to be valid in the dialect it lands in.
  if (connection?.kind === "sqlserver" || connection?.kind === "iris") {
    return `SELECT TOP 50 * FROM ${target}`;
  }
  if (connection?.kind === "oracle") return `SELECT * FROM ${target} FETCH FIRST 50 ROWS ONLY`;
  // A JDBC driver pages the way its catalogue entry says its engine does.
  if (connection?.kind === "jdbc") {
    const driver = effectiveDriver(rowDriverId(connection), useDriverStore.getState().settings);
    return limitedSelect(target, driver?.sql?.paging, 50);
  }
  return `SELECT * FROM ${target} LIMIT 50`;
}

// ---------------------------------------------------------------------------
// Environment sections
// ---------------------------------------------------------------------------

/**
 * One list of connections drawn by environment: Sin entorno, DEV, TEST, PROD — see `byEnvironment`.
 *
 * The headings only appear when the list spans more than one environment: over a list that is all
 * one kind (or that nobody has marked) a heading says nothing, and the tree stays the flat list it
 * was. `index` and `total` are the row's place in its own section, because that is where «Subir» and
 * «Bajar» move it (`swapWithNeighbour`).
 */
function EnvironmentSections({ rows }: { rows: DbConnectionRow[] }) {
  const t = useT();
  const sections = useMemo(() => byEnvironment(rows), [rows]);
  const headed = sections.length > 1;
  return (
    <>
      {sections.map(([environment, members]) => (
        <div key={environment || "none"}>
          {headed && (
            <div className="flex items-center gap-1.5 px-2 pb-0.5 pt-2 text-[10px] font-semibold uppercase tracking-wide text-[var(--cf-text-faint)]">
              <span
                aria-hidden
                className="h-1.5 w-1.5 shrink-0 rounded-full"
                style={{ background: environment ? ENVIRONMENT_COLOR[environment] : "var(--cf-border)" }}
              />
              <span className="min-w-0 flex-1 truncate">
                {environment ? t(`db.env.${environment}`) : t("db.envSection.none")}
              </span>
              <span className="shrink-0 font-medium tracking-normal tabular-nums">{members.length}</span>
            </div>
          )}
          {members.map((row, index) => (
            <ConnectionBranch key={row.id} row={row} index={index} total={members.length} />
          ))}
        </div>
      ))}
    </>
  );
}

// ---------------------------------------------------------------------------
// One connection
// ---------------------------------------------------------------------------

function ConnectionBranch({
  row,
  index,
  total,
}: {
  row: DbConnectionRow;
  /** Place among the rows it is drawn with — its group's members, or the loose list. Only for the
   * stagger and for hiding the "move up" item on the first row; the move itself is the store's. */
  index: number;
  total: number;
}) {
  const t = useT();
  const press = useDbDragStore((s) => s.press);
  const begin = useDbDragStore((s) => s.begin);
  const hoverDrag = useDbDragStore((s) => s.hover);
  const isDropTarget = useDbDragStore((s) => s.drag !== null && s.overConnectionId === row.id);
  const commitDrop = useDbDrop();
  const rootRef: DbNodeRef = { kind: "root", database: null, schema: null, name: null };
  const key = nodeKey(row.id, rootRef);
  const expanded = useDbStore((s) => s.expanded.includes(key));
  const loading = useDbStore((s) => s.loadingNodes.includes(key));
  const children = useDbStore((s) => s.children[key]);
  const error = useDbStore((s) => s.nodeErrors[key]);
  const connected = useDbStore((s) => s.connected.includes(row.id));
  const busy = useDbStore((s) => s.connecting.includes(row.id));
  const connections = useDbStore((s) => s.connections);
  // Filtered *outside* the selector: a selector that builds a new array returns a different snapshot
  // on every store read, which is an infinite render loop the moment anything else in the store
  // changes — connecting, which writes `connected` and `children`, was enough to trip it.
  const allConsoles = useDbStore((s) => s.consoles);
  const consoles = useMemo(
    () => allConsoles.filter((c) => c.connection_id === row.id),
    [allConsoles, row.id],
  );
  const groups = useDbStore((s) => s.groups);
  const openModal = useDbModalStore((s) => s.openDbModal);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  /** Where to put it. A second menu rather than a submenu: `ContextMenu` has no nesting, and the
   * list of groups is exactly the sort of thing that would need one. */
  const [groupMenu, setGroupMenu] = useState<{ x: number; y: number } | null>(null);
  /** The workspace chooser, same reasoning as `groupMenu` — it carries its own items and heading. */
  const [scopeMenu, setScopeMenu] = useState<{
    x: number;
    y: number;
    items: MenuItem[];
    heading: string;
  } | null>(null);

  const store = useDbStore.getState();
  const selected = useDbStore((s) => s.selectedConnectionId === row.id);

  const move = (direction: -1 | 1) => void store.moveConnection(row.id, direction);

  /**
   * ⌥↑/⌥↓ move this connection — `Alt` rather than the bare arrows: bare up/down is how a tree moves
   * the *cursor*, and a key that reorders the estate must not be the one a hand reaches for to look
   * around. Registered commands now (they were a `keydown` on the row), tied to this row's element
   * and declined unless the row itself has the focus, so every connection can register without the
   * one on screen first taking the key for the others.
   */
  const branchRowRef = useRef<HTMLDivElement>(null);
  const moveFromKeyboard = (e: KeyboardEvent, direction: -1 | 1) => {
    if (e.target !== branchRowRef.current) return false;
    store.selectConnection(row.id);
    move(direction);
  };
  useShortcutHandlers(
    {
      "db.moveConnectionUp": (e) => moveFromKeyboard(e, -1),
      "db.moveConnectionDown": (e) => moveFromKeyboard(e, 1),
    },
    { root: branchRowRef },
  );

  /** Every folder the tree knows about — the rows the user made, plus any name a connection carries
   * without one — so "move to" can never be missing a group that is visibly on screen. */
  const groupNames = [
    ...new Set([
      ...groups.map((group) => group.name.trim()),
      ...connections.map((c) => c.group_name.trim()),
    ]),
  ]
    .filter((name) => name !== UNGROUPED)
    .sort((a, b) => a.localeCompare(b));

  const groupItems: MenuItem[] = [
    {
      label: t("db.ungrouped"),
      icon: FolderOpen,
      onClick: () => void store.setConnectionGroup(row.id, UNGROUPED),
    },
    ...groupNames.map((name, i) => ({
      label: name,
      icon: FolderCode,
      separated: i === 0,
      onClick: () => void store.setConnectionGroup(row.id, name),
    })),
  ];

  const menuItems: MenuItem[] = [
    {
      label: t("db.newConsole"),
      icon: FileCode2,
      onClick: () => store.newConsole(row.id),
    },
    // While the round trip is in flight the entry says so and does nothing: clicking "Connect"
    // twice would open a second session behind the first, and the menu is where that is easiest to
    // do by accident.
    busy
      ? {
          label: connected ? t("db.disconnecting") : t("db.connecting"),
          icon: Loader2,
          disabled: true,
          onClick: () => {},
        }
      : connected
        ? { label: t("db.disconnect"), icon: Plug, onClick: () => void store.disconnect(row.id) }
        : { label: t("db.connect"), icon: PlugZap, onClick: () => void store.connect(row.id) },
    {
      label: t("db.refresh"),
      icon: RefreshCw,
      onClick: () => void store.refreshNode(row.id, rootRef, key),
    },
    // The server as a whole: what is running on it, and its data out to a file or back in.
    ...(sessionDialect(row.kind)
      ? [
          {
            label: t("db.sessions"),
            icon: Activity,
            separated: true,
            onClick: () => openModal({ kind: "sessions", connectionId: row.id, database: null }),
          },
        ]
      : []),
    ...(backupSupported(row.kind)
      ? [
          {
            label: t("db.backup.backup"),
            icon: HardDriveDownload,
            separated: !sessionDialect(row.kind),
            onClick: () => openModal({ kind: "backup", connectionId: row.id, database: null, mode: "backup" }),
          },
          {
            label: t("db.backup.restore"),
            icon: HardDriveUpload,
            onClick: () => openModal({ kind: "backup", connectionId: row.id, database: null, mode: "restore" }),
          },
        ]
      : []),
    {
      label: t("db.editConnection"),
      separated: true,
      icon: Pencil,
      onClick: () => openModal({ kind: "connection", connectionId: row.id }),
    },
    {
      label: t("db.duplicate"),
      icon: Copy,
      onClick: () => void store.duplicateConnection(row.id),
    },
    {
      label: t("db.share.action"),
      icon: Share2,
      onClick: () => openModal({ kind: "shareConnection", connectionId: row.id }),
    },
    {
      label: `${t("db.moveToGroup")}…`,
      icon: FolderCode,
      separated: true,
      // Anchored where the first menu was, so the second opens over it rather than wherever the
      // pointer drifted to while reading.
      onClick: () => setGroupMenu(menu),
    },
    ...scopeMenuItems({
      scope: row.scope,
      anchor: menu ?? { x: 0, y: 0 },
      openMenu: (next) => {
        setMenu(null);
        setScopeMenu(next);
      },
      onSetGlobal: (global) => void useDbStore.getState().setConnectionScope(row.id, global),
      share: {
        name: row.name,
        rowIds: [row.id],
        home: row.workspace_id,
        onShare: (workspaces) => void useDbStore.getState().setConnectionScope(row.id, true, workspaces),
      },
      onMoveToWorkspace: (workspaceId) =>
        void useDbStore.getState().moveConnectionToWorkspace(row.id, workspaceId),
    }),
  ];
  if (index > 0) {
    menuItems.push({ label: t("db.moveUp"), icon: ArrowUp, onClick: () => move(-1), separated: true });
  }
  if (index < total - 1) {
    menuItems.push({ label: t("db.moveDown"), icon: ArrowDown, onClick: () => move(1) });
  }
  menuItems.push({
    label: t("db.delete"),
    icon: Trash2,
    danger: true,
    separated: true,
    onClick: async () => {
      if (await confirmAction(t("db.deleteConfirm", { name: row.name }))) {
        void store.deleteConnection(row.id);
      }
    },
  });

  // The engine's own tile, not the generic cylinder. A connection row used to carry the same
  // `Database` icon as the `postgres` database *inside* it, so the two levels of the tree that mean
  // the most different things looked identical — and nothing anywhere in the row said whether you
  // were pointing at IRIS or at Mongo. This is the same tile the tab strip and the toolbars draw,
  // and the glyph the engine picker and the connection dialog use, so an engine looks like itself
  // everywhere it appears.
  const driverSettings = useDriverStore((s) => s.settings);
  const driver = effectiveDriver(rowDriverId(row), driverSettings);
  const environment = useConnectionEnvironment(row.id);
  const aiAccess = useConnectionAiAccess(row.id);
  const markColumns = useConnectionMarkColumns();
  const engineLabel = driverEngineInfo(driver, row.kind).label;

  return (
    <>
      <TreeRow
        depth={0}
        at={index}
        drag={{
          onPointerDown: (e) => {
            // Left button only. A right-click opens the menu, and picking the row up under it would
            // leave the tree dragging something the user never grabbed.
            if (e.button !== 0) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            press(row.id, row.group_name, e.clientX, e.clientY);
          },
          onPointerMove: (e) => {
            const origin = useDbDragStore.getState().origin;
            if (!origin || useDbDragStore.getState().drag) return;
            // The threshold is what keeps a click from being a one-pixel drag.
            if (Math.hypot(e.clientX - origin.x, e.clientY - origin.y) < DRAG_THRESHOLD) return;
            begin();
            setDragCursor(true);
            // Capture is released so the rows the pointer crosses receive their own enter events —
            // with it held, every move would keep reporting this row.
            e.currentTarget.releasePointerCapture(e.pointerId);
          },
          onPointerEnter: () => hoverDrag(row.id, row.group_name),
          onPointerUp: () => commitDrop(row.group_name, row.id),
        }}
        dropTarget={isDropTarget}
        icon={<EngineBadge kind={row.kind} driver={driver} label={engineLabel} size={18} />}
        name={row.name}
        strong={connected}
        detail={undefined}
        // The same mark the notes shelf and the collection tree use, in the slot that already
        // exists for it — so "this one is on every workspace's shelf" reads identically in all
        // three trees.
        // One fixed-width column per mark that any connection carries, empty where this one has
        // none, so the marks line up down the tree rather than each row packing its own rightwards.
        // The environment comes first: a row without one leaves its gap beside the name, and the
        // AI mark stays against the edge where every row has it.
        badge={
          markColumns.ai || markColumns.environment || markColumns.scope ? (
            <span className="flex shrink-0 items-center gap-1">
              {markColumns.environment && (
                <span className={MARK_ENVIRONMENT_COLUMN}>
                  <EnvironmentChip environment={environment} />
                </span>
              )}
              {markColumns.ai && (
                <span className={MARK_ICON_COLUMN}>
                  <AiAccessMark access={aiAccess} />
                </span>
              )}
              {markColumns.scope && (
                <span className={MARK_ICON_COLUMN}>
                  {row.scope !== "workspace" && (
                    <span
                      title={t(row.scope === "shared" ? "scope.sharedBadge" : "scope.globalBadge")}
                      aria-label={t(row.scope === "shared" ? "scope.sharedBadge" : "scope.globalBadge")}
                      className="flex shrink-0 items-center text-[var(--cf-text-faint)]"
                    >
                      {row.scope === "shared" ? <Layers size={12} /> : <Globe size={12} />}
                    </span>
                  )}
                </span>
              )}
            </span>
          ) : undefined
        }
        // No hover on the name (user, 2026-12-10): where it points is in the connection dialog.
        expandable
        expanded={expanded}
        loading={loading}
        active={selected}
        onToggle={() => void store.toggleNode(row.id, rootRef, key)}
        onOpen={() => store.newConsole(row.id)}
        onSelect={() => store.selectConnection(row.id)}
        // ⌥↑/⌥↓ reorder it: see `moveFromKeyboard` above.
        rowRef={branchRowRef}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          // Right-clicking selects too: a menu about this connection that left the selection on
          // another one would put two rows on screen claiming to be the one being acted on.
          store.selectConnection(row.id);
          setMenu({ x: e.clientX, y: e.clientY });
        }}
        leading={<ConnectionDot kind={row.kind} driver={driver} connected={connected} busy={busy} />}
      />
      {/* Saved consoles sit above the server's own tree: they are this workspace's work, and the
          reason to open a connection more often than the schema is. */}
      {expanded && <SavedConsolesFolder consoles={consoles} connectionId={row.id} />}
      {expanded && error && (
        <p
          style={{ paddingLeft: noteInset(0) }}
          className="flex items-start gap-1.5 py-1 pr-2 text-[12px] text-[var(--cf-danger)]"
        >
          <AlertTriangle size={13} className="mt-[2px] shrink-0" />
          <span className="min-w-0 break-words">{error}</span>
        </p>
      )}
      {expanded &&
        !error &&
        children?.map((child, childIndex) => (
          <NodeSubtree
            key={child.id}
            connectionId={row.id}
            node={child}
            depth={1}
            at={childIndex}
            parentRef={rootRef}
            parentKey={key}
          />
        ))}
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} items={menuItems} onClose={() => setMenu(null)} />
      )}
      {groupMenu && (
        <ContextMenu
          x={groupMenu.x}
          y={groupMenu.y}
          items={groupItems}
          heading={t("db.moveToGroup")}
          onClose={() => setGroupMenu(null)}
        />
      )}

      {scopeMenu && (
        <ContextMenu
          x={scopeMenu.x}
          y={scopeMenu.y}
          items={scopeMenu.items}
          heading={scopeMenu.heading}
          onClose={() => setScopeMenu(null)}
        />
      )}
    </>
  );
}

/**
 * The connection's saved consoles, under a folder of their own.
 *
 * Loose leaves between the connection and its databases read as "something odd is in my schema" —
 * a saved console called `Console 1` sitting where `postgres` sits says nothing about what it is or
 * that it can be saved at all. A named folder answers both, so it is drawn even when empty: it is
 * the only place in the app that says saving a console is a thing you can do, and a folder that
 * appears only once you have already found the feature teaches nobody.
 *
 * Open/closed is local state rather than the store's `expanded`: that list is keyed by server nodes
 * and cleared whenever a connection is touched, and this folder has nothing to do with a session.
 *
 * Folded on arrival. What you open a connection to look at is its databases, and this folder sat
 * above them with every saved console unrolled — pushing the tree itself down the panel by however
 * many consoles had accumulated. The count stays on the row while it is folded, which is the part
 * that has to be visible: it says there is something in here without spending the room to list it.
 */
function SavedConsolesFolder({
  consoles,
  connectionId,
}: {
  consoles: DbConsole[];
  connectionId: string;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const store = useDbStore.getState();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);

  return (
    <>
      <TreeRow
        depth={1}
        icon={<FolderCode size={14} />}
        name={t("db.savedConsoles")}
        detail={consoles.length > 0 ? String(consoles.length) : undefined}
        expandable
        expanded={open}
        onToggle={() => setOpen((current) => !current)}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
      />
      {open && consoles.length === 0 && (
        <p
          style={{ paddingLeft: noteInset(1) }}
          className="py-1 pr-2 text-[12px] leading-snug text-[var(--cf-text-faint)]"
        >
          {t("db.savedConsolesEmpty")}
        </p>
      )}
      {open &&
        consoles.map((console, at) => (
          <SavedConsoleRow
            key={console.id}
            console={console}
            connectionId={connectionId}
            at={at}
          />
        ))}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={[
            {
              label: t("db.newConsole"),
              icon: FileCode2,
              onClick: () => store.newConsole(connectionId),
            },
          ]}
          onClose={() => setMenu(null)}
        />
      )}
    </>
  );
}

/**
 * A saved console's row while it is being named, in place of the row itself.
 *
 * Editing where the name is read rather than in a dialog, because renaming is one word long and a
 * modal to type one word into is three clicks around it. Enter and blur commit, Escape leaves the
 * name alone — and the flag that says *which* console is being renamed lives in the store, so the
 * save that creates one can set it and have the row come up ready to type in.
 */
function ConsoleNameInput({ saved }: { saved: DbConsole }) {
  const [value, setValue] = useState(saved.name);
  const store = useDbStore.getState();
  // Escape unmounts this row, and an unmount is not a blur React will tell us about — but it costs
  // nothing to be sure the cancel path can never be overtaken by the commit one.
  const cancelled = useRef(false);

  return (
    <div style={{ paddingLeft: ROW_INSET + 2 * INDENT }} className="flex h-7 items-center gap-2 pr-2">
      <span className="h-3.5 w-3.5 shrink-0" />
      <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center text-[var(--cf-text-faint)]">
        <FileCode2 size={14} />
      </span>
      <input
        autoFocus
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={() => {
          if (!cancelled.current) void store.renameConsole(saved.id, value);
        }}
        onKeyDown={(e) => {
          // The tree above listens for arrows and Enter; none of that should reach it from here.
          e.stopPropagation();
          if (e.key === "Enter") {
            e.preventDefault();
            void store.renameConsole(saved.id, value);
          } else if (e.key === "Escape") {
            e.preventDefault();
            cancelled.current = true;
            store.setRenamingConsole(null);
          }
        }}
        className={INLINE_NAME_FIELD}
      />
    </div>
  );
}

/** The box a tree row turns into while it is being named: the field's fill with its focus ring
 * already on — it only exists while focused — at the height of the row it replaces, less a margin. */
const INLINE_NAME_FIELD =
  "h-[22px] min-w-0 flex-1 select-text rounded-[5px] border border-[var(--cf-accent)] bg-[var(--cf-field)] px-1.5 text-[13px] font-normal normal-case tracking-normal text-[var(--cf-text)] shadow-[0_0_0_3px_color-mix(in_oklab,var(--cf-accent)_20%,transparent)] outline-none";

/**
 * The inline editor a group is named in. Selects on mount, commits on Enter or blur, cancels on
 * Escape — the same shape `ConsoleNameInput` has, and for the same reason: naming a folder is one
 * word, and a modal to type one word into is three clicks around it.
 */
function GroupNameInput({
  value,
  onCommit,
  onCancel,
}: {
  value: string;
  onCommit: (value: string) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(value);
  // Escape unmounts this row, and an unmount is not a blur React will tell us about — but it costs
  // nothing to be sure the cancel path can never be overtaken by the commit one.
  const settled = useRef(false);

  const commit = () => {
    if (settled.current) return;
    settled.current = true;
    onCommit(draft);
  };

  return (
    <input
      autoFocus
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={commit}
      onKeyDown={(e) => {
        // The tree above listens for arrows and Enter; none of that should reach it from here.
        e.stopPropagation();
        if (e.key === "Enter") {
          e.preventDefault();
          commit();
        } else if (e.key === "Escape") {
          e.preventDefault();
          settled.current = true;
          onCancel();
        }
      }}
      className={INLINE_NAME_FIELD}
    />
  );
}

/**
 * One folder in the connection tree, with its connections under it.
 *
 * The folder is drawn as a section heading — the small uppercase label the app puts over a group of
 * rows ("LOCAL 2") — with a chevron, because it still folds. It used to be a row of its own, a
 * folder icon and a name at the size of the connections, which made a shelf look like one more
 * thing on the shelf. A heading needs no indent under it to say what belongs to it, so the members
 * sit at the tree's own left edge and a connection's subtree never learns it is in a folder.
 *
 * It does carry a folder glyph, at the heading's own size (user request): a bare uppercase word read
 * as a caption, not as "a group of connections". Closed while folded, open while its members show —
 * the same folder the "new group" button and the naming row draw with a plus.
 */
function GroupSection({
  group,
  members,
  collapsed,
  at,
  onToggle,
  onNewGroup,
}: {
  group: string;
  members: DbConnectionRow[];
  collapsed: boolean;
  at: number;
  onToggle: () => void;
  onNewGroup: () => void;
}) {
  const t = useT();
  const store = useDbStore.getState();
  const openModal = useDbModalStore((s) => s.openDbModal);
  const hoverDrag = useDbDragStore((s) => s.hover);
  const isDropTarget = useDbDragStore(
    (s) => s.drag !== null && s.overGroup === group && s.overConnectionId === null,
  );
  const commitDrop = useDbDrop();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [driverMenu, setDriverMenu] = useState<{ x: number; y: number } | null>(null);
  const [scopeMenu, setScopeMenu] = useState<{
    x: number;
    y: number;
    items: MenuItem[];
    heading: string;
  } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const groups = useDbStore((s) => s.groups);

  /**
   * Whether this folder is on every workspace's shelf.
   *
   * Read off the `db_groups` row when there is one, and off the members when there is not — a group
   * can be implied by a connection's `group_name` alone, with no row of its own, and that one is
   * global exactly when the connections carrying its name are. `every` rather than `some`: a folder
   * drawn as global whose contents are half invisible elsewhere would be lying about the more
   * important half.
   */
  const groupScope: RowScope =
    groups.find((entry) => entry.name.trim() === group)?.scope ??
    (members.length > 0 && members.every((member) => member.scope === "global")
      ? "global"
      : members.length > 0 && members.every((member) => member.scope === "shared")
        ? "shared"
        : "workspace");

  const label = group || t("db.ungrouped");

  /**
   * Deleting a folder, with the one thing worth confirming spelled out.
   *
   * The connections survive — the backend moves them to ungrouped and never deletes them — so the
   * prompt says exactly that rather than the generic "are you sure": the fear this dialog exists to
   * answer is "am I about to lose my databases, their consoles and their saved passwords", and the
   * answer is no.
   */
  const removeGroup = async () => {
    const message =
      members.length > 0
        ? t("db.deleteGroupWithConnections", { name: label, count: String(members.length) })
        : t("db.deleteGroupConfirm", { name: label });
    if (await confirmAction(message)) void store.deleteGroup(group);
  };

  const menuItems: MenuItem[] = [
    {
      label: `${t("db.newConnectionHere")}…`,
      icon: Plus,
      onClick: () => setDriverMenu(menu),
    },
    { label: t("db.newGroup"), icon: FolderPlus, onClick: onNewGroup },
  ];
  // Renaming or deleting the ungrouped bucket is meaningless: it is the absence of a group, so
  // renaming it would write a literal name onto every connection that deliberately has none, and
  // deleting it would have nothing to delete.
  if (group !== UNGROUPED) {
    // Where this folder sits among the ones that can be ordered. `-1` for a group implied by a
    // connection's `group_name` with no `db_groups` row: it has no `sort_order` to write, so it is
    // drawn after the real folders and the two rows below are not offered on it — see
    // `groupConnections`.
    const orderedAt = groups.findIndex((entry) => entry.name.trim() === group);
    menuItems.push(
      {
        label: t("db.renameGroup"),
        icon: Pencil,
        separated: true,
        onClick: () => setRenaming(true),
      },
    );
    // The same pair the connection rows carry, one level up — see `moveGroup`. Offered only where
    // there is somewhere to go, so the menu never holds a row that does nothing.
    if (orderedAt > 0) {
      menuItems.push({
        label: t("db.moveUp"),
        icon: ArrowUp,
        separated: true,
        onClick: () => void useDbStore.getState().moveGroup(group, -1),
      });
    }
    if (orderedAt >= 0 && orderedAt < groups.length - 1) {
      menuItems.push({
        label: t("db.moveDown"),
        icon: ArrowDown,
        separated: orderedAt === 0,
        onClick: () => void useDbStore.getState().moveGroup(group, 1),
      });
    }
    menuItems.push(
      ...scopeMenuItems({
        scope: groupScope,
        anchor: menu ?? { x: 0, y: 0 },
        openMenu: (next) => {
          setMenu(null);
          setScopeMenu(next);
        },
        onSetGlobal: (global) => void useDbStore.getState().setGroupScope(group, global),
        share: {
          name: label,
          // The folder's own row and its members: they all carry one list (`set_group_scope_with`).
          rowIds: [
            ...groups.filter((entry) => entry.name.trim() === group).map((entry) => entry.id),
            ...members.map((member) => member.id),
          ],
          home: null,
          onShare: (workspaces) => void useDbStore.getState().setGroupScope(group, true, workspaces),
        },
        onMoveToWorkspace: (workspaceId) =>
          void useDbStore.getState().moveGroupToWorkspace(group, workspaceId),
        separated: true,
      }),
      {
        label: t("db.deleteGroup"),
        icon: Trash2,
        danger: true,
        separated: true,
        onClick: () => void removeGroup(),
      },
    );
  }

  return (
    <div>
      <div
        role="treeitem"
        aria-expanded={!collapsed}
        tabIndex={0}
        // Dropping on the heading means "into this group, at the end" — the move that has no row to
        // aim at, and the only way into a group that is empty or collapsed.
        onPointerEnter={() => hoverDrag(null, group)}
        onPointerUp={() => commitDrop(group, null)}
        onClick={onToggle}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onToggle();
          }
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
        style={riseDelay(at)}
        className={`${sectionLabelClass} cf-rise group w-full cursor-default rounded-md text-left ${
          isDropTarget
            ? "bg-[var(--cf-accent-soft)] ring-1 ring-[var(--cf-accent)]"
            : "hover:text-[var(--cf-text-muted)]"
        }`}
      >
        <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">
          {collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
        </span>
        {collapsed ? (
          <Folder size={13} className="shrink-0 text-[var(--cf-text-muted)]" />
        ) : (
          <FolderOpen size={13} className="shrink-0 text-[var(--cf-text-muted)]" />
        )}
        {renaming ? (
          <GroupNameInput
            value={group}
            onCommit={(value) => {
              setRenaming(false);
              if (value.trim()) void store.renameGroup(group, value.trim());
            }}
            onCancel={() => setRenaming(false)}
          />
        ) : (
          <>
            <span className="min-w-0 flex-1 truncate">{label}</span>
            <span className="shrink-0 font-medium tracking-normal tabular-nums">
              {members.length}
            </span>
          </>
        )}
      </div>

      {!collapsed && (
        <div>
          <EnvironmentSections rows={members} />
        </div>
      )}

      {menu && (
        <ContextMenu x={menu.x} y={menu.y} items={menuItems} onClose={() => setMenu(null)} />
      )}
      {driverMenu && (
        <DriverMenu
          x={driverMenu.x}
          y={driverMenu.y}
          onPick={(driver) => openModal({ kind: "newConnection", driver, group })}
          onManage={() => openModal({ kind: "drivers" })}
          onImport={() => openModal({ kind: "importConnection", group })}
          onClose={() => setDriverMenu(null)}
        />
      )}
      {scopeMenu && (
        <ContextMenu
          x={scopeMenu.x}
          y={scopeMenu.y}
          items={scopeMenu.items}
          heading={scopeMenu.heading}
          onClose={() => setScopeMenu(null)}
        />
      )}
    </div>
  );
}

/** One saved console, as a leaf under its connection. */
function SavedConsoleRow({
  console: saved,
  connectionId,
  at,
}: {
  console: DbConsole;
  connectionId: string;
  at: number;
}) {
  const t = useT();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const renaming = useDbStore((s) => s.renamingConsoleId === saved.id);
  const store = useDbStore.getState();
  const open = () => store.openConsole(connectionId, saved.id);

  if (renaming) return <ConsoleNameInput saved={saved} />;

  const items: MenuItem[] = [
    { label: t("db.openInConsole"), icon: FileCode2, onClick: open },
    {
      label: t("db.rename"),
      icon: Pencil,
      onClick: () => store.setRenamingConsole(saved.id),
    },
    {
      label: t("db.delete"),
      icon: Trash2,
      danger: true,
      onClick: async () => {
        if (await confirmAction(t("db.deleteConsoleConfirm", { name: saved.name }))) {
          void store.deleteConsole(saved.id);
        }
      },
    },
  ];

  return (
    <>
      <TreeRow
        depth={2}
        at={at}
        icon={<FileCode2 size={12} />}
        name={saved.name}
        detail={saved.database_name}
        expandable={false}
        expanded={false}
        onToggle={open}
        onOpen={open}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
      />
      {menu && <ContextMenu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)} />}
    </>
  );
}

// ---------------------------------------------------------------------------
// Search across what has been loaded
// ---------------------------------------------------------------------------

/**
 * Searches the nodes already read, not the server.
 *
 * A server-side search would need a catalog query per engine and would still only cover the
 * databases the user has opened. Being explicit that this searches "what you've expanded" is more
 * honest than a search box that silently misses half the schema — and the count says how much was
 * looked at.
 */
/** The heading over one connection's hits: the same engine tile and environment chip as its row in
 * the tree, so a result under PROD looks like it belongs to PROD. A component of its own because
 * both come from per-connection hooks. */
function SearchConnectionHeading({ connection, count }: { connection: DbConnectionRow; count: number }) {
  const driverSettings = useDriverStore((s) => s.settings);
  const driver = effectiveDriver(rowDriverId(connection), driverSettings);
  const environment = useConnectionEnvironment(connection.id);
  const engineLabel = driverEngineInfo(driver, connection.kind).label;
  return (
    <div className={`${sectionLabelClass} normal-case tracking-normal`}>
      <EngineBadge kind={connection.kind} driver={driver} label={engineLabel} size={14} />
      <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--cf-text-muted)]">{connection.name}</span>
      <EnvironmentChip environment={environment} />
      <span className="shrink-0 font-medium tabular-nums">{count}</span>
    </div>
  );
}

function SearchResults({ query }: { query: string }) {
  const t = useT();
  const children = useDbStore((s) => s.children);
  const connections = useDbStore((s) => s.connections);
  const store = useDbStore.getState();

  const hits = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const out: { connectionId: string; node: DbNode }[] = [];
    let scanned = 0;
    for (const [key, nodes] of Object.entries(children)) {
      const connectionId = key.split("|")[0];
      for (const node of nodes) {
        scanned += 1;
        if (
          (node.kind === "table" || node.kind === "view" || node.kind === "collection") &&
          node.name.toLowerCase().includes(needle)
        ) {
          out.push({ connectionId, node });
        }
      }
    }
    // Grouped by connection, in the order the tree lists them. A flat list repeated
    // `TrakCare QA DB2 / UAT-ACHS / SQLUser` under every hit — the one fact you need to tell two
    // `PA_Person` tables apart was buried in the same line as the parts that never change. The cap
    // applies before grouping, so it still bounds the rows drawn, not the groups.
    const capped = out.slice(0, MAX_RESULTS);
    const byConnection = new Map<string, DbNode[]>();
    for (const { connectionId, node } of capped) {
      const list = byConnection.get(connectionId);
      if (list) list.push(node);
      else byConnection.set(connectionId, [node]);
    }
    const order = new Map(connections.map((c, i) => [c.id, i]));
    const groups = [...byConnection.entries()]
      .map(([connectionId, nodes]) => ({ connectionId, nodes }))
      .sort(
        (a, b) =>
          (order.get(a.connectionId) ?? Number.MAX_SAFE_INTEGER) -
          (order.get(b.connectionId) ?? Number.MAX_SAFE_INTEGER),
      );
    return { out: capped, groups, scanned };
  }, [children, connections, query]);

  if (hits.out.length === 0) {
    return (
      <p className="px-4 py-4 text-center text-[12px] text-[var(--cf-text-faint)]">
        {t("db.searchNoResults", { query: query.trim() })}
      </p>
    );
  }

  return (
    <div className="min-h-0 flex-1 overflow-auto px-2 pb-2.5">
      {hits.groups.map(({ connectionId, nodes }) => {
        const connection = connections.find((c) => c.id === connectionId);
        return (
          <div key={connectionId} role="group" aria-label={connection?.name ?? connectionId}>
            {connection ? (
              <SearchConnectionHeading connection={connection} count={nodes.length} />
            ) : (
              <div className={sectionLabelClass}>
                <span className="min-w-0 flex-1 truncate">{connectionId}</span>
              </div>
            )}
            {nodes.map((node) => {
              const Icon = nodeIcon(node.kind);
              // The connection is in the heading now; what is left to say is where inside it.
              const path = [node.database, node.schema].filter(Boolean).join(" / ");
              return (
                <button
                  key={`${connectionId}|${node.id}`}
                  onClick={() => store.openData(connectionId, nodeRefOf(node), node.name)}
                  title={[connection?.name, path, node.name].filter(Boolean).join(" / ")}
                  className={rowClass(false, "py-1.5")}
                >
                  <Icon size={14} className="shrink-0 text-[var(--cf-text-faint)]" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] text-[var(--cf-text)]">{node.name}</span>
                    {path && (
                      <span className="block truncate text-[11px] text-[var(--cf-text-faint)]">{path}</span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        );
      })}
      <p className="px-2 py-2 text-[11px] text-[var(--cf-text-faint)]">
        {t("db.searchScope", { n: String(hits.scanned) })}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The sidebar
// ---------------------------------------------------------------------------

/**
 * The way into «Archivos de datos», pinned under the tree.
 *
 * A row of its own rather than a third segment beside Explorador and Historial: those two are
 * lists about connections, and this is a different kind of source — Parquet, CSV and JSON files
 * read as tables, with no connection at all. Pressed again, it goes back to the connections.
 */
function DataFilesEntry({ active, onToggle }: { active: boolean; onToggle: () => void }) {
  const t = useT();
  const openCount = useDataFilesStore((s) => s.open.length);
  return (
    <div className="shrink-0 border-t border-[var(--cf-border)] p-1.5">
      <Tooltip label={t("datafiles.title")} description={t("datafiles.entryHint")} side="right">
        <button
          type="button"
          aria-pressed={active}
          onClick={onToggle}
          className={rowClass(active, "h-8 !gap-2 !px-2 !text-[12.5px]")}
        >
          <FileSpreadsheet size={14} className="shrink-0 text-[var(--cf-text-muted)]" aria-hidden />
          <span className="min-w-0 flex-1 truncate">{t("datafiles.title")}</span>
          {openCount > 0 && <span className="shrink-0 text-[11px] tabular-nums text-[var(--cf-text-faint)]">{openCount}</span>}
        </button>
      </Tooltip>
    </div>
  );
}

/** The explorer's head while the files are showing: the way back, the name, and the two ways in. */
function DataFilesHead({ onBack }: { onBack: () => void }) {
  const t = useT();
  useEffect(() => ensureDataFilesLoaded(), []);
  return (
    <div className={explorerHeadClass}>
      <ToolbarButton size="sm" onClick={onBack} title={t("datafiles.back")}>
        <ArrowLeft size={15} />
      </ToolbarButton>
      <span className={`${explorerTitleClass} flex-1`}>
        <span className="truncate">{t("datafiles.title")}</span>
      </span>
      <ToolbarButton size="sm" onClick={() => void pickDataFile()} title={t("datafiles.openFile")} description={t("datafiles.openFileHint")}>
        <FilePlus2 size={15} />
      </ToolbarButton>
      <ToolbarButton size="sm" onClick={() => void pickDataFolder()} title={t("datafiles.openFolder")} description={t("datafiles.openFolderHint")}>
        <FolderPlus size={15} />
      </ToolbarButton>
    </div>
  );
}


/** The connection rows' trailing mark columns: an icon's, and the environment pill's — wide enough
 *  for the longest label, with the pill stretched to fill it so DEV, TEST and PROD are one size. */
const MARK_ICON_COLUMN = "flex w-3 shrink-0 items-center justify-center";
const MARK_ENVIRONMENT_COLUMN = "flex w-[46px] shrink-0 items-center [&>span]:w-full [&>span]:text-center";

export function DbExplorer() {
  const t = useT();
  const chord = useShortcutChord();
  const width = useLayoutStore((s) => s.sizes.dbSidebarWidth);
  const fold = useCollapsiblePanel("dbSidebarWidth");
  const setSize = useLayoutStore((s) => s.setSize);
  const commitSize = useLayoutStore((s) => s.commitSize);
  const connections = useDbStore((s) => s.connections);
  const groups = useDbStore((s) => s.groups);
  const collapsedGroups = useDbStore((s) => s.collapsedGroups);
  const toggleGroup = useDbStore((s) => s.toggleGroup);
  const createGroup = useDbStore((s) => s.createGroup);
  const section = useDbStore((s) => s.section);
  const setSection = useDbStore((s) => s.setSection);
  const openModal = useDbModalStore((s) => s.openDbModal);
  const [query, setQuery] = useState("");
  /** Where the "which engine?" menu is anchored, when the `+` has expanded it. */
  const [driverMenu, setDriverMenu] = useState<{ x: number; y: number } | null>(null);
  /** The unnamed folder being typed into, if the user just asked for one. */
  const [creatingGroup, setCreatingGroup] = useState(false);
  const dragging = useDbDragStore((s) => s.drag !== null);
  const ungroupHover = useDbDragStore((s) => s.hover);
  const ungroupTarget = useDbDragStore(
    (s) => s.drag !== null && s.overGroup === UNGROUPED && s.overConnectionId === null,
  );
  const ungroupDrop = useDbDrop();

  // Released over the search box, the toolbar, or off the window entirely: none of those are drop
  // targets, but every one of them still ends the drag. Without this the body keeps `cf-dragging`
  // and the next click lands on a tree that thinks it is still being dragged.
  useEffect(() => {
    const cancel = () => {
      const state = useDbDragStore.getState();
      if (!state.drag && !state.origin) return;
      state.end();
      setDragCursor(false);
    };
    window.addEventListener("pointerup", cancel);
    window.addEventListener("pointercancel", cancel);
    return () => {
      window.removeEventListener("pointerup", cancel);
      window.removeEventListener("pointercancel", cancel);
    };
  }, []);

  const sections: { value: DbSidebarSection; label: string }[] = [
    { value: "explorer", label: t("db.explorer") },
    { value: "history", label: t("db.history") },
  ];

  const buckets = useMemo(
    () => groupConnections(connections, groups),
    [connections, groups],
  );
  /**
   * The tree in two parts: the folders, then the connections that are in none.
   *
   * Ungrouped used to be a folder of its own — a "Sin grupo" heading with a chevron and a count,
   * sitting among the real groups and looking exactly like one. It isn't one: it is the absence of
   * a group, it can't be renamed or deleted, and a heading that exists only to say "these have no
   * heading" costs a row and a level of indentation to say nothing. The loose connections are now
   * drawn as themselves, under the folders and behind a rule that separates the two kinds of thing
   * without naming the second.
   */
  const folders = useMemo(() => buckets.filter(([name]) => name !== UNGROUPED), [buckets]);
  const loose = useMemo(
    () => buckets.find(([name]) => name === UNGROUPED)?.[1] ?? [],
    [buckets],
  );
  /** Whether the tree has folders at all. Without any, it stays the flat list it has always been. */
  const foldered = folders.length > 0;

  /** Right-clicking the empty space below the tree — what the "Sin grupo" heading used to be the
   * only place to reach, now that it is gone. */
  const [treeMenu, setTreeMenu] = useState<{ x: number; y: number } | null>(null);

  /**
   * ⌘⇧N with the focus in the explorer: the `+`'s "which engine?" menu, under the head's buttons. The
   * same chord is "new row" on a data tab; `db.explorer` is the more specific scope, so here it means
   * a connection.
   */
  const explorerRef = useRef<HTMLDivElement>(null);
  useShortcutHandlers(
    {
      "db.newConnection": () => {
        const head = explorerRef.current?.querySelector('[data-tour="db-explorer-actions"]')?.getBoundingClientRect();
        if (!head) return false;
        setSection("explorer");
        setDriverMenu({ x: head.left, y: head.bottom + 4 });
      },
    },
    { root: explorerRef },
  );

  // Folded: a thin bar the height of the panel, the whole of it one button that unfolds the explorer
  // at the suggested width (user, 2026-11-19). Dragging the seam well past the minimum folds it.
  if (fold.collapsed) {
    return (
      <CollapsedPanelBar
        tour="db-explorer"
        label={t("db.explorer")}
        title={t("db.explorerExpand")}
        onExpand={fold.expand}
      />
    );
  }

  return (
    <>
      <div
        ref={explorerRef}
        data-tour="db-explorer"
        data-shortcut-scope="db.explorer"
        style={{ width }}
        // `select-none` across the whole panel. Nothing in here is text you read *out of*: a row is
        // a thing you point at, its name is one "Copy the name" away in the context menu, and a
        // history entry is opened by clicking it rather than by being retyped. What the selection
        // did instead was get in the way — the double click that opens a table left the name it
        // opened highlighted behind it, and now that rows can be dragged into a console, the press
        // that starts a drag would sweep a selection across every row it crossed. The two text
        // fields opt back in with `select-text`, since a search box you cannot select inside is
        // unusable — and under a `user-select: none` ancestor WebKit takes it from them too.
        // The app's explorer: a half-step into the sunken tone so the grid beside it reads as the
        // page, with its own hairline — the resize seam below draws none at rest.
        className={`${explorerClass} h-full select-none overflow-hidden`}
      >
        <DataPartSwitch />
        {section === "files" ? (
          <DataFilesHead onBack={() => setSection("explorer")} />
        ) : (
        <>
        {/* The head: which list is showing, and what can be added to it. The section switch is the
            segmented control every two-way choice in the app uses; the three buttons keep the tour's
            anchor to themselves, since that step is about them and not about the switch. */}
        <div className={explorerHeadClass}>
          {/* `min-w-0` and no clipping: squeezed, the labels end in an ellipsis (see `Segmented`)
              instead of being cut mid-word by the edge of this box. */}
          <div className="min-w-0 flex-1">
            <Segmented
              full
              layoutId="cf-db-section"
              value={section}
              onChange={setSection}
              options={sections}
            />
          </div>
          <div data-tour="db-explorer-actions" className="flex shrink-0 items-center gap-0.5">
            {/* The whole set, not one connection: the way into "set my databases up" that doesn't
                require having a connection to right-click first. Arranging the order is not in
                there — that is this tree's own job, by dragging a row. */}
            <ToolbarButton
              size="sm"
              onClick={() => openModal({ kind: "connections" })}
              title={t("db.manageConnections")}
              shortcut={chord("db.connections")}
            >
              <Settings2 size={15} />
            </ToolbarButton>
            <ToolbarButton
              size="sm"
              onClick={() => {
                setSection("explorer");
                setCreatingGroup(true);
              }}
              title={t("db.newGroup")}
            >
              <FolderPlus size={15} />
            </ToolbarButton>
            <ToolbarButton
              size="sm"
              onClick={(e) => setDriverMenu(menuAnchor(e))}
              title={t("db.newConnection")}
              // What the `+` asks before it is pressed: which of the catalogue's databases.
              description={t("db.drivers.choiceHint", { n: DRIVER_CATALOG.length })}
            >
              <Plus size={15} />
            </ToolbarButton>
          </div>
        </div>
        </>
        )}

        {section === "explorer" && (
          <div className="relative shrink-0 pb-2 pl-3.5 pr-2">
            <Search
              size={13}
              className="pointer-events-none absolute left-[22px] top-[13px] -translate-y-1/2 text-[var(--cf-text-faint)]"
            />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("db.searchPlaceholder")}
              aria-label={t("db.searchPlaceholder")}
              className={fieldClass({ size: "sm", className: "w-full select-text pl-7 pr-7" })}
            />
            {query && (
              <button
                onClick={() => setQuery("")}
                title={t("db.clearSearch")}
                aria-label={t("db.clearSearch")}
                className={iconButtonClass({ size: "xs", className: "absolute right-[10px] top-[2px]" })}
              >
                <X size={13} />
              </button>
            )}
          </div>
        )}

        <div className="flex min-h-0 flex-1 flex-col">
          {section === "files" ? (
            <DataFilesSidebar />
          ) : section === "history" ? (
            <DbHistoryList />
          ) : query.trim() ? (
            <SearchResults query={query} />
          ) : connections.length === 0 && !foldered && !creatingGroup ? (
            // Just the state, in one faint line, and no call to action: the "+" in the header is
            // already the one way to add a connection, and repeating it here as a second button
            // (plus a list of the engines, which the engine menu itself shows) made an empty panel
            // look busier than a full one.
            <p className="flex min-h-0 flex-1 items-center justify-center px-4 text-center text-[12px] text-[var(--cf-text-faint)]">
              {t("db.noConnections")}
            </p>
          ) : (
            <div
              role="tree"
              onContextMenu={(e) => {
                e.preventDefault();
                setTreeMenu({ x: e.clientX, y: e.clientY });
              }}
              className="min-h-0 flex-1 overflow-auto px-2 pb-2.5"
            >
              {creatingGroup && (
                // Laid out like a heading — the chevron's room, then the folder — so the group being
                // named has its glyph exactly where the finished heading will draw it.
                <div className="flex h-7 items-center gap-1.5 px-1.5">
                  <span aria-hidden className="w-3.5 shrink-0" />
                  <FolderPlus size={13} className="shrink-0 text-[var(--cf-text-muted)]" />
                  <GroupNameInput
                    value=""
                    onCommit={(value) => {
                      setCreatingGroup(false);
                      if (value.trim()) void createGroup(value);
                    }}
                    onCancel={() => setCreatingGroup(false)}
                  />
                </div>
              )}
              {folders.map(([group, members], at) => (
                <GroupSection
                  key={group}
                  group={group}
                  members={members}
                  at={at}
                  collapsed={collapsedGroups.includes(group)}
                  onToggle={() => toggleGroup(group)}
                  onNewGroup={() => setCreatingGroup(true)}
                />
              ))}
              {/* Only when there is something on both sides of it: a rule above the first connection
                  of a tree that has no folders would be a line under nothing. */}
              {foldered && loose.length > 0 && (
                <div className="mx-1.5 my-2 h-px bg-[var(--cf-border)]" />
              )}
              {/* The loose connections are also the way *out* of a group. Every other target is a
                  row or a heading, and "no group" has neither — so the area they live in is the
                  target, and while a drag is live it says so rather than being an invisible band of
                  nothing. Without this, a connection dragged into a folder could only be taken back
                  out through the row menu. */}
              <div
                onPointerEnter={() => ungroupHover(null, UNGROUPED)}
                onPointerUp={() => ungroupDrop(UNGROUPED, null)}
                className={`rounded-md ${
                  ungroupTarget ? "bg-[var(--cf-accent-soft)] ring-1 ring-[var(--cf-accent)]" : ""
                }`}
              >
                <EnvironmentSections rows={loose} />
                {dragging && loose.length === 0 && (
                  <p className="px-2 py-3 text-center text-[12px] text-[var(--cf-text-faint)]">
                    {t("db.dropToUngroup")}
                  </p>
                )}
              </div>
            </div>
          )}
        </div>
        <DataFilesEntry active={section === "files"} onToggle={() => setSection(section === "files" ? "explorer" : "files")} />
      </div>

      <ResizeHandle
        axis="x"
        // The explorer draws its own hairline; a seam line beside it would double the edge.
        seamless
        value={width}
        min={WIDTH_MIN}
        max={WIDTH_MAX}
        onChange={(value) => setSize("dbSidebarWidth", value)}
        onCommit={(value) => commitSize("dbSidebarWidth", value)}
        {...fold.handleProps}
      />

      {treeMenu && (
        <ContextMenu
          x={treeMenu.x}
          y={treeMenu.y}
          items={[
            {
              label: `${t("db.newConnection")}…`,
              icon: Plus,
              // Anchored where the first menu was, so the engines open over it rather than wherever
              // the pointer drifted to while reading.
              onClick: () => setDriverMenu(treeMenu),
            },
            { label: t("db.newGroup"), icon: FolderPlus, onClick: () => setCreatingGroup(true) },
          ]}
          onClose={() => setTreeMenu(null)}
        />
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
    </>
  );
}
