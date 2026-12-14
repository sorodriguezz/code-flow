import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { beginEdgeResize } from "../../lib/useEdgeSlide";
import { motionOff } from "../../lib/motion";

/** How long the release takes, in ms: the longer of the light fading out (`cf-seam-out`, 470ms)
 *  and the grip settling back (`cf-seam-grip-settle`, 540ms) in `index.css`. */
const RELEASE_MS = 540;
/** How far inside the seam's ends its tips stay, in px — half a tip and its glow. */
const TIP_INSET = 14;

/** How far the glow reaches along the seam before it has faded to nothing, in pixels. */
const GLOW_REACH = 60;

interface ResizeHandleProps {
  axis: "x" | "y";
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  onCommit: (value: number) => void;
  /**
   * Told when a drag starts and ends.
   *
   * For a panel whose size is animated. An open/close transition and a drag want opposite things
   * from the same property — one wants easing, the other wants the edge under the pointer — and
   * without knowing which is happening the panel eases toward every intermediate width and trails
   * the cursor by the whole duration.
   */
  onDragChange?: (dragging: boolean) => void;
  /** Set when the handle sits to the left/top of the panel it resizes, so dragging
   * toward the panel should still grow it (e.g. a panel anchored to the right edge). */
  invert?: boolean;
  /**
   * Draws nothing until the pointer is on it. For handles that divide *columns of a table* rather
   * than panes of a layout.
   *
   * The default styling is sized for a panel seam: a hairline the full height of the divider, plus
   * a 24px grip in the middle of it saying "this one drags". Down the side of a 600px panel that
   * grip is a small mark on a long line. In a 24px-tall column header it is the whole line — four
   * of them turn a row of labels into a barred table, and they end up heavier than the header text
   * they separate. Here the cursor is the affordance, and the seam only appears under the pointer.
   */
  quiet?: boolean;
  /**
   * No line at rest, glow and grip on approach. For a seam between the frame and a sheet: the sheet
   * already draws its own hairline, and a second one a pixel away read as a doubled edge.
   */
  seamless?: boolean;
  /**
   * How far before the seam's middle the grip sits, in pixels. For a seam with a control riding it
   * that is centred on a shorter box than the seam (a fold tab over a canvas with a strip under
   * it): the grip is centred on the control instead of peeking out of one end of it.
   */
  gripOffset?: number;
  /**
   * Dragged this far past `min`, the panel folds instead of stopping at its minimum: `onCollapse`
   * is called and the drag ends. Omit for a panel that only resizes.
   */
  collapseBeyond?: number;
  onCollapse?: () => void;
  /**
   * Writes a size straight onto the element being resized, for a seam whose owner is expensive to
   * render (the projects sidebar, the editor). With it, a drag never calls `onChange` on the way:
   * each frame's size goes to the DOM through this, and `onChange` is called once, with the size
   * the drag ended on, just before `onCommit`. Without it every frame was a store write and a
   * render of the whole owner — thousands of lines of component for one changed `width`.
   *
   * The owner's own inline size stays the source of truth: nothing renders it during the drag, so
   * nothing overwrites what this wrote, and the render after `onChange` writes the same number.
   */
  live?: (value: number) => void;
}

export function ResizeHandle({
  axis,
  value,
  min,
  max,
  onChange,
  onCommit,
  onDragChange,
  seamless = false,
  invert,
  quiet,
  gripOffset = 0,
  collapseBeyond,
  onCollapse,
  live,
}: ResizeHandleProps) {
  const valueRef = useRef(value);
  valueRef.current = value;
  const liveRef = useRef(live);
  liveRef.current = live;
  /** The size a `live` drag has on screen now — `value` does not move until it ends. */
  const shown = useRef<number | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const dragStart = useRef<{ pos: number; value: number } | null>(null);
  /** Where the pointer is *along* the seam, in pixels from its start. `null` when it isn't on it. */
  const [glow, setGlow] = useState<number | null>(null);
  /**
   * The press animation (user's pick, 2026-12-12: ignition + pulses + arrows, no ring). Set once on
   * pointer-down and once on release — two renders of this small component per drag, never one per
   * frame. Everything it draws moves by `scale`, `translate` and `opacity` from CSS keyframes
   * (`.cf-seam-*` in `index.css`): nothing is laid out again and nothing is repainted per frame.
   * `n` keys the elements, so a second press restarts the animation instead of finding it finished.
   */
  const [press, setPress] = useState<{ at: number; n: number } | null>(null);
  const [released, setReleased] = useState<{ at: number; n: number } | null>(null);
  /** Which way the drag last moved along the axis: −1 left/up, 1 right/down, 0 not yet. Changes
   *  only when the direction flips, so it re-renders on a reversal, not on every movement. */
  const [dir, setDir] = useState(0);
  const pressRef = useRef<{ at: number; n: number } | null>(null);
  const pressSeq = useRef(0);
  const lastPos = useRef(0);
  const dirRef = useRef(0);
  const releaseTimer = useRef(0);
  /**
   * The newest pointer reading, applied once per frame.
   *
   * A trackpad or a 120 Hz display delivers pointer events faster than frames, and each one used to
   * set a width — a store write, a render and a relayout of both panels — of which the screen showed
   * one in two at best. The rest was main-thread work the next frame had to wait behind, which is
   * what made a drag trail the pointer (user report, 2026-11-18).
   */
  const pending = useRef<{ glow: number; value: number | null } | null>(null);
  const frame = useRef(0);
  /**
   * Lands the edge this drag is moving. While it is held, a terminal beside the seam does not fit
   * itself to each frame's width: a fit is a reflow of its whole scrollback and a resize of its
   * pty, which a shell or an agent's TUI answers by redrawing its screen. It fits once, to the size
   * the drag ends on (`edgeMoving` in `useEdgeSlide`, the same wait the sliding panels ask for).
   */
  const land = useRef<(() => void) | null>(null);
  const endDrag = () => {
    delete document.documentElement.dataset.cfResizing;
    land.current?.();
    land.current = null;
  };
  useEffect(() => () => {
    cancelAnimationFrame(frame.current);
    window.clearTimeout(releaseTimer.current);
    endDrag();
  }, []);

  /** Lights the seam from where it was grabbed. Not for `quiet` column dividers, and not when the
   *  motion level is off (which the system's reduce-motion setting forces). */
  const ignite = (at: number, pos: number) => {
    lastPos.current = pos;
    dirRef.current = 0;
    if (quiet || motionOff()) return;
    window.clearTimeout(releaseTimer.current);
    const next = { at, n: ++pressSeq.current };
    pressRef.current = next;
    setReleased(null);
    setDir(0);
    setPress(next);
  };
  /** Puts the light out: the lit seam fades, the grip settles back. */
  const extinguish = () => {
    const was = pressRef.current;
    if (!was) return;
    pressRef.current = null;
    setPress(null);
    setReleased(was);
    window.clearTimeout(releaseTimer.current);
    releaseTimer.current = window.setTimeout(() => setReleased(null), RELEASE_MS);
  };

  /**
   * The tips ride the seam from `document.body`, at the pointer, placed each frame of the press.
   *
   * Drawn inside the seam, a tip on the far side of one that is the first thing in a clipping box
   * (the assistant's panel, whose wrapper is `overflow-hidden`) was cut off (user report,
   * 2026-12-14). Placed by frame rather than by render because the seam moves with the drag, and a
   * `live` drag moves it without rendering this. Along the seam they follow the pointer, kept a
   * little inside its ends so a tip never hangs past them.
   */
  const rootRef = useRef<HTMLDivElement>(null);
  const tipsRef = useRef<HTMLSpanElement>(null);
  /** Where the pointer is along the seam, from its start — read by the frame loop, never rendered. */
  const alongRef = useRef(0);
  useLayoutEffect(() => {
    if (!press) return;
    let raf = 0;
    const place = () => {
      const root = rootRef.current;
      const tips = tipsRef.current;
      if (root && tips) {
        const r = root.getBoundingClientRect();
        const length = axis === "x" ? r.height : r.width;
        const along = Math.max(TIP_INSET, Math.min(length - TIP_INSET, alongRef.current));
        tips.style.left = `${axis === "x" ? r.left + r.width / 2 : r.left + along}px`;
        tips.style.top = `${axis === "x" ? r.top + along : r.top + r.height / 2}px`;
      }
      raf = requestAnimationFrame(place);
    };
    place();
    return () => cancelAnimationFrame(raf);
  }, [press, axis]);

  const posOf = (e: React.PointerEvent) => (axis === "x" ? e.clientX : e.clientY);

  const glowOf = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const along = axis === "x" ? e.clientY - rect.top : e.clientX - rect.left;
    alongRef.current = along;
    return along;
  };
  const trackGlow = (e: React.PointerEvent<HTMLDivElement>) => setGlow(glowOf(e));

  const flush = () => {
    frame.current = 0;
    const next = pending.current;
    pending.current = null;
    if (!next) return;
    setGlow(next.glow);
    if (next.value === null) return;
    if (liveRef.current) {
      if (next.value === (shown.current ?? valueRef.current)) return;
      shown.current = next.value;
      liveRef.current(next.value);
    } else if (next.value !== valueRef.current) {
      onChangeRef.current(next.value);
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStart.current = { pos: posOf(e), value: valueRef.current };
    // The whole window drags with the seam: its cursor everywhere, no transitions easing what is
    // being relaid out every frame, no text selected along the way (`index.css`).
    document.documentElement.dataset.cfResizing = axis;
    land.current?.();
    land.current = beginEdgeResize();
    onDragChange?.(true);
    ignite(glowOf(e), posOf(e));
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    // Tracked whether or not a drag is under way: the pointer is captured while dragging, so this
    // stays the only source of truth for where the glow belongs even once the pointer has left.
    let value: number | null = null;
    if (dragStart.current) {
      const pos = posOf(e);
      const step = Math.sign(pos - lastPos.current);
      lastPos.current = pos;
      if (step !== 0 && step !== dirRef.current && pressRef.current) {
        dirRef.current = step;
        setDir(step);
      }
      let delta = pos - dragStart.current.pos;
      if (invert) delta = -delta;
      const raw = dragStart.current.value + delta;
      if (onCollapse && collapseBeyond !== undefined && raw < min - collapseBeyond) {
        // Past the fold point: the drag is over and the panel folds. The width it had stays
        // committed, so unfolding restores a usable size rather than the minimum.
        cancelAnimationFrame(frame.current);
        frame.current = 0;
        pending.current = null;
        dragStart.current = null;
        e.currentTarget.releasePointerCapture?.(e.pointerId);
        // What `live` wrote goes back to the size the owner still holds, which is the one it renders.
        if (shown.current !== null) liveRef.current?.(valueRef.current);
        shown.current = null;
        endDrag();
        onDragChange?.(false);
        setGlow(null);
        extinguish();
        onCollapse();
        return;
      }
      value = Math.min(max, Math.max(min, raw));
    }
    pending.current = { glow: glowOf(e), value };
    if (!frame.current) frame.current = requestAnimationFrame(flush);
  };

  const handlePointerUp = () => {
    if (!dragStart.current) return;
    // The last reading lands now rather than a frame after the commit.
    const last = pending.current?.value ?? null;
    cancelAnimationFrame(frame.current);
    flush();
    dragStart.current = null;
    onDragChange?.(false);
    const landed = last ?? shown.current ?? valueRef.current;
    // A `live` drag reaches its owner here, once.
    if (shown.current !== null && landed !== valueRef.current) onChangeRef.current(landed);
    shown.current = null;
    onCommit(landed);
    // After the commit, so what waited for the edge measures the size it landed on.
    endDrag();
    extinguish();
  };

  const lit = press ?? released;

  return (
    // The seam *is* the element: one pixel of layout, drawn in the border colour so the edge reads
    // as one of the app's own dividers rather than as new chrome. It used to be 6px wide with the
    // line centred inside it, which meant every divider in the app also spent five pixels of
    // background — visible as a gap once the panels went flush. The grab area below gets those
    // pixels back without taking any layout.
    //
    // `z-[15]` puts the whole handle — seam, glow, grip and grab area — above panel *content* and
    // below the app's floating chrome. The parts that make the seam legible overhang the panels
    // either side by a pixel or two, and a grid's own sticky headers and pinned gutter carry
    // z-indexes of their own; without a layer here the table paints its background over the grip
    // and the divider comes out half-drawn wherever a panel happens to be scrolled. The tiers this
    // sits between: panel content (up to `z-10`) < this < menus (`z-20`) < dialogs (`z-40`+).
    <div
      ref={rootRef}
      role="separator"
      aria-orientation={axis === "x" ? "vertical" : "horizontal"}
      className={`group relative z-[15] shrink-0 select-none ${
        // One pixel is the floor for the *layout* — anything less and the panels stop being flush
        // against a real edge — so the line is thinned by weight rather than by width: the border
        // colour at 60% reads as a hairline between two panes instead of a drawn rule.
        quiet || seamless ? "" : "bg-[var(--cf-border)]/60"
      } ${axis === "x" ? "w-px" : "h-px"}`}
    >
      {/* The grab area: wider than the line, centred on it, and overlapping the panels either side.
          A one-pixel target would be unusable, so the pointer gets nine pixels while the layout
          keeps one. Absolutely positioned, so it costs no width; it needs no layer of its own —
          hit-testing follows paint order, and the root's `z-[15]` already lifts it over the halves
          of the panels it reaches into. */}
      <div
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        // A drag the system took away (a gesture, the window losing focus) ends like one let go.
        onPointerCancel={handlePointerUp}
        onPointerEnter={trackGlow}
        // Not while dragging: the pointer leaves the handle the moment the drag outruns it, and the
        // glow going out mid-drag would read as having lost the seam.
        onPointerLeave={() => {
          if (dragStart.current !== null) return;
          // A reading still waiting for its frame would light the seam again after this.
          cancelAnimationFrame(frame.current);
          frame.current = 0;
          pending.current = null;
          setGlow(null);
        }}
        className={`absolute ${
          axis === "x"
            ? "inset-y-0 -left-1 -right-1 cursor-col-resize"
            : "inset-x-0 -top-1 -bottom-1 cursor-row-resize"
        }`}
      />

      {/* The glow: the seam lit under the pointer and fading out along its own length.

          Lighting the whole of a six-hundred-pixel divider to say "you are near the top of this one"
          is both more than the answer needs and less precise than it looks — the eye is told the
          seam is live but not *where* it was grabbed. Lighting the stretch around the pointer says
          both at once, and the fade keeps it from reading as a second, shorter divider on top of the
          first. Painted as a gradient on the 1px line rather than through a mask: one element, no
          vendor prefixes. */}
      {!quiet && glow !== null && (
        <span
          aria-hidden
          className={`pointer-events-none absolute ${
            axis === "x"
              ? "inset-y-0 left-1/2 w-px -translate-x-1/2"
              : "inset-x-0 top-1/2 h-px -translate-y-1/2"
          }`}
          style={{
            backgroundImage: `linear-gradient(${
              axis === "x" ? "to bottom" : "to right"
            }, transparent ${glow - GLOW_REACH}px, var(--cf-accent) ${glow}px, transparent ${
              glow + GLOW_REACH
            }px)`,
          }}
        />
      )}

      {/* The press: the seam lights from the point it was grabbed towards both ends, with a pulse
          running ahead of the light each way. On release the light fades out. */}
      {lit && (
        <span
          key={(press ? "p" : "r") + lit.n}
          aria-hidden
          data-axis={axis}
          className={`cf-seam-fx ${press ? "" : "cf-seam-fx-out"}`}
          style={{ "--cf-seam-at": `${lit.at}px` } as CSSProperties}
        >
          <span className="cf-seam-halo" />
          <span className="cf-seam-core" />
          {press && (
            <>
              <span className="cf-seam-pulse cf-seam-pulse-a" />
              <span className="cf-seam-pulse cf-seam-pulse-b" />
            </>
          )}
        </span>
      )}

      {/* The way the drag goes: two faint tips at the pointer when it is pressed, then one, lit, on
          the side it is heading for, crossing over when it turns back. Turned a quarter on a
          horizontal seam, so they point up and down. In `document.body`, placed by `rootRef` each
          frame — see `tipsRef`. */}
      {press &&
        createPortal(
          <span ref={tipsRef} aria-hidden data-axis={axis} data-dir={dir} className="cf-seam-tips">
            <ChevronLeft size={14} strokeWidth={2.6} className="cf-seam-tip-pre cf-seam-tip-pre-a" />
            <ChevronRight size={14} strokeWidth={2.6} className="cf-seam-tip-pre cf-seam-tip-pre-b" />
            <ChevronRight size={14} strokeWidth={2.6} className="cf-seam-tip" />
          </span>,
          document.body,
        )}

      {/* The grip. A line alone says "two panes meet here", not "and you can drag it" — this is
          the part that says the seam is a control.

          At rest it only has to be *findable*, not read: two pixels at a fifth of the muted text
          colour, which on a long divider is a faint tick you notice when you go looking for it and
          not a handle bolted to the panel. The weight it needs to be grabbed comes from the hover
          state — that is where it goes accent — so paying for it at rest, on every seam in the
          window at once, buys nothing. */}
      {!quiet && (
        <span
          aria-hidden
          style={gripOffset ? { [axis === "x" ? "top" : "left"]: `calc(50% - ${gripOffset}px)` } : undefined}
          data-axis={axis}
          className={`pointer-events-none absolute rounded-full bg-[var(--cf-text-muted)]/20 transition-colors group-hover:bg-[var(--cf-accent-fill)] group-active:bg-[var(--cf-accent-fill)] ${
            press ? "cf-seam-grip-stretch" : released ? "cf-seam-grip-settle" : ""
          } ${
            axis === "x"
              ? "left-1/2 top-1/2 h-5 w-[2px] -translate-x-1/2 -translate-y-1/2"
              : "left-1/2 top-1/2 h-[2px] w-5 -translate-x-1/2 -translate-y-1/2"
          }`}
        />
      )}

    </div>
  );
}
