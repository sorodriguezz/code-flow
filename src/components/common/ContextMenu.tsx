/**
 * The app's context menu, and the only one.
 *
 * It lived inside `api/CollectionTree.tsx` — 1700 lines of API-client feature — and was imported
 * from there by thirty-five files across the editor, the database workspace, the terminal, notes,
 * diagrams, the keyring, the agent console and the remote hosts. Opening the notes view pulled in
 * the API client's collection tree to get a menu. This is the same component, moved to where a
 * shared primitive belongs.
 *
 * Its labels **wrap** rather than truncate. They used to truncate, which on a 172px menu turned
 * "Duplicar en este workspace" into "Duplicar en est…" — a menu entry whose verb you cannot read is
 * one you have to click to identify, which is the one thing a menu must never require.
 */

import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronRight, Loader2, Search, type LucideIcon } from "lucide-react";
import { useDismissOnOutside } from "../../lib/useDismissOnOutside";
import { scrollMoves } from "../../lib/scrollMoves";

export interface MenuItem {
  label: string;
  icon?: LucideIcon;
  /** Rendered in place of `icon`, for the marks a Lucide glyph can't be — a database engine's own
   * logo in its own hue, say. */
  leading?: ReactNode;
  onClick: () => void;
  danger?: boolean;
  /** Draws a hairline above this item. */
  separated?: boolean;
  /**
   * Shown, greyed, and inert.
   *
   * For an action that exists but cannot be taken *right now* — a connect whose round trip is still
   * in flight. Removing the entry instead would make the menu change length under the pointer, and
   * leaving it live would let a second click start a second session.
   */
  disabled?: boolean;
  /**
   * A nested menu, opened by hovering this entry.
   *
   * For one verb with many objects — "Move to project", and then which one. Flattening that into
   * `Move to project: A`, `Move to project: B`, … was the shape this menu had before, and it reads
   * as several different actions while repeating the only word that matters in every row; a folder
   * list of any length then buries the verbs under and over it.
   *
   * An item with `children` is a *destination, not an action*: its own `onClick` is never called,
   * so give it one that does nothing. There is deliberately no second level — a submenu inside a
   * submenu is a corridor, and nothing in this app has that shape.
   */
  children?: MenuItem[];
  /**
   * A colour this entry *is*. A submenu whose entries all carry one is drawn as a grid of swatches
   * rather than a list — thirty colours as rows were taller than the window and had to be scrolled.
   * The label becomes the swatch's tooltip.
   */
  swatch?: string;
  /** Marks the swatch currently in use. */
  checked?: boolean;
  /**
   * On an entry with `children`: its list gets a search box and a height cap. For a list that grows
   * with the data — the people of a transcript, the projects of a workspace — where scanning forty
   * rows by eye is the cost the box removes. Its value is the box's placeholder.
   */
  searchPlaceholder?: string;
  /** Stays in the list while a search filters the rest: the "new …" entry at the foot of a list of
   *  existing ones, which a typed name must not hide. */
  pinned?: boolean;
}

/** Lower-cased and accent-stripped, so "ale" finds "Alé" and "persona 1" finds "Persona 1". */
function fold(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

/** What a search leaves of a list: entries whose label holds every typed word, plus the pinned ones. */
function filterItems(items: MenuItem[], query: string): MenuItem[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return items;
  return items.filter((item) => {
    if (item.pinned) return true;
    const label = fold(item.label);
    return words.every((word) => label.includes(word));
  });
}

/** What Enter takes: the first entry the typed words matched, and a pinned one only when nothing
 * else did — a pinned entry ("new voice", "new person") sits in the list whatever is typed, so
 * taking it first would answer every search with the same entry. */
function firstMatch(shown: MenuItem[], query: string, usable: (item: MenuItem) => boolean): MenuItem | undefined {
  const searched = query.trim() !== "";
  return shown.find((item) => usable(item) && !(searched && item.pinned)) ?? shown.find(usable);
}

/** The box over a long list. Autofocused so typing starts at once; Enter takes the first match. */
function MenuSearch({
  value,
  onChange,
  placeholder,
  onEnter,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  onEnter: () => void;
}) {
  return (
    <div className="mb-1 flex items-center gap-1.5 rounded-md border border-[var(--cf-border)] bg-[var(--cf-surface)] px-2 py-[5px]">
      <Search size={12} className="shrink-0 text-[var(--cf-text-faint)]" />
      <input
        autoFocus
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            onEnter();
          }
        }}
        placeholder={placeholder}
        aria-label={placeholder}
        spellCheck={false}
        className="min-w-0 flex-1 bg-transparent text-[13px] text-[var(--cf-text)] outline-none placeholder:text-[var(--cf-text-faint)]"
      />
    </div>
  );
}

/** Shown when a search matches nothing but the pinned entries. */
function NoMatches() {
  return <p className="px-2.5 py-1.5 text-[13px] text-[var(--cf-text-muted)]">—</p>;
}

/** A floating menu at a point, portalled so no scroll container can clip it. Positioned after
 * mount because its size is only known once it's rendered — the clamp is what keeps a menu opened
 * near the bottom of the window from hanging off the edge. */
/** How far a button-anchored menu sits from its trigger. */
const ANCHOR_GAP = 4;

/** A panel's own padding plus its border — what a child has to be lifted by to line its first row
 *  up with something outside. Both are set on the panel class below; change them together. */
const PANEL_INSET = 5;

export function ContextMenu({
  x,
  y,
  items,
  heading,
  searchPlaceholder,
  anchor,
  endAtX = false,
  onClose,
}: {
  x: number;
  y: number;
  /** `x` is where the menu's right edge goes rather than its left: a menu opened from a column at
   *  the window's right (the app rail) hangs off that column's left side, instead of opening over
   *  it — or over the chat panel beside it — and being clamped back. */
  endAtX?: boolean;
  items: MenuItem[];
  /** Puts a search box over the list and caps its height, scrolling the rest. */
  searchPlaceholder?: string;
  /** A question or label over the set. A menu of alternatives ("which engine?") needs one; a menu
   * of actions on the thing you right-clicked does not. */
  heading?: string;
  /**
   * The rect of the button this menu belongs to, when it has one.
   *
   * Without it the menu is placed at `x`/`y` and merely *clamped* to the window, which is right for
   * a right-click — the pointer is a point, and a menu that cannot fit below it should slide up.
   * It is wrong for a button: clamping a menu opened from a control near the bottom of the window
   * lays it over that control and everything around it, which is what it did over the canvas's own
   * View button and the status bar beneath it.
   *
   * Given a rect, the menu behaves like a dropdown instead: below the trigger by preference, above
   * it when there is not room below, and never over it.
   */
  anchor?: { top: number; bottom: number; left: number; right: number; align?: "start" | "end" };
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  /** Which entry's nested menu is open, by index. One at a time: opening a second closes the
   *  first, because two lists hanging off one menu is not a thing the eye can read. */
  const [submenu, setSubmenu] = useState<number | null>(null);
  /**
   * The nested list's own node, held here so the dismiss hook below can be told it counts as
   * *inside* this menu.
   *
   * It is a separate portal — it has to be, or a list longer than the menu would be clipped by it —
   * and a portal moves the node to `document.body`, so without this a press on a submenu row is a
   * press outside the parent. The parent closes on `pointerdown`, the submenu unmounts with it, and
   * the `click` that was about to run the entry never reaches anything. Every destination in the
   * list would silently do nothing, which is the same shape of bug this file's note on canvases
   * describes and just as invisible from the outside.
   */
  const subRef = useRef<HTMLDivElement>(null);
  /** The row the open submenu belongs to. The list lines up with *it*, not with the top of the
   *  menu — see `Submenu`. Attached only to the open one, so there is never a stale node here. */
  const subItemRef = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState("");
  const shown = searchPlaceholder ? filterItems(items, query) : items;

  // The item count is in the deps because a menu can be *replaced* in place: a two-entry menu whose
  // item opens a six-entry one keeps the same x and y, so measuring only on those would leave the
  // taller list clamped to the shorter one's fit — hanging off the bottom of the window.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Measured at the window's top-left corner, not where it stands. A fixed box with no width of
    // its own is only as wide as the room to its right: left at a trigger near the right edge, it
    // measured narrow (wrapping its rows), was placed by that width, then widened once moved and ran
    // past its button to the window's edge — the microphone menu, end-aligned to a chevron in the
    // composer, ended against the rim instead of under the chevron (user report, 2026-12-07).
    el.style.left = "0px";
    el.style.top = "0px";
    const rect = el.getBoundingClientRect();

    // The horizontal edge the menu grows from. `end` hangs it off the trigger's right edge, which is
    // what a control in a right-hand corner needs — growing rightwards from there only to be clamped
    // back leaves the menu at a position that has nothing to do with the button.
    const wantLeft = anchor
      ? anchor.align === "end"
        ? anchor.right - rect.width
        : anchor.left
      : endAtX
        ? x - rect.width
        : x;

    let wantTop: number;
    if (anchor) {
      const below = anchor.bottom + ANCHOR_GAP;
      const above = anchor.top - rect.height - ANCHOR_GAP;
      // Below unless it would not fit; then above. Never overlapping the trigger.
      wantTop = below + rect.height + 4 <= window.innerHeight ? below : Math.max(4, above);
    } else {
      wantTop = y;
    }

    const next = {
      // 8px off the sides, not 4: at 4 a menu clamped to the right edge sat on the window's rounded
      // rim (user report, 2026-12-11).
      left: Math.max(8, Math.min(wantLeft, window.innerWidth - rect.width - 8)),
      top: Math.max(4, Math.min(wantTop, window.innerHeight - rect.height - 4)),
    };
    // Written straight back too: when `next` equals the current state React skips the render, and
    // the measuring position above would be left standing.
    el.style.left = `${next.left}px`;
    el.style.top = `${next.top}px`;
    setPos(next);
  }, [
    x,
    y,
    items.length,
    shown.length,
    heading,
    anchor?.top,
    anchor?.bottom,
    anchor?.left,
    anchor?.right,
    anchor?.align,
  ]);

  // The press and Escape go through the shared hook — this menu is the one every tree in the app
  // opens, the diagrams explorer included, so it is the single place that decides whether a press
  // on a canvas dismisses a right-click menu. There is no trigger ref to pass: a context menu has
  // no button to re-open it from, so the panel is the whole of "inside".
  useDismissOnOutside(true, onClose, [ref, subRef]);

  // A second press on the button that opened the menu closes it, and stays closed (user report,
  // 2026-12-11, the services group's «…»: «al hacer clic de nuevo debe cerrarse»). The press outside
  // closes the menu on `pointerdown`, and the `click` that follows lands on the trigger, whose
  // handler opened it again — so it looked as if it never closed. When the press falls on the
  // anchor's rectangle, the click that completes it is swallowed before it reaches the trigger.
  // On `document` rather than in this component: the menu is gone by the time the click arrives.
  useEffect(() => {
    if (!anchor) return;
    const onPress = (event: PointerEvent) => {
      const { clientX: px, clientY: py } = event;
      if (ref.current?.contains(event.target as Node)) return;
      if (px < anchor.left || px > anchor.right || py < anchor.top || py > anchor.bottom) return;
      const swallow = (click: MouseEvent) => {
        click.preventDefault();
        click.stopPropagation();
        done();
      };
      const done = () => {
        document.removeEventListener("click", swallow, true);
        clearTimeout(timer);
      };
      // A press held and released elsewhere never clicks the trigger: the guard expires.
      const timer = setTimeout(done, 1000);
      document.addEventListener("click", swallow, true);
    };
    document.addEventListener("pointerdown", onPress, true);
    return () => document.removeEventListener("pointerdown", onPress, true);
  }, [anchor?.left, anchor?.right, anchor?.top, anchor?.bottom]); // eslint-disable-line react-hooks/exhaustive-deps

  /** What the menu points at: the element the right-click landed on, or the middle of the trigger it
   *  hangs from. Found under the menu, before anything has had a chance to move. */
  const pinnedRef = useRef<Element | null>(null);
  useLayoutEffect(() => {
    const px = anchor ? (anchor.left + anchor.right) / 2 : x;
    const py = anchor ? (anchor.top + anchor.bottom) / 2 : y;
    pinnedRef.current =
      document.elementsFromPoint?.(px, py).find((el) => !ref.current?.contains(el) && !subRef.current?.contains(el)) ?? null;
  }, [x, y, anchor?.top, anchor?.bottom, anchor?.left, anchor?.right]);

  useEffect(() => {
    window.addEventListener("resize", onClose);
    // Capture phase: the scroll that matters happens inside the sidebar, not on the window, and
    // a menu left floating over rows that have moved on points at the wrong node. Only the scroller
    // holding that node, though: a chat following a model's answer scrolls on every token, and a
    // menu opened in the editor's tree meanwhile closed before it could be used. Never the menu's
    // own: a long submenu scrolled — by the wheel or by its scrollbar — is the menu being used, and
    // closing on it made the list impossible to reach the end of.
    const onScroll = (event: Event) => {
      if (scrollMoves(event, pinnedRef.current, [ref.current, subRef.current])) onClose();
    };
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("resize", onClose);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [onClose]);

  return createPortal(
    <div
      ref={ref}
      role="menu"
      // # The press stops here
      //
      // A portal moves the DOM node to `document.body`; it does **not** move the event. React
      // dispatches through the *component* tree, so a press on a menu row is still delivered to
      // whatever rendered `<ContextMenu>` — and if that is a gesture surface, the surface handles a
      // press it never received. On `DbmlCanvas` that meant `setPointerCapture` on the frame, and a
      // captured pointer retargets the following `pointerup` *and the `click`* to the capturing
      // element: the row's own `onClick` never ran, so every entry in the schema canvas's menu did
      // nothing at all (verified in WKWebView, the engine Tauri renders in). It also cleared the
      // selection under the menu and armed a pan, so drifting a pixel while choosing slid the
      // diagram.
      //
      // Stopping here rather than in that one canvas, because any surface with pointer handlers can
      // reintroduce it and there are forty-odd menus in this app. Dismissal is unaffected:
      // `useDismissOnOutside` listens natively in the capture phase on `document`, which runs
      // before React dispatches anything.
      onPointerDown={(event) => event.stopPropagation()}
      onPointerUp={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()}
      // A right-click inside an open menu should close it, not open a second one over the first.
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      // Never taller than the window: a menu longer than a short window (a repository's, with its
      // seventeen entries, in an island or a main window sized down) was clamped to the top and
      // still ran off the bottom edge, its last entries out of reach. It scrolls instead; submenus
      // are portals of their own, so the scroll clips none of them.
      style={{ position: "fixed", left: pos.left, top: pos.top, maxHeight: "calc(100vh - 8px)" }}
      className="z-[9999] min-w-[172px] overflow-y-auto overscroll-contain rounded-lg border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] p-[5px] shadow-[var(--cf-shadow)]"
    >
      {heading && (
        <p className="px-2.5 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--cf-text-faint)]">
          {heading}
        </p>
      )}
      {searchPlaceholder && (
        <MenuSearch
          value={query}
          onChange={(value) => {
            setQuery(value);
            setSubmenu(null);
          }}
          placeholder={searchPlaceholder}
          onEnter={() => {
            const first = firstMatch(shown, query, (item) => !item.disabled && !item.children);
            if (!first) return;
            onClose();
            first.onClick();
          }}
        />
      )}
      <div className={searchPlaceholder ? "max-h-[min(300px,50vh)] overflow-y-auto overscroll-contain" : undefined}>
      {shown.map((item, i) => (
        <Fragment key={`${item.label}-${i}`}>
          {item.separated && i > 0 && <div className="my-1 h-px bg-[var(--cf-border)]" />}
          <button
            ref={item.children && submenu === i ? subItemRef : undefined}
            role="menuitem"
            disabled={item.disabled}
            aria-haspopup={item.children ? "menu" : undefined}
            aria-expanded={item.children ? submenu === i : undefined}
            // Hover opens it and hovering anything else closes it, which is how a menu bar behaves
            // everywhere — and it means the pointer never has to click twice to see a list. Click
            // opens it too, for the press that arrives before the hover has registered.
            onMouseEnter={() => setSubmenu(item.children ? i : null)}
            onFocus={() => setSubmenu(item.children ? i : null)}
            onClick={() => {
              if (item.children) {
                setSubmenu(i);
                return;
              }
              onClose();
              item.onClick();
            }}
            className={`flex w-full items-start gap-2.5 rounded-md px-2.5 py-[6px] text-left text-[13px] leading-snug disabled:opacity-50 ${
              item.disabled ? "cursor-default" : "hover:bg-[var(--cf-hover)]"
            } ${item.danger ? "text-[var(--cf-danger)]" : "text-[var(--cf-text)]"} ${
              submenu === i ? "bg-[var(--cf-hover)]" : ""
            }`}
          >
            {item.leading ??
              (item.icon && (
                // Only the loading glyph turns. Spinning every disabled icon made a menu's
                // unavailable entries (a revert blocked by local changes) look like work in progress.
                <item.icon
                  size={15}
                  className={`mt-[1px] shrink-0 opacity-70 ${item.icon === Loader2 ? "animate-spin" : ""}`}
                />
              ))}
            {/* Wraps. See the header: a menu entry you can only half-read is one you have
                to click to identify. */}
            <span className="min-w-0 flex-1 break-words">{item.label}</span>
            {item.children && (
              <ChevronRight size={13} className="mt-[2px] shrink-0 opacity-60" />
            )}
          </button>
          {item.children && submenu === i && (
            <Submenu
              items={item.children}
              searchPlaceholder={item.searchPlaceholder}
              parent={ref}
              row={subItemRef}
              boxRef={subRef}
              onPick={onClose}
            />
          )}
        </Fragment>
      ))}
      {searchPlaceholder && shown.length === 0 && <NoMatches />}
      </div>
    </div>,
    document.body,
  );
}

/**
 * The nested list a `children` entry opens.
 *
 * # Why it is its own portal rather than an absolutely-positioned child
 *
 * The parent menu is already a portal with `overflow` of its own and a `z-index` that the app's
 * other floating layers sit around. A child positioned inside it would be clipped by the parent's
 * padding box the moment the list is taller than the menu — which, for a project list, is the
 * ordinary case rather than the edge one.
 *
 * # Placement
 *
 * To the right of the parent by preference, flipping to its left when the window has no room —
 * a menu opened near the right edge would otherwise slide back over the words it belongs to. The
 * vertical start is the parent's own top, clamped so a long list never hangs off the bottom.
 *
 * Measured after mount and hidden until then, the same trick `ColorSwatchPicker` uses: the size is
 * only knowable once the list has rendered, and a frame at the wrong place is a visible jump.
 */
function Submenu({
  items,
  searchPlaceholder,
  parent,
  row,
  boxRef,
  onPick,
}: {
  items: MenuItem[];
  searchPlaceholder?: string;
  parent: React.RefObject<HTMLDivElement | null>;
  /** The entry this list hangs off, which is what it lines up with vertically. */
  row: React.RefObject<HTMLButtonElement | null>;
  /** Owned by the parent, which needs the node to count a press here as inside itself. */
  boxRef: React.RefObject<HTMLDivElement | null>;
  /** Closes the whole stack. A submenu entry is still an action on the thing that was clicked, so
   *  choosing one dismisses the parent too rather than leaving it standing over the result. */
  onPick: () => void;
}) {
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [query, setQuery] = useState("");
  const shown = searchPlaceholder ? filterItems(items, query) : items;

  useLayoutEffect(() => {
    const box = boxRef.current;
    const menu = parent.current;
    const entry = row.current;
    if (!box || !menu) return;
    const host = menu.getBoundingClientRect();
    const { width, height } = box.getBoundingClientRect();

    // Sideways off the *menu*, because that is the edge the list must clear.
    const right = host.right + 2;
    const left = right + width + 4 <= window.innerWidth ? right : host.left - width - 2;

    // Vertically off the *row*, because that is what the list belongs to. Anchoring it to the top
    // of the menu — which is what this did first — puts a list that opens from the fourth entry up
    // beside the first one, pointing at a line it has nothing to do with.
    //
    // `PANEL_INSET` backs out the panel's own padding and border so the submenu's first entry sits
    // on the same line as the row that opened it, rather than one step below it.
    const top = (entry ? entry.getBoundingClientRect().top : host.top) - PANEL_INSET;
    setPos({
      left: Math.max(4, left),
      top: Math.max(4, Math.min(top, window.innerHeight - height - 4)),
    });
  }, [parent, row, boxRef, items.length, shown.length]);

  return createPortal(
    <div
      ref={boxRef}
      role="menu"
      // The same guards the parent carries, and for the same reason — see its note on the press.
      onPointerDown={(event) => event.stopPropagation()}
      onPointerUp={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()}
      style={{
        position: "fixed",
        left: pos?.left ?? 0,
        top: pos?.top ?? 0,
        visibility: pos ? "visible" : "hidden",
      }}
      // `overscroll-contain`: the end of a long list is not a reason to start scrolling the page
      // under it.
      className={`z-[10000] min-w-[160px] rounded-lg border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] p-[5px] shadow-[var(--cf-shadow)] ${
        searchPlaceholder ? "" : "max-h-[60vh] overflow-y-auto overscroll-contain"
      }`}
    >
      {searchPlaceholder && (
        <MenuSearch
          value={query}
          onChange={setQuery}
          placeholder={searchPlaceholder}
          onEnter={() => {
            const first = firstMatch(shown, query, (item) => !item.disabled);
            if (!first) return;
            onPick();
            first.onClick();
          }}
        />
      )}
      <div className={searchPlaceholder ? "max-h-[min(300px,50vh)] overflow-y-auto overscroll-contain" : undefined}>
      {items.length > 0 && items.every((item) => item.swatch) ? (
        <div className="grid grid-cols-6 gap-1.5 p-1">
          {items.map((item, i) => (
            <button
              key={`${item.label}-${i}`}
              role="menuitem"
              title={item.label}
              aria-label={item.label}
              onClick={() => {
                onPick();
                item.onClick();
              }}
              style={{ background: item.swatch }}
              className={`h-6 w-6 rounded-full transition-transform hover:scale-110 ${
                item.checked ? "ring-2 ring-[var(--cf-text)] ring-offset-2 ring-offset-[var(--cf-surface-raised)]" : ""
              }`}
            />
          ))}
        </div>
      ) : items.length === 0 ? (
        // A verb with nothing to apply it to still has to say so: an empty box that opens and
        // shows nothing reads as a bug rather than as an answer.
        <p className="px-2.5 py-1.5 text-[13px] text-[var(--cf-text-muted)]">—</p>
      ) : shown.length === 0 ? (
        <NoMatches />
      ) : (
        shown.map((item, i) => (
          <button
            key={`${item.label}-${i}`}
            role="menuitem"
            disabled={item.disabled}
            onClick={() => {
              onPick();
              item.onClick();
            }}
            className={`flex w-full items-start gap-2.5 rounded-md px-2.5 py-[6px] text-left text-[13px] leading-snug disabled:opacity-50 ${
              item.disabled ? "cursor-default" : "hover:bg-[var(--cf-hover)]"
            } ${item.danger ? "text-[var(--cf-danger)]" : "text-[var(--cf-text)]"}`}
          >
            {item.leading ??
              (item.icon && <item.icon size={15} className="mt-[1px] shrink-0 opacity-70" />)}
            <span className="min-w-0 flex-1 break-words">{item.label}</span>
          </button>
        ))
      )}
      </div>
    </div>,
    document.body,
  );
}
