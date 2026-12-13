import { useEffect, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import { motion, useReducedMotionConfig, type TargetAndTransition, type Transition } from "framer-motion";
import { X } from "lucide-react";
import type { NoticeAlign, NoticeEdge } from "../../state/noticePositionStore";
import { SPEED_FACTOR, type NoticeMotion, type NoticePieces, type NoticeSpeed } from "../../state/noticeAppearanceStore";
import type { ToastTone } from "./MorphToast";
import "./NoticeCard.css";

/**
 * The floating notices drawn from the user's pieces (Ajustes › Notificaciones › Apariencia), for the
 * toasts and the bell's cards alike — every shape but the goo card, which stays `MorphToast`.
 *
 * Each piece is a data attribute the stylesheet reads (`NoticeCard.css`), so any combination the user
 * builds is drawn without a case for it here. What no piece changes: nothing folds while it is on
 * screen, and a toast (one row, as wide as its words) never looks like a card (a block, with where it
 * came from), so the two read apart even when they share a corner.
 */

const GLYPH: Record<ToastTone, ReactNode> = {
  success: <path d="M20 6 9 17l-5-5" />,
  error: <path d="M12 7v6M12 17h.01M3.5 12a8.5 8.5 0 1 0 17 0 8.5 8.5 0 1 0-17 0" />,
  warning: <path d="M12 9v4M12 17h.01M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />,
  info: <path d="M12 11v6M12 7.5h.01" />,
  action: <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0" />,
};

function NoticeGlyph({ tone, size }: { tone: ToastTone; size: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.25"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {GLYPH[tone]}
    </svg>
  );
}

/* ---------------------------------- Motion ---------------------------------- */

/** «Normal» length of each motion's entrance, in ms; leaving takes 70 % of it. */
const ENTER_MS: Record<NoticeMotion, number> = { unfold: 340, slide: 280, side: 340, fade: 220, pop: 320, spring: 700, none: 0 };
const EASE_OUT = [0.22, 1, 0.36, 1] as const;

export interface MotionFrames {
  hidden: TargetAndTransition;
  shown: TargetAndTransition;
  enter: Transition;
  leave: Transition;
}

/**
 * Where a notice comes from and goes back to, per motion and per spot. It always moves toward the
 * edge its stack hangs from — rising from the bottom, dropping from the top, and for «Desde el
 * costado» sliding in from the side of the screen it sits on (from its edge when centred).
 * Exported for the tests.
 */
export function motionFrames(kind: NoticeMotion, speed: NoticeSpeed, edge: NoticeEdge, align: NoticeAlign, reduce: boolean): MotionFrames {
  const factor = SPEED_FACTOR[speed];
  // «Reducir movimiento»: whatever was chosen, a plain fade that does not travel.
  const effective: NoticeMotion = reduce && kind !== "none" ? "fade" : kind;
  const enterS = (ENTER_MS[effective] * factor) / 1000;
  const leave: Transition = effective === "none" ? { duration: 0 } : { duration: Math.max(0.15, enterS * 0.7), ease: "easeIn" };
  const dirY = edge === "bottom" ? 1 : -1;
  const dirX = align === "left" ? -1 : align === "right" ? 1 : 0;
  const ease: Transition = { duration: enterS, ease: EASE_OUT };
  switch (effective) {
    case "slide":
      return { hidden: { opacity: 0, y: 28 * dirY }, shown: { opacity: 1, y: 0 }, enter: ease, leave };
    case "side":
      return dirX
        ? { hidden: { opacity: 0, x: 90 * dirX }, shown: { opacity: 1, x: 0 }, enter: ease, leave }
        : { hidden: { opacity: 0, y: 28 * dirY }, shown: { opacity: 1, y: 0 }, enter: ease, leave };
    case "fade":
      return reduce
        ? { hidden: { opacity: 0 }, shown: { opacity: 1 }, enter: ease, leave }
        : { hidden: { opacity: 0, scale: 0.97 }, shown: { opacity: 1, scale: 1 }, enter: ease, leave };
    case "pop":
      return {
        hidden: { opacity: 0, scale: 0.8 },
        shown: { opacity: 1, scale: 1 },
        enter: { type: "spring", bounce: 0.4, duration: enterS },
        leave,
      };
    case "spring":
      return {
        hidden: { opacity: 0, y: 44 * dirY },
        shown: { opacity: 1, y: 0 },
        enter: { type: "spring", bounce: 0.55, duration: enterS },
        leave,
      };
    case "unfold":
      // Uncovered from the edge outward: the side touching the edge shows first.
      return {
        hidden: { opacity: 0, clipPath: edge === "bottom" ? "inset(100% 0% 0% 0%)" : "inset(0% 0% 100% 0%)" },
        shown: { opacity: 1, clipPath: "inset(0% 0% 0% 0%)" },
        enter: ease,
        leave,
      };
    case "none":
      return { hidden: { opacity: 0 }, shown: { opacity: 1 }, enter: { duration: 0 }, leave };
  }
}

/**
 * The box a notice moves in. With `collapse` it also grows from nothing and gives its room back, so
 * the rest of the stack slides instead of jumping; the goo card does that itself and goes without.
 * The stack keeps a leaving notice mounted for `LEAVE_MS`, longer than any motion here takes to leave.
 */
/** How far, or how fast, a notice has to be thrown sideways to be dismissed. */
const SWIPE_PX = 90;
const SWIPE_SPEED = 600;

/**
 * «Deslizar para cerrar»: a notice thrown sideways is dismissed; let go short of that and it springs
 * back. Off (`onSwipe` absent) it is a plain box, so text can be selected as before.
 */
export function SwipeBox({ onSwipe, children }: { onSwipe?: () => void; children: ReactNode }) {
  if (!onSwipe) return <>{children}</>;
  return (
    <motion.div
      drag="x"
      dragSnapToOrigin
      dragElastic={0.6}
      whileDrag={{ opacity: 0.7, cursor: "grabbing" }}
      onDragEnd={(_, info) => {
        if (Math.abs(info.offset.x) > SWIPE_PX || Math.abs(info.velocity.x) > SWIPE_SPEED) onSwipe();
      }}
      data-swipe="true"
    >
      {children}
    </motion.div>
  );
}

export function NoticeMotionBox({
  motion: kind,
  speed,
  edge,
  align,
  leaving,
  collapse,
  onSwipe,
  children,
}: {
  motion: NoticeMotion;
  speed: NoticeSpeed;
  edge: NoticeEdge;
  align: NoticeAlign;
  leaving: boolean;
  collapse: boolean;
  /** Set while «Deslizar para cerrar» is on. */
  onSwipe?: () => void;
  children: ReactNode;
}) {
  const reduce = useReducedMotionConfig() ?? false;
  const frames = motionFrames(kind, speed, edge, align, reduce);
  // Clipped only while the height moves: at rest the shadow and the hover ring may spill out.
  const [moving, setMoving] = useState(collapse);
  const inner = (
    <motion.div
      initial={frames.hidden}
      animate={leaving ? { ...frames.hidden, transition: frames.leave } : { ...frames.shown, transition: frames.enter }}
      style={{ transformOrigin: `${align === "left" ? "left" : align === "right" ? "right" : "center"} ${edge}` }}
    >
      <SwipeBox onSwipe={leaving ? undefined : onSwipe}>{children}</SwipeBox>
    </motion.div>
  );
  if (!collapse) return <div className="shrink-0">{inner}</div>;
  return (
    <motion.div
      className="shrink-0"
      initial={{ height: 0 }}
      animate={leaving ? { height: 0, transition: { ...frames.leave, delay: 0.05 } } : { height: "auto", transition: frames.enter.type === "spring" ? { duration: 0.28 * SPEED_FACTOR[speed], ease: EASE_OUT } : frames.enter }}
      onAnimationStart={() => setMoving(true)}
      onAnimationComplete={() => setMoving(leaving)}
      style={{ overflow: moving ? "hidden" : "visible" }}
    >
      {inner}
    </motion.div>
  );
}

/* --------------------------------- The card --------------------------------- */

export interface NoticeProgress {
  duration: number;
  /** The stack's clock is stopped (the pointer is on it): the line stops with it. */
  paused: boolean;
  /** Changes whenever the stack restarts the clock, which refills the line. */
  cycle: string;
}

export interface NoticeCardProps {
  /** A toast is one row as wide as its words; a card is a block that says where it came from. */
  kind: "toast" | "card";
  /** Its look, piece by piece (`shape` is always "card" here). */
  pieces: NoticePieces;
  tone: ToastTone;
  title: ReactNode;
  /** Under the title: a card's detail line, a toast's long message or raw detail. */
  body?: ReactNode;
  /** A card's source and workspace. */
  meta?: ReactNode;
  /** A card's buttons (below), or a toast's inline action (beside the title). */
  actions?: ReactNode;
  /** Before the ×: a toast's «Copiar detalle». */
  extra?: ReactNode;
  /** The time it arrived, beside a card's title. */
  when?: string;
  onDismiss?: () => void;
  closeLabel: string;
  /** Pressing the card (anywhere but its buttons) does this — goes to the thing, or runs the undo. */
  onActivate?: () => void;
  activateLabel?: string;
  urgent?: boolean;
  progress?: NoticeProgress | null;
  onHoverChange?: (hovering: boolean) => void;
}

export function NoticeCard({
  kind,
  pieces,
  tone,
  title,
  body,
  meta,
  actions,
  extra,
  when,
  onDismiss,
  closeLabel,
  onActivate,
  activateLabel,
  urgent = false,
  progress,
  onHoverChange,
}: NoticeCardProps) {
  // The card as a whole is the target for the pointer; the title is the keyboard's way in, so no
  // button ever sits inside another.
  const activate = (event: MouseEvent) => {
    if (!onActivate) return;
    if ((event.target as HTMLElement).closest("button, a, input, pre, [data-notice-select]")) return;
    onActivate();
  };
  const titleNode = onActivate ? (
    <button type="button" className="cf-notice-title cf-notice-title-btn" title={activateLabel} onClick={onActivate}>
      {title}
    </button>
  ) : (
    <span className="cf-notice-title">{title}</span>
  );
  const close = onDismiss ? (
    <button type="button" className="cf-notice-close" onClick={onDismiss} aria-label={closeLabel} title={closeLabel}>
      <X size={13} strokeWidth={2.25} />
    </button>
  ) : null;

  return (
    <div
      className="cf-notice"
      data-kind={kind}
      data-tone={tone}
      data-surface={pieces.surface}
      data-accent={pieces.accent}
      data-icon={pieces.icon}
      data-radius={pieces.radius}
      data-density={pieces.density}
      data-width={pieces.width}
      data-shadow={pieces.shadow}
      data-border={pieces.border ? "on" : "off"}
      data-title={pieces.titleTone ? "tone" : "text"}
      data-close={pieces.close}
      data-activatable={onActivate ? "true" : undefined}
      role={urgent ? "alert" : "status"}
      onClick={activate}
      onPointerEnter={() => onHoverChange?.(true)}
      onPointerLeave={() => onHoverChange?.(false)}
    >
      {kind === "toast" ? (
        <>
          <span className="cf-notice-row">
            {pieces.icon !== "none" && (
              <span className="cf-notice-icon">
                <NoticeGlyph tone={tone} size={16} />
              </span>
            )}
            {titleNode}
            {actions}
            {extra}
            {close}
          </span>
          {body && <span className="cf-notice-toast-body">{body}</span>}
        </>
      ) : (
        <span className="cf-notice-row">
          {pieces.icon !== "none" && (
            <span className="cf-notice-icon">
              <NoticeGlyph tone={tone} size={15} />
            </span>
          )}
          <span className="cf-notice-main">
            <span className="cf-notice-head">
              {titleNode}
              {when && pieces.time && <span className="cf-notice-when">{when}</span>}
            </span>
            {body && pieces.detail && <span className="cf-notice-detail">{body}</span>}
            {meta && <span className="cf-notice-meta">{meta}</span>}
            {actions && <span className="cf-notice-actions">{actions}</span>}
          </span>
          {extra}
          {close}
        </span>
      )}
      {progress && Number.isFinite(progress.duration) && <ProgressLine progress={progress} />}
    </div>
  );
}

/** How long it has left: a CSS animation the stack's clock pauses and restarts. */
function ProgressLine({ progress }: { progress: NoticeProgress }) {
  return (
    <span
      key={progress.cycle}
      aria-hidden
      className="cf-notice-progress"
      style={
        {
          animationDuration: `${progress.duration}ms`,
          animationPlayState: progress.paused ? "paused" : "running",
        } as CSSProperties
      }
    />
  );
}

/** How wide a notice of these pieces is drawn, for the edges that peek out behind it. */
export function noticeWidth(pieces: NoticePieces, kind: "toast" | "card", gooWidth: number): number {
  if (pieces.shape === "goo") return gooWidth;
  if (kind === "toast") return 260;
  return { narrow: 300, normal: 340, wide: 400 }[pieces.width];
}

/** A notice tucked behind the newest in «Mazo»: only its edge shows. Hovering opens the pile. */
export function NoticePeek({
  pieces,
  depth,
  edge,
  width,
  onHoverChange,
}: {
  pieces: NoticePieces;
  depth: 1 | 2;
  edge: NoticeEdge;
  width: number;
  onHoverChange?: (hovering: boolean) => void;
}) {
  return (
    <span
      aria-hidden
      className="cf-notice-peek"
      data-shape={pieces.shape}
      data-surface={pieces.shape === "card" ? pieces.surface : undefined}
      data-edge={edge}
      data-depth={depth}
      style={{ width: Math.round(width * (1 - 0.07 * depth)) }}
      onPointerEnter={() => onHoverChange?.(true)}
      onPointerLeave={() => onHoverChange?.(false)}
    />
  );
}

/**
 * Whether a «Mazo» pile is open: while the pointer is on any of its notices, and a moment after it
 * leaves — the gap between two cards is not the pointer leaving the pile.
 */
export function useDeckOpen(hovering: boolean): boolean {
  const [open, setOpen] = useState(hovering);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    window.clearTimeout(timer.current);
    if (hovering) setOpen(true);
    else timer.current = window.setTimeout(() => setOpen(false), 300);
    return () => window.clearTimeout(timer.current);
  }, [hovering]);
  return open;
}

interface DeckEntry<T> {
  key: string;
  item: T;
  leaving: boolean;
}

/**
 * Which notices of a stack are drawn while a «Mazo» pile is closed: the newest, plus anything waiting
 * on the user (never tucked away); the rest show as up to two edges behind them. A notice leaving is
 * drawn only if it was drawn a moment ago, so a hidden one does not pop out just to fade away.
 */
export function useDeckSelection<T>(entries: readonly DeckEntry<T>[], collapsed: boolean, pinned: (item: T) => boolean) {
  const lastShown = useRef<Set<string>>(new Set());
  if (!collapsed) {
    lastShown.current = new Set(entries.map((entry) => entry.key));
    return { shown: entries, behind: 0 };
  }
  let newest: string | null = null;
  for (const entry of entries) if (!entry.leaving && !pinned(entry.item)) newest = entry.key;
  const shown = entries.filter((entry) =>
    entry.leaving ? lastShown.current.has(entry.key) : pinned(entry.item) || entry.key === newest,
  );
  const behind = entries.filter((entry) => !entry.leaving && !shown.includes(entry)).length;
  lastShown.current = new Set(shown.map((entry) => entry.key));
  return { shown, behind };
}
