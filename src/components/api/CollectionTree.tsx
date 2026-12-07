import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Bookmark,
  Boxes,
  Globe,
  ChevronDown,
  ChevronRight,
  Copy,
  FileDiff,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  MoreHorizontal,
  Plus,
  Pencil,
  Play,
  Link2,
  PauseCircle,
  RefreshCw,
  Server,
  Settings2,
  Share2,
  ShieldAlert,
  Star,
  Trash2,
  Unlink,
  Layers,
  Users,
} from "lucide-react";
import { EmptyState } from "../common/EmptyState";
import { Tooltip } from "../common/Tooltip";
import { iconButtonClass } from "../common/Button";
import { badgeColor, badgeShort, statusColor } from "./methodStyle";
import { DRAG_THRESHOLD, setDragCursor } from "../../lib/pointerDrag";
import { canDrop, useApiDragStore, type ApiDrag, type ApiDropZone } from "../../state/apiDragStore";
import { createPortal } from "react-dom";
import { ContextMenu, type MenuItem } from "../common/ContextMenu";
import { useApiStore } from "../../state/apiStore";
import { useApiMockStore } from "../../state/apiMockStore";
import { startMock, stopMock } from "./mockActions";
import { useApiRuntimeStore } from "../../state/apiRuntimeStore";
import { useApiTreeStore } from "../../state/apiTreeStore";
import { scopeMenuItems } from "../../lib/scopeMenu";
import { useApiModalStore } from "../../state/apiModalStore";
import { useCollabStore, type ShareHealth } from "../../state/collabStore";
import { useUiStore } from "../../state/uiStore";
import { useRowHoverStore } from "../../state/rowHoverStore";
import { chooseAction, confirmAction } from "../../state/confirmStore";
import { useToastStore } from "../../state/toastStore";
import { useT } from "../../state/languageStore";
import { encodeInvite, syncCollection } from "../../lib/api/sync";
import { riseDelay } from "../../lib/rise";
import { supabaseAnonKey } from "../../lib/tauri/apiCommands";
import { writeClipboardText } from "../../lib/clipboard";
import { defaultRequestSpec } from "../../types/api";
import type { ApiFolder, ApiProtocol, ApiRequestRow, SavedExample } from "../../types/api";

/** Row indent per level, and the left gutter every row starts from. */
const INDENT = 14;
const ROW_PAD = 6;

/** The twisty column, and the glyph column beside it — the method badge on a request, the folder
 * icon on a container. Sharing one width is what puts every name on the same left edge, so a
 * request reads as the sibling of the folder above it rather than as something inside it.
 *
 * Wide enough for `PATCH` — five characters of 10.5px bold JetBrains Mono, 31½px of glyphs less
 * the tight tracking, and the longest label this column draws now that `DELETE` and `OPTIONS` are
 * abbreviated for it (see `badgeShort`). It was 40px when they were spelled out, and that width is
 * paid by every row: the container rows reserve the same column to keep their names on the tree's
 * one left edge, so a word appearing twice in thirty rows was setting how far every folder icon
 * floats from its own name. A method is free text, so something longer still truncates — by then it
 * is a name, not a verb. */
const TWISTY_W = 12;
const GLYPH_W = 32;

/** One row of the tree: 28px, the explorer row height every sub-app's tree shares. */
const ROW = "group relative flex h-7 cursor-pointer items-center gap-1.5 rounded-md pr-1 text-[13px]";

/**
 * The row's hover-revealed controls: 22px targets (they were 16px), out of the layout until the row
 * is hovered or has focus inside it — so a collection's name gets the room they would otherwise
 * hold empty, and Tab still reaches them from the focused row. Written out rather than taken from
 * `iconButtonClass`, whose own `inline-flex` would fight the `hidden` this starts from.
 */
const ROW_ACTION =
  "hidden h-[22px] w-[22px] shrink-0 items-center justify-center rounded-md text-[var(--cf-text-muted)] transition-colors duration-100 hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)] group-hover:inline-flex group-focus-within:inline-flex";

/** The inline rename / new-item field, sized to sit inside a 28px row. */
const ROW_INPUT =
  "h-6 min-w-0 flex-1 rounded-md border border-[var(--cf-accent)] bg-[var(--cf-field)] px-1.5 text-[13px] text-[var(--cf-text)] shadow-[0_0_0_3px_color-mix(in_oklab,var(--cf-accent)_20%,transparent)] outline-none";

/** How much of a folder row's height, top and bottom, aims *between* rows rather than into it.
 * Small enough that the middle — "into this folder" — is what you hit without trying. */
const EDGE_FRACTION = 0.28;

/** How long the pointer has to rest on a collapsed container before it springs open. Without it a
 * deep move is impossible: you can't drop into a folder you can't see the inside of. */
const SPRING_LOAD_MS = 600;

type ApiNodeKind = "collection" | "folder" | "request";

interface NodeRef {
  kind: ApiNodeKind;
  id: string;
  collectionId: string;
  /** The container the node lives in — a folder's `parent_id`, a request's `folder_id`. */
  parentId: string | null;
  name: string;
}

/** An in-progress "new request"/"new folder": the inline input the explorer uses, not a modal. */
interface Draft {
  kind: "folder" | "request";
  collectionId: string;
  parentId: string | null;
}

// ---------------------------------------------------------------------------
// Badges — shared with the sidebar's search results and the history list
// ---------------------------------------------------------------------------

/**
 * The little uppercase tag in front of every request row — a verb for HTTP, the protocol name for
 * everything else. Colour and wording come from `methodStyle` so the tree, the tab strip and the
 * URL bar can never disagree about what a POST looks like.
 *
 * **Left-aligned in a fixed column, not right-aligned against the name.** Both put the names on one
 * edge, which is what `GLYPH_W` is for — but right-aligning leaves the *verbs* ragged, since a list
 * of them is `GET`, `POST`, `DELETE`, `OPTIONS` and every one starts at a different x. The column is
 * read down far more often than any single row is read across: you scan it looking for the DELETE,
 * and a ragged left edge is the one thing that makes that scan slow. So the verbs line up and the
 * short ones carry a gap to their name.
 */
export function MethodBadge({ protocol, method }: { protocol: ApiProtocol; method: string }) {
  return (
    <span
      style={{ color: badgeColor(protocol, method), width: GLYPH_W }}
      className="shrink-0 truncate font-mono text-[10.5px] font-bold uppercase leading-none tracking-tight"
    >
      {badgeShort(protocol, method)}
    </span>
  );
}

/**
 * The hairlines tying a row to its ancestors, one per level above it.
 *
 * Each row draws only its own segment, so the lines read as continuous down a subtree without any
 * row having to know how tall that subtree is. They sit on the centre of each level's twisty
 * column, which is what makes a line point at the chevron that collapses the branch it belongs to.
 */
function IndentGuides({ depth }: { depth: number }) {
  return (
    <>
      {Array.from({ length: depth }, (_, level) => (
        <span
          key={level}
          aria-hidden
          className="pointer-events-none absolute top-0 h-full w-px bg-[var(--cf-border)]"
          style={{ left: level * INDENT + ROW_PAD + TWISTY_W / 2 }}
        />
      ))}
    </>
  );
}

/**
 * The glyph column on a container row: a folder or collection icon, centred.
 *
 * **Centred because both edges are wrong.** The column is as wide as the longest verb (see
 * `GLYPH_W`) and the icon is a third of that, so the slack has to go somewhere. Against the name,
 * and the icon sits 33px from the chevron that belongs with it; against the chevron, and it sits
 * 33px from its own name. Split, it is 19px either way and reads as an icon column rather than as
 * something that came loose.
 *
 * The slack exists at all because container names and request names share one left edge — that is
 * what the shared width buys, and it is what makes a request read as the sibling of the folder above
 * it rather than as something inside it. Giving that up is the only way to close the gap completely,
 * and it costs 40px of disagreement between the two kinds of row.
 */
function GlyphSlot({ children }: { children: ReactNode }) {
  return (
    <span style={{ width: GLYPH_W }} className="flex shrink-0 items-center justify-center">
      {children}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Tree grouping
// ---------------------------------------------------------------------------

interface GroupedTree {
  folders: Map<string, ApiFolder[]>;
  requests: Map<string, ApiRequestRow[]>;
}

/** `\0` can't appear in a uuid, so no pair of ids can collide into one key. */
const containerKey = (collectionId: string, parentId: string | null) =>
  `${collectionId}\u0000${parentId ?? ""}`;

function pushInto<T>(map: Map<string, T[]>, key: string, value: T) {
  const existing = map.get(key);
  if (existing) existing.push(value);
  else map.set(key, [value]);
}

/** A row whose `spec` is corrupt simply has no examples, the same way it still opens as a request. */
function readExamples(row: ApiRequestRow): SavedExample[] {
  try {
    const spec = JSON.parse(row.spec) as { examples?: unknown };
    return Array.isArray(spec.examples) ? (spec.examples as SavedExample[]) : [];
  } catch {
    return [];
  }
}

function groupTree(folders: ApiFolder[], requests: ApiRequestRow[]): GroupedTree {
  const grouped: GroupedTree = { folders: new Map(), requests: new Map() };
  for (const folder of [...folders].sort((a, b) => a.sort_order - b.sort_order)) {
    pushInto(grouped.folders, containerKey(folder.collection_id, folder.parent_id), folder);
  }
  for (const request of [...requests].sort((a, b) => a.sort_order - b.sort_order)) {
    pushInto(grouped.requests, containerKey(request.collection_id, request.folder_id), request);
  }
  return grouped;
}

/**
 * A gap in the list as *rendered* → the index `moveNode` wants.
 *
 * The rendered list still contains the row being dragged; the backend renumbers the destination
 * with it already removed. Every gap past its current position therefore shifts down by one, and
 * both gaps around it collapse onto the same slot — which is exactly what makes a drag that goes
 * nowhere a no-op instead of an off-by-one.
 */
function storeIndex(gap: number, draggedAt: number): number {
  return draggedAt >= 0 && gap > draggedAt ? gap - 1 : gap;
}

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

interface TreeRowProps {
  node: NodeRef;
  depth: number;
  /** Place among its siblings, which is all the entry animation needs to stagger. */
  at?: number;
  /** Containers, and requests that have saved examples to unfold; `undefined` on a plain request. */
  expanded?: boolean;
  /**
   * Folds the row without activating it. Containers always have one; a request only when it has
   * examples, which is also what decides whether it gets a twisty instead of the spacer.
   */
  onToggle?: (node: NodeRef) => void;
  /** Collections only: current pin state, and the toggle for it. */
  pinned?: boolean;
  onTogglePin?: (node: NodeRef) => void;
  /** Collections only: on every workspace's shelf, or on some (`"shared"`). Drawn, not actionable —
   *  the act is in the menu. */
  global?: false | "global" | "shared";
  /** Collections only: `null` when the collection isn't shared. */
  share?: ShareHealth | null;
  /** Requests only: this record is frozen waiting for a decision. */
  conflicted?: boolean;
  protocol?: ApiProtocol;
  method?: string;
  renaming: boolean;
  dragging: boolean;
  /** The pointer is aiming *into* this container, as opposed to at a gap beside it. */
  dropInto: boolean;
  /** The row behind the tab on screen: the request being edited, or the container whose settings
   *  are open. */
  selected?: boolean;
  onActivate: (node: NodeRef) => void;
  onMenu: (node: NodeRef, x: number, y: number) => void;
  /** Containers only: the inline "+" that starts a new request without opening the menu. */
  onQuickAdd?: (node: NodeRef) => void;
  onBeginDrag?: (e: React.PointerEvent<HTMLElement>, node: NodeRef) => void;
  onRename: (node: NodeRef, name: string) => void;
  onCancelRename: () => void;
  /** True once, right after a drag, so the trailing click doesn't also open the request. */
  suppressClick: () => boolean;
}

/**
 * Every handler here takes the row's own `node` rather than closing over it, and every one of them
 * arrives already stabilised with `useCallback` — that, plus the `node` objects being built once per
 * change to the collections rather than once per render, is what lets the `memo()` below actually
 * hold. It has to: the tree subscribes to the drag store's `origin`, so **the whole tree re-renders
 * on every pointer move of a drag**, and without the memo that is several hundred rows reconciled at
 * pointer-event rate to move one ghost and one insertion line. A single unstable prop would turn the
 * memo into pure comparison cost.
 */
function TreeRowBase({
  node,
  depth,
  at = 0,
  expanded,
  onToggle,
  pinned,
  onTogglePin,
  global,
  share,
  conflicted,
  protocol,
  method,
  renaming,
  dragging,
  dropInto,
  selected = false,
  onActivate,
  onMenu,
  onQuickAdd,
  onBeginDrag,
  onRename,
  onCancelRename,
  suppressClick,
}: TreeRowProps) {
  const t = useT();
  const hoverKey = `api:${node.id}`;
  // Only this row and the one being left re-render when the pointer moves between them, which is
  // what makes tracking hover in state affordable on a tree this size.
  const isHovered = useRowHoverStore((s) => s.key === hoverKey);
  const anyDrag = useApiDragStore((s) => s.drag !== null);
  const mockUrl = useApiMockStore((s) => (node.kind === "collection" ? s.running[node.id]?.url : undefined));
  const isContainer = node.kind !== "request";

  return (
    <div
      data-cf-apirow={node.id}
      data-cf-apikind={node.kind}
      data-cf-apicol={node.collectionId}
      data-cf-apiparent={node.parentId ?? ""}
      role="treeitem"
      aria-expanded={isContainer || onToggle ? expanded : undefined}
      // A div rather than a button because the row carries its own "…" button, and a button
      // inside a button is invalid — so focus and the Enter/Space activation come back by hand.
      tabIndex={renaming ? -1 : 0}
      onPointerDown={onBeginDrag ? (e) => onBeginDrag(e, node) : undefined}
      onPointerEnter={() => useRowHoverStore.getState().enter(hoverKey)}
      onPointerLeave={() => useRowHoverStore.getState().leave(hoverKey)}
      // Kills the browser's own press-and-sweep text selection without costing the `click` that
      // follows — preventing it on `pointerdown` would suppress that too.
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        if (suppressClick()) return;
        onActivate(node);
      }}
      onKeyDown={(e) => {
        if (renaming || e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onActivate(node);
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu(node, e.clientX, e.clientY);
      }}
      aria-selected={selected}
      style={{ paddingLeft: depth * INDENT + ROW_PAD, ...riseDelay(at) }}
      className={`cf-rise ${ROW} ${
        dropInto
          ? "bg-[var(--cf-accent-soft)] ring-1 ring-inset ring-[var(--cf-accent)]"
          : selected
            ? "bg-[var(--cf-accent-soft)]"
            : // Nothing but the drop target lights up while a drag is in flight.
              isHovered && !anyDrag
              ? "cf-row-hover"
              : ""
      } ${dragging ? "opacity-40" : ""}`}
    >
      <IndentGuides depth={depth} />

      {isContainer ? (
        <>
          {/* The twisty folds and nothing else. Activating the *row* also opens the container's
              settings tab, which is not what someone reaching for the chevron is asking for.

              The *press* stops here as well as the click, and it has to: the row captures the
              pointer on `pointerdown` to drag, and a captured pointer retargets the following
              `click` to whatever holds the capture — so the chevron's own click would be delivered
              to the row and the settings tab would open anyway. The cost is that the chevron isn't
              a drag handle, which is the right way round. */}
          <span
            aria-hidden
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              if (!onToggle) return;
              e.stopPropagation();
              onToggle(node);
            }}
            style={{ width: TWISTY_W }}
            className={`flex shrink-0 justify-center text-[var(--cf-text-faint)] ${
              onToggle ? "hover:text-[var(--cf-text)]" : ""
            }`}
          >
            {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          </span>
          <GlyphSlot>
            {node.kind === "collection" ? (
              <Boxes size={14} className="text-[var(--cf-accent)]" />
            ) : expanded ? (
              <FolderOpen size={14} className="text-[var(--cf-text-muted)]" />
            ) : (
              <Folder size={14} className="text-[var(--cf-text-muted)]" />
            )}
          </GlyphSlot>
        </>
      ) : (
        <>
          {/* A request is a leaf until it has examples, and then it unfolds like a container —
              except the row itself still opens the request, so the twisty takes its own click. */}
          {onToggle ? (
            <button
              title={t("api.example.toggle")}
              aria-label={t("api.example.toggle")}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onToggle(node);
              }}
              style={{ width: TWISTY_W }}
              className="flex h-full shrink-0 items-center justify-center text-[var(--cf-text-faint)] hover:text-[var(--cf-text)]"
            >
              {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            </button>
          ) : (
            <span style={{ width: TWISTY_W }} className="shrink-0" />
          )}
          <MethodBadge protocol={protocol ?? "http"} method={method ?? "GET"} />
        </>
      )}

      {renaming ? (
        <input
          autoFocus
          defaultValue={node.name}
          // The row above swallows presses to stop text selection and to arm the drag; the input
          // has to opt out of both or it can never take focus or a caret.
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              onRename(node, e.currentTarget.value);
            } else if (e.key === "Escape") {
              e.preventDefault();
              onCancelRename();
            }
          }}
          onBlur={onCancelRename}
          className={ROW_INPUT}
        />
      ) : (
        <span
          className={`min-w-0 flex-1 truncate ${
            node.kind === "collection"
              ? "font-semibold text-[var(--cf-text)]"
              : node.kind === "folder"
                ? "font-medium text-[var(--cf-text)]"
                : "text-[var(--cf-text)]"
          }`}
        >
          {node.name || t("api.untitledRequest")}
        </span>
      )}

      {/* Shared, and how it is going — one glyph rather than a row of tags, because the sidebar's
          job is the tree and collaboration is a property of it, not a second thing in it. */}
      {share && (
        <span
          title={
            share === "conflict"
              ? t("api.collab.rowConflict")
              : share === "error"
                ? t("api.collab.rowError")
                : share === "paused"
                  ? t("api.collab.rowPaused")
                  : share === "syncing"
                    ? t("api.collab.syncing")
                    : t("api.collab.rowShared")
          }
          className={`flex h-5 w-5 shrink-0 items-center justify-center ${
            share === "conflict" || share === "error" || share === "paused"
              ? "text-[var(--cf-warning)]"
              : share === "syncing"
                ? "animate-pulse text-[var(--cf-accent)]"
                : "text-[var(--cf-text-faint)]"
          }`}
        >
          {share === "conflict" ? <ShieldAlert size={13} /> : share === "paused" ? <PauseCircle size={13} /> : <Users size={13} />}
        </span>
      )}
      {conflicted && (
        <span
          title={t("api.collab.rowConflict")}
          className="flex h-5 w-5 shrink-0 items-center justify-center text-[var(--cf-warning)]"
        >
          <ShieldAlert size={13} />
        </span>
      )}
      {mockUrl && (
        <span title={t("api.mock.runningAt", { url: mockUrl })} className="flex h-5 w-5 shrink-0 items-center justify-center text-[var(--cf-success)]">
          <Server size={12} />
        </span>
      )}
      {global && (
        <span
          title={t(global === "shared" ? "scope.sharedBadge" : "scope.globalBadge")}
          className="flex h-5 w-5 shrink-0 items-center justify-center text-[var(--cf-text-faint)]"
        >
          {global === "shared" ? <Layers size={13} /> : <Globe size={13} />}
        </span>
      )}

      <div className={`shrink-0 items-center gap-0.5 ${pinned && onTogglePin ? "flex" : "hidden group-hover:flex group-focus-within:flex"}`}>
        {/* The one control here that stays lit when it's off-hover: a pin is state, not an action,
            and it's the reason the row is where it is in the list. */}
        {onTogglePin && (
          <Tooltip label={pinned ? t("api.unpinCollection") : t("api.pinCollection")}>
            <button
              type="button"
              aria-label={pinned ? t("api.unpinCollection") : t("api.pinCollection")}
              aria-pressed={pinned}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onTogglePin(node);
              }}
              className={pinned ? iconButtonClass({ size: "xs" }) : ROW_ACTION}
            >
              <Star
                size={13}
                fill={pinned ? "currentColor" : "none"}
                className={pinned ? "text-[var(--cf-accent)]" : undefined}
              />
            </button>
          </Tooltip>
        )}

        {/* Creating a request is the overwhelmingly common thing to do to a collection, and it was
            two clicks behind the menu. Sits left of the overflow, revealed on hover like it. */}
        {onQuickAdd && (
          <Tooltip label={t("api.newRequest")}>
            <button
              type="button"
              aria-label={t("api.newRequest")}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onQuickAdd(node);
              }}
              className={ROW_ACTION}
            >
              <Plus size={14} />
            </button>
          </Tooltip>
        )}

        <Tooltip label={t("api.moreActions")}>
          <button
            type="button"
            aria-label={t("api.moreActions")}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              const rect = e.currentTarget.getBoundingClientRect();
              onMenu(node, rect.left, rect.bottom + 2);
            }}
            className={ROW_ACTION}
          >
            <MoreHorizontal size={14} />
          </button>
        </Tooltip>
      </div>
    </div>
  );
}

const TreeRow = memo(TreeRowBase);

/**
 * One saved example, nested under the request it was captured from.
 *
 * Deliberately outside the drag system: an example belongs to its request and can't be filed
 * anywhere else, so it carries none of the `data-cf-api*` markers the hit-test reads and never
 * arms a drag.
 */
function ExampleRow({
  example,
  depth,
  active,
  renaming,
  onActivate,
  onMenu,
  onRename,
  onCancelRename,
}: {
  example: SavedExample;
  depth: number;
  /** This example is the one the active tab is currently showing. */
  active: boolean;
  renaming: boolean;
  onActivate: () => void;
  onMenu: (x: number, y: number) => void;
  onRename: (name: string) => void;
  onCancelRename: () => void;
}) {
  const t = useT();
  const hoverKey = `api-example:${example.id}`;
  const isHovered = useRowHoverStore((s) => s.key === hoverKey);
  const anyDrag = useApiDragStore((s) => s.drag !== null);

  return (
    <div
      role="treeitem"
      tabIndex={renaming ? -1 : 0}
      onPointerEnter={() => useRowHoverStore.getState().enter(hoverKey)}
      onPointerLeave={() => useRowHoverStore.getState().leave(hoverKey)}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onActivate}
      onKeyDown={(e) => {
        if (renaming || e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onActivate();
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu(e.clientX, e.clientY);
      }}
      aria-selected={active}
      style={{ paddingLeft: depth * INDENT + ROW_PAD }}
      className={`${ROW} ${
        active ? "bg-[var(--cf-accent-soft)]" : isHovered && !anyDrag ? "cf-row-hover" : ""
      }`}
    >
      <IndentGuides depth={depth} />
      <span style={{ width: TWISTY_W }} className="flex shrink-0 justify-center">
        <Bookmark size={12} className="text-[var(--cf-text-faint)]" />
      </span>
      <span
        style={{ color: statusColor(example.status), width: GLYPH_W }}
        className="shrink-0 truncate font-mono text-[10.5px] font-bold leading-none tracking-tight"
      >
        {example.status}
      </span>

      {renaming ? (
        <input
          autoFocus
          defaultValue={example.name}
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              onRename(e.currentTarget.value);
            } else if (e.key === "Escape") {
              e.preventDefault();
              onCancelRename();
            }
          }}
          onBlur={onCancelRename}
          className={ROW_INPUT}
        />
      ) : (
        <span
          className={`min-w-0 flex-1 truncate ${
            active ? "text-[var(--cf-text)]" : "text-[var(--cf-text-muted)]"
          }`}
        >
          {example.name || t("api.example.untitled")}
        </span>
      )}

      <Tooltip label={t("api.moreActions")}>
        <button
          type="button"
          aria-label={t("api.moreActions")}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            const rect = e.currentTarget.getBoundingClientRect();
            onMenu(rect.left, rect.bottom + 2);
          }}
          className={ROW_ACTION}
        >
          <MoreHorizontal size={14} />
        </button>
      </Tooltip>
    </div>
  );
}

function DraftRow({
  kind,
  depth,
  onSubmit,
  onCancel,
}: {
  kind: "folder" | "request";
  depth: number;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}) {
  const t = useT();
  return (
    <div
      style={{ paddingLeft: depth * INDENT + ROW_PAD }}
      className="relative flex h-7 items-center gap-1.5 pr-2 text-[13px]"
    >
      <IndentGuides depth={depth} />
      <span style={{ width: TWISTY_W }} className="shrink-0" />
      <GlyphSlot>
        {kind === "folder" ? (
          <Folder size={14} className="text-[var(--cf-text-muted)]" />
        ) : (
          <FilePlus size={14} className="text-[var(--cf-text-muted)]" />
        )}
      </GlyphSlot>
      <input
        autoFocus
        placeholder={t(kind === "folder" ? "api.untitledFolder" : "api.untitledRequest")}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            onSubmit(e.currentTarget.value);
          } else if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
          }
        }}
        // Clicking away abandons the entry rather than committing it — a half-typed name losing
        // focus shouldn't leave a stray request behind.
        onBlur={onCancel}
        className={ROW_INPUT}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// The tree
// ---------------------------------------------------------------------------

export function CollectionTree() {
  const t = useT();
  const collections = useApiStore((s) => s.collections);
  const folders = useApiStore((s) => s.folders);
  const requests = useApiStore((s) => s.requests);

  const activeTabId = useApiStore((s) => s.activeTabId);
  // Which example the tab on screen is reading, so the tree can point at it.
  const activeExampleId = useApiRuntimeStore((s) =>
    activeTabId ? (s.exampleViews[activeTabId]?.exampleId ?? null) : null,
  );
  // And which row that tab edits — the request, or the collection or folder whose settings are
  // open — so the tree marks where you are the way every other explorer does. Keyed by kind like
  // `nodeRefs`, and a string, so the selector only re-renders the tree when the answer changes.
  const selectedKey = useApiStore((s) => {
    const request = s.openTabs.find((tab) => tab.id === s.activeTabId);
    if (request) return request.requestId === null ? null : `request:${request.requestId}`;
    const entity = s.entityTabs.find((tab) => tab.id === s.activeTabId);
    return entity ? `${entity.kind}:${entity.entityId}` : null;
  });

  const expanded = useApiTreeStore((s) => s.expanded);
  const toggle = useApiTreeStore((s) => s.toggle);
  const expand = useApiTreeStore((s) => s.expand);
  const reveal = useApiTreeStore((s) => s.reveal);
  const treeRef = useRef<HTMLDivElement>(null);
  const [renaming, setRenaming] = useState<NodeRef | null>(null);
  const [renamingExample, setRenamingExample] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; node: NodeRef } | null>(null);
  const [exampleMenu, setExampleMenu] = useState<{
    x: number;
    y: number;
    requestId: string;
    example: SavedExample;
  } | null>(null);
  /** The workspace chooser, opened in place of the node menu. Its own state rather than a mode on
   *  `menu`, because it carries its own items and heading rather than a node to derive them from. */
  const [scopeMenu, setScopeMenu] = useState<{
    x: number;
    y: number;
    items: MenuItem[];
    heading: string;
  } | null>(null);
  const openModal = useApiModalStore((s) => s.openApiModal);
  const pushToast = useToastStore((s) => s.pushToast);
  // So a mock started from the Services dock, or before a reload, lights its collection's row.
  useEffect(() => useApiMockStore.getState().ensure(), []);

  // Reduced to id sets here rather than selected as sets in the store: a selector that builds a
  // new Set every call is a new reference every render, which is the shape zustand re-renders on
  // forever. The source arrays only change when a sync round actually applied something.
  const shares = useCollabStore((s) => s.shares);
  const conflicts = useCollabStore((s) => s.conflicts);
  const shareHealth = useCollabStore((s) => s.health);
  // `health` folds in `syncAuto`, which lives in another store — subscribed here so flipping the
  // toggle repaints the glyphs instead of leaving them stale until something else re-renders.
  useApiStore((s) => s.settings.syncAuto);
  const sharedIds = useMemo(() => new Set(shares.map((share) => share.collection_id)), [shares]);
  const conflictedIds = useMemo(
    () => new Set(conflicts.filter((c) => c.kind === "request").map((c) => c.id)),
    [conflicts],
  );

  const drag = useApiDragStore((s) => s.drag);
  const over = useApiDragStore((s) => s.over);
  const origin = useApiDragStore((s) => s.origin);

  // Pinned first, then the workspace's own order within each group — so pinning is a promotion,
  // not a reshuffle: unpin and a collection drops back exactly where it was.
  const ordered = useMemo(
    () =>
      [...collections].sort(
        (a, b) => Number(b.pinned) - Number(a.pinned) || a.sort_order - b.sort_order,
      ),
    [collections],
  );
  const grouped = useMemo(() => groupTree(folders, requests), [folders, requests]);

  // Parsed per change to `requests`, not per render: `spec` is a JSON blob and this tree
  // re-renders on every pointer move during a drag. Rows without examples stay out of the map so
  // the common case is a miss, not an empty array.
  const examplesByRequest = useMemo(() => {
    const map = new Map<string, SavedExample[]>();
    for (const row of requests) {
      const examples = readExamples(row);
      if (examples.length > 0) map.set(row.id, examples);
    }
    return map;
  }, [requests]);

  // The drag's hit-test runs on every pointer move and needs the same grouping the render used;
  // a ref keeps it reading the current one without rebuilding the maps per move.
  const groupedRef = useRef(grouped);
  groupedRef.current = grouped;
  const suppressClickRef = useRef(false);
  const renamingRef = useRef<NodeRef | null>(renaming);
  renamingRef.current = renaming;
  const ghostRef = useRef<HTMLDivElement | null>(null);

  const childFolders = (collectionId: string, parentId: string | null) =>
    grouped.folders.get(containerKey(collectionId, parentId)) ?? [];
  const childRequests = (collectionId: string, parentId: string | null) =>
    grouped.requests.get(containerKey(collectionId, parentId)) ?? [];

  /**
   * One `NodeRef` per row, rebuilt only when the collections, folders or requests change.
   *
   * These used to be object literals inside the render functions, which meant a fresh `node` for
   * every row on every render — and `node` is a prop of a `memo`'d row, so that alone would have
   * defeated the memo entirely. Keyed by kind as well as id, because nothing promises the three
   * tables can't hand out the same id.
   */
  const nodeRefs = useMemo(() => {
    const map = new Map<string, NodeRef>();
    for (const collection of collections) {
      map.set(`collection:${collection.id}`, {
        kind: "collection",
        id: collection.id,
        collectionId: collection.id,
        parentId: null,
        name: collection.name,
      });
    }
    for (const folder of folders) {
      map.set(`folder:${folder.id}`, {
        kind: "folder",
        id: folder.id,
        collectionId: folder.collection_id,
        parentId: folder.parent_id,
        name: folder.name,
      });
    }
    for (const request of requests) {
      map.set(`request:${request.id}`, {
        kind: "request",
        id: request.id,
        collectionId: request.collection_id,
        parentId: request.folder_id,
        name: request.name,
      });
    }
    return map;
  }, [collections, folders, requests]);

  useEffect(() => {
    if (!reveal) return;
    const tree = treeRef.current;
    if (!tree) return;
    const escapedId = CSS.escape(reveal.id);
    const rowSelector = `[data-cf-apirow="${escapedId}"][data-cf-apikind="${reveal.kind}"]`;
    const row = tree.querySelector<HTMLElement>(rowSelector);
    row?.scrollIntoView({ block: "center" });
    row?.focus({ preventScroll: true });
    useApiTreeStore.getState().consumeReveal(reveal.sequence);
  }, [reveal]);

  /**
   * What clicking a container does: unfold it *and* put its settings on screen.
   *
   * Both, not one or the other. Unfolding alone is what the tree did before, and it left the
   * auth, variables and scripts of every collection unreachable; opening the tab alone would cost
   * the single most common gesture in the sidebar. The tab is reused, so a second click on the
   * same row folds it back without piling up tabs.
   *
   * And it opens as a *preview*: clicking the next folder replaces it, so walking down the tree
   * leaves one settings tab behind rather than one per folder visited (user report, 2026-11-30).
   */
  const activateContainer = useCallback(
    (kind: "collection" | "folder", id: string) => {
      toggle(id);
      useApiStore.getState().openEntityTab(kind, id, { preview: true });
    },
    [toggle],
  );

  // ---------- mutations ----------

  const startDraft = useCallback(
    (kind: "folder" | "request", collectionId: string, parentId: string | null) => {
      expand(parentId ?? collectionId);
      setDraft({ kind, collectionId, parentId });
    },
    [expand],
  );

  const submitDraft = async (name: string) => {
    if (!draft) return;
    const trimmed = name.trim();
    setDraft(null);
    const state = useApiStore.getState();
    if (draft.kind === "folder") {
      await state.createFolder(draft.collectionId, draft.parentId, trimmed || t("api.untitledFolder"));
      return;
    }
    const created = await state.createRequest(
      draft.collectionId,
      draft.parentId,
      trimmed || t("api.untitledRequest"),
      defaultRequestSpec(),
    );
    // A request you just named is a request you want to edit, so it opens straight away.
    if (created) useApiStore.getState().openRequest(created.id);
  };

  const commitRename = useCallback(async (node: NodeRef, name: string) => {
    setRenaming(null);
    const trimmed = name.trim();
    if (!trimmed || trimmed === node.name) return;
    const state = useApiStore.getState();
    if (node.kind === "collection") {
      const collection = state.collections.find((c) => c.id === node.id);
      if (collection) await state.updateCollection({ ...collection, name: trimmed });
    } else if (node.kind === "folder") {
      const folder = state.folders.find((f) => f.id === node.id);
      if (folder) await state.updateFolder({ ...folder, name: trimmed });
    } else {
      const request = state.requests.find((r) => r.id === node.id);
      if (request) await state.updateRequest({ ...request, name: trimmed });
    }
  }, []);

  const remove = async (node: NodeRef) => {
    const state = useApiStore.getState();
    if (node.kind === "collection") {
      await removeCollection(node);
      return;
    }
    const message =
      node.kind === "folder"
        ? t("api.deleteFolderConfirm", { name: node.name })
        : t("api.deleteRequestConfirm", { name: node.name });
    if (!(await confirmAction(message, true, t("api.delete")))) return;
    if (node.kind === "folder") await state.deleteFolder(node.id);
    else await state.deleteRequest(node.id);
  };

  /**
   * Deleting a shared collection means two different things depending on whose it is.
   *
   * A guest's copy is theirs to drop, and nobody else's: the backend leaves the share and deletes
   * only this machine's copy (`api_delete_collection`), so the question says exactly that. The
   * host's delete is the one that reaches every member — which is why it is never the default:
   * stopping sharing is offered first, and deleting for everyone is the one marked as destructive.
   */
  const removeCollection = async (node: NodeRef) => {
    const state = useApiStore.getState();
    const share = useCollabStore.getState().shareFor(node.id);
    if (share?.role === "owner") {
      const choice = await chooseAction({
        message: t("api.collab.deleteForEveryoneConfirm", { name: node.name }),
        danger: true,
        choices: [
          { id: "unshare", label: t("api.collab.leave"), variant: "primary" },
          { id: "delete", label: t("api.collab.deleteForEveryone"), variant: "danger" },
        ],
      });
      if (choice === "unshare") await useCollabStore.getState().leave(node.id);
      else if (choice === "delete") await state.deleteCollection(node.id);
      return;
    }
    const message = share
      ? t("api.collab.deleteGuestConfirm", { name: node.name })
      : t("api.deleteCollectionConfirm", { name: node.name });
    if (!(await confirmAction(message, true, t("api.delete")))) return;
    await state.deleteCollection(node.id);
  };

  // ---------- examples ----------

  /** Read from the store rather than the render's map, since these run after an `await`. */
  const currentExamples = (requestId: string): SavedExample[] => {
    const row = useApiStore.getState().requests.find((r) => r.id === requestId);
    return row ? readExamples(row) : [];
  };

  const openExample = (requestId: string, example: SavedExample) => {
    useApiStore.getState().openRequest(requestId);
    // `openRequest` is synchronous, so the tab it opened (or focused) is already there.
    const tab = useApiStore.getState().openTabs.find((t) => t.requestId === requestId);
    if (tab) useApiRuntimeStore.getState().showExample(tab.id, example);
  };

  /** Runs `update` over every tab that happens to be reading `exampleId` right now. */
  const forEachViewer = (exampleId: string, update: (tabId: string) => void) => {
    for (const [tabId, view] of Object.entries(useApiRuntimeStore.getState().exampleViews)) {
      if (view.exampleId === exampleId) update(tabId);
    }
  };

  const renameExample = async (requestId: string, example: SavedExample, name: string) => {
    setRenamingExample(null);
    const trimmed = name.trim();
    if (!trimmed || trimmed === example.name) return;
    const renamed = { ...example, name: trimmed };
    await useApiStore
      .getState()
      .setRequestExamples(
        requestId,
        currentExamples(requestId).map((e) => (e.id === example.id ? renamed : e)),
      );
    // The banner in the response panel names the example it's showing; leaving it on the old
    // name would be the one place in the app still calling it that.
    forEachViewer(example.id, (tabId) => useApiRuntimeStore.getState().showExample(tabId, renamed));
  };

  const deleteExample = async (requestId: string, example: SavedExample) => {
    const message = t("api.example.deleteConfirm", { name: example.name });
    if (!(await confirmAction(message, true, t("api.delete")))) return;
    await useApiStore
      .getState()
      .setRequestExamples(
        requestId,
        currentExamples(requestId).filter((e) => e.id !== example.id),
      );
    forEachViewer(example.id, (tabId) => useApiRuntimeStore.getState().closeExample(tabId));
  };

  const exampleMenuItems = (requestId: string, example: SavedExample): MenuItem[] => [
    { label: t("api.rename"), icon: Pencil, onClick: () => setRenamingExample(example.id) },
    {
      label: t("api.delete"),
      icon: Trash2,
      danger: true,
      separated: true,
      onClick: () => void deleteExample(requestId, example),
    },
  ];

  const copyInvite = async (collectionId: string, name: string) => {
    const token = await useCollabStore.getState().tokenFor(collectionId);
    if (token === null) return;
    // Addressed to the project this share actually lives on, which need not be the user's own.
    const url = useCollabStore.getState().shareFor(collectionId)?.project_url ?? "";
    if (url === "") return;
    const key = (await supabaseAnonKey(url).catch(() => null)) ?? "";
    await writeClipboardText(encodeInvite({ url, key, token, name }));
    pushToast(t("api.collab.inviteCopied"), "success");
  };

  const stopSharing = async (collectionId: string, name: string, isOwner: boolean) => {
    const question = isOwner
      ? t("api.collab.leaveConfirm", { name })
      : t("api.collab.disconnectConfirm", { name });
    if (!(await confirmAction(question))) return;
    await useCollabStore.getState().leave(collectionId);
  };

  const menuItems = (node: NodeRef): MenuItem[] => {
    const items: MenuItem[] = [];
    if (node.kind !== "request") {
      const parentId = node.kind === "collection" ? null : node.id;
      items.push({
        label: t("api.newRequest"),
        icon: FilePlus,
        onClick: () => startDraft("request", node.collectionId, parentId),
      });
      items.push({
        label: t("api.newFolder"),
        icon: FolderPlus,
        onClick: () => startDraft("folder", node.collectionId, parentId),
      });
      items.push({
        label: t("api.entity.settings"),
        icon: Settings2,
        separated: true,
        // Reachable by clicking the row too. It is here because that click also folds the row,
        // so "open the settings without touching what is expanded" needs its own way in.
        onClick: () => useApiStore.getState().openEntityTab(node.kind === "collection" ? "collection" : "folder", node.id),
      });
      items.push({
        label: t("api.runner.run"),
        icon: Play,
        onClick: () => openModal({ kind: "runner", collectionId: node.collectionId, folderId: parentId }),
      });
    }
    if (node.kind === "collection") {
      const pinned = collections.find((c) => c.id === node.id)?.pinned ?? false;
      items.push({
        label: pinned ? t("api.unpinCollection") : t("api.pinCollection"),
        icon: Star,
        separated: true,
        onClick: () => void useApiStore.getState().toggleCollectionPinned(node.id),
      });
      // Scope, right after the pin: both are decisions about where the collection sits rather than
      // about what is in it.
      const scope = collections.find((c) => c.id === node.id)?.scope ?? "workspace";
      items.push(
        ...scopeMenuItems({
          scope,
          anchor: { x: menu?.x ?? 0, y: menu?.y ?? 0 },
          openMenu: (next) => {
            setMenu(null);
            setScopeMenu(next);
          },
          onSetGlobal: (global) =>
            void useApiStore.getState().setCollectionScope(node.id, global),
          share: {
            name: node.name,
            rowIds: [node.id],
            home: collections.find((c) => c.id === node.id)?.workspace_id ?? null,
            onShare: (workspaces) => void useApiStore.getState().setCollectionScope(node.id, true, workspaces),
          },
          onMoveToWorkspace: (workspaceId) =>
            void useApiStore.getState().moveCollectionToWorkspace(node.id, workspaceId),
        }),
      );
      items.push({
        label: t("api.export.title"),
        icon: Share2,
        separated: true,
        onClick: () => openModal({ kind: "export", collectionId: node.id }),
      });
      items.push({
        label: t("api.docs.generate"),
        icon: FileText,
        onClick: () => openModal({ kind: "docs", collectionId: node.id }),
      });
      items.push({
        label: t("contract.menu.collection"),
        icon: FileDiff,
        onClick: () => openModal({ kind: "contract", collectionId: node.id }),
      });
      // The mock's switch, beside the other things made *from* the collection (user, 2026-10-23:
      // «con un botón «Levantar mock»»).
      const mockStore = useApiMockStore.getState();
      mockStore.ensure();
      const mockRunning = mockStore.running[node.id];
      items.push({
        label: mockRunning ? t("api.mock.stop") : t("api.mock.start"),
        icon: Server,
        onClick: () => {
          const job = mockRunning
            ? stopMock(node.id)
            : startMock(node.id).then((status) => pushToast(t("api.mock.started", { url: status.url }), "success"));
          void job.catch((e: unknown) => pushToast(String(e), "error"));
        },
      });
      if (sharedIds.has(node.id)) {
        // The invitation carries the project's URL and key, so it is the host's to hand out and
        // nobody else's — see the same gate in the collaboration pane.
        const isOwner = useCollabStore.getState().shareFor(node.id)?.role === "owner";
        if (isOwner) {
          items.push({
            label: t("api.collab.copyInvite"),
            icon: Link2,
            separated: true,
            onClick: () => void copyInvite(node.id, node.name),
          });
        }
        items.push({
          label: t("api.collab.syncNow"),
          icon: RefreshCw,
          separated: !isOwner,
          onClick: () => void syncCollection(node.id).catch(() => {}),
        });
        items.push({
          label: isOwner ? t("api.collab.leave") : t("api.collab.disconnect"),
          icon: Unlink,
          onClick: () => void stopSharing(node.id, node.name, isOwner),
        });
      } else {
        // Straight to the collaboration settings rather than a modal of its own: sharing a
        // collection is a decision about the whole setup — which project, which workspaces are
        // already sharing what — and a one-off dialog showed a single collection with none of it.
        items.push({
          label: t("api.collab.shareCollection"),
          icon: Users,
          separated: true,
          onClick: () => useUiStore.getState().openApiSettings("collab"),
        });
      }
    }
    items.push({
      label: t("api.rename"),
      icon: Pencil,
      separated: node.kind !== "request",
      onClick: () => setRenaming(node),
    });
    if (node.kind !== "folder") {
      items.push({
        label: t("api.duplicate"),
        icon: Copy,
        onClick: () =>
          node.kind === "collection"
            ? void useApiStore.getState().duplicateCollection(node.id)
            : void useApiStore.getState().duplicateRequest(node.id),
      });
    }
    items.push({ label: t("api.delete"), icon: Trash2, danger: true, separated: true, onClick: () => void remove(node) });
    return items;
  };

  // ---------- drag ----------

  /**
   * Where a drop at (x, y) would land, or `null` when it can't land there.
   *
   * The pointer is hit-tested against the rows' `data-cf-api*` markers rather than tracked with
   * per-row handlers, which is what lets a row stand in for a slot beside it: the top and bottom
   * slivers of a folder aim at the gaps around it, the middle aims inside, and a request — which
   * can't contain anything — splits cleanly in half.
   */
  const zoneAt = useCallback((x: number, y: number, dragged: ApiDrag): ApiDropZone | null => {
    const element = document.elementFromPoint(x, y);
    const row = element?.closest<HTMLElement>("[data-cf-apirow]") ?? null;
    const kind = row?.dataset.cfApikind as ApiNodeKind | undefined;
    const id = row?.dataset.cfApirow;
    if (!row || !kind || !id) return null;

    const list = (collectionId: string, parentId: string | null) =>
      dragged.kind === "folder"
        ? (groupedRef.current.folders.get(containerKey(collectionId, parentId)) ?? [])
        : (groupedRef.current.requests.get(containerKey(collectionId, parentId)) ?? []);

    const into = (collectionId: string, parentId: string | null): ApiDropZone => {
      const siblings = list(collectionId, parentId);
      const at = siblings.findIndex((n) => n.id === dragged.id);
      return { collectionId, parentId, index: storeIndex(siblings.length, at), mode: "into" };
    };

    const between = (
      collectionId: string,
      parentId: string | null,
      rowKind: "folder" | "request",
      rowId: string,
      side: "before" | "after",
    ): ApiDropZone => {
      const siblings = list(collectionId, parentId);
      const at = siblings.findIndex((n) => n.id === dragged.id);
      let gap: number;
      if (rowKind === dragged.kind) {
        const index = siblings.findIndex((n) => n.id === rowId);
        gap = index < 0 ? siblings.length : side === "before" ? index : index + 1;
      } else {
        // Folders always render above requests inside a container, so a gap in the *other* list
        // resolves to this one's near edge. The indicator then redraws where the node really
        // lands, rather than lying about the slot the pointer happens to be in.
        gap = dragged.kind === "folder" ? siblings.length : 0;
      }
      return { collectionId, parentId, index: storeIndex(gap, at), mode: "between" };
    };

    const collectionId = kind === "collection" ? id : (row.dataset.cfApicol ?? "");
    const parentId = row.dataset.cfApiparent ? row.dataset.cfApiparent : null;
    const rect = row.getBoundingClientRect();
    const fraction = rect.height > 0 ? (y - rect.top) / rect.height : 0.5;

    let zone: ApiDropZone;
    if (kind === "collection") {
      zone = into(id, null);
    } else if (kind === "folder") {
      if (fraction < EDGE_FRACTION) zone = between(collectionId, parentId, "folder", id, "before");
      else if (fraction > 1 - EDGE_FRACTION) zone = between(collectionId, parentId, "folder", id, "after");
      else zone = into(collectionId, id);
    } else {
      zone = between(collectionId, parentId, "request", id, fraction < 0.5 ? "before" : "after");
    }
    return canDrop(dragged, zone, useApiStore.getState().folders) ? zone : null;
  }, []);

  const isCurrentSlot = useCallback((dragged: ApiDrag, zone: ApiDropZone): boolean => {
    const siblings =
      dragged.kind === "folder"
        ? (groupedRef.current.folders.get(containerKey(zone.collectionId, zone.parentId)) ?? [])
        : (groupedRef.current.requests.get(containerKey(zone.collectionId, zone.parentId)) ?? []);
    const at = siblings.findIndex((n) => n.id === dragged.id);
    return at >= 0 && at === zone.index;
  }, []);

  const beginDrag = useCallback((e: React.PointerEvent<HTMLElement>, node: NodeRef) => {
    if (e.button !== 0 || node.kind === "collection" || renamingRef.current) return;
    const from = { x: e.clientX, y: e.clientY };
    const dragged: ApiDrag = {
      kind: node.kind === "folder" ? "folder" : "request",
      id: node.id,
      collectionId: node.collectionId,
      name: node.name,
    };
    let started = false;
    let spring: { id: string; timer: number } | null = null;

    /** Rests the pointer on a container long enough and it opens — otherwise a folder that starts
     * collapsed can never be dropped into. */
    const armSpring = (id: string | null) => {
      if (spring?.id === id) return;
      if (spring) clearTimeout(spring.timer);
      spring = null;
      if (id === null) return;
      spring = { id, timer: window.setTimeout(() => expand(id), SPRING_LOAD_MS) };
    };

    const onMove = (ev: PointerEvent) => {
      if (!started) {
        if (Math.hypot(ev.clientX - from.x, ev.clientY - from.y) < DRAG_THRESHOLD) return;
        started = true;
        suppressClickRef.current = true;
        setDragCursor(true);
        useApiDragStore.getState().start(dragged, ev.clientX, ev.clientY);
      }
      if (ghostRef.current) {
        ghostRef.current.style.transform = `translate(${ev.clientX + 12}px, ${ev.clientY + 12}px)`;
      }
      const zone = zoneAt(ev.clientX, ev.clientY, dragged);
      useApiDragStore.getState().hover(zone);
      armSpring(zone?.mode === "into" ? (zone.parentId ?? zone.collectionId) : null);
    };

    const onUp = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      armSpring(null);
      if (!started) return;
      const zone = zoneAt(ev.clientX, ev.clientY, dragged);
      setDragCursor(false);
      useApiDragStore.getState().end();
      // Dropped on nothing droppable, or back where it started: the tree stays as it was rather
      // than paying a round trip to renumber a list into the order it already had.
      if (zone && !isCurrentSlot(dragged, zone)) {
        void useApiStore.getState().moveNode(dragged.kind, dragged.id, zone.collectionId, zone.parentId, zone.index);
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }, [expand, isCurrentSlot, zoneAt]);

  const takeSuppressedClick = useCallback(() => {
    if (!suppressClickRef.current) return false;
    suppressClickRef.current = false;
    return true;
  }, []);

  // ---------- row handlers ----------
  //
  // One stable handler per thing a row can do, each taking the row's own node. They are what makes
  // `memo(TreeRow)` hold — see the note above `TreeRowBase`. All of them either write through a
  // functional setter or read the store with `getState()`, so none of them needs a dependency on
  // rendered data and none of them ever changes identity.

  const handleToggle = useCallback((node: NodeRef) => toggle(node.id), [toggle]);

  const handleActivate = useCallback(
    (node: NodeRef) => {
      if (node.kind === "request") useApiStore.getState().openRequest(node.id);
      else activateContainer(node.kind, node.id);
    },
    [activateContainer],
  );

  const handleMenu = useCallback((node: NodeRef, x: number, y: number) => setMenu({ x, y, node }), []);

  /** The container's inline "+": a folder files the new request under itself, a collection at its
   *  own top level — which is exactly `parentId` for the node either way. */
  const handleQuickAdd = useCallback(
    (node: NodeRef) =>
      startDraft("request", node.collectionId, node.kind === "folder" ? node.id : null),
    [startDraft],
  );

  const handleRename = useCallback(
    (node: NodeRef, name: string) => void commitRename(node, name),
    [commitRename],
  );

  const handleCancelRename = useCallback(() => setRenaming(null), []);

  const handleTogglePin = useCallback(
    (node: NodeRef) => void useApiStore.getState().toggleCollectionPinned(node.id),
    [],
  );

  // ---------- render ----------

  /** The insertion line for one gap, or nothing when the pointer isn't aiming at it. */
  const dropLine = (
    collectionId: string,
    parentId: string | null,
    kind: "folder" | "request",
    gap: number,
    siblings: { id: string }[],
    depth: number,
  ) => {
    if (!drag || !over || over.mode !== "between" || drag.kind !== kind) return null;
    if (over.collectionId !== collectionId || over.parentId !== parentId) return null;
    const at = siblings.findIndex((n) => n.id === drag.id);
    // The gaps either side of the dragged row are the same slot; drawing both would put two lines
    // on screen for one destination.
    if (at >= 0 && gap === at + 1) return null;
    if (over.index !== storeIndex(gap, at)) return null;
    return (
      <div style={{ marginLeft: depth * INDENT + ROW_PAD }} className="relative h-0">
        <span className="pointer-events-none absolute -top-px left-0 right-2 h-[2px] rounded-full bg-[var(--cf-accent-fill)]" />
      </div>
    );
  };

  const renderChildren = (collectionId: string, parentId: string | null, depth: number) => {
    const folderRows = childFolders(collectionId, parentId);
    const requestRows = childRequests(collectionId, parentId);
    const draftHere =
      draft && draft.collectionId === collectionId && draft.parentId === parentId ? draft : null;

    // Only a collection announces that it's empty; an empty folder just shows nothing, the way
    // every file explorer does.
    if (parentId === null && folderRows.length === 0 && requestRows.length === 0 && !draftHere && !drag) {
      return (
        <p
          style={{ paddingLeft: depth * INDENT + ROW_PAD + TWISTY_W + 6 }}
          className="py-1 text-[12px] text-[var(--cf-text-faint)]"
        >
          {t("api.noRequests")}
        </p>
      );
    }

    return (
      <>
        {draftHere && (
          <DraftRow
            kind={draftHere.kind}
            depth={depth}
            onSubmit={(name) => void submitDraft(name)}
            onCancel={() => setDraft(null)}
          />
        )}
        {folderRows.map((folder, i) => (
          <Fragment key={folder.id}>
            {dropLine(collectionId, parentId, "folder", i, folderRows, depth)}
            {renderFolder(folder, depth, i)}
          </Fragment>
        ))}
        {dropLine(collectionId, parentId, "folder", folderRows.length, folderRows, depth)}
        {/* The requests continue the folders' count rather than starting over: they are drawn under
            them in one column, so a stagger that restarted at zero would run twice down one list. */}
        {requestRows.map((request, i) => (
          <Fragment key={request.id}>
            {dropLine(collectionId, parentId, "request", i, requestRows, depth)}
            {renderRequest(request, depth, folderRows.length + i)}
          </Fragment>
        ))}
        {dropLine(collectionId, parentId, "request", requestRows.length, requestRows, depth)}
      </>
    );
  };

  const renderRequest = (request: ApiRequestRow, depth: number, at: number) => {
    const node = nodeRefs.get(`request:${request.id}`)!;
    const examples = examplesByRequest.get(request.id);
    const isExpanded = examples !== undefined && expanded.has(request.id);
    const row = (
      <TreeRow
        node={node}
        depth={depth}
        at={at}
        expanded={examples ? isExpanded : undefined}
        onToggle={examples ? handleToggle : undefined}
        protocol={request.protocol}
        method={request.method}
        conflicted={conflictedIds.has(request.id)}
        renaming={renaming?.id === request.id}
        dragging={drag?.id === request.id}
        dropInto={false}
        // An example on screen is marked on its own row instead.
        selected={selectedKey === `request:${request.id}` && activeExampleId === null}
        onActivate={handleActivate}
        onMenu={handleMenu}
        onBeginDrag={beginDrag}
        onRename={handleRename}
        onCancelRename={handleCancelRename}
        suppressClick={takeSuppressedClick}
      />
    );
    if (!examples) return row;
    return (
      <div>
        {row}
        {isExpanded &&
          examples.map((example) => (
            <ExampleRow
              key={example.id}
              example={example}
              depth={depth + 1}
              active={activeExampleId === example.id}
              renaming={renamingExample === example.id}
              onActivate={() => openExample(request.id, example)}
              onMenu={(x, y) => setExampleMenu({ x, y, requestId: request.id, example })}
              onRename={(name) => void renameExample(request.id, example, name)}
              onCancelRename={() => setRenamingExample(null)}
            />
          ))}
      </div>
    );
  };

  const renderFolder = (folder: ApiFolder, depth: number, at: number) => {
    const node = nodeRefs.get(`folder:${folder.id}`)!;
    const isExpanded = expanded.has(folder.id);
    return (
      <div>
        <TreeRow
          node={node}
          depth={depth}
          at={at}
          expanded={isExpanded}
          onToggle={handleToggle}
          renaming={renaming?.id === folder.id}
          dragging={drag?.id === folder.id}
          dropInto={over?.mode === "into" && over.parentId === folder.id}
          selected={selectedKey === `folder:${folder.id}`}
          onActivate={handleActivate}
          onMenu={handleMenu}
          onQuickAdd={handleQuickAdd}
          onBeginDrag={beginDrag}
          onRename={handleRename}
          onCancelRename={handleCancelRename}
          suppressClick={takeSuppressedClick}
        />
        {isExpanded && renderChildren(folder.collection_id, folder.id, depth + 1)}
      </div>
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div ref={treeRef} role="tree" className="min-h-0 flex-1 overflow-auto px-2 pb-2.5 pt-0.5">
        {ordered.length === 0 ? (
          <EmptyState icon={Boxes} title={t("api.noCollections")} />
        ) : (
          ordered.map((collection, at) => {
            const node = nodeRefs.get(`collection:${collection.id}`)!;
            const isExpanded = expanded.has(collection.id);
            return (
              <div key={collection.id}>
                <TreeRow
                  node={node}
                  depth={0}
                  at={at}
                  expanded={isExpanded}
                  onToggle={handleToggle}
                  pinned={collection.pinned}
                  global={collection.scope === "workspace" ? false : (collection.scope as "global" | "shared")}
                  onTogglePin={handleTogglePin}
                  share={sharedIds.has(collection.id) ? shareHealth(collection.id) : null}
                  renaming={renaming?.id === collection.id}
                  dragging={false}
                  dropInto={over?.mode === "into" && over.parentId === null && over.collectionId === collection.id}
                  selected={selectedKey === `collection:${collection.id}`}
                  onActivate={handleActivate}
                  onMenu={handleMenu}
                  onQuickAdd={handleQuickAdd}
                  onRename={handleRename}
                  onCancelRename={handleCancelRename}
                  suppressClick={takeSuppressedClick}
                />
                {isExpanded && renderChildren(collection.id, null, 1)}
              </div>
            );
          })
        )}
      </div>

      {menu && (
        <ContextMenu x={menu.x} y={menu.y} items={menuItems(menu.node)} onClose={() => setMenu(null)} />
      )}

      {exampleMenu && (
        <ContextMenu
          x={exampleMenu.x}
          y={exampleMenu.y}
          items={exampleMenuItems(exampleMenu.requestId, exampleMenu.example)}
          onClose={() => setExampleMenu(null)}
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

      {/* Portalled so no ancestor's `overflow` clips it, and click-through so it never becomes the
          element `elementFromPoint` finds under the cursor. */}
      {drag &&
        origin &&
        createPortal(
          <div
            ref={ghostRef}
            style={{ transform: `translate(${origin.x + 12}px, ${origin.y + 12}px)` }}
            className="pointer-events-none fixed left-0 top-0 z-[100] rounded-md border border-[var(--cf-accent)] bg-[var(--cf-surface-raised)] px-2 py-1 text-[12px] text-[var(--cf-text)] shadow-[var(--cf-shadow)]"
          >
            {drag.name || t("api.untitledRequest")}
          </div>,
          document.body,
        )}
    </div>
  );
}
