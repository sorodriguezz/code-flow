import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { clip } from "../../lib/diagramSvg";
import { routeEdges, type EdgeRouting, type RoutedEdge } from "../../lib/dbml/route";
import {
  BADGE_GAP,
  badgeStripWidth,
  columnBadges,
  fieldMarkKey,
  isCommented,
  layoutDbml,
  MIN_NOTE_SIDE,
  moveDbmlNodes,
  NOTE_SLOT,
  stickyBoxes,
  type DbmlBadge,
  type DbmlLayout,
  type DbmlMarkKind,
  type DbmlMarks,
  type LayoutSpot,
  type StickyBox,
} from "../../lib/dbml/layout";
import { DBML_COLORS, DEFAULT_NOTE_COLOR } from "../../lib/dbml/palette";
import { highlightFor, type DbmlSchema } from "../../lib/dbml/types";
import {
  ArrowLeftRight,
  Code2,
  LayoutGrid,
  ListOrdered,
  Pencil,
  Palette,
  Pin,
  PinOff,
  Plus,
  StickyNote,
  Table2,
  Trash2,
  Waypoints,
} from "lucide-react";
import type { RefEnd } from "../../lib/dbml/edit";
import { ContextMenu, type MenuItem } from "../common/ContextMenu";
// The mark colours and the four menu rows, shared with the inspector — see `markChrome`. They are
// a fourth colour family beside the badge legend above, and the reason they may reuse the semantic
// tokens the badges could not is written out there.
import { LEGEND, MARK_COLOUR, markMenuItems, markNamesOf } from "./markChrome";
import { LaserLayer, type LaserPan } from "../diagrams/Laser";
import { useT } from "../../state/languageStore";
import type { DbDiagramColumn } from "../../types/database";
import type {
  DiagramColumnMode,
  DiagramDensity,
  DiagramLink,
  DiagramNode,
} from "../../lib/db/erLayout";
import type { DbmlView } from "./DbmlMinimap";
import { isModClick } from "../../lib/keys";

/**
 * A DBML schema, drawn.
 *
 * Cards on a dotted ground, set in a monospace, each one a header band over a stack of rows, each
 * row a column name with its type in a pill and whatever badges it earns — PK, FK, unique — lined
 * up in the gutter.
 *
 * **The chrome follows the app's accent; the badges do not.** Header bands, relationship lines, the
 * selection glow, the wash on a joined column and the cardinality markers all resolve to
 * `--cf-accent`, so a schema restyles itself when the accent changes and reads correctly in either
 * theme without a hard-coded background anywhere. The three badges are the exception, and the
 * reasoning is written out where they are declared, below.
 *
 * Three things make it a *document* canvas rather than a picture of a database, and they are the
 * whole of this component:
 *
 * **The boxes can be dragged, and the drag is part of the document.** `onMoveTable` writes the
 * position into the DBML's layout comment (see `lib/dbml/layout.ts`), so an arrangement survives a
 * reload, a duplicate and an export. Omitting the callback makes the canvas read-only, which is what
 * the editor's `.dbml` file preview passes.
 *
 * **Selecting a table lights up what it is joined to, and hovering a line lights up its two ends.**
 * Pressing a box pushes back everything that is not that table, its neighbours, or the lines
 * between them — and marks the actual *columns* the keys are made of on both sides. Putting the
 * pointer on a single line narrows that to just the pair it joins. Those are the two questions a
 * schema diagram exists to answer, and tracing a curve by eye across forty boxes answers neither.
 *
 * **Nothing is re-laid-out while you drag.** The layout engine runs in a `useMemo` over the schema
 * and the pinned positions; the pan and zoom are written straight to the group's `transform` and
 * only synced back to React when the gesture ends.
 */

const ZOOM_MIN = 0.15;
const ZOOM_MAX = 2.5;
const SELECTED_TABLE_GLOW = "url(#cf-dbml-glow)";
/**
 * How far the selection's halo shows past its box, in diagram units: three of the blur's standard
 * deviations (`stdDeviation="9"` on `#cf-dbml-glow`), past which a Gaussian has nothing left to
 * draw. Two boxes closer than this are painted in rank order — see `crowded`.
 */
const GLOW_REACH = 27;
const TABLE_CORNER_RADIUS = 12;
/** The scale a table found by searching is at least brought to. */
const READABLE_ZOOM = 0.85;

/** The id of the panned group, so `standaloneSvg` can put the export back to 1:1. */
export const DBML_CANVAS_ID = "cf-dbml-canvas";

/**
 * An empty element that keeps the last place among its siblings, so that the element before it
 * never becomes — and never stops being — its parent's last child.
 *
 * # Why a diagram cares which child is last
 *
 * Because WebKit restyles the **whole subtree** of an element whose last-child status changes, and
 * in this app it does that for every element, not just the ones a `:last-child` rule is about.
 * Tailwind writes `space-y-*` and `divide-*` as `:where(.space-y-2 > :not(:last-child))`. WebKit
 * matches right to left and its ancestor filter cannot see inside `:where()`, so `:not(:last-child)`
 * is tried against every element in the document, and trying it is what flags the parent as having
 * children whose style depends on which one is last. From then on, appending or removing a sibling
 * after an element that holds the canvas re-resolves the style of all of it.
 *
 * Measured in WebKit on a 34-table schema: about 5,000 SVG nodes, 30–40 ms of style for each flip,
 * before any layout. It was most of what made folding the inspector slow (React removes the panel,
 * which leaves the canvas column last for an instant, then appends the folded bar), and it was paid
 * again by everything that appears over the drawing — the rename field, a comment's card, the laser
 * — since each one is appended after the `<svg>`, which was otherwise its frame's only child.
 *
 * Put one of these *before* the conditional siblings, so they come and go in front of it and the
 * element that holds the drawing keeps the same neighbours on both sides. `hidden` is
 * `display: none`: it is no flex item and no box, only a node.
 */
export function LastChildGuard() {
  return <span hidden aria-hidden />;
}

/**
 * The badge legend: five fixed hues that are not the accent.
 *
 * Everything else on this canvas follows `--cf-accent` — headers, lines, glow, selection — and that
 * is the point. The badges cannot, and the reason is that they sit *next to each other on one row*,
 * so the property they have to have is being distinct from **each other**. Deriving one of them
 * from the accent broke that twice over: on the default indigo the FK badge and the unique badge
 * came out 75/765 apart, which is the same colour to any eye reading a row of them, and on the Amber
 * accent the FK badge and the PK badge were byte-identical. A legend has fixed colours.
 *
 * Each is a token with a light and a dark value (see `index.css`), so a hue that has to read as text
 * on a pale card is not the same hue that has to read as text on a dark one.
 *
 * `PK` `NN` `AI` `U` `FK` is also the order they are drawn in, and it is the order the settings are
 * written in DBML: what a column *is*, then what it is *constrained to*, then what it *points at*.
 *
 * The hues themselves are `LEGEND` in `markChrome`, which the inspector and the Datos grid read as
 * well — one table, so a column's `FK` is the same blue on the diagram, in the panel and over the
 * grid, rather than three copies that agree until somebody edits one of them.
 */
const KEY_COLOUR = LEGEND.PK;
const LINK_COLOUR = LEGEND.FK;
const ENUM_COLOUR = LEGEND.U;

/** The legend, applied. Which badges a column earns and how wide they are is `columnBadges`, in the
 *  module that measures the boxes; this is the half of it that is a drawing decision. */
const BADGE_COLOUR: Record<DbmlBadge["label"], string> = LEGEND;

/**
 * The face the cards are set in.
 *
 * Monospace, like the document they are drawn from: a column list is a list of identifiers, and the
 * thing that makes forty of them scannable is that `created_at` and `updated_at` are the same width.
 * Named here rather than inherited because the export detaches from the page's stylesheet, and a
 * schema measured in a monospace and re-drawn in a serif overruns every box it has.
 */
const MONO = 'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace';
/** One character of `MONO`, per point of font size. Monospace advance is 0.6em almost everywhere. */
const MONO_ADVANCE = 0.6;

/** Row furniture, in the same units `DBML_METRICS` measured the boxes with. */
const PAD_X = 11;
/**
 * The glyph column at the head of every row — a key, a link, or the dot that means neither.
 *
 * Reserved whether or not this particular row has something to put in it. Indenting only the rows
 * that do is what the box used to do, and it left the column of names down a table ragged: `id`
 * pushed 13px right of `email` because one of them is a key. `DBML_METRICS.rowPadding` charges
 * every row for this, so the two cannot drift apart.
 */
const GUTTER = 13;
/**
 * The rail a marked column is drawn with, in the card's left padding.
 *
 * It lives in the 6px of clearance between the *table's* mark spine (`x` 1.5 to 5) and the key
 * gutter (`x` 11 onwards), so a table marked for review and a column inside it marked for removal
 * are two bars side by side rather than one painted over the other. Narrower than the table's and
 * broken per row, which is the difference it has to carry: the table's spine is one decision about
 * the whole box, and these are one decision each.
 *
 * Placed by a constant rather than by arithmetic on `PAD_X` because it is a gap, not an offset —
 * it is defined by the two things either side of it, and changing either is what should force this
 * to be looked at again.
 */
const MARK_RAIL_X = 7;
const MARK_RAIL_W = 2.5;
/** How far a row's wash is taken. Below the accent's, which has a lit row to compete with. */
const MARK_WASH = 0.1;
const BADGE_H = 13;
const HEADER_H = 34;
/**
 * What the pin glyph costs the header: the 11px drawing plus the clearance either side of it.
 *
 * It is subtracted from what the *name* may occupy, so the two can never meet — worked through for
 * the tightest case, a table both marked and pinned: the glyph then sits 13px left of the mark dot,
 * its left edge at `width - 49`, and a name clipped against this reserve cannot reach past
 * `width - 50`.
 */
const PIN_SLOT = 16;
/**
 * The pin, as the same drawing the inspector's button uses.
 *
 * Lucide's `Pin` path, inlined rather than rendered as a component. Two reasons, both about the
 * export: a lucide icon is an `<svg>` of its own, which would have to be placed by `x`/`y` inside
 * this one, and it paints itself in `currentColor` — which resolves against a cascade the exported
 * file does not have, so the glyph that reads as the accent on screen would arrive in the PNG as
 * black. `standaloneSvg` substitutes `var(--…)` and nothing else, so the colour is written as one.
 */
const PIN_PATH =
  "M12 17v5 M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z";
/**
 * The comment bubble, for a column carrying a `[note: '…']`.
 *
 * Lucide's `MessageSquare`, inlined for the same two reasons `PIN_PATH` is: an icon component is an
 * `<svg>` of its own that would have to be placed by `x`/`y` inside this one, and it paints in
 * `currentColor` — which the export has no cascade to resolve, so the glyph that reads as muted
 * text on screen would arrive in the PNG as black.
 *
 * A bubble rather than a page or an asterisk. The mark has to say "somebody wrote something about
 * this column" to a reader who has never opened the app and is looking at an exported PNG, and a
 * speech bubble is the one shape that says it without a legend.
 */
const NOTE_PATH = "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z";
/** The widest the hover card is allowed to be, which is what keeps it inside the frame. */
const NOTE_CARD_W = 260;
/** Roughly what a card of a few lines occupies. Only decides which side of the pointer it opens on. */
const NOTE_CARD_H = 120;
const ROW_H = 22;

export interface DbmlCanvasHandle {
  /** Scales and centres the whole schema in the frame. */
  fit: () => void;
  zoomBy: (factor: number) => void;
  /** Puts one table in the middle of the frame, zooming in far enough to read it. */
  focusTable: (id: string) => void;
  /** Centres the next table matching the search, wrapping at the end. */
  nextMatch: () => void;
  /** The live `<svg>`, for the export and the thumbnail. `null` before the first paint. */
  element: () => SVGSVGElement | null;
  /** The laid-out diagram, which the export needs for its viewBox. */
  layout: () => DbmlLayout;
  /** The middle of what the frame shows, in diagram coordinates — `null` while it has no size. */
  centre: () => { x: number; y: number } | null;
}

/**
 * Memoised: the workbench around it re-renders for things the drawing does not show — the pointer
 * entering the canvas fades the chrome in, a search hit count, the minimap's layout — and every one
 * of those re-rendered the whole canvas with it.
 */
export const DbmlCanvas = memo(forwardRef<
  DbmlCanvasHandle,
  {
    schema: DbmlSchema;
    /** Boxes the user has dragged, by table id. */
    positions: Record<string, { x: number; y: number }>;
    /**
     * Rows per table in the scratch database, drawn as `~N` in each header.
     *
     * It rides *inside* the 34px header band, so it adds no height and moves nothing the router or
     * `route.test.ts` measures. And its `fill` is a literal `var(--cf-text-muted)` rather than a
     * `color-mix()`: the export resolver in `diagramSvg` substitutes `var(--…)` and nothing else,
     * so a mixed colour survives on screen and reaches the exported PNG as a function the `<img>`
     * renderer cannot evaluate.
     */
    rowCounts?: Record<string, number>;
    /**
     * Omit for a read-only canvas — the boxes then sit wherever the layout engine puts them.
     * Called once, on the release, with `final` true: the frames before it move the canvas's own
     * overlay and nothing else (see `live`). `final` stays in the signature for callers that
     * still branch on it.
     */
    onMoveTable?: (id: string, x: number, y: number, final?: boolean) => void;
    /**
     * The sticky notes' operations — `Note name { … }` blocks in the code, their places in the
     * layout comment. Omitted on a read-only canvas, which still draws the notes.
     */
    notesEditing?: {
      /** A new empty note with its corner here; returns its name, or `null` when none was added. */
      add: (x: number, y: number) => string | null;
      setText: (name: string, text: string) => void;
      setColor: (name: string, color: string | null) => void;
      drop: (name: string) => void;
      /** Moved or resized, on the release — `final` as for `onMoveTable`. */
      place: (id: string, spot: LayoutSpot, final: boolean) => void;
    };
    /** The table whose neighbourhood is lit up, or `null`. Controlled: the inspector reads it too. */
    selected: string | null;
    onSelect: (id: string | null) => void;
    /** Double-click. Used to jump to the table's declaration in the editor. */
    onOpen?: (id: string) => void;
    /** The live zoom, for a toolbar that wants to print it. Fires on pan and zoom alike. */
    onZoom?: (scale: number) => void;
    /**
     * Every move of the picture — each frame of a pan or a zoom, and a resize of the frame — with the
     * frame's size: what the minimap draws its window from. Called outside React's render, often.
     */
    onView?: (view: DbmlView) => void;
    /** The laid-out diagram, notes in its extent, each time it changes — the minimap's blocks. */
    onLayout?: (layout: DbmlLayout) => void;
    mode: DiagramColumnMode;
    density: DiagramDensity;
    /** Curved cubics, or right angles that go around the boxes. Defaults to the curve every caller
     *  had before there was a choice. */
    routing?: EdgeRouting;
    /** Dims everything that does not match, and centres on the first hit. Empty means "no search". */
    query?: string;
    /** How many tables the query matched, for a toolbar that wants to say so. */
    onMatchCount?: (count: number) => void;
    /**
     * How many boxes the layout produced.
     *
     * Not the same as counting the schema's tables and enums, which is what a toolbar would
     * otherwise do: the layout engine can add a node the document never declared. `routeEdges`
     * gates the orthogonal router on *this* number, so a control that offers the toggle has to
     * decide from it too — or it enables a switch that silently does nothing.
     */
    onNodeCount?: (count: number) => void;
    /** Review marks, by table id and by ref id. Drawn whether or not the canvas is editable. */
    marks?: DbmlMarks;
    /**
     * The table the inspector is held on, if any.
     *
     * One id and not a flag, because the pin *is* a table: the workbench holds a boolean beside the
     * selection, and what the canvas needs is which box that pair adds up to. It is drawn on the
     * box rather than only in the panel because the panel is what the pin protects — the state it
     * describes ("clicking another table will not change what you are reading") is about the
     * canvas, so the canvas is where it has to be visible. Without it, pinning and then clicking
     * around looks like a panel that stopped responding.
     */
    pinnedId?: string | null;
    /**
     * One relationship to light, from outside the canvas — the inspector's relation rows.
     *
     * It **outranks the selection**, which is the whole point: the inspector only lists relations
     * while a table is selected, so the canvas is already lit up with that table's entire
     * neighbourhood. Narrowing to the single line the pointer is on is the answer to "which of
     * these is that row"; deferring to the selection would light everything and answer nothing.
     */
    focusRef?: string | null;
    /**
     * The pointer as a laser, in this colour — or `null` for the ordinary canvas.
     *
     * While it is set a press draws instead of selecting, dragging or panning, and the stroke fades
     * when the button is let go (see `diagrams/Laser`). The wheel still zooms: the layer sits inside the
     * frame, so its wheel events reach the frame's listener like any other.
     */
    laser?: string | null;
    /**
     * Turns the canvas into something you can build a schema on. Omitted by the read-only callers
     * (`DiagramAiPanel`, `editor/DbmlDiagram`), which then get exactly the canvas they had.
     *
     * Optional as a whole rather than a flag plus a pile of handlers, for the same reason
     * `onMoveTable` is: the canvas asks "may I", the answer is the presence of the callback, and a
     * caller that has nothing to write to cannot accidentally be asked to.
     */
    editing?: {
      blocked: boolean;
      /**
       * Sets or clears a review mark. `null` clears.
       *
       * Deliberately *not* gated on `blocked`: every other operation here rewrites DBML from the
       * parsed schema and so cannot run against a schema that no longer describes the text, while a
       * mark is written to the sidecar comment, which needs nothing parsed. Reviewing a model is
       * exactly the activity you are doing when the document is half-typed, so this is the one
       * control that stays live.
       *
       * The workbench *also* writes the mark into the DBML as the comment above the table's
       * declaration when the document parses — see `setMark` there. That half is best-effort by
       * design: it needs a table to find, so on a broken document it is skipped and the mark still
       * lands.
       */
      setMark: (id: string, mark: DbmlMarkKind | null) => void;
      /**
       * The same for one *column*, which is the unit a schema is actually reviewed in.
       *
       * Two arguments rather than one composed key, so nothing outside `lib/dbml/layout` has to
       * know how a column's mark is filed. Not gated on `blocked` either, and for the same reason
       * as `setMark`: a mark is written to the sidecar, which needs nothing parsed, and half-typed
       * is exactly the state a document is in while somebody is going down it deciding things.
       */
      setFieldMark: (table: string, column: string, mark: DbmlMarkKind | null) => void;
      /** Removes a column, and any relationship drawn to it. The table's **id**, as everywhere. */
      dropField: (table: string, column: string) => void;
      /**
       * Holds the inspector on this table, or lets it go. Absent on a caller with no inspector.
       *
       * Not gated on `blocked` either, and for the same reason as `setMark`: it writes no DBML at
       * all — it moves a selection and sets a flag — and "keep this one in front of me while I fix
       * the syntax error" is a thing you want most while the document is broken.
       */
      togglePin?: (id: string) => void;
      /**
       * Throws the hand-arrangement away and lets the layout engine place every box.
       *
       * Not gated on `blocked` either, and for the same reason as `setMark`: it writes the sidecar
       * comment and no DBML. Tidying the picture is a thing you want most while the text is
       * mid-edit, not least.
       */
      autoArrange: () => void;
      /** Whether the lines currently go around the boxes, so the menu can offer the other one. */
      orthogonal: boolean;
      toggleRouting: () => void;
      connect: (from: RefEnd, to: RefEnd) => void;
      /** Both arguments are table **ids** — see `moveSidecarKey` in the workbench. */
      rename: (id: string, to: string) => void;
      addField: (table: string) => void;
      /** The table **id**, for the same reason `rename` takes one. */
      dropTable: (id: string) => void;
      addTable: () => void;
      addEnum: () => void;
      /** A table's `[headercolor: …]`, set or cleared (`null`). Absent where colours cannot be written. */
      setTableColor?: (id: string, color: string | null) => void;
      dropRef: (from: RefEnd, to: RefEnd) => void;
      flipRef: (from: RefEnd, to: RefEnd) => void;
    };
    className?: string;
  }
>(function DbmlCanvas(
  {
    schema,
    positions,
    rowCounts,
    onMoveTable,
    notesEditing,
    selected,
    onSelect,
    onOpen,
    onZoom,
    onView,
    onLayout,
    mode,
    routing = "curved",
    density,
    query = "",
    onMatchCount,
    onNodeCount,
    marks = {},
    pinnedId = null,
    focusRef = null,
    laser = null,
    editing,
    className,
  },
  ref,
) {
  const t = useT();
  /**
   * What each mark is *called*, as opposed to what setting it is called.
   *
   * The menu rows say the action ("Mark for removal"); a tooltip on something already marked has to
   * say the state ("Marked for removal"), or it reads as an offer to do again what has been done.
   * Resolved once here and handed down, because `SchemaBox` and `Row` draw into SVG and a `<title>`
   * is the only text on this canvas that is read rather than drawn.
   */
  const markNames = useMemo(() => markNamesOf(t), [t]);
  const connectHint = t("dbml.connectHint");
  const frameRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const canvasRef = useRef<SVGGElement>(null);
  const [view, setView] = useState({ x: 0, y: 0, k: 1 });
  const viewRef = useRef(view);
  const commitTimer = useRef<number | null>(null);
  const dragRef = useRef<
    | { kind: "canvas"; x: number; y: number; viewX: number; viewY: number; moved: boolean }
    | { kind: "node"; id: string; x: number; y: number; nodeX: number; nodeY: number; moved: boolean; lastX?: number; lastY?: number }
    // A sticky note being moved (`resize` false) or resized from its corner (`resize` true).
    | { kind: "sticky"; id: string; resize: boolean; x: number; y: number; box: StickyBox; moved: boolean; last?: LayoutSpot }
    // Dragging a relationship out of a column. Carries the diagram-space point it started from so
    // the provisional line has an anchor that survives a pan mid-gesture.
    | { kind: "port"; from: RefEnd; fromId: string; ox: number; oy: number; moved: boolean }
    | null
  >(null);
  /** The table under the pointer, which previews the selection its click would make. */
  const [hovered, setHovered] = useState<string | null>(null);
  /** The *line* under the pointer, by ref id. Its own state because it feeds a different question. */
  const [hoveredLink, setHoveredLink] = useState<string | null>(null);
  /** The row under the pointer, `"<tableId>|<column>"`, so its connect handle can appear. */
  const [hoveredRow, setHoveredRow] = useState<string | null>(null);
  /**
   * The comment under the pointer — a column's or a table's — already placed in the frame's pixels.
   *
   * Placed from the **cursor** rather than from the thing it belongs to, which is the one decision
   * here worth writing down. The card is HTML over a group that is panned and zoomed, so anchoring
   * it to the glyph would mean re-deriving its position on every frame of a pan — and a pan is
   * exactly when it should not be on screen at all. It is therefore computed once, on entry, and
   * dismissed by anything that moves the diagram underneath it.
   */
  const [noteTip, setNoteTip] = useState<{
    left: number;
    /** Exactly one of the two is set: the card flips above the pointer near the bottom edge. */
    top?: number;
    bottom?: number;
    /** The column's name, or the table's — schema-qualified, and never the clipped form. */
    name: string;
    /** A column's data type. Empty for a table, which has none, and then nothing is drawn. */
    type: string;
    note: string;
  } | null>(null);
  /** The live end of a relationship being dragged out, in diagram space. */
  const [wire, setWire] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  /** Where a right-click landed and what it landed on. */
  const [menu, setMenu] = useState<
    | {
        x: number;
        y: number;
        // `isEnum` because enum boxes are painted by the same component and get the same menu, and
        // "Delete this table" over an enum is a label that describes the wrong thing.
        on: {
          kind: "table";
          id: string;
          name: string;
          isEnum: boolean;
          mark?: DbmlMarkKind;
          /** Its `[headercolor: …]`, so the colour menu can leave the one in use out. */
          color?: string;
          pinned: boolean;
        };
      }
    | {
        x: number;
        y: number;
        on: { kind: "ref"; id: string; from: RefEnd; to: RefEnd; mark?: DbmlMarkKind };
      }
    // A right-click that landed on one row of a box rather than on the box. `table` is the id the
    // sidecar is keyed by and `name` is what the menu's heading says, which are not the same string
    // on a qualified schema.
    | {
        x: number;
        y: number;
        on: { kind: "field"; table: string; name: string; column: string; mark?: DbmlMarkKind };
      }
    | { x: number; y: number; on: { kind: "canvas" } }
    | { x: number; y: number; on: { kind: "note"; id: string; name: string; content: string; color?: string } }
    | null
  >(null);
  /**
   * The sticky note whose text is being written, and where its box is. An HTML field over the
   * frame, for the reason the rename field is one: inside the SVG it would ride the zoom.
   */
  const [noteEditing, setNoteEditing] = useState<{ id: string; name: string; content: string; box: { x: number; y: number; w: number; h: number } } | null>(null);
  const noteAbandoned = useRef(false);
  const noteField = useRef<HTMLTextAreaElement>(null);
  // Focused a frame after it opens rather than by `autoFocus`: opened from the canvas menu, the
  // menu's own close hands focus back to the frame *after* the field mounted, and the first
  // keystrokes of the note went to the canvas.
  useEffect(() => {
    if (!noteEditing) return;
    const frame = requestAnimationFrame(() => {
      const field = noteField.current;
      if (!field) return;
      field.focus({ preventScroll: true });
      field.setSelectionRange(field.value.length, field.value.length);
    });
    return () => cancelAnimationFrame(frame);
  }, [noteEditing?.id]);
  /** The table whose name is being typed over, and the box it sits in. */
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  /**
   * Set by Escape, read by the blur that follows it — see the rename field.
   *
   * Cleared when a rename *opens*, not when one ends. Some engines do not dispatch `focusout` when
   * the focused node is removed, and Escape removes it: clearing on blur meant that on those
   * engines the flag stayed true for the rest of the session, and the *next* rename was silently
   * thrown away while its field stayed floating over the diagram with no way to dismiss it.
   */
  const abandoned = useRef(false);
  /** Whether the open rename field still owes its one select-all. See `beginRename`. */
  const selectPending = useRef(false);

  /**
   * Opens the rename field on a box.
   *
   * A function rather than two `setRenaming` calls, because opening one has three parts and getting
   * two of them right is the same as getting none: the flags are what make Escape mean Escape and
   * make the first keystroke replace the old name.
   */
  const beginRename = useCallback((id: string, name: string) => {
    abandoned.current = false;
    selectPending.current = true;
    setRenaming({ id, name });
  }, []);
  /** The current search hits and which one Enter last landed on. Refs, not state: they drive an
   *  imperative move and nothing on screen reads them. */
  const matchRef = useRef<string[]>([]);
  const matchAt = useRef(0);

  /**
   * The boxes mid-drag, by id — tables and sticky notes alike — before anything is written.
   *
   * Held *here* rather than by the caller, and that is the performance fix for dragging. The caller
   * used to merge every frame into `positions`, which is a new object per pointer move, which re-ran
   * the whole layout engine, the router, every box and the minimap sixty times a second for one box
   * that moved. Now the frames only touch this overlay, the overlay only shifts the one box in the
   * cached layout (`moveDbmlNodes`), and the caller hears about the drag once, on the release.
   *
   * Updated at most once per animation frame: a pointer reports faster than the screen draws on
   * some hardware, and a render for a frame nobody will see is pure cost.
   */
  const [live, setLive] = useState<Record<string, LayoutSpot> | null>(null);
  const livePending = useRef<Record<string, LayoutSpot> | null>(null);
  const liveFrame = useRef<number | null>(null);
  const pushLive = useCallback((id: string, spot: LayoutSpot) => {
    livePending.current = { ...(livePending.current ?? {}), [id]: spot };
    if (liveFrame.current !== null) return;
    liveFrame.current = requestAnimationFrame(() => {
      liveFrame.current = null;
      // Rendered now, inside this frame's callback, so the moved box is in the frame about to be
      // painted. A plain `setLive` here is scheduled by React for a later task, which lands the
      // move a frame after the pointer — the trailing «delay» a drag felt like.
      flushSync(() => setLive(livePending.current));
    });
  }, []);
  /** Drops the overlay — in the same handler as the release's write, so the two land in one render
   *  and the box never flashes back to where it started. */
  const clearLive = useCallback(() => {
    if (liveFrame.current !== null) cancelAnimationFrame(liveFrame.current);
    liveFrame.current = null;
    livePending.current = null;
    setLive(null);
  }, []);
  useEffect(
    () => () => {
      if (liveFrame.current !== null) cancelAnimationFrame(liveFrame.current);
    },
    [],
  );

  /**
   * A release's write, held until the drop has been painted.
   *
   * Writing the place is the heavy part of a drag: the document's layout comment is rewritten, the
   * editor applies the edit, the workbench re-renders and the schema is laid out again. Done in the
   * release handler, all of that ran before the frame that shows the drop, so the box froze under
   * the cursor for a moment as it was let go. Now the overlay keeps the box where it was dropped,
   * that frame paints, and the write runs in the task after it — dropping the overlay in the same
   * batch, so the box never flashes back. A press before it runs writes it first, so a second drag
   * starts from the first one's result.
   */
  const pendingDrop = useRef<(() => void) | null>(null);
  const flushDrop = useCallback(() => {
    const write = pendingDrop.current;
    pendingDrop.current = null;
    write?.();
  }, []);
  const dropLater = useCallback(
    (write: () => void) => {
      flushDrop();
      pendingDrop.current = () => {
        clearLive();
        write();
      };
      requestAnimationFrame(() => setTimeout(flushDrop, 0));
    },
    [flushDrop, clearLive],
  );
  useEffect(() => () => flushDrop(), [flushDrop]);

  /** The layout as the document has it. Not re-run by a drag — see `live`. */
  const settled = useMemo(
    () => layoutDbml(schema, { mode, density, pinned: positions, counts: rowCounts }),
    [schema, mode, density, positions, rowCounts],
  );
  const layout = useMemo(
    () => (live ? moveDbmlNodes(settled, schema, density, live) : settled),
    [settled, live, schema, density],
  );
  /** `positions` with the overlay on top — what the sticky notes are placed from. */
  const shownPositions = useMemo(
    () => (live ? { ...positions, ...live } : positions),
    [positions, live],
  );
  const nodeById = useMemo(
    () => new Map(layout.nodes.map((node) => [node.id, node])),
    [layout.nodes],
  );
  /** Each table's own colour — DBML's `[headercolor: …]` — drawn as its border. */
  const tableColors = useMemo(
    () => new Map(schema.tables.filter((table) => table.color).map((table) => [table.id, table.color as string])),
    [schema.tables],
  );
  /** The sticky notes where they are drawn: placed, or parked to the right of the tables. */
  // A note that did not move keeps its previous object: `shownPositions` is new on every frame of
  // a table's drag, and a fresh box per note would re-render every memoised `StickyNoteBox` with it.
  const stickiesBefore = useRef<Map<string, StickyBox>>(new Map());
  const stickies = useMemo(() => {
    const next = stickyBoxes(schema.notes ?? [], shownPositions, { width: layout.width === 0 ? 0 : layout.minX + layout.width });
    const before = stickiesBefore.current;
    const kept = next.map((box) => {
      const old = before.get(box.id);
      return old && old.x === box.x && old.y === box.y && old.w === box.w && old.h === box.h && old.name === box.name && old.content === box.content && old.color === box.color
        ? old
        : box;
    });
    stickiesBefore.current = new Map(kept.map((box) => [box.id, box]));
    return kept;
  }, [schema.notes, shownPositions, layout.minX, layout.width]);
  /**
   * The picture's extent with the notes in it — what fitting, the dotted ground and an export frame.
   * The tables' own `layout` stays what the router and `holdPlaces` read.
   */
  const framed = useMemo(() => {
    if (stickies.length === 0) return layout;
    const empty = layout.width === 0 && layout.height === 0;
    let minX = empty ? Infinity : layout.minX;
    let minY = empty ? Infinity : layout.minY;
    let maxX = empty ? -Infinity : layout.minX + layout.width;
    let maxY = empty ? -Infinity : layout.minY + layout.height;
    for (const box of stickies) {
      minX = Math.min(minX, box.x);
      minY = Math.min(minY, box.y);
      maxX = Math.max(maxX, box.x + box.w);
      maxY = Math.max(maxY, box.y + box.h);
    }
    return { ...layout, minX, minY, width: maxX - minX, height: maxY - minY };
  }, [layout, stickies]);
  /** `framed` as it stands outside a drag — kept through one, for the dotted ground. */
  const groundRef = useRef(framed);
  if (!live) groundRef.current = framed;
  const ground = groundRef.current;
  /** Every reference by its id, so a line can read its own cardinality without scanning the list. */
  const refById = useMemo(
    () => new Map(schema.refs.map((ref) => [ref.id, ref])),
    [schema.refs],
  );
  /**
   * Every line's geometry, computed once for the set rather than per edge.
   *
   * Re-run per drag frame (it is cheap next to the layout — see `ROUTING_NODE_LIMIT`), but a line
   * whose path came out the same keeps its previous object, so the memoised `EdgeLine` of every
   * relationship that does not touch the dragged box is not re-rendered.
   */
  const routesBefore = useRef<Map<string, RoutedEdge>>(new Map());
  const routes = useMemo(() => {
    const next = routeEdges(layout, routing, density);
    const before = routesBefore.current;
    for (const [id, route] of next) {
      const old = before.get(id);
      if (
        old &&
        old.d === route.d &&
        old.mid.x === route.mid.x &&
        old.mid.y === route.mid.y &&
        old.fromRight === route.fromRight &&
        old.toRight === route.toRight
      ) {
        next.set(id, old);
      }
    }
    routesBefore.current = next;
    return next;
  }, [layout, routing, density]);

  useEffect(() => {
    onNodeCount?.(layout.nodes.length);
  }, [layout.nodes.length, onNodeCount]);

  /**
   * The laser covers the drawing, so whatever the pointer had lit goes out as it arrives.
   *
   * Not left to the boundary events: the layer is mounted under a pointer that has not moved, and
   * until it does the box or line it was resting on would stay lit — a neighbourhood highlighted
   * for no reason while somebody is pointing at something else.
   */
  useEffect(() => {
    if (!laser) return;
    setHovered(null);
    setHoveredLink(null);
    setHoveredRow(null);
    setNoteTip(null);
  }, [laser]);

  /** A client point in the diagram's own coordinates — the inverse of the group's transform. */
  const toDiagram = useCallback((clientX: number, clientY: number) => {
    const box = frameRef.current?.getBoundingClientRect();
    const view = viewRef.current;
    return {
      x: (clientX - (box?.left ?? 0) - view.x) / view.k,
      y: (clientY - (box?.top ?? 0) - view.y) / view.k,
    };
  }, []);

  /**
   * Opens a comment beside the pointer — a column's, or the table's own.
   *
   * One handler for both, taking what to *say* rather than what it is about: the two callers know
   * which of the two they are, and the card does not have to.
   *
   * Stable across renders — `SchemaBox` is memoised, and a fresh handler per render would re-render
   * every box on the canvas for a pan that moved none of them.
   */
  const showNote = useCallback((
    subject: { name: string; type: string; note: string },
    event: React.PointerEvent,
  ) => {
    // Never mid-gesture. A drag crosses half the boxes on the diagram, and a card following the
    // pointer through them is a flicker rather than an answer.
    if (dragRef.current) return;
    const box = frameRef.current?.getBoundingClientRect();
    if (!box) return;
    const x = event.clientX - box.left;
    const y = event.clientY - box.top;
    // Below the pointer unless the bottom of the frame is too close, in which case above it. The
    // card is measured by its content and this is an estimate, so it is only ever asked which
    // *side* to open on — never where the edge of the card lands.
    const below = y + NOTE_CARD_H < box.height;
    setNoteTip({
      // Kept inside the frame: a commented column on a table near the right edge would otherwise
      // open a card the pane's own overflow cuts in half.
      left: Math.max(8, Math.min(x + 14, box.width - NOTE_CARD_W - 8)),
      top: below ? y + 16 : undefined,
      bottom: below ? undefined : box.height - y + 16,
      ...subject,
    });
  }, []);
  const hideNote = useCallback(() => setNoteTip(null), []);

  /**
   * The column row at a diagram point, or `null`.
   *
   * Arithmetic rather than `elementFromPoint`, because the whole gesture happens under a pointer
   * capture: from the moment the drag starts the browser sends every event to the frame and stops
   * hit-testing the rows underneath, so asking the DOM what is beneath the cursor answers "the
   * frame" for the entire drag. The rows are on a grid this component defines, so the grid is what
   * it reads.
   */
  const rowAt = useCallback(
    (point: { x: number; y: number }): { node: DiagramNode; column: string } | null => {
      for (const node of layout.nodes) {
        if (point.x < node.x || point.x > node.x + node.width) continue;
        if (point.y < node.y + HEADER_H || point.y > node.y + node.height) continue;
        const index = Math.floor((point.y - node.y - HEADER_H) / ROW_H);
        const column = node.visible[index];
        if (column) return { node, column: column.name };
      }
      return null;
    },
    [layout.nodes],
  );

  /** The two ends of a link, as the edit operations name them. */
  const endsOf = useCallback(
    (constraint: string): { from: RefEnd; to: RefEnd } | null => {
      const ref = schema.refs.find((entry) => entry.id === constraint);
      if (!ref) return null;
      const name = (id: string) => nodeById.get(id)?.name ?? id;
      return {
        from: { table: name(ref.from.table), column: ref.from.fields[0] },
        to: { table: name(ref.to.table), column: ref.to.fields[0] },
      };
    },
    [schema.refs, nodeById],
  );

  // Held in refs so the two readouts are not dependencies of every callback that pans or searches.
  const zoomSink = useRef(onZoom);
  zoomSink.current = onZoom;
  const viewSink = useRef(onView);
  viewSink.current = onView;
  /** The view as the minimap wants it: the transform and the frame's size. */
  const emitView = useCallback(() => {
    const frame = frameRef.current;
    if (!frame || !viewSink.current) return;
    viewSink.current({ ...viewRef.current, width: frame.clientWidth, height: frame.clientHeight });
  }, []);
  const matchSink = useRef(onMatchCount);
  matchSink.current = onMatchCount;

  /**
   * Whether `data-cf-zooming` is on the `<svg>` — the scale has changed since the view was last
   * committed. While it is, the selected box's blurred glow stands down for its ring (see
   * `SchemaBox`), because a blur is redone from scratch at every new scale. A ref, and an attribute
   * written by hand, for the same reason the transform is: a gesture must not render.
   */
  const zooming = useRef(false);
  const applyView = useCallback((next: { x: number; y: number; k: number }) => {
    const changed = viewRef.current.k !== next.k;
    viewRef.current = next;
    canvasRef.current?.setAttribute("transform", `translate(${next.x} ${next.y}) scale(${next.k})`);
    if (changed) {
      zoomSink.current?.(next.k);
      if (!zooming.current) {
        zooming.current = true;
        svgRef.current?.setAttribute("data-cf-zooming", "");
      }
    }
    emitView();
  }, [emitView]);

  /**
   * The `<svg>` is given its size in pixels, copied from the frame, rather than `100%` of it.
   *
   * # Why a percentage was the slowest thing on this canvas
   *
   * WebKit lays out again every element whose height is a percentage each time a block above it is
   * laid out — whatever the reason and whether or not the size came out different — and to the
   * legacy SVG engine a root that is laid out is a tree laid out: every box, every row, every label
   * on the diagram. So with `h-full w-full` on the `<svg>`, anything at all that moved in a box
   * around it paid for the whole drawing: the line and character counts under the editor on each
   * keystroke and on the drop of a drag, the counts strip, a section of the inspector opening, the
   * inspector filling in on a click. Measured in WebKit on a 34-table schema, one changed digit in
   * those counts was a ~11 ms layout with nothing selected and ~40 ms with a table selected (its
   * blurred halo doubles the cost of a pass); with the size in pixels it is ~1 ms either way.
   *
   * Pixels are not a percentage, so the drawing is laid out only when the frame really changes size
   * — a pane folding, the window — and then once. Attributes rather than `style`, so `standaloneSvg`
   * still decides the size of an export with its own `width` and `height`: a style would outrank
   * them in the file. The observer fires after layout and before paint, so a resize never shows a
   * frame drawn at the old size; the layout effect does the same for the first paint.
   */
  const sizeToFrame = useCallback(() => {
    const frame = frameRef.current;
    const svg = svgRef.current;
    if (!frame || !svg) return;
    const width = String(frame.clientWidth);
    const height = String(frame.clientHeight);
    if (svg.getAttribute("width") !== width) svg.setAttribute("width", width);
    if (svg.getAttribute("height") !== height) svg.setAttribute("height", height);
  }, []);
  useLayoutEffect(sizeToFrame, [sizeToFrame]);

  // The frame changes size when a side pane folds — the drawing's size and the minimap's window
  // with it.
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(() => {
      sizeToFrame();
      emitView();
    });
    watch.observe(frame);
    return () => watch.disconnect();
  }, [emitView, sizeToFrame]);

  const commitView = useCallback(() => {
    if (commitTimer.current !== null) {
      clearTimeout(commitTimer.current);
      commitTimer.current = null;
    }
    // The view has settled, so the glow comes back — drawn once, at the scale it settled on.
    if (zooming.current) {
      zooming.current = false;
      svgRef.current?.removeAttribute("data-cf-zooming");
    }
    setView(viewRef.current);
  }, []);

  const scheduleCommit = useCallback(() => {
    if (commitTimer.current !== null) clearTimeout(commitTimer.current);
    commitTimer.current = window.setTimeout(commitView, 160);
  }, [commitView]);

  useEffect(
    () => () => {
      if (commitTimer.current !== null) clearTimeout(commitTimer.current);
    },
    [],
  );

  /** The laser's right-button drag — the same pan a drag on the background does without it. */
  const laserPan = useMemo<LaserPan>(() => {
    let from = { x: 0, y: 0 };
    return {
      start: () => {
        from = { x: viewRef.current.x, y: viewRef.current.y };
        setNoteTip(null);
      },
      move: (dx, dy) => applyView({ ...viewRef.current, x: from.x + dx, y: from.y + dy }),
      end: commitView,
    };
  }, [applyView, commitView]);

  const fit = useCallback(() => {
    const frame = frameRef.current;
    // `framed`, so the notes are in the picture a fit frames.
    if (!frame || framed.width === 0) return;
    const scale = Math.max(
      ZOOM_MIN,
      Math.min((frame.clientWidth - 24) / framed.width, (frame.clientHeight - 24) / framed.height, 1),
    );
    // Offset by the content's own origin — see `DiagramLayout.minX`.
    applyView({
      k: scale,
      x: (frame.clientWidth - framed.width * scale) / 2 - framed.minX * scale,
      y: (frame.clientHeight - framed.height * scale) / 2 - framed.minY * scale,
    });
    commitView();
  }, [applyView, commitView, framed.width, framed.height, framed.minX, framed.minY]);

  const zoomBy = useCallback(
    (factor: number, origin?: { x: number; y: number }) => {
      const current = viewRef.current;
      const k = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, current.k * factor));
      const frame = frameRef.current;
      const point = origin ?? { x: (frame?.clientWidth ?? 0) / 2, y: (frame?.clientHeight ?? 0) / 2 };
      applyView({
        k,
        x: point.x - ((point.x - current.x) / current.k) * k,
        y: point.y - ((point.y - current.y) / current.k) * k,
      });
      scheduleCommit();
    },
    [applyView, scheduleCommit],
  );

  /**
   * One table, centred.
   *
   * Zoomed to at least `READABLE_ZOOM` on the way, because centring a schema that is scaled to 20%
   * to fit two hundred tables puts the answer in the middle of the window at four pixels tall.
   * Never zooms *out*: if you are already in close, the search is a way of moving, not of leaving.
   */
  const focusTable = useCallback(
    (id: string) => {
      const frame = frameRef.current;
      const node = nodeById.get(id);
      if (!frame || !node) return;
      const k = Math.max(viewRef.current.k, READABLE_ZOOM);
      applyView({
        k,
        x: frame.clientWidth / 2 - (node.x + node.width / 2) * k,
        y: frame.clientHeight / 2 - (node.y + node.height / 2) * k,
      });
      commitView();
    },
    [applyView, commitView, nodeById],
  );

  const nextMatch = useCallback(() => {
    const ids = matchRef.current;
    if (ids.length === 0) return;
    matchAt.current = (matchAt.current + 1) % ids.length;
    focusTable(ids[matchAt.current]);
  }, [focusTable]);

  useImperativeHandle(
    ref,
    () => ({
      fit,
      zoomBy,
      focusTable,
      nextMatch,
      element: () => svgRef.current,
      // The extent with the notes, so an export frames them too; the nodes are the tables' own.
      layout: () => framed,
      // `viewRef`, not `view`: a pan still in flight has moved the picture but not committed it.
      centre: () => {
        const frame = frameRef.current;
        if (!frame || frame.clientWidth === 0 || frame.clientHeight === 0) return null;
        const { x, y, k } = viewRef.current;
        return { x: (frame.clientWidth / 2 - x) / k, y: (frame.clientHeight / 2 - y) / k };
      },
    }),
    [fit, zoomBy, focusTable, nextMatch, framed],
  );

  // The minimap's blocks: the layout each time it changes, and the view against it.
  const layoutSink = useRef(onLayout);
  layoutSink.current = onLayout;
  // Not while a box is being dragged: the minimap lives in the caller's render, and handing it a
  // layout per frame re-rendered the whole workbench per frame. It catches up on the release.
  useEffect(() => {
    if (live) return;
    layoutSink.current?.(framed);
    emitView();
  }, [framed, emitView, live]);

  /**
   * Fits once, when the canvas first has something to fit — and on a density change, because
   * packing the boxes closer is pointless if you then have to zoom out to notice.
   *
   * Deliberately **not** on every layout change: the schema is being typed, and re-fitting on each
   * keystroke would move the diagram under the reader's eyes once per character.
   */
  const fitted = useRef(false);
  useLayoutEffect(() => {
    if (fitted.current || layout.nodes.length === 0) return;
    fitted.current = true;
    fit();
  }, [fit, layout.nodes.length]);
  useLayoutEffect(() => {
    if (fitted.current) fit();
    // `fit` is deliberately absent: this is about density, not about the layout it also depends on.
  }, [density]);

  /**
   * The wheel zooms, on its own, anywhere inside this frame — and nowhere else.
   *
   * A **native** listener rather than React's `onWheel`, and that is the whole point of the effect:
   * React registers wheel handlers as passive, so `preventDefault` inside one is ignored and the
   * pane behind the canvas scrolls away underneath the pointer while the diagram zooms. Bound to
   * the frame element, so the rest of the workbench — the editor, the panels — keeps its ordinary
   * scrolling.
   *
   * Shift pans sideways instead, which is the one thing the wheel used to do that dragging does not
   * already do better.
   */
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      // The card was placed against a diagram that is about to move under it. See `showNote`.
      setNoteTip(null);
      if (event.shiftKey) {
        const current = viewRef.current;
        applyView({ ...current, x: current.x - (event.deltaY || event.deltaX), y: current.y });
        scheduleCommit();
        return;
      }
      const box = frame.getBoundingClientRect();
      zoomBy(Math.pow(0.999, event.deltaY), {
        x: event.clientX - box.left,
        y: event.clientY - box.top,
      });
    };
    frame.addEventListener("wheel", onWheel, { passive: false });
    return () => frame.removeEventListener("wheel", onWheel);
  }, [applyView, scheduleCommit, zoomBy]);

  const onPointerDown = (event: React.PointerEvent, node?: DiagramNode) => {
    flushDrop();
    // Before the button check, so a right-click that opens a menu takes the card down with it.
    setNoteTip(null);
    if (event.button !== 0) return;
    event.stopPropagation();
    // Stops the press from starting a native text selection over the labels. See the frame's style.
    event.preventDefault();
    // ...which also stops the browser moving focus for us, so it is moved here — for a press on a
    // box as much as on the background. Without it the caret stays in the search field for the rest
    // of the session and every keystroke aimed at the canvas lands in the query.
    frameRef.current?.focus({ preventScroll: true });
    frameRef.current?.setPointerCapture?.(event.pointerId);
    dragRef.current = node
      ? {
          kind: "node",
          id: node.id,
          x: event.clientX,
          y: event.clientY,
          nodeX: node.x,
          nodeY: node.y,
          moved: false,
        }
      : {
          kind: "canvas",
          x: event.clientX,
          y: event.clientY,
          viewX: viewRef.current.x,
          viewY: viewRef.current.y,
          moved: false,
        };
    // The press selects, not the release: the highlight should be up before the drag starts, so
    // dragging a box also shows you what it is attached to while you place it.
    if (node) onSelect(node.id);
  };

  /** Begins dragging a relationship out of one column. */
  const startWire = (event: React.PointerEvent, node: DiagramNode, column: string, cy: number) => {
    if (event.button !== 0 || !editing || editing.blocked) return;
    event.stopPropagation();
    event.preventDefault();
    frameRef.current?.setPointerCapture?.(event.pointerId);
    const ox = node.x + node.width;
    const oy = node.y + cy;
    dragRef.current = {
      kind: "port",
      from: { table: node.name, column },
      fromId: node.id,
      ox,
      oy,
      moved: false,
    };
    setWire({ x1: ox, y1: oy, x2: ox, y2: oy });
  };

  const onPointerMove = (event: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    if (drag.kind === "port") {
      drag.moved = true;
      const point = toDiagram(event.clientX, event.clientY);
      setWire({ x1: drag.ox, y1: drag.oy, x2: point.x, y2: point.y });
      // The row it would land on lights up, so the drop target is visible before the release.
      const over = rowAt(point);
      setHoveredRow(over ? `${over.node.id}|${over.column}` : null);
      return;
    }
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (drag.kind === "canvas") {
      if (dx !== 0 || dy !== 0) drag.moved = true;
      applyView({ ...viewRef.current, x: drag.viewX + dx, y: drag.viewY + dy });
      return;
    }
    if (drag.kind === "sticky") {
      if (!notesEditing) return;
      drag.moved = true;
      const k = viewRef.current.k;
      const { box } = drag;
      drag.last = drag.resize
        ? { x: box.x, y: box.y, w: Math.max(MIN_NOTE_SIDE, Math.round(box.w + dx / k)), h: Math.max(MIN_NOTE_SIDE, Math.round(box.h + dy / k)) }
        : { x: Math.round(box.x + dx / k), y: Math.round(box.y + dy / k), w: box.w, h: box.h };
      // The overlay, not the caller — see `live`.
      pushLive(drag.id, drag.last);
      return;
    }
    if (!onMoveTable) return;
    // Divided by the zoom, or a box races the cursor at anything but 100%.
    drag.moved = true;
    drag.lastX = Math.round(drag.nodeX + dx / viewRef.current.k);
    drag.lastY = Math.round(drag.nodeY + dy / viewRef.current.k);
    pushLive(drag.id, { x: drag.lastX, y: drag.lastY });
  };

  /**
   * Whether a press landed on the drawing itself, rather than on something sitting over it.
   *
   * The frame carries the pan and zoom gestures, and two things that are not the drawing live
   * inside it: the inline rename field, which is a real DOM child, and the context menu, which is
   * portalled to `document.body` but still a React child — React propagates a portal's events
   * through the component tree, not the DOM tree. Both used to run the canvas's press handler, and
   * that handler captures the pointer and takes focus.
   *
   * `target !== frameRef.current` is the second arm on purpose: a press on a sliver of the frame
   * the `<svg>` does not cover is still a press on the canvas and should still pan.
   */
  const onCanvas = (event: React.PointerEvent | React.MouseEvent) => {
    const target = event.target as Node;
    return target === frameRef.current || Boolean(svgRef.current?.contains(target));
  };

  const endDrag = (event?: React.PointerEvent) => {
    const drag = dragRef.current;
    if (drag?.kind === "port") {
      dragRef.current = null;
      setWire(null);
      setHoveredRow(null);
      if (!event) return;
      const over = rowAt(toDiagram(event.clientX, event.clientY));
      // Dropping on the column it came from is how you abandon the gesture, so it is not an error.
      if (over && over.node.id !== drag.fromId) {
        editing?.connect(drag.from, { table: over.node.name, column: over.column });
      }
      return;
    }
    if (drag?.kind === "canvas") commitView();
    // The release is what writes the document — every frame before it only moved the picture — and
    // it writes once the drop is on screen (see `dropLater`).
    if (drag?.kind === "node" && drag.moved && drag.lastX !== undefined && drag.lastY !== undefined) {
      const { id, lastX, lastY } = drag;
      dropLater(() => onMoveTable?.(id, lastX, lastY, true));
    } else if (drag?.kind === "sticky" && drag.moved && drag.last) {
      const { id, last } = drag;
      dropLater(() => notesEditing?.place(id, last, true));
    } else if (drag?.kind === "node" || drag?.kind === "sticky") {
      clearLive();
    }
    // A gesture that actually moved almost certainly left the line it started on — and it cannot
    // tell us so itself, because while the pointer is captured the browser stops delivering
    // enter/leave to the elements underneath. Without this the line stays lit for good. A press
    // that did *not* move is left alone: the pointer is still on the line, and clearing there would
    // put the highlight out and give it no way back, for the same reason.
    if (drag?.moved) setHoveredLink(null);
    dragRef.current = null;
  };

  /**
   * What is lit, and why.
   *
   * Three gestures can ask the question and they are ranked, most specific first:
   *
   * 1. **A selected table** wins outright, and stays lit until it is deselected. A selection is a
   *    committed state — the inspector is open on it — and hover is not allowed to fight it. It
   *    used to be the other way round, on the theory that a line is the more specific question; in
   *    use that just meant the picture you had asked for kept dissolving as the pointer crossed the
   *    lines leading to it.
   * 2. **A line under the pointer**, when nothing is selected: exactly the two tables it joins,
   *    itself, and the columns it is made of.
   * 3. **A hovered table**, when neither of the above applies, so the neighbourhood can be previewed
   *    by moving the pointer — which is how you find the table you meant to click.
   */
  // `focusRef` first: it is a deliberate hover on a named relationship and there is nothing
  // more specific to defer to. Then the selection, then a line under the pointer, then a box.
  const focusKind = focusRef || (!selected && hoveredLink) ? "ref" : "table";
  const focusId = focusRef ?? selected ?? hoveredLink ?? hovered;
  const highlight = useMemo(
    () => highlightFor(schema, focusId ? { kind: focusKind, id: focusId } : null),
    [focusKind, focusId, schema],
  );

  /** The tables the query hits, in the order they are laid out — which is the order `nextMatch`
   *  walks, so pressing Enter moves left to right rather than at random. */
  const matchIds = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return null;
    return layout.nodes
      .filter(
        (node) =>
          node.name.toLowerCase().includes(needle) ||
          node.columns.some((column) => column.name.toLowerCase().includes(needle)),
      )
      .map((node) => node.id);
  }, [layout.nodes, query]);
  const matches = useMemo(() => (matchIds ? new Set(matchIds) : null), [matchIds]);

  /**
   * The boxes in painting order: receded first, selected last.
   *
   * SVG has no `z-index` — document order is the only thing that decides what covers what — so a
   * canvas whose boxes may overlap has to sort them itself. Drawing them in layout order meant the
   * one on top was whichever the layout engine happened to emit last, so selecting a table could
   * leave it *behind* an unrelated one: the thing you had just asked to look at was the thing
   * partly hidden.
   *
   * Four ranks rather than two, because "in front" has more than one degree here: the selection
   * outranks its neighbourhood, the neighbourhood outranks tables that are merely present, and
   * anything receded goes to the back where it belongs. `sort` is stable, so tables of equal rank
   * keep the order they were already painted in and nothing shuffles as the pointer moves across
   * the canvas.
   *
   * **Only a box something could cover is re-ranked.** Moving a box in the document is not free:
   * WebKit tears down and rebuilds the drawing of a moved `<g>` — ~120 nodes, 25 of them text — and
   * a click used to move the selection and every neighbour to the end and the previous set back,
   * ~4–8 ms a box, most of what was left of a click's cost once the rest was fixed. For a box that
   * neither overlaps nor nearly touches another, its place in the order changes nothing on screen,
   * so it keeps the layout's place and the DOM is left alone; on a diagram whose boxes stand apart,
   * which is what the layout engine produces, a click moves nothing. "Nearly touches" is the reach
   * of the selection's halo (`GLOW_REACH`), which is the one thing a selected box paints outside
   * its own rectangle that a neighbour drawn after it would cut off.
   *
   * **Measured on the places as written, not on the drag.** A box being dragged sweeps past its
   * neighbours, and measured on the live layout every one it came near and left joined and quit
   * the crowd, and moved in the document each time: in WebKit a two-second drag on a 34-table
   * schema moved 169 boxes instead of 39, frames of 40 ms and more mid-gesture, and the drop went
   * from ~41 to ~85 ms. So `crowded` reads `settled`, which a drag does not touch, and whatever is
   * being moved simply goes in front — the one box a drag can push over another — once, as the drag
   * starts.
   *
   * **And nothing goes back.** The sort starts from the order the boxes were painted in last time
   * (`paintOrder`), not from the layout's, so a box whose rank falls stays where it is among its
   * equals instead of returning to the layout's place. That is the difference between one move
   * and twenty: React reconciles a keyed list by walking the new order and moving every child
   * whose old index is behind the last one it kept, so a box going back from the end to its
   * place does not move — every box after that place does. Measured in WebKit on a 34-table
   * schema, the drop of a drag moved 23 boxes and cost ~30 ms more than it needed to. Within a
   * rank the order never mattered — the layout's was as arbitrary as any — so it now depends on
   * what was raised before; the ranks themselves are kept exactly. A box new to the schema joins
   * at the end of its rank.
   */
  const crowded = useMemo(() => {
    const nodes = settled.nodes;
    const near = new Set<string>();
    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i];
      for (let j = i + 1; j < nodes.length; j++) {
        const b = nodes[j];
        if (
          a.x < b.x + b.width + GLOW_REACH &&
          b.x < a.x + a.width + GLOW_REACH &&
          a.y < b.y + b.height + GLOW_REACH &&
          b.y < a.y + a.height + GLOW_REACH
        ) {
          near.add(a.id);
          near.add(b.id);
        }
      }
    }
    return near;
  }, [settled.nodes]);
  // The ids in the order they were last painted. Written from inside the memo below on purpose: it
  // is a cache of what the DOM already holds, and running the memo twice (strict mode) computes
  // the same order the second time, since the sort is stable and the ranks have not changed.
  const paintOrder = useRef<string[]>([]);
  const painted = useMemo(() => {
    const rank = (id: string) => {
      if (live?.[id]) return 3;
      if (!crowded.has(id)) return 1;
      if (selected === id) return 3;
      if (highlight?.tables.has(id)) return 2;
      const receded =
        (highlight !== null && !highlight.tables.has(id)) || (matches !== null && !matches.has(id));
      return receded ? 0 : 1;
    };
    const order: string[] = [];
    const seen = new Set<string>();
    for (const id of paintOrder.current) {
      if (nodeById.has(id) && !seen.has(id)) {
        seen.add(id);
        order.push(id);
      }
    }
    for (const node of layout.nodes) if (!seen.has(node.id)) order.push(node.id);
    const ranked = order.map((id) => ({ id, rank: rank(id) })).sort((a, b) => a.rank - b.rank);
    paintOrder.current = ranked.map(({ id }) => id);
    return ranked.map(({ id }) => nodeById.get(id)!);
  }, [layout.nodes, nodeById, live, crowded, selected, highlight, matches]);

  // ---- stable handlers for the memoised boxes and lines -------------------------------------
  //
  // Every one of these takes the id (or the node) it is about rather than closing over it, and is
  // stable for the life of the canvas: `SchemaBox`, `Row` and `EdgeLine` are memoised, and a fresh
  // closure per box per render was what used to re-render all two hundred of them for a hover that
  // changed one. `useLatest` keeps them reading this render's state without being rebuilt by it.

  const enterLink = useCallback((id: string) => setHoveredLink(id), []);
  const leaveLink = useCallback(
    (id: string) => setHoveredLink((current) => (current === id ? null : current)),
    [],
  );
  const linkMenu = useLatest((event: React.MouseEvent, constraint: string) => {
    event.preventDefault();
    event.stopPropagation();
    const ends = endsOf(constraint);
    if (!ends) return;
    setMenu({
      x: event.clientX,
      y: event.clientY,
      on: { kind: "ref", id: constraint, mark: marks[constraint], ...ends },
    });
  });
  const enterBox = useCallback((id: string) => setHovered(id), []);
  const leaveBox = useCallback(
    (id: string) => setHovered((current) => (current === id ? null : current)),
    [],
  );
  const pressBox = useLatest((event: React.PointerEvent, node: DiagramNode) => onPointerDown(event, node));
  const pressNote = useLatest((event: React.PointerEvent, resize: boolean, box: StickyBox) => {
    flushDrop();
    setNoteTip(null);
    if (event.button !== 0) return;
    event.stopPropagation();
    if (!notesEditing) return;
    event.preventDefault();
    frameRef.current?.focus({ preventScroll: true });
    frameRef.current?.setPointerCapture?.(event.pointerId);
    dragRef.current = { kind: "sticky", id: box.id, resize, x: event.clientX, y: event.clientY, box, moved: false };
  });
  const editNote = useLatest((box: StickyBox) => {
    if (!notesEditing) return;
    setNoteEditing({ id: box.id, name: box.name, content: box.content, box });
  });
  const noteMenu = useLatest((event: React.MouseEvent, box: StickyBox) => {
    event.preventDefault();
    event.stopPropagation();
    setMenu({ x: event.clientX, y: event.clientY, on: { kind: "note", id: box.id, name: box.name, content: box.content, color: box.color } });
  });
  const openBox = useLatest((id: string) => onOpen?.(id));
  const renameBox = useLatest((node: DiagramNode) => beginRename(node.id, node.name));
  const startBoxWire = useLatest(
    (event: React.PointerEvent, node: DiagramNode, column: string, cy: number) =>
      startWire(event, node, column, cy),
  );
  const boxMenu = useLatest((event: React.MouseEvent, node: DiagramNode) => {
    event.preventDefault();
    event.stopPropagation();
    onSelect(node.id);
    setMenu({
      x: event.clientX,
      y: event.clientY,
      on: {
        kind: "table",
        id: node.id,
        name: node.name,
        isEnum: layout.enumIds.has(node.id),
        mark: marks[node.id],
        color: tableColors.get(node.id),
        // Read from the prop and not from `selected`: right-clicking a table while another one is
        // held does not move the selection (`onSelect` is refused while pinned), so the two are not
        // the same question.
        pinned: pinnedId === node.id,
      },
    });
  });
  const fieldMenu = useLatest((event: React.MouseEvent, node: DiagramNode, column: string) => {
    event.preventDefault();
    // The box's own handler would otherwise run too and replace this menu with the table's — the
    // row is inside the card, so both are on the path.
    event.stopPropagation();
    onSelect(node.id);
    setMenu({
      x: event.clientX,
      y: event.clientY,
      on: {
        kind: "field",
        table: node.id,
        name: node.name,
        column,
        mark: marks[fieldMarkKey(node.id, column)],
      },
    });
  });

  /**
   * The joined columns, one set per box, so a box is handed only its own — and a box with none gets
   * the one shared empty set, which is what lets its memo hold when the highlight moves elsewhere.
   */
  const joinedByNode = useMemo(() => {
    const out = new Map<string, Set<string>>();
    if (!highlight) return out;
    for (const key of highlight.columns) {
      const bar = key.indexOf("|");
      if (bar === -1) continue;
      const id = key.slice(0, bar);
      let set = out.get(id);
      if (!set) out.set(id, (set = new Set()));
      set.add(key.slice(bar + 1));
    }
    return out;
  }, [highlight]);

  /**
   * Each box's column marks, as a slice of `marks` — kept as the *same object* while its contents
   * do not change, so marking one column re-renders one box and not the diagram.
   */
  const fieldMarksBefore = useRef<Map<string, Record<string, DbmlMarkKind>>>(new Map());
  const fieldMarksByNode = useMemo(() => {
    const fresh = new Map<string, Record<string, DbmlMarkKind>>();
    for (const [key, value] of Object.entries(marks)) {
      const field = key.indexOf("|");
      if (field === -1) continue;
      const id = key.slice(0, field);
      let slice = fresh.get(id);
      if (!slice) fresh.set(id, (slice = {}));
      slice[key.slice(field + 1)] = value;
    }
    const before = fieldMarksBefore.current;
    for (const [id, slice] of fresh) {
      const old = before.get(id);
      if (old && sameMarks(old, slice)) fresh.set(id, old);
    }
    fieldMarksBefore.current = fresh;
    return fresh;
  }, [marks]);

  /**
   * Centres on the first hit as the query changes — and only when the *set of hits* changes.
   *
   * Keyed on the ids rather than on the array, because the layout is rebuilt on every keystroke of
   * the document as well as of the query: reacting to the array's identity would re-centre the
   * canvas once per character typed in the editor, which is the diagram walking away under the
   * reader for no reason at all.
   */
  const matchKey = matchIds?.join("\u0000") ?? "";
  useEffect(() => {
    const ids = matchKey ? matchKey.split("\u0000") : [];
    matchRef.current = ids;
    matchAt.current = 0;
    matchSink.current?.(ids.length);
    if (ids.length > 0) focusTable(ids[0]);
    // `focusTable` is stable per layout; re-running on it alone would re-centre on every relayout.
  }, [matchKey]);

  return (
    <div
      ref={frameRef}
      className={`relative min-h-0 select-none overflow-hidden bg-[var(--cf-field)] outline-none ${className ?? ""}`}
      // Focusable, but not in the tab order. A press moves focus here, which is the only way the
      // search box above ever gives it up: without this the caret stays in the field for the rest
      // of the session, and every keystroke meant for the canvas goes into the query.
      tabIndex={-1}
      onPointerDown={(event) => {
        // The frame is not only the drawing: the rename field is positioned over it, and anything
        // portalled from inside this component still reaches here through the React tree. Running
        // the canvas press on one of those captures the pointer on the frame and pulls focus to it
        // — which for the rename field means it blurs the instant you click into it, and the rename
        // closes. Only a press that actually landed on the `<svg>` (or on a sliver of frame the svg
        // does not cover) is a press on the canvas.
        if (!onCanvas(event)) return;
        onPointerDown(event);
        // A press on the background clears the selection, which is the only way back to seeing the
        // whole schema at full contrast once a table has been clicked. Left button only: the right
        // one is opening a menu *about* the selection.
        if (event.button === 0) onSelect(null);
      }}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={() => endDrag()}
      onContextMenu={
        editing
          ? (event) => {
              if (!onCanvas(event)) return;
              event.preventDefault();
              setMenu({ x: event.clientX, y: event.clientY, on: { kind: "canvas" } });
            }
          : undefined
      }
      onPointerLeave={() => {
        setHovered(null);
        setHoveredLink(null);
        setHoveredRow(null);
        setNoteTip(null);
      }}
      // `select-none` on the class *and* the property here, and a `preventDefault` on the press
      // below. Any one of the three left out and dragging a box runs the browser's own text
      // selection across the SVG instead: every label in the schema comes back wearing the system
      // highlight, the whole canvas turns the selection colour, and it stays that way after the
      // drag ends because nothing ever clears it.
      style={{
        cursor: dragRef.current?.kind === "canvas" ? "grabbing" : "default",
        userSelect: "none",
        WebkitUserSelect: "none",
      }}
    >
      {/* `block`, and sized by `sizeToFrame` — never by a percentage, see there. */}
      <svg ref={svgRef} className="block" role="img">
        <defs>
          {/* The ground. Inside the panned group, so it moves and scales with the schema — a grid
              that stays still while the diagram slides over it reads as a texture on the glass. */}
          <pattern id="cf-dbml-dots" width="24" height="24" patternUnits="userSpaceOnUse">
            <circle cx="1" cy="1" r="1" fill="var(--cf-text-muted)" fillOpacity="0.16" />
          </pattern>
          {/* What "selected" looks like: the box lit from behind in the app's accent. A real blur
              rather than a stack of ever-larger rectangles, because the whole point is that it does
              not read as another border.

              The colour is set twice on purpose. As a `style` it is a CSS property, which is the
              form every engine resolves `var()` in; as an attribute it is the SVG 2 presentation
              attribute, which is what an engine that ignores the property falls back to. Either one
              alone leaves a browser somewhere drawing a black halo. */}
          <filter id="cf-dbml-glow" x="-45%" y="-45%" width="190%" height="190%">
            {/* The colour goes in `style` rather than in a `flood-color` attribute: as a CSS
                property it is a variable every engine resolves, and `standaloneSvg` resolves the
                `style` attribute on the way out like any other. */}
            <feDropShadow
              dx="0"
              dy="0"
              stdDeviation="9"
              floodColor="var(--cf-accent)"
              floodOpacity="0.5"
              style={{ floodColor: "var(--cf-accent)", floodOpacity: 0.5 }}
            />
          </filter>
        </defs>
        <g
          ref={canvasRef}
          id={DBML_CANVAS_ID}
          transform={`translate(${view.x} ${view.y}) scale(${view.k})`}
        >
          {/* Sized from the frame as it was before the drag: a box pulled past the edge would
              otherwise resize this rect, the largest thing in the drawing, on every frame — and
              repaint all of it. The margin is wide enough that a drag does not reach past it. */}
          <rect
            x={ground.minX - 2400}
            y={ground.minY - 2400}
            width={ground.width + 4800}
            height={ground.height + 4800}
            fill="url(#cf-dbml-dots)"
            pointerEvents="none"
          />

          {/* `TableGroup` boundaries, drawn first so every table and line sits on top of them.
              Deliberately *not* in the accent: a group is a note about the model rather than part of
              its structure, and the accent on this canvas means "relationship". */}
          {layout.groups.map((box) => (
            <g key={`group-${box.id}`} pointerEvents="none">
              {box.rects.map((rect, at) => (
                <rect
                  key={at}
                  x={rect.x}
                  y={rect.y}
                  width={rect.width}
                  height={rect.height}
                  rx={14}
                  fill="var(--cf-text-muted)"
                  fillOpacity={0.05}
                  stroke="var(--cf-text-muted)"
                  strokeOpacity={0.3}
                  strokeWidth={1}
                  strokeDasharray="7 5"
                />
              ))}
              {box.labels.map((at, index) => (
                <text
                  key={index}
                  x={at.x}
                  y={at.y}
                  fontSize={10}
                  fontFamily={MONO}
                  fontWeight={600}
                  fill="var(--cf-text-muted)"
                >
                  {box.name}
                </text>
              ))}
            </g>
          ))}

          {layout.links.map((link) => {
            if (!nodeById.has(link.from) || !nodeById.has(link.to)) return null;
            const route = routes.get(link.id);
            if (!route) return null;
            // `link.constraint` carries the ref's own id — see `toSchemaDiagram` — which is what
            // makes "is this line part of the selection" an exact question rather than a guess
            // from its endpoints.
            const lit = highlight ? highlight.refs.has(link.constraint) : false;
            const relation = refById.get(link.constraint);
            return (
              <EdgeLine
                key={link.id}
                link={link}
                route={route}
                lit={lit}
                dim={highlight !== null && !lit}
                mark={marks[link.constraint]}
                fromMany={relation?.from.relation === "*"}
                toMany={relation?.to.relation === "*"}
                onContextMenu={editing ? linkMenu : undefined}
                onEnter={enterLink}
                onLeave={leaveLink}
              />
            );
          })}

          {painted.map((node) => {
            const isEnum = layout.enumIds.has(node.id);
            const connectable = editing !== undefined && !editing.blocked;
            return (
              <SchemaBox
                key={node.id}
                node={node}
                isEnum={isEnum}
                mark={marks[node.id]}
                fieldMarks={fieldMarksByNode.get(node.id) ?? EMPTY_MARKS}
                markNames={markNames}
                color={isEnum ? undefined : tableColors.get(node.id)}
                pinned={pinnedId === node.id}
                selected={selected === node.id}
                moving={live !== null && live[node.id] !== undefined}
                // Only this box's hovered row, as a column name: the whole canvas's hovered row
                // would be a new prop for every box each time the pointer crossed a line.
                connectHint={connectable ? connectHint : undefined}
                hoveredRow={
                  connectable && hoveredRow?.startsWith(`${node.id}|`)
                    ? hoveredRow.slice(node.id.length + 1)
                    : null
                }
                onHoverRow={setHoveredRow}
                onStartWire={startBoxWire}
                onContextMenu={editing ? boxMenu : undefined}
                onFieldContextMenu={
                  // Not `editing && !editing.blocked`: the four rows this opens are the marks and a
                  // delete, and only the delete is refused while the document does not parse — the
                  // menu itself disables that one. Gating the whole menu would take reviewing away
                  // at exactly the moment a half-typed schema is what you are reviewing.
                  //
                  // Enums are excluded because their rows are values, not columns: there is no
                  // field line for `setFieldMarkComment` to write against and nothing for a delete
                  // to remove.
                  editing && !isEnum ? fieldMenu : undefined
                }
                onRename={connectable ? renameBox : undefined}
                related={highlight !== null && highlight.tables.has(node.id) && selected !== node.id}
                dimmed={
                  (highlight !== null && !highlight.tables.has(node.id)) ||
                  (matches !== null && !matches.has(node.id))
                }
                joinedColumns={joinedByNode.get(node.id) ?? EMPTY_SET}
                draggable={onMoveTable !== undefined}
                onPointerDown={pressBox}
                onPointerEnter={enterBox}
                onPointerLeave={leaveBox}
                onNoteEnter={showNote}
                onNoteLeave={hideNote}
                onOpen={openBox}
              />
            );
          })}

          {/* Sticky notes, over the tables: a post-it is put on top of what it is about. */}
          {stickies.map((box) => (
            <StickyNoteBox
              key={box.id}
              box={box}
              editable={notesEditing !== undefined}
              editingNow={noteEditing?.id === box.id}
              hint={t("dbml.noteEditHint")}
              placeholder={t("dbml.notePlaceholder")}
              onPointerDown={pressNote}
              onEdit={editNote}
              onContextMenu={notesEditing ? noteMenu : undefined}
            />
          ))}

          {/* The relationship being dragged out, drawn last so it is over every box it crosses.
              A straight line rather than the curve the settled ones get: this one is following a
              cursor, and a spline whose control points chase the pointer reads as lag. */}
          {wire && (
            <g pointerEvents="none">
              <line
                x1={wire.x1}
                y1={wire.y1}
                x2={wire.x2}
                y2={wire.y2}
                stroke="var(--cf-accent)"
                strokeWidth={1.8}
                strokeDasharray="4 3"
                strokeLinecap="round"
              />
              <circle cx={wire.x1} cy={wire.y1} r={3.4} fill="var(--cf-accent)" />
              <circle cx={wire.x2} cy={wire.y2} r={3.4} fill="var(--cf-accent)" />
            </g>
          )}
        </g>
      </svg>
      {/* Right behind the `<svg>`, so everything conditional below is appended after this and not
          after the drawing — see `LastChildGuard`. Hovering a comment used to restyle the whole
          schema twice: once when its card appeared and once when it went. */}
      <LastChildGuard />

      {/* Over the drawing and under everything the workbench floats on it — no `z-index`, so it
          stacks by document order: after the `<svg>`, before the search box and the zoom cluster,
          which stay pressable while the laser is on. */}
      {laser && (
        <LaserLayer
          colour={laser}
          onPress={() => frameRef.current?.focus({ preventScroll: true })}
          pan={laserPan}
        />
      )}

      {/* Renaming happens in an HTML input over the box rather than in the SVG. `foreignObject` is
          the SVG-native answer and it is the wrong one here: it inherits the panned group's
          transform, so the field would scale with the zoom and be four pixels tall at 15%. This is
          positioned *from* the transform instead, so it is always the size a text field should be. */}
      {renaming && nodeById.get(renaming.id) && (
        <input
          autoFocus
          defaultValue={renaming.name}
          // Selected once, not on every render. An inline ref callback is a new function each
          // commit, so React re-runs it every time — and this component re-renders from its own
          // hover state while the field is open. The effect was that moving the pointer mid-rename
          // re-selected whatever had been typed so far, and the next keystroke replaced it: the
          // name silently became its own last fragment.
          ref={(el) => {
            if (!el || !selectPending.current) return;
            selectPending.current = false;
            el.select();
          }}
          onBlur={(event) => {
            if (abandoned.current) {
              abandoned.current = false;
              return;
            }
            const next = event.target.value.trim();
            // The **id**, not the name — the sidecar that carries the mark and the dragged position
            // is keyed by it. See `moveSidecarKey` in the workbench.
            if (next && next !== renaming.name) editing?.rename(renaming.id, next);
            setRenaming(null);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
            if (event.key === "Escape") {
              // Flagged before the unmount, because removing a focused node makes some engines
              // dispatch `focusout` — and an Escape that commits the half-typed name is the exact
              // opposite of what Escape means.
              abandoned.current = true;
              setRenaming(null);
            }
          }}
          style={{
            left: view.x + (nodeById.get(renaming.id)?.x ?? 0) * view.k,
            top: view.y + (nodeById.get(renaming.id)?.y ?? 0) * view.k,
            width: Math.max(120, (nodeById.get(renaming.id)?.width ?? 0) * view.k),
          }}
          className="absolute z-20 rounded-md border border-[var(--cf-accent)] bg-[var(--cf-surface-raised)] px-1.5 py-[3px] font-mono text-[12px] font-semibold text-[var(--cf-text)] shadow-[var(--cf-shadow)] outline-none"
        />
      )}

      {/* A sticky note's text, written over the note. ⌘↵ or leaving the field saves; Escape
          abandons. The DBML block is rewritten on save — one edit, one undo step. */}
      {noteEditing && notesEditing && (
        <textarea
          ref={noteField}
          defaultValue={noteEditing.content}
          placeholder={t("dbml.notePlaceholder")}
          spellCheck={false}
          onBlur={(event) => {
            if (noteAbandoned.current) {
              noteAbandoned.current = false;
              return;
            }
            const next = event.target.value.replace(/\s+$/, "");
            if (next !== noteEditing.content) notesEditing.setText(noteEditing.name, next);
            setNoteEditing(null);
          }}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Enter" && isModClick(event)) event.currentTarget.blur();
            if (event.key === "Escape") {
              noteAbandoned.current = true;
              setNoteEditing(null);
            }
          }}
          style={{
            left: view.x + noteEditing.box.x * view.k,
            top: view.y + noteEditing.box.y * view.k,
            width: Math.max(180, noteEditing.box.w * view.k),
            height: Math.max(90, noteEditing.box.h * view.k),
          }}
          className="absolute z-20 resize-none rounded-md border border-[var(--cf-accent)] bg-[var(--cf-surface-raised)] p-2 text-[12.5px] leading-snug text-[var(--cf-text)] shadow-[var(--cf-shadow)] outline-none"
        />
      )}

      {/* A column's comment, read where the column is.

          HTML over the frame for the same reason the rename field is: inside the SVG it would ride
          the panned group's transform, so the one thing the card exists to do — be legible — would
          hold only at 100%. Up here it is the size a paragraph should be at any zoom.

          `pointer-events-none` on purpose. The card is an answer, not a surface: it opens beside
          the pointer, and one that could be hovered would sit between the pointer and the next row
          you were about to reach for. */}
      {noteTip && (
        <div
          className="pointer-events-none absolute z-30 max-w-[260px] rounded-lg border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] px-2.5 py-2 shadow-[var(--cf-shadow)]"
          style={{ left: noteTip.left, top: noteTip.top, bottom: noteTip.bottom }}
        >
          <div className="flex items-baseline gap-1.5">
            <span className="font-mono text-[11px] font-semibold text-[var(--cf-text)]">
              {noteTip.name}
            </span>
            {noteTip.type && (
              <span className="font-mono text-[10.5px] text-[var(--cf-text-muted)]">
                {noteTip.type}
              </span>
            )}
          </div>
          {/* Labelled, because a sentence on its own under a column name could be read as the
              column's *description in the model* — a `comment` the database itself carries. It is
              not; it is the note the author wrote in the document, which is what the word says. */}
          <div className="mt-1.5 text-[10.5px] font-semibold uppercase tracking-wide text-[var(--cf-text-muted)]">
            {t("dbml.inspector.note")}
          </div>
          {/* `whitespace-pre-wrap`: a fenced DBML note keeps the line breaks the author typed, and
              a note written as three lines is usually three lines on purpose. */}
          <p className="mt-0.5 whitespace-pre-wrap text-[11px] leading-snug text-[var(--cf-text)]">
            {noteTip.note}
          </p>
        </div>
      )}

      {menu && editing && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          // Only a column's menu is titled, and only because it is the one that could be mistaken
          // for another: every row of a box looks like every other row at the moment the menu
          // covers them, so the heading is what says which column the four entries are about. A
          // menu on a table or a relationship needs none — you right-clicked the thing and it is
          // still on screen beside the menu.
          heading={menu.on.kind === "field" ? `${menu.on.name}.${menu.on.column}` : undefined}
          onClose={() => setMenu(null)}
          items={menuItems(menu.on, editing, t, beginRename, onOpen, {
            notes: notesEditing,
            addNoteHere: () => {
              if (!notesEditing) return;
              const at = toDiagram(menu.x, menu.y);
              const name = notesEditing.add(at.x, at.y);
              // Straight into writing it: a new note is an empty square until it says something.
              if (name) setNoteEditing({ id: `note:${name}`, name, content: "", box: { x: at.x, y: at.y, w: 220, h: 130 } });
            },
            editNote: (note) => {
              const box = stickies.find((entry) => entry.id === note.id);
              if (box) setNoteEditing({ id: box.id, name: box.name, content: box.content, box });
            },
          })}
        />
      )}
    </div>
  );
}));

/**
 * What the right button offers, by what it landed on.
 *
 * Outside the component because it is a pure function of the three arguments, and because a menu
 * that is rebuilt on every pan frame is a menu that closes itself mid-gesture.
 *
 * Every entry is disabled rather than absent while the document does not parse — see the note on
 * `applyEdit` in the workbench for why editing stops there — so the menu is the same shape whether
 * or not the schema is currently valid.
 */

/** A dot of a colour, for the rows of a colour submenu. */
function Swatch({ colour }: { colour: string | null }) {
  return (
    <span
      className="inline-block h-3 w-3 shrink-0 rounded-full border border-[var(--cf-border-strong)]"
      style={{ background: colour ?? "transparent" }}
    />
  );
}

/** The ten colours plus "none", as submenu rows; the one in use is not offered again. */
function colourRows(
  current: string | undefined,
  set: (colour: string | null) => void,
  t: (key: Parameters<ReturnType<typeof useT>>[0]) => string,
): MenuItem[] {
  const now = current?.toLowerCase();
  return [
    ...(current ? [{ label: t("color.none"), leading: <Swatch colour={null} />, onClick: () => set(null) } satisfies MenuItem] : []),
    ...DBML_COLORS.filter((swatch) => swatch.value !== now).map(
      (swatch) => ({ label: t(swatch.labelKey), leading: <Swatch colour={swatch.value} />, onClick: () => set(swatch.value) }) satisfies MenuItem,
    ),
  ];
}

function menuItems(
  on:
    | {
        kind: "table";
        id: string;
        name: string;
        isEnum: boolean;
        mark?: DbmlMarkKind;
        color?: string;
        pinned: boolean;
      }
    | { kind: "ref"; id: string; from: RefEnd; to: RefEnd; mark?: DbmlMarkKind }
    | { kind: "field"; table: string; name: string; column: string; mark?: DbmlMarkKind }
    | { kind: "note"; id: string; name: string; content: string; color?: string }
    | { kind: "canvas" },
  editing: NonNullable<React.ComponentProps<typeof DbmlCanvas>["editing"]>,
  t: (key: Parameters<ReturnType<typeof useT>>[0]) => string,
  beginRename: (id: string, name: string) => void,
  /** The jump to the declaration in the text pane. Absent on a canvas whose caller has no editor. */
  onOpen?: (id: string) => void,
  extra?: {
    notes?: React.ComponentProps<typeof DbmlCanvas>["notesEditing"];
    /** A new note where the menu was opened. */
    addNoteHere?: () => void;
    editNote?: (note: { id: string; name: string }) => void;
  },
): MenuItem[] {
  const off = editing.blocked;
  // A sticky note: write it, colour it, take it away. None of it waits on a parse — a note is found
  // by its lines.
  if (on.kind === "note") {
    const notes = extra?.notes;
    if (!notes) return [];
    return [
      { label: t("dbml.editNote"), icon: Pencil, onClick: () => extra?.editNote?.(on) },
      {
        label: t("dbml.noteColor"),
        icon: Palette,
        onClick: () => {},
        children: colourRows(on.color, (colour) => notes.setColor(on.name, colour), t),
      },
      { label: t("dbml.dropNote"), icon: Trash2, danger: true, separated: true, onClick: () => notes.drop(on.name) },
    ];
  }
  // A column, which is what a right-click on one of a box's rows lands on. Its own menu rather than
  // the table's, for the reason every file manager gives a file a different menu from its folder:
  // what you pointed at is what you meant. The table's own menu is a right-click away on the header
  // band, or anywhere in the box that is not a row.
  if (on.kind === "field") {
    return [
      ...markMenuItems(on.mark, (mark) => editing.setFieldMark(on.table, on.column, mark), t),
      {
        label: t("dbml.inspector.dropField"),
        icon: Trash2,
        danger: true,
        separated: true,
        disabled: off,
        onClick: () => editing.dropField(on.table, on.column),
      },
    ];
  }
  if (on.kind === "table") {
    return [
      ...markMenuItems(on.mark, (mark) => editing.setMark(on.id, mark), t),
      // Holding the panel and jumping to the text: one group, between the marks and the edits, and
      // — like the marks — **not** gated on `blocked`. Everything below rewrites DBML and so cannot
      // run against a schema that no longer describes the text. These two do not: one moves a
      // selection, the other searches the text itself and moves a cursor, and the worst a stale
      // name can do there is fail to find a line.
      //
      // The pin is here as well as on the inspector's header because this is where you *are* when
      // you decide to hold a table — right-clicking the box beats travelling to the panel to press
      // a 12px button, and it is the only way to reach it at all while the panel is closed.
      ...(editing.togglePin
        ? [
            {
              // The action, not the state — every other row in this menu reads that way.
              label: t(on.pinned ? "dbml.unpinTable" : "dbml.pinTable"),
              icon: on.pinned ? PinOff : Pin,
              separated: true,
              onClick: () => editing.togglePin?.(on.id),
            } satisfies MenuItem,
          ]
        : []),
      ...(onOpen
        ? [
            {
              label: t("dbml.goToDefinition"),
              icon: Code2,
              separated: !editing.togglePin,
              onClick: () => onOpen(on.id),
            } satisfies MenuItem,
          ]
        : []),
      ...(editing.setTableColor && !on.isEnum
        ? [
            {
              label: t("dbml.tableColor"),
              icon: Palette,
              separated: true,
              disabled: off,
              onClick: () => {},
              children: colourRows(on.color, (colour) => editing.setTableColor?.(on.id, colour), t),
            } satisfies MenuItem,
          ]
        : []),
      {
        label: t("dbml.inspector.addField"),
        icon: Plus,
        disabled: off || on.isEnum,
        separated: !(editing.setTableColor && !on.isEnum),
        onClick: () => editing.addField(on.name),
      },
      {
        // The action, not the hint. This used to be `dbml.inspector.rename`, which is the *tooltip*
        // string "Double-click to rename" — a menu row that reads as an instruction is one you have
        // to click to find out what it does.
        label: t(on.isEnum ? "dbml.renameEnum" : "dbml.renameTable"),
        icon: Pencil,
        disabled: off,
        onClick: () => beginRename(on.id, on.name),
      },
      {
        label: t(on.isEnum ? "dbml.dropEnum" : "dbml.dropTable"),
        icon: Trash2,
        danger: true,
        separated: true,
        disabled: off,
        // The id, not the name: it is what the sidecar carrying the mark and the dragged position
        // is keyed by. See `moveSidecarKey` in the workbench.
        onClick: () => editing.dropTable(on.id),
      },
    ];
  }
  if (on.kind === "ref") {
    return [
      ...markMenuItems(on.mark, (mark) => editing.setMark(on.id, mark), t),
      {
        label: t("dbml.flipRelation"),
        icon: ArrowLeftRight,
        disabled: off,
        separated: true,
        onClick: () => editing.flipRef(on.from, on.to),
      },
      {
        label: t("dbml.inspector.dropRelation"),
        icon: Trash2,
        danger: true,
        separated: true,
        disabled: off,
        onClick: () => editing.dropRef(on.from, on.to),
      },
    ];
  }
  return [
    { label: t("dbml.addTable"), icon: Table2, disabled: off, onClick: editing.addTable },
    { label: t("dbml.addEnum"), icon: ListOrdered, disabled: off, onClick: editing.addEnum },
    // Not gated on `blocked`: a note is its own block, added at the end, whatever the rest says.
    ...(extra?.notes && extra.addNoteHere
      ? [{ label: t("dbml.addNote"), icon: StickyNote, onClick: extra.addNoteHere } satisfies MenuItem]
      : []),
    // Not gated on `blocked` either: it writes the sidecar comment and no DBML at all, same as the
    // marks. Arranging the boxes is often exactly what you want while the text is mid-edit.
    {
      label: t("dbml.autoLayout"),
      icon: LayoutGrid,
      separated: true,
      onClick: editing.autoArrange,
    },
    // Same reasoning as `autoArrange`: it changes how the picture is drawn and no DBML at all, so
    // it stays live while the document does not parse.
    {
      label: t(editing.orthogonal ? "dbml.routingCurved" : "dbml.routingOrthogonal"),
      icon: Waypoints,
      onClick: editing.toggleRouting,
    },
  ];
}

/** The one empty set every box without joined columns is handed — see `joinedByNode`. */
const EMPTY_SET: ReadonlySet<string> = new Set();
/** The same, for a box with no marked columns. */
const EMPTY_MARKS: Record<string, DbmlMarkKind> = {};

/** Whether two slices of column marks say the same thing. */
function sameMarks(a: Record<string, DbmlMarkKind>, b: Record<string, DbmlMarkKind>): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => a[key] === b[key]);
}

/**
 * A callback that is the same function for the component's lifetime and always runs the latest
 * render's version of `fn` — React's long-proposed `useEvent`, in the shape this file already uses
 * for `zoomSink` and friends. For handlers given to memoised children and only ever called from
 * events, never during render.
 */
function useLatest<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const ref = useRef(fn);
  ref.current = fn;
  return useCallback((...args: A) => ref.current(...args), []);
}

/**
 * One relationship line: its hit target, the stroke, the end dots, the feet and the badge.
 *
 * Memoised on primitives and on its route, which `routes` keeps as the same object while the path
 * does not change — so dragging a box re-renders the lines that touch it and no others, and a hover
 * re-renders the lines whose lit state actually flipped.
 */
const EdgeLine = memo(function EdgeLine({
  link,
  route,
  lit,
  dim,
  mark,
  fromMany,
  toMany,
  onContextMenu,
  onEnter,
  onLeave,
}: {
  link: DiagramLink;
  route: RoutedEdge;
  lit: boolean;
  dim: boolean;
  mark?: DbmlMarkKind;
  /** Which end stands for many rows. A ref the canvas is drawing always has an answer; the
   *  fallback (`false`) is what a mid-keystroke re-parse looks like for one frame, and `1:1` is the
   *  reading that claims the least about a relationship nobody has finished typing. */
  fromMany: boolean;
  toMany: boolean;
  onContextMenu?: (event: React.MouseEvent, constraint: string) => void;
  onEnter: (constraint: string) => void;
  onLeave: (constraint: string) => void;
}) {
  const opacity = dim ? 0.16 : lit ? 0.95 : 0.42;
  const d = route.d;
  // A marked relationship is drawn in its mark's colour rather than the accent, and a removal
  // candidate is dashed as well — at the zoom where a whole model fits, colour alone is a few pixels
  // of hue on a hairline and the dash is what carries.
  const stroke = mark ? MARK_COLOUR[mark] : "var(--cf-accent)";
  // A self-reference leaves and arrives on the same face, and the router's `toRight` — which is
  // `!fromRight` by construction — says the opposite for the second end. Left alone, the foot on a
  // `manager_id → employees` loop is drawn inside its own table.
  const loop = link.from === link.to;
  const toOutward = loop || route.toRight ? 1 : -1;
  // Left to right as drawn, not as written: `route.fromRight` means the `from` box is the one on the
  // left, so that is the half of the label that goes first.
  const ends = [fromMany ? "N" : "1", toMany ? "N" : "1"] as const;
  const label = route.fromRight ? `${ends[0]}:${ends[1]}` : `${ends[1]}:${ends[0]}`;
  return (
    <g>
      {/* The part you can actually hit. A 1.4px curve is not a pointer target at any zoom, so the
          hover rides an invisible stroke ten times its width — drawn before the nodes, which means
          a table always wins where the two overlap. */}
      <path
        d={d}
        fill="none"
        stroke="transparent"
        strokeWidth={14}
        pointerEvents="stroke"
        style={{ cursor: "pointer" }}
        onContextMenu={onContextMenu ? (event) => onContextMenu(event, link.constraint) : undefined}
        onPointerEnter={() => onEnter(link.constraint)}
        onPointerLeave={() => onLeave(link.constraint)}
      >
        <title>{`${link.from}.${link.fromColumn} → ${link.to}.${link.toColumn}`}</title>
      </path>
      {/* The fade is on each mark rather than on this group: a group's opacity is drawn offscreen,
          over the group's whole extent — for a line, a box spanning both of its tables — and
          composited again on every repaint that crosses it. The badge stays opaque: it is there to
          cut the line, and a see-through one let the dash run through its label. */}
      <g pointerEvents="none">
        {/* Dashed, and every line is.

            A reference is a rule about the data rather than a thing the data contains, and a dashed
            line is how a schema drawing has always said so — it also lets a line cross a neighbour
            without the two reading as one continuous stroke. The removal mark keeps a pattern of its
            own on the far side of that: a *dot* is still unmistakably not the dash everything else
            is drawn with, where a slightly shorter dash would have quietly stopped meaning anything. */}
        <path
          d={d}
          fill="none"
          stroke={stroke}
          strokeWidth={lit ? 2 : 1.4}
          strokeLinecap="round"
          // A right angle at 1.4px shows its mitre without this, which reads as a nick in the line
          // rather than as a corner.
          strokeLinejoin="round"
          strokeDasharray={mark === "remove" ? "1.5 4" : "6 4"}
          strokeOpacity={opacity}
        />
        {/* The dot pins the line to the row it belongs to; the foot beside it says how many rows
            that end stands for. Neither is an arrowhead: direction is not what a reader is asking a
            relationship line, and a head large enough to see at 40% zoom is a blob at 200%. */}
        <circle cx={route.x1} cy={route.y1} r={lit ? 3.2 : 2.4} fill={stroke} fillOpacity={opacity} />
        <circle cx={route.x2} cy={route.y2} r={lit ? 3.2 : 2.4} fill={stroke} fillOpacity={opacity} />
        <Foot
          x={route.x1}
          y={route.y1}
          outward={route.fromRight ? 1 : -1}
          many={fromMany}
          colour={stroke}
          lit={lit}
          opacity={opacity}
        />
        <Foot x={route.x2} y={route.y2} outward={toOutward} many={toMany} colour={stroke} lit={lit} opacity={opacity} />
        <CardinalityBadge x={route.mid.x} y={route.mid.y} label={label} colour={stroke} opacity={opacity} />
      </g>
    </g>
  );
});

/**
 * How many rows this end of a line stands for, drawn as the line's own shape.
 *
 * Crow's-foot notation, the same one every ER diagram since 1976 has used: three prongs opening
 * onto the box for a `*` end, one perpendicular tick for a `1`. It replaces the pair of `1`/`N`
 * chips that used to appear beside a *lit* line only, and the reason it can be on every line at
 * every zoom is that it is geometry rather than text — it costs no reading, it never overlaps a
 * neighbouring box's name, and at 30% zoom it is still the difference between a fork and a bar.
 *
 * `outward` is `+1` when the line leaves the box's right face, and it comes from the router rather
 * than from comparing coordinates here: the foot has to open onto the face its own line actually
 * left, and two copies of that decision are two chances to disagree.
 */
function Foot({
  x,
  y,
  outward,
  many,
  colour,
  lit,
  opacity,
}: {
  x: number;
  y: number;
  outward: 1 | -1;
  many: boolean;
  colour: string;
  lit: boolean;
  opacity: number;
}) {
  const weight = lit ? 1.8 : 1.3;
  if (!many) {
    // The bar sits a little off the face rather than on it, so it reads as a mark *on the line*
    // instead of as a tick welded to the edge of the table.
    const at = x + outward * 9;
    return (
      <line
        x1={at}
        y1={y - 4.4}
        x2={at}
        y2={y + 4.4}
        stroke={colour}
        strokeOpacity={opacity}
        strokeWidth={weight}
        strokeLinecap="round"
      />
    );
  }
  const apex = x + outward * 11;
  return (
    <path
      d={`M${apex} ${y} L${x} ${y - 4.8} M${apex} ${y} L${x} ${y} M${apex} ${y} L${x} ${y + 4.8}`}
      fill="none"
      stroke={colour}
      strokeOpacity={opacity}
      strokeWidth={weight}
      strokeLinecap="round"
    />
  );
}

/**
 * The relationship in words, on the middle of its own line: `1:N`.
 *
 * Read left to right *as drawn* rather than from the `Ref:` line's own end order — the left half is
 * whichever table is on the left of the screen. A badge that says `N:1` over a line whose many-end
 * is on the right is a badge you have to translate before you can use it, and the whole point of
 * putting it on the line is that you do not have to look anywhere else.
 *
 * Filled with the surface colour so it cuts the line rather than sitting on top of it, which is
 * what keeps it legible where a line crosses another.
 */
function CardinalityBadge({
  x,
  y,
  label,
  colour,
  opacity,
}: {
  x: number;
  y: number;
  label: string;
  colour: string;
  opacity: number;
}) {
  return (
    <>
      <rect
        x={x - 13}
        y={y - 7.5}
        width={26}
        height={15}
        rx={7.5}
        fill="var(--cf-surface)"
        stroke={colour}
        strokeOpacity={0.5 * opacity}
        strokeWidth={1}
      />
      <text x={x} y={y + 3.2} fontSize={8.5} fontWeight={700} textAnchor="middle" fill={colour} fillOpacity={opacity}>
        {label}
      </text>
    </>
  );
}

/** The sticky notes' type: the app's own sans, at the size a canvas annotation reads at. */
const NOTE_FONT = '"Instrument Sans Variable", "Instrument Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const NOTE_SIZE = 12.5;
const NOTE_LINE = 17;
const NOTE_PAD = 12;

let measureContext: CanvasRenderingContext2D | null | undefined;
/** Text width at the notes' font — a 2D context's `measureText`, which is the same shaping the SVG
 *  gets. Falls back to an average advance where there is no canvas (a test). */
function noteTextWidth(text: string): number {
  if (measureContext === undefined) {
    measureContext = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
    if (measureContext) measureContext.font = `${NOTE_SIZE}px ${NOTE_FONT}`;
  }
  return measureContext ? measureContext.measureText(text).width : text.length * NOTE_SIZE * 0.55;
}

/**
 * A note's text broken into the lines its box holds — the author's own line breaks kept, words
 * wrapped, a word longer than the box cut — with an ellipsis on the last line when it does not fit.
 * SVG has no wrapping of its own, and a `foreignObject` would not survive the PNG export.
 */
function wrapNote(content: string, width: number, maxLines: number): string[] {
  const out: string[] = [];
  for (const paragraph of content.split("\n")) {
    let line = "";
    for (const word of paragraph.split(/(\s+)/)) {
      if (!word) continue;
      const candidate = line + word;
      if (noteTextWidth(candidate) <= width || !line.trim()) {
        if (noteTextWidth(candidate) <= width) {
          line = candidate;
          continue;
        }
        // One word wider than the box: cut it where it stops fitting.
        let piece = "";
        for (const char of candidate) {
          if (noteTextWidth(piece + char) > width && piece) {
            out.push(piece);
            piece = "";
          }
          piece += char;
        }
        line = piece;
        continue;
      }
      out.push(line.trimEnd());
      line = word.trimStart();
    }
    out.push(line.trimEnd());
  }
  if (out.length <= maxLines) return out;
  const kept = out.slice(0, Math.max(1, maxLines));
  let last = kept[kept.length - 1];
  while (last && noteTextWidth(`${last}…`) > width) last = last.slice(0, -1);
  kept[kept.length - 1] = `${last}…`;
  return kept;
}

/**
 * A sticky note: a square of colour with the author's words on it, over the tables.
 *
 * Drawn as the paper kind — the colour as a wash on the surface rather than a flood, so the text
 * keeps the theme's own ink and contrast in both themes, a solid edge in the full colour and a
 * folded corner. Moved by its body, resized from the corner, written by a double-click.
 */
const StickyNoteBox = memo(function StickyNoteBox({
  box,
  editable,
  editingNow,
  hint,
  placeholder,
  onPointerDown,
  onEdit,
  onContextMenu,
}: {
  box: StickyBox;
  editable: boolean;
  /** Its text field is open over it: the drawn text steps aside. */
  editingNow: boolean;
  hint: string;
  placeholder: string;
  /** These take the box they are about: they are the canvas's own, stable for its lifetime, so the
   *  memo holds through a drag that is not about this note. */
  onPointerDown: (event: React.PointerEvent, resize: boolean, box: StickyBox) => void;
  onEdit: (box: StickyBox) => void;
  onContextMenu?: (event: React.MouseEvent, box: StickyBox) => void;
}) {
  const colour = box.color ?? DEFAULT_NOTE_COLOR;
  const lines = useMemo(
    () => (box.content ? wrapNote(box.content, box.w - NOTE_PAD * 2, Math.max(1, Math.floor((box.h - NOTE_PAD * 2 + 4) / NOTE_LINE))) : []),
    [box.content, box.w, box.h],
  );
  const fold = 14;
  return (
    <g
      transform={`translate(${box.x} ${box.y})`}
      onPointerDown={(event) => onPointerDown(event, false, box)}
      onDoubleClick={(event) => {
        event.stopPropagation();
        onEdit(box);
      }}
      onContextMenu={onContextMenu ? (event) => onContextMenu(event, box) : undefined}
      style={{ cursor: editable ? "move" : "default" }}
    >
      {editable && <title>{hint}</title>}
      <path
        d={`M0 0 H${box.w - fold} L${box.w} ${fold} V${box.h} H0 Z`}
        fill="var(--cf-surface)"
      />
      <path
        d={`M0 0 H${box.w - fold} L${box.w} ${fold} V${box.h} H0 Z`}
        fill={colour}
        fillOpacity={0.24}
        stroke={colour}
        strokeWidth={1.4}
        strokeLinejoin="round"
      />
      <path d={`M${box.w - fold} 0 V${fold} H${box.w}`} fill={colour} fillOpacity={0.45} stroke={colour} strokeWidth={1.4} strokeLinejoin="round" />
      {!editingNow &&
        (lines.length > 0 ? (
          <text x={NOTE_PAD} y={NOTE_PAD + NOTE_SIZE} fontSize={NOTE_SIZE} fontFamily={NOTE_FONT} fill="var(--cf-text)">
            {lines.map((line, at) => (
              <tspan key={at} x={NOTE_PAD} dy={at === 0 ? 0 : NOTE_LINE}>
                {line || " "}
              </tspan>
            ))}
          </text>
        ) : (
          <text x={NOTE_PAD} y={NOTE_PAD + NOTE_SIZE} fontSize={NOTE_SIZE} fontFamily={NOTE_FONT} fill="var(--cf-text-muted)" fontStyle="italic">
            {placeholder}
          </text>
        ))}
      {editable && (
        // The resize grip: a corner triangle, its own press.
        <path
          d={`M${box.w} ${box.h - 12} L${box.w} ${box.h} L${box.w - 12} ${box.h} Z`}
          fill={colour}
          fillOpacity={0.6}
          style={{ cursor: "nwse-resize" }}
          onPointerDown={(event) => {
            event.stopPropagation();
            onPointerDown(event, true, box);
          }}
        />
      )}
    </g>
  );
});

/**
 * One table or enum: a header band over a stack of rows.
 *
 * Memoised on its own props: a pan re-renders the parent every frame it commits, and a schema of
 * two hundred boxes cannot afford to re-render all of them for a transform that did not touch any.
 */
const SchemaBox = memo(function SchemaBox({
  node,
  isEnum,
  mark,
  color,
  fieldMarks,
  markNames,
  pinned,
  selected,
  moving,
  related,
  dimmed,
  joinedColumns,
  draggable,
  connectHint,
  hoveredRow,
  onHoverRow,
  onStartWire,
  onContextMenu,
  onFieldContextMenu,
  onRename,
  onPointerDown,
  onPointerEnter,
  onPointerLeave,
  onNoteEnter,
  onNoteLeave,
  onOpen,
}: {
  node: DiagramNode;
  isEnum: boolean;
  /** The review mark on this table, if it has one. */
  mark?: DbmlMarkKind;
  /**
   * The table's own colour — DBML's `[headercolor: …]` — drawn as a heavier border and the header
   * band. A hex literal rather than a token, which the export resolver carries as it is. Distinct
   * from the review mark, which is the spine down the left edge and is about the *reader*.
   */
  color?: string;
  /**
   * This box's column marks, by column name.
   *
   * A slice rather than the whole map, and the canvas keeps each slice the same object while its
   * contents do not change (`fieldMarksByNode`) — so marking one column re-renders one box.
   */
  fieldMarks: Record<string, DbmlMarkKind>;
  /** What each mark is *called*, for the tooltips. Translated by the caller: this is SVG. */
  markNames: Record<DbmlMarkKind, string>;
  /** The inspector is held on this table. */
  pinned: boolean;
  selected: boolean;
  /** Being dragged: the selection halo is drawn as a ring instead of a blur while it moves. */
  moving: boolean;
  related: boolean;
  dimmed: boolean;
  /** The names of this box's columns that the lit relationship is made of. */
  joinedColumns: ReadonlySet<string>;
  draggable: boolean;
  /**
   * The connect handle's tooltip — present exactly when relationships can be drawn out of this
   * box's rows. The rest of that gesture is the three props after it.
   */
  connectHint?: string;
  /** The column of *this* box under the pointer, or `null`: one string, not the canvas's state. */
  hoveredRow: string | null;
  onHoverRow: (key: string | null) => void;
  onStartWire: (event: React.PointerEvent, node: DiagramNode, column: string, cy: number) => void;
  /**
   * The handlers below all take the node, or its id, they are about rather than closing over it:
   * they are the canvas's own, stable for its lifetime, so this memo holds across a hover or a drag
   * that is not about this box.
   */
  onContextMenu?: (event: React.MouseEvent, node: DiagramNode) => void;
  /** Right-click on one of the rows. Absent on a read-only canvas and on an enum, whose rows are
   *  values rather than columns and have nothing a mark could be written against. */
  onFieldContextMenu?: (event: React.MouseEvent, node: DiagramNode, column: string) => void;
  /** Double-click on the header band. Distinct from `onOpen`, which is the body's. */
  onRename?: (node: DiagramNode) => void;
  onPointerDown: (event: React.PointerEvent, node: DiagramNode) => void;
  onPointerEnter: (id: string) => void;
  onPointerLeave: (id: string) => void;
  /**
   * Pointer on a comment bubble — this table's, or one of its columns'. The card itself is drawn by
   * the canvas, in HTML over the frame: a `foreignObject` here would inherit the panned group's
   * transform and be four pixels tall at 15%, which is the same reason the rename field lives up
   * there.
   *
   * Two callbacks rather than one object, because this component is memoised and an object built
   * inline would be a new prop on every render.
   */
  onNoteEnter?: (
    subject: { name: string; type: string; note: string },
    event: React.PointerEvent,
  ) => void;
  onNoteLeave?: () => void;
  onOpen: (id: string) => void;
}) {
  const accent = isEnum ? ENUM_COLOUR : color ?? "var(--cf-accent)";
  const veil = dimmed ? 0.55 : mark === "remove" ? 0.18 : 0;
  // The row handlers, bound to this node once per node rather than once per row per render, so the
  // memoised `Row`s hold while the box re-renders for something that is not theirs.
  const connectable = connectHint !== undefined && !isEnum;
  const enterRow = useCallback(
    (column: string) => onHoverRow(`${node.id}|${column}`),
    [node.id, onHoverRow],
  );
  const leaveRow = useCallback(() => onHoverRow(null), [onHoverRow]);
  const startRow = useCallback(
    (event: React.PointerEvent, column: string, cy: number) => onStartWire(event, node, column, cy),
    [node, onStartWire],
  );
  const rowMenu = useCallback(
    (event: React.MouseEvent, column: string) => onFieldContextMenu?.(event, node, column),
    [node, onFieldContextMenu],
  );
  const lit = selected || related;
  /**
   * The table carries a `Note: '…'` of its own.
   *
   * Marked in the header exactly as a commented column is marked on its row, because it is the same
   * statement about a bigger thing — and a schema where the *tables* are documented and the mark
   * only ever appears on columns is a schema that looks undocumented from the one place you read it.
   */
  const noted = isCommented(node);
  /** Held rather than inlined: the strikethrough has to be exactly as wide as the drawn name. */
  const title = clip(
    node.schema ? `${node.schema}.${node.name}` : node.name,
    // The pin is charged to the *name* rather than allowed to overlap it. The box's width is fixed
    // by the layout engine and must not change when a table is held — box widths are what the edge
    // router places lines around — so the one thing that can give is the name, which loses a
    // character while pinned and gets it back the moment it is let go.
    //
    // The bubble's slot is subtracted too, and it is *not* the same bargain: it was added to the
    // box's own width in `DBML_METRICS.namePadding`, so the room is there and this only keeps the
    // name out of it. The subtraction still has to happen for the box that hit `maxWidth` and was
    // not given everything it asked for.
    node.width - 56 - (pinned ? PIN_SLOT : 0) - (noted ? NOTE_SLOT : 0),
    12 * MONO_ADVANCE,
  );
  /**
   * The `schema.` half of the title, drawn muted so the table's own name is the word you read.
   *
   * `core.orders` and `shop.orders` are two tables and the qualifier is the only thing that says
   * so, which is why it is drawn rather than dropped — but it is the same qualifier on every box in
   * a schema, so at full strength it is a prefix your eye has to step over forty times. Empty when
   * the clip cut into it, in which case the whole truncated string is one run of text: a half-faded
   * `analytics.subscript…` reads as two broken words instead of one clipped name. */
  const prefix = node.schema && title.startsWith(`${node.schema}.`) ? `${node.schema}.` : "";
  const nameX = PAD_X + 11;
  /**
   * `~N` rows, when a scratch database has been built and there is room for it.
   *
   * Room, and not always: `DBML_METRICS.namePadding` reserves 62px past the name, which is what the
   * glyph bar and the column count already spend. Widening that would widen every box, and box
   * widths are what the edge router places lines around — the measured expectations in
   * `route.test.ts` are downstream of them. So the count is *dropped* on a box too narrow to hold
   * it rather than being allowed to push geometry around, and the number stays available in the
   * rail either way.
   */
  const rowsLabel =
    node.rowEstimate === null || node.rowEstimate === undefined ? "" : `~${node.rowEstimate}`;
  // The label plus its separator, at this font's advance. Only used to decide whether it fits and
  // to move the mark dot out of its way — nothing is positioned by it.
  const rowsWidth = rowsLabel ? rowsLabel.length * 5.9 + 9 : 0;
  const nameEnd = nameX + title.length * 12 * MONO_ADVANCE;
  const countWidth = String(node.visible.length + node.hidden).length * 5.9;
  const showRows =
    rowsLabel !== "" &&
    nameEnd +
      10 +
      rowsWidth +
      countWidth +
      (mark ? 22 : 0) +
      (pinned ? PIN_SLOT : 0) +
      // The bubble sits between the name and this, so it is one more thing the count has to fit
      // around — and the count is the one piece of header furniture that may stand down.
      (noted ? NOTE_SLOT : 0) <
      node.width - PAD_X;
  /**
   * Where the type column ends, for every row in this box.
   *
   * Set by the widest badge strip in the table rather than by each row's own, which is the whole
   * difference between a column of types and a ragged edge that steps left on every row that
   * happens to carry one more badge. It is the same number `DBML_METRICS` measured the box with —
   * `badgeStripWidth` is shared for exactly that reason — so the room reserved and the room used
   * are one calculation, not two that agree until somebody edits one of them.
   */
  const strip = node.visible.reduce(
    (widest, column) => Math.max(widest, badgeStripWidth(column)),
    0,
  );
  const typeRight = node.width - PAD_X - (strip > 0 ? strip + 6 : 0);
  // The band brightens with the selection, so a lit table is legible as lit from its header alone —
  // which is the part still visible when the boxes are packed tight enough to overlap their glows.
  //
  // The three values are close together on purpose, and they are what carries the neighbourhood now
  // that its halo is a quarter of the selection's (see the ring below). A neighbour has to stay
  // legible as *lit* at a glance; what it must not do is compete for the first look. So the marks
  // that say "in the set" stay strong and the mark that says "look here" — the halo — is the one
  // that separates them.
  const bandOpacity = selected ? 0.22 : related ? 0.115 : 0.09;

  return (
    <g
      transform={`translate(${node.x} ${node.y})`}
      onPointerDown={(event) => onPointerDown(event, node)}
      onPointerEnter={() => onPointerEnter(node.id)}
      onPointerLeave={() => onPointerLeave(node.id)}
      onContextMenu={onContextMenu ? (event) => onContextMenu(event, node) : undefined}
      onDoubleClick={() => onOpen(node.id)}
      style={{ cursor: draggable ? "move" : "pointer" }}
    >
      {/* The selection's halo is a real blur — it is one box, and the blur is what keeps it from
          reading as another border. The neighbourhood's is a soft ring instead: there can be dozens
          of neighbours, and a blur filter per box is re-rasterised on every frame of every pan. At
          the strength that halo was drawn at — a quarter of the selection's, so the eye lands on the
          selection first while the neighbours still read as a lit set — the two are
          indistinguishable, and the ring costs nothing to repaint. */}
      {/* While it moves, the blur would be re-rasterised at every new position, a region almost
          twice the box's size per frame; the ring the neighbours use costs nothing to move. */}
      {/* The same holds while the canvas *zooms*, and there it was measured: with the selected
          box on screen at 160 %, a wheel zoom in WebKit went from 60 to 36 frames a second,
          because a scale change throws the filter's cached result away and the blur is redone,
          at the new size, every frame. A pan keeps the cache and costs nothing, so only the zoom
          hands over to the ring — through `data-cf-zooming` on the `<svg>` (`applyView` sets it,
          `commitView` clears it) and two rules in `index.css`, rather than a render per gesture.
          The ring is mounted under every selected box for that reason, hidden by its own
          attribute so the stylesheet can show it without React; an export, which has no
          stylesheet, keeps it hidden. */}
      {selected && !moving && (
        <rect
          className="cf-dbml-glow"
          width={node.width}
          height={node.height}
          rx={TABLE_CORNER_RADIUS}
          fill="var(--cf-surface)"
          filter={SELECTED_TABLE_GLOW}
          pointerEvents="none"
        />
      )}
      {selected && (
        <rect
          className={moving ? undefined : "cf-dbml-glow-stand-in"}
          visibility={moving ? undefined : "hidden"}
          x={-3}
          y={-3}
          width={node.width + 6}
          height={node.height + 6}
          rx={TABLE_CORNER_RADIUS + 3}
          fill="none"
          stroke="var(--cf-accent)"
          strokeOpacity={0.35}
          strokeWidth={6}
          pointerEvents="none"
        />
      )}
      {related && !selected && (
        <rect
          x={-2.5}
          y={-2.5}
          width={node.width + 5}
          height={node.height + 5}
          rx={TABLE_CORNER_RADIUS + 2.5}
          fill="none"
          stroke="var(--cf-accent)"
          strokeOpacity={0.14}
          strokeWidth={5}
          pointerEvents="none"
        />
      )}
      {/* The card itself: opaque, and *outside* the fade below.

          Boxes overlap — the layout allows it, and dragging one onto another is a thing people do —
          so a card has to hide what is under it. Fading the whole group, which is what this used to
          do, made every receded table translucent: two overlapping boxes showed both sets of column
          names through each other, and the result reads as a rendering fault rather than as focus.
          The backing stays at full alpha and only what is *printed on it* recedes. */}
      <rect width={node.width} height={node.height} rx={12} fill="var(--cf-surface)" />

      <g>
      <rect
        width={node.width}
        height={node.height}
        rx={12}
        fill="none"
        // A coloured table wears its colour whether or not it is lit — that is what it is for — and
        // a little heavier than the hairline, so it reads at the zoom where thirty tables fit.
        stroke={color ? color : lit ? accent : "var(--cf-border)"}
        strokeWidth={color ? (selected ? 2.6 : 2) : selected ? 1.8 : related ? 1.15 : 1}
      />

      {/* The header: the band and everything printed on it, down to the column count.

          Double-clicking it renames the table, while double-clicking the body still jumps to the
          declaration. Splitting the gesture by *where* rather than giving rename its own button is
          what keeps the box a box: the name is the thing on the header, so the header is where you
          go to change it — the same reasoning as the inspector's title.

          The handler is on this group, not on the band's rect where it used to be. The name, the
          count, the pin and the bubble are drawn *over* the band, so the rect only heard the
          double-clicks that landed in the gaps between them — on the name itself, the obvious
          target, the click fell through to the box and jumped to the declaration instead. The
          group is hit wherever any of its parts is, which is the whole header.

          And no cursor of its own. This used to set `text`, on the rect only, so the I-beam came
          and went as the pointer crossed the header — over the band, not over the name, not over
          the band's bottom strip — and read as selectable text, which nothing on this canvas is.
          The header takes the box's cursor like every other part of the box. */}
      <g
        onDoubleClick={
          onRename
            ? (event) => {
                event.stopPropagation();
                onRename(node);
              }
            : undefined
        }
      >
      {/* The band. Two rectangles because SVG has no per-corner radius: the rounded one gives the
          top two corners, the square one fills the join to the first row. */}
      <rect
        width={node.width}
        height={HEADER_H}
        rx={12}
        fill={accent}
        fillOpacity={bandOpacity}
      />
      <rect
        y={HEADER_H - 12}
        width={node.width}
        height={12}
        fill={accent}
        fillOpacity={bandOpacity}
      />
      <line
        y1={HEADER_H}
        x2={node.width}
        y2={HEADER_H}
        stroke={accent}
        strokeOpacity={0.22}
        strokeWidth={1}
      />

      {/* The mark, as a spine down the left edge.
          Inset from the corners rather than drawn as a full-height bar, because the box is rounded
          and a bar at x=0 pokes out of the radius at both ends. A spine is the one mark that stays
          legible at the zoom where thirty tables fit on screen — at that size a header dot is two
          pixels and the strikethrough is gone, but a coloured edge still reads as a column of
          decisions down the diagram.

          Not a target: it sits inside the header group but runs the box's full height, and a
          double-click on it below the header must not rename the table. */}
      {mark && (
        <rect
          x={1.5}
          y={10}
          width={3.5}
          height={Math.max(0, node.height - 20)}
          rx={1.75}
          fill={MARK_COLOUR[mark]}
          pointerEvents="none"
        />
      )}

      {/* What kind of box this is, as a bar rather than as a picture of one.

          It replaced a nine-pixel line drawing of a table — which at the zoom where a schema fits on
          screen was four grey pixels that could have been anything, and at 200% was a second icon
          competing with the name beside it. The bar carries the same fact in the only channel that
          survives both: an enum is violet and a table is the accent, and `ENUM_COLOUR` is the one
          hue on this canvas the accent can never become. It is also the mark the eye uses to pick a
          header out of a wall of rows, which is the job the glyph was never quite doing. */}
      <rect x={PAD_X} y={(HEADER_H - 15) / 2} width={3} height={15} rx={1.5} fill={accent} />

      {/* The name, in the text colour rather than in the accent.
          The accent is chrome — the band, the border, the lines, the glyph — and the name is
          content. Setting it in the accent made the title's legibility a function of which accent
          was picked: a bright one over its own 20%-opacity band is a pale word on a pale strip, and
          on Amber it glowed rather than read. `--cf-text` is contrast-checked against the surface
          in both themes by definition, so the title is readable whatever the accent is, and the box
          still reads as themed from everything around the word.

          Not `color-mix` toward the accent, which would keep a trace of the hue: the export
          resolver in `diagramSvg` substitutes `var(--…)` and nothing else, so a mixed colour would
          survive on screen and reach the PNG as a function the `<img>` renderer cannot evaluate. */}
      {prefix && (
        <text
          x={nameX}
          y={21.5}
          fontSize={12}
          fontFamily={MONO}
          fontWeight={600}
          fill="var(--cf-text-muted)"
        >
          {prefix}
        </text>
      )}
      <text
        // Monospace is what makes this safe to do in two `<text>` elements: the second one starts
        // exactly `prefix.length` advances along, and no engine has to be asked how wide the first
        // one came out.
        x={nameX + prefix.length * 12 * MONO_ADVANCE}
        y={21.5}
        fontSize={12}
        fontFamily={MONO}
        fontWeight={600}
        fill="var(--cf-text)"
      >
        {title.slice(prefix.length)}
      </text>

      {/* Struck through when it is going. The one mark that needs no legend: everybody already
          knows what a line through a name means, and it survives being read in a screenshot by
          somebody who has never opened this app. */}
      {mark === "remove" && (
        <line
          x1={nameX - 1}
          y1={17.5}
          x2={nameX + 1 + title.length * 12 * MONO_ADVANCE}
          y2={17.5}
          stroke={MARK_COLOUR.remove}
          strokeWidth={1.4}
          strokeLinecap="round"
        />
      )}

      {/* The table's own comment, after its name.

          The same bubble a commented column gets, a pixel larger because the header is set a
          pixel larger — one mark, drawn at two scales, rather than two marks to learn. It is on the
          *left*, with the name, and not over on the right with the count, the mark dot and the pin:
          those three are things the app knows about this table, and this one is something the
          author said about it. The card is the same card. */}
      {noted && (
        <g>
          <g
            transform={`translate(${nameX + title.length * 12 * MONO_ADVANCE + 4} 11.5) scale(${11 / 24})`}
            fill="none"
            stroke="var(--cf-text-muted)"
            strokeOpacity={0.85}
            strokeWidth={2.5}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d={NOTE_PATH} />
          </g>
          <rect
            x={nameX + title.length * 12 * MONO_ADVANCE}
            y={8}
            width={NOTE_SLOT + 4}
            height={18}
            fill="transparent"
            pointerEvents="all"
            onPointerEnter={
              onNoteEnter
                ? (event) =>
                    onNoteEnter(
                      // The *unclipped* name, and no type: a table has none, and the card drops
                      // the line when it is empty. Reading the full name off the card is worth
                      // something of its own on a box whose header ran out of room for it.
                      {
                        name: node.schema ? `${node.schema}.${node.name}` : node.name,
                        type: "",
                        note: node.note ?? "",
                      },
                      event,
                    )
                : undefined
            }
            onPointerLeave={onNoteLeave}
            style={onNoteEnter ? { cursor: "help" } : undefined}
          />
        </g>
      )}
      {/* The same mark again, as a dot beside the column count. The spine says *that* the table is
          marked from across the diagram; this says *which* mark at the zoom where you are reading
          the columns, without spending a word on it. */}
      {mark && (
        <circle cx={node.width - PAD_X - 17 - (showRows ? rowsWidth : 0)} cy={17} r={3.5} fill={MARK_COLOUR[mark]}>
          <title>{markNames[mark]}</title>
        </circle>
      )}

      {/* Held. Right-to-left from the same edge as everything else in this header, so it lands
          left of the mark dot when there is one and takes the dot's place when there is not —
          `title` was already clipped to leave the room, so it can never land on the name.

          Scaled from lucide's 24-unit box to 11px, with the stroke widened to match: at `scale`
          alone a 2-unit stroke comes out at 0.9px and reads as a smudge next to the 1.15 the key
          and link glyphs are drawn at. */}
      {pinned && (
        <g
          transform={`translate(${node.width - PAD_X - 25 - (showRows ? rowsWidth : 0) - (mark ? 13 : 0)} 11.5) scale(${11 / 24})`}
          fill="none"
          stroke="var(--cf-accent)"
          strokeWidth={2.4}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d={PIN_PATH} />
        </g>
      )}

      {/* Rows in the scratch database, then columns in the model — right-anchored as one string, so
          neither number has to be measured to place the other. `fill` is a literal `var(--…)`: the
          export resolver substitutes those and nothing else, and a `color-mix()` here would survive
          on screen and vanish from the PNG. */}
      <text
        x={node.width - PAD_X}
        y={21.5}
        fontSize={9.5}
        fontWeight={600}
        textAnchor="end"
        fill="var(--cf-text-muted)"
      >
        {showRows ? `${rowsLabel} · ` : ""}
        {node.visible.length + node.hidden}
      </text>
      </g>

      {node.visible.map((column, index) => (
        <Row
          key={column.name}
          column={column}
          y={HEADER_H + index * ROW_H}
          width={node.width}
          typeRight={typeRight}
          first={index === 0}
          isEnum={isEnum}
          connectHint={connectable ? connectHint : undefined}
          lit={connectable && hoveredRow === column.name}
          onEnter={enterRow}
          onLeave={leaveRow}
          onStart={startRow}
          // The column the selected relationship is actually made of, on both sides of it. Without
          // this a highlighted pair of tables still leaves you counting rows to find the join.
          joined={joinedColumns.has(column.name)}
          mark={isEnum ? undefined : fieldMarks[column.name]}
          markNames={markNames}
          onNoteEnter={onNoteEnter && onNoteLeave ? onNoteEnter : undefined}
          onNoteLeave={onNoteEnter && onNoteLeave ? onNoteLeave : undefined}
          onContextMenu={onFieldContextMenu ? rowMenu : undefined}
        />
      ))}

      {node.hidden > 0 && (
        <text
          x={PAD_X}
          y={node.height - 6}
          fontSize={9.5}
          fill="var(--cf-text-muted)"
          fontStyle="italic"
        >
          {`+${node.hidden}`}
        </text>
      )}
      </g>
      {/* Receding, not vanishing. The selection is *marked* — an accent border, a halo, lit lines,
          the joined columns washed — and the dim is only there to push the rest behind that. Taken
          further it stops reading as focus and starts reading as a diagram that failed to load.

          A removal candidate recedes a little even when nothing is selected: it is still part of
          the model, and it is on its way out of it. Not as far as `dimmed`, which means "not what
          you asked about" and has to stay distinguishable from "marked".

          A veil of the card's own colour over what is printed on it, not `opacity` on the group:
          the card is opaque, so `veil` of surface over the content is exactly the content at
          `1 - veil` over the surface — the same picture. But a group's opacity is drawn offscreen
          and composited again on every repaint that touches it, and with a table selected most of
          the diagram is receded: a drag that swept its lines across them recomposited dozens of
          groups per frame. A translucent rect is one blend.

          **Always there, hidden when it has nothing to do.** It used to be mounted only while it
          had a veil to draw, so a click on a table inserted one into every box it receded — and
          every box's last child, its whole printed content, stopped being last (see
          `LastChildGuard`). In WebKit that was ~28 ms of style and layout per click for thirty
          boxes, and the same again to put them back; flipping two attributes on thirty rects that
          already exist measured ~1 ms. `visibility` and not a zero alpha, so a hidden veil is
          skipped when painting rather than blended at nothing. */}
      <rect
        x={-1}
        y={-1}
        width={node.width + 2}
        height={node.height + 2}
        rx={13}
        fill="var(--cf-surface)"
        fillOpacity={veil}
        visibility={veil > 0 ? undefined : "hidden"}
        pointerEvents="none"
      />
    </g>
  );
});

/**
 * One column: a glyph, its name, its type, and the badges it earned.
 *
 * The badges are laid out from the right edge inwards, because that is the only edge every row
 * shares — packing them from the left would make a table's gutter ragged, which is exactly the
 * thing that stops a column of types being scannable. The glyph column at the other end is fixed
 * for the same reason, from the other side: see `GUTTER`.
 */
const Row = memo(function Row({
  column,
  y,
  width,
  typeRight,
  first,
  isEnum,
  joined,
  mark,
  markNames,
  onNoteEnter,
  onNoteLeave,
  connectHint,
  lit,
  onEnter,
  onLeave,
  onStart,
  onContextMenu,
}: {
  column: DbDiagramColumn;
  y: number;
  width: number;
  /** Where the type ends — one x for every row in the box, so the types read as a column. */
  typeRight: number;
  first: boolean;
  isEnum: boolean;
  joined: boolean;
  /**
   * What has been decided about this column, if anything.
   *
   * Drawn three ways at three scales, which is the whole of the design here: a **wash** behind the
   * row, which is what you see when you are looking at the table; a **rail** in the card's left
   * padding, which is the only one still legible at the zoom where thirty tables fit on screen; and
   * a **line through the name** when the column is going, which is the one that needs no legend.
   * Nothing is added to the right of the name — the type column and the badge strip are what make a
   * table scannable, and a fourth thing competing for that edge would cost more than the mark is
   * worth.
   */
  mark?: DbmlMarkKind;
  markNames: Record<DbmlMarkKind, string>;
  /**
   * How to raise this column's comment, when the canvas is drawing hover cards.
   *
   * The **bubble is drawn either way** — it is part of the picture, and an exported PNG that
   * silently dropped it would be a diagram claiming a documented column is undocumented. Only the
   * card needs a live pointer, so only the card is conditional.
   */
  onNoteEnter?: (
    subject: { name: string; type: string; note: string },
    event: React.PointerEvent,
  ) => void;
  onNoteLeave?: () => void;
  /** The handle's tooltip — present exactly when a relationship can be dragged out of this row. */
  connectHint?: string;
  /** Lit as a drop target / under the pointer. */
  lit: boolean;
  /** The box's own handlers, bound to the box and handed the column — see `SchemaBox`. */
  onEnter: (column: string) => void;
  onLeave: () => void;
  onStart: (event: React.PointerEvent, column: string, cy: number) => void;
  onContextMenu?: (event: React.MouseEvent, column: string) => void;
}) {
  const connect = connectHint !== undefined;
  const note = onNoteEnter && onNoteLeave;
  const badgeY = y + (ROW_H - BADGE_H) / 2;
  // Which badges this row carries, and how wide, comes from `columnBadges` — the same function the
  // box was measured with. What is decided here is only where they land and what colour they are.
  //
  // Right to left from the box's edge, so the strips end flush with each other down the table. Not
  // one fixed slot per badge kind: that would reserve a `PK` column's worth of white space on every
  // row of a table where one column is the key, and the block a row of chips makes is what carries
  // the alignment, not the chips lining up individually.
  const placed = columnBadges(column)
    .slice()
    .reverse()
    .reduce<{ label: string; colour: string; width: number; x: number }[]>((out, badge) => {
      const previous = out[out.length - 1];
      const x = (previous ? previous.x - BADGE_GAP : width - PAD_X) - badge.width;
      out.push({ label: badge.label, colour: BADGE_COLOUR[badge.label], width: badge.width, x });
      return out;
    }, []);

  const typeText = column.data_type ? clip(column.data_type, 108, 9 * MONO_ADVANCE) : "";
  const typeWidth = typeText.length * 9 * MONO_ADVANCE;
  const nameX = PAD_X + GUTTER;
  /** Whether this column carries a `[note: '…']`. Blank ones are not comments. */
  const commented = isCommented(column);
  /** Held rather than inlined: the strikethrough has to be exactly as wide as the drawn name. */
  const label = clip(
    column.name,
    // The bubble's slot, taken out of the name's room here and *added to the box's* in
    // `DBML_METRICS.rowPadding` — the same number at both ends, so the mark lands in room that was
    // measured for it. Subtracted anyway rather than trusted: a box that hit `maxWidth` was not
    // given everything it asked for, and a name has to stay off the type column in that case too.
    Math.max(24, typeRight - typeWidth - nameX - 8 - (commented ? NOTE_SLOT : 0)),
    11 * MONO_ADVANCE,
  );
  const marked = mark ? MARK_COLOUR[mark] : null;

  return (
    <g
      onPointerEnter={connect ? () => onEnter(column.name) : undefined}
      onPointerLeave={connect ? onLeave : undefined}
      onContextMenu={onContextMenu ? (event) => onContextMenu(event, column.name) : undefined}
    >
      {/* The row itself, as a target: what makes all of it answer rather than only its ink.

          A `<g>` has no area of its own — it is hit only where one of its children paints. A plain
          row paints its name, its type, its badges and a 1px rule, so a pointer in the padding, in
          the gap between the name and the type or past the last badge fell through to the card's
          backing rect, which belongs to the *box*: a right-click there opened the table's menu
          instead of the column's, and the hover that lights the row and shows its connect handle
          never fired until the pointer crossed a letter. A row that was washed — joined, marked,
          already lit — worked everywhere, because the wash is full-width, which is why it only
          failed some of the time.

          First, so everything drawn on the row (the connect handle, the comment's target, the
          mark's tooltip) still sits over it and keeps its own hit. `pointer-events: all` is what
          makes it a target — it hit-tests the shape whatever its paint — so the paint can be
          `none`: the export clones this SVG, and a row-sized `transparent` over every table body is
          one keyword away from a black box in a viewer that does not know it. */}
      <rect y={y} width={width} height={ROW_H} fill="none" pointerEvents="all" />

      {/* The mark, as a wash behind the whole row — *under* the two accent washes and weaker than
          either. A marked column that is also an end of the relationship you selected has to keep
          reading as the join, because that is the question you just asked the canvas; the rail
          below carries the mark in that case, and nothing else on this canvas draws a rail. */}
      {marked && (
        <rect y={y} width={width} height={ROW_H} fill={marked} fillOpacity={MARK_WASH}>
          {mark && <title>{markNames[mark]}</title>}
        </rect>
      )}
      {joined && (
        <rect y={y} width={width} height={ROW_H} fill="var(--cf-accent)" fillOpacity={0.1} />
      )}
      {/* The row lit as a drop target while a relationship is being dragged over it. Same wash as
          a joined column, because it is about to become one. */}
      {connect && lit && (
        <rect y={y} width={width} height={ROW_H} fill="var(--cf-accent)" fillOpacity={0.16} />
      )}
      {!first && (
        <line y1={y} x2={width} y2={y} stroke="var(--cf-border)" strokeOpacity={0.9} />
      )}

      {/* The rail. Inset short of the row's full height so a run of marked columns reads as a
          column of separate decisions rather than as one bar, which is what they are. */}
      {marked && (
        <rect
          x={MARK_RAIL_X}
          y={y + 4}
          width={MARK_RAIL_W}
          height={ROW_H - 8}
          rx={MARK_RAIL_W / 2}
          fill={marked}
        />
      )}

      {/* The grab handle for a new relationship, on the right edge where the lines already leave.
          Only under the pointer: a dot on every row of every table is forty dots of furniture on a
          diagram whose whole problem is that it is busy. The invisible disc around it is the actual
          target — 4.5px is not something anybody hits at 60% zoom. */}
      {connect && (
        <g
          onPointerDown={(event) => onStart(event, column.name, y + ROW_H / 2)}
          style={{ cursor: "crosshair" }}
        >
          <circle
            cx={width}
            cy={y + ROW_H / 2}
            r={9}
            fill="transparent"
            pointerEvents="all"
          >
            <title>{connectHint}</title>
          </circle>
          <circle
            cx={width}
            cy={y + ROW_H / 2}
            r={4.5}
            fill="var(--cf-surface)"
            stroke="var(--cf-accent)"
            strokeWidth={1.6}
            opacity={lit ? 1 : 0}
            pointerEvents="none"
          />
        </g>
      )}

      {/* What this column is to the schema, in the gutter: a key, a link, or the dot that says it
          is neither. The dot is not decoration — it is what makes the gutter a *column*, so a table
          with two keys and six plain columns reads as one list rather than as two indents. The two
          real glyphs carry the badge's own hue, so the mark in the gutter and the mark at the far
          end of the row are visibly the same statement said twice, at the two places the eye lands
          when it scans down a table and when it scans across a row. */}
      {column.primary_key ? (
        <g
          transform={`translate(${PAD_X} ${y + ROW_H / 2 - 4})`}
          fill="none"
          stroke={KEY_COLOUR}
          strokeOpacity={0.85}
          strokeWidth={1.15}
          strokeLinecap="round"
        >
          <circle cx={2.6} cy={3} r={2.2} />
          <path d="M4.7 3.6 L9.2 3.6 M7.4 3.6 L7.4 5.6 M9 3.6 L9 5.2" />
        </g>
      ) : column.foreign_key ? (
        <g
          transform={`translate(${PAD_X} ${y + ROW_H / 2 - 5})`}
          fill="none"
          stroke={LINK_COLOUR}
          strokeOpacity={0.85}
          strokeWidth={1.15}
          strokeLinecap="round"
        >
          <path d="M4.4 2.6 H2.6 a2.4 2.4 0 0 0 0 4.8 H4.4 M7.6 2.6 H9.4 a2.4 2.4 0 0 1 0 4.8 H7.6 M4.2 5 H7.8" />
        </g>
      ) : (
        !isEnum && (
          <circle
            cx={PAD_X + 2.6}
            cy={y + ROW_H / 2}
            r={1.5}
            fill="var(--cf-text-muted)"
            fillOpacity={0.5}
          />
        )
      )}

      <text
        x={nameX}
        y={y + ROW_H / 2 + 3.6}
        fontSize={11}
        fontFamily={MONO}
        fill="var(--cf-text)"
        // Receding, not vanishing — the same amount and the same argument as a table marked for
        // removal. The column is still part of the model; it is on its way out of it.
        fillOpacity={mark === "remove" ? 0.62 : 1}
        fontWeight={joined ? 600 : 400}
      >
        {label}
      </text>

      {/* Struck through when it is going. The one mark that needs no legend, drawn here for the
          same reason it is drawn on a table's name: everybody already knows what a line through a
          name means, and it survives being read in a screenshot by somebody who has never opened
          this app. */}
      {mark === "remove" && (
        <line
          x1={nameX - 1}
          y1={y + ROW_H / 2 + 0.1}
          x2={nameX + 1 + label.length * 11 * MONO_ADVANCE}
          y2={y + ROW_H / 2 + 0.1}
          stroke={MARK_COLOUR.remove}
          strokeWidth={1.1}
          strokeLinecap="round"
        />
      )}

      {/* The column carries a comment.

          Immediately after the name and nowhere else: a mark at the far end of the row would be
          read against the type and the badges, which are facts about what the column *is*, and this
          one is a fact about what somebody *said*. Muted rather than given a hue of its own — the
          five badge colours are a legend and a sixth entry in it would have to mean a sixth kind of
          constraint, which a comment is not.

          The text itself is not drawn here. A note is prose and a row is 22 pixels; it opens as a
          card over the canvas instead — see `noteTip`. */}
      {commented && (
        <g>
          <g
            transform={`translate(${nameX + label.length * 11 * MONO_ADVANCE + 3} ${y + ROW_H / 2 - 5}) scale(${10 / 24})`}
            fill="none"
            stroke="var(--cf-text-muted)"
            strokeOpacity={0.85}
            strokeWidth={2.6}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d={NOTE_PATH} />
          </g>
          {/* The target, laid over the drawing rather than being it: ten pixels of hairline is not
              something anybody lands on at 60% zoom. `transparent` and not `none` — `none` takes
              the fill out of hit-testing along with the paint, which is the opposite of the job. */}
          <rect
            x={nameX + label.length * 11 * MONO_ADVANCE}
            y={y + 2}
            width={NOTE_SLOT + 3}
            height={ROW_H - 4}
            fill="transparent"
            pointerEvents="all"
            onPointerEnter={
              note
                ? (event) =>
                    onNoteEnter(
                      { name: column.name, type: column.data_type, note: column.note ?? "" },
                      event,
                    )
                : undefined
            }
            onPointerLeave={note ? onNoteLeave : undefined}
            style={note ? { cursor: "help" } : undefined}
          />
        </g>
      )}

      {/* Text, not a pill.

          The pill this used to be was a chip on every single row, and a badge that is on everything
          is not a badge — it was three sides of furniture drawn around a word that was already
          quiet enough. Set plain and right-aligned, the types stack into a column of their own that
          you can read straight down, which is the shape that makes them useful. It is also exactly
          what the inspector does with the same field, and one column described two ways is a
          reader wondering whether the two mean different things. */}
      {typeText && (
        <text
          x={typeRight}
          y={badgeY + 9.4}
          fontSize={9}
          fontFamily={MONO}
          textAnchor="end"
          fill="var(--cf-text-muted)"
        >
          {typeText}
        </text>
      )}

      {placed.map((mark) => (
        <g key={mark.label}>
          {/* Tinted with a hairline of its own hue rather than flooded with it. Three saturated
              chips per row, times every row, times every table, was more colour than the schema
              underneath could carry — the badges ended up shouting over the thing they annotate.
              The hue is unchanged and so is what it means; only the amount of it is. This is also
              the same chip the type pill next door already was, which is why a row now reads as one
              run of chips instead of one grey one and three loud ones. */}
          <rect
            x={mark.x}
            y={badgeY}
            width={mark.width}
            height={BADGE_H}
            rx={3.5}
            fill={mark.colour}
            fillOpacity={0.18}
            stroke={mark.colour}
            strokeOpacity={0.4}
            strokeWidth={0.75}
          />
          <text
            x={mark.x + mark.width / 2}
            y={badgeY + 9.4}
            fontSize={8}
            fontWeight={700}
            textAnchor="middle"
            fill={mark.colour}
          >
            {mark.label}
          </text>
        </g>
      ))}
    </g>
  );
});
