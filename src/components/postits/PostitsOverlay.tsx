import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useShallow } from "zustand/react/shallow";
import { Plus, StickyNote, Trash2, X } from "lucide-react";
import { iconButtonClass, Kbd } from "../common/Button";
import { useT } from "../../state/languageStore";
import { useFocusTrap } from "../../lib/useFocusTrap";
import { useShortcutHandlers } from "../../lib/shortcutHandlers";
import { useShortcutChord } from "../../lib/useShortcutHint";
import {
  layoutPostit,
  POSTIT_COLORS,
  POSTIT_MAX,
  POSTIT_MIN,
  toShare,
  usePostitsStore,
  type Postit,
} from "../../state/postitsStore";
import "./postits.css";

/**
 * «Pósits»: the sticky-note board laid over the whole main window. See `state/postitsStore` for what
 * it keeps and where (never anywhere the models can read).
 *
 * Built to stay smooth with the whole app still running underneath:
 *
 * - The app is dimmed, not blurred (see `postits.css`).
 * - Dragging and resizing write the note's `transform` / size straight to its element, once per
 *   frame, and tell the store only when the pointer lets go — React renders nothing while a note
 *   moves.
 * - Typing re-renders the one note being typed in: each note reads itself from the store, and the
 *   board only re-renders when a note is added or taken away.
 * - A resize of the window is folded into one update per frame. Notes keep their place as a share of
 *   the window, so the board follows the window instead of leaving notes past its edge.
 */

/** The window's size, updated at most once per frame while it is being resized. */
function useViewport(): { vw: number; vh: number } {
  const [size, setSize] = useState(() => ({ vw: window.innerWidth, vh: window.innerHeight }));
  useEffect(() => {
    let frame = 0;
    const onResize = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        setSize((prev) =>
          prev.vw === window.innerWidth && prev.vh === window.innerHeight
            ? prev
            : { vw: window.innerWidth, vh: window.innerHeight },
        );
      });
    };
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);
  return size;
}

/**
 * Where the title bar's pósits button is, so the board can draw it lit above the veil: pressed, and
 * the same button that put the board away — the one thing in the app not dimmed while the notes are
 * up. Re-read whenever the window changes size (the bar lays out again).
 */
function useTitleBarButton(vw: number, vh: number): DOMRect | null {
  const [rect, setRect] = useState<DOMRect | null>(null);
  useLayoutEffect(() => {
    const button = document.querySelector<HTMLElement>("[data-postits-button]");
    const next = button?.getBoundingClientRect() ?? null;
    setRect(next && next.width > 0 ? next : null);
  }, [vw, vh]);
  return rect;
}

export function PostitsOverlay({ closing }: { closing: boolean }) {
  const t = useT();
  const chordOf = useShortcutChord();
  const ref = useRef<HTMLDivElement>(null);
  useFocusTrap(ref, !closing);
  const ids = usePostitsStore(useShallow((s) => s.notes.map((note) => note.id)));
  const { vw, vh } = useViewport();
  const button = useTitleBarButton(vw, vh);

  // The notes arrive one after the other when the board opens — and only then: a note made later
  // simply appears.
  const [entering, setEntering] = useState(true);
  useEffect(() => {
    const timer = window.setTimeout(() => setEntering(false), 500);
    return () => window.clearTimeout(timer);
  }, []);

  const [undo, setUndo] = useState<{ note: Postit; index: number } | null>(null);
  useEffect(() => {
    if (!undo) return;
    const timer = window.setTimeout(() => setUndo(null), 5000);
    return () => window.clearTimeout(timer);
  }, [undo]);

  const create = useCallback((at?: { x: number; y: number }) => {
    usePostitsStore.getState().add(window.innerWidth, window.innerHeight, at);
  }, []);
  const remove = useCallback((id: string) => {
    const removed = usePostitsStore.getState().remove(id);
    // An empty note goes without ceremony; one with words in it can be brought back for a while.
    setUndo(removed && removed.note.text.trim() ? removed : null);
  }, []);
  const hide = useCallback(() => usePostitsStore.getState().hide(), []);

  useShortcutHandlers({ "postits.new": () => create() }, { root: ref, enabled: !closing });

  const count = ids.length;
  const newChord = chordOf("postits.new");

  return (
    <div
      ref={ref}
      role="dialog"
      aria-modal="true"
      aria-label={t("postits.title")}
      tabIndex={-1}
      data-shortcut-scope="postits"
      // ⌥⌘P closes the board it opened, from inside it too.
      data-shortcut-owner="postits.toggle"
      data-closing={closing ? "" : undefined}
      className="cf-postits-veil"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        hide();
      }}
      onDoubleClick={(event) => {
        if (event.target !== event.currentTarget) return;
        create({ x: event.clientX, y: event.clientY });
      }}
    >
      {button && (
        <button
          type="button"
          data-no-initial-focus
          aria-label={t("postits.close")}
          aria-pressed="true"
          onClick={hide}
          className={iconButtonClass({ active: true, className: "fixed z-[100002] ring-2 ring-[var(--cf-accent)]/40" })}
          style={{ left: button.left, top: button.top, width: button.width, height: button.height }}
        >
          <StickyNote size={15} />
        </button>
      )}

      <div className="fixed left-1/2 top-14 z-[100001] flex -translate-x-1/2 items-center gap-1 rounded-xl border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] p-[5px] text-[13px] text-[var(--cf-text)] shadow-[var(--cf-shadow-modal)]">
        <span className="flex items-center gap-2 pl-2 pr-2.5 font-semibold">
          <StickyNote size={15} aria-hidden />
          {t("postits.title")}
          <span className="font-normal text-[var(--cf-text-muted)]">
            {count === 1 ? t("postits.countOne") : t("postits.count", { n: count })}
          </span>
        </span>
        <span aria-hidden className="h-5 w-px bg-[var(--cf-border)]" />
        <button
          type="button"
          data-no-initial-focus
          onClick={() => create()}
          className="flex h-[30px] items-center gap-2 rounded-lg px-2.5 hover:bg-[var(--cf-hover)]"
        >
          <Plus size={14} aria-hidden />
          {t("postits.new")}
          {newChord && <Kbd>{newChord}</Kbd>}
        </button>
        <button
          type="button"
          data-no-initial-focus
          onClick={hide}
          className="flex h-[30px] items-center gap-2 rounded-lg px-2.5 hover:bg-[var(--cf-hover)]"
        >
          <X size={14} aria-hidden />
          {t("postits.close")}
          <Kbd>Esc</Kbd>
        </button>
      </div>

      {ids.map((id, index) => (
        <PostitCard key={id} id={id} vw={vw} vh={vh} delay={entering ? index * 28 : 0} onRemove={remove} />
      ))}

      {count === 0 && (
        <div className="pointer-events-none fixed inset-0 grid place-items-center">
          <div className="flex flex-col gap-1.5 text-center">
            <div className="text-[17px] font-semibold text-white/85">{t("postits.empty")}</div>
            <div className="text-[13px] text-white/65">{t("postits.emptyHint", { key: newChord ?? "" })}</div>
          </div>
        </div>
      )}

      {undo && (
        <div
          role="status"
          className="fixed bottom-14 left-1/2 z-[100001] flex -translate-x-1/2 items-center gap-3 rounded-[10px] border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] py-1.5 pl-3.5 pr-1.5 text-[13px] text-[var(--cf-text)] shadow-[var(--cf-shadow-modal)]"
        >
          {t("postits.deleted")}
          <button
            type="button"
            data-no-initial-focus
            onClick={() => {
              usePostitsStore.getState().restore(undo.note, undo.index);
              setUndo(null);
            }}
            className="h-7 rounded-md px-2.5 font-semibold text-[var(--cf-accent)] hover:bg-[var(--cf-hover)]"
          >
            {t("common.undo")}
          </button>
        </div>
      )}

      <div className="pointer-events-none fixed inset-x-0 bottom-4 px-6 text-center text-[12px] text-white/60">
        {t("postits.hint")}
      </div>
    </div>
  );
}

type Gesture =
  | { kind: "move"; pointer: number; sx: number; sy: number; x: number; y: number; w: number; h: number; nx: number; ny: number; moved: boolean }
  | { kind: "size"; pointer: number; sx: number; sy: number; x: number; y: number; w: number; h: number; nw: number; nh: number; moved: boolean };

const between = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
/** How far a press has to travel before it is a drag rather than a click. */
const SLOP = 3;

const PostitCard = memo(function PostitCard({
  id,
  vw,
  vh,
  delay,
  onRemove,
}: {
  id: string;
  vw: number;
  vh: number;
  delay: number;
  onRemove: (id: string) => void;
}) {
  const t = useT();
  const note = usePostitsStore((s) => s.notes.find((n) => n.id === id));
  const wantsFocus = usePostitsStore((s) => s.focusId === id);
  const boxRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const frame = useRef(0);

  useEffect(() => {
    if (!wantsFocus) return;
    textRef.current?.focus();
    usePostitsStore.getState().focused();
  }, [wantsFocus]);

  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  if (!note) return null;
  const box = layoutPostit(note, vw, vh);

  /** Writes the gesture's current state to the element — at most once a frame. */
  const paint = () => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const g = gesture.current;
      const el = boxRef.current;
      if (!g || !el) return;
      if (g.kind === "move") el.style.transform = `translate3d(${g.nx}px, ${g.ny}px, 0)`;
      else {
        el.style.width = `${g.nw}px`;
        el.style.height = `${g.nh}px`;
      }
    });
  };

  const begin = (event: ReactPointerEvent<HTMLElement>, kind: Gesture["kind"]) => {
    if (event.button !== 0) return;
    if ((event.target as Element).closest("button")) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    usePostitsStore.getState().front(id);
    const base = { pointer: event.pointerId, sx: event.clientX, sy: event.clientY, x: box.x, y: box.y, w: box.w, h: box.h, moved: false };
    gesture.current =
      kind === "move" ? { ...base, kind, nx: box.x, ny: box.y } : { ...base, kind, nw: box.w, nh: box.h };
  };

  const move = (event: ReactPointerEvent<HTMLElement>) => {
    const g = gesture.current;
    if (!g || g.pointer !== event.pointerId) return;
    const dx = event.clientX - g.sx;
    const dy = event.clientY - g.sy;
    if (!g.moved) {
      if (Math.abs(dx) < SLOP && Math.abs(dy) < SLOP) return;
      g.moved = true;
      boxRef.current?.classList.add("is-moving");
    }
    if (g.kind === "move") {
      g.nx = Math.round(between(g.x + dx, 8, Math.max(8, vw - g.w - 8)));
      g.ny = Math.round(between(g.y + dy, 8, Math.max(8, vh - g.h - 8)));
    } else {
      g.nw = Math.round(between(g.w + dx, POSTIT_MIN.w, Math.max(POSTIT_MIN.w, Math.min(POSTIT_MAX.w, vw - g.x - 8))));
      g.nh = Math.round(between(g.h + dy, POSTIT_MIN.h, Math.max(POSTIT_MIN.h, Math.min(POSTIT_MAX.h, vh - g.y - 8))));
    }
    paint();
  };

  const end = (event: ReactPointerEvent<HTMLElement>) => {
    const g = gesture.current;
    if (!g || g.pointer !== event.pointerId) return;
    gesture.current = null;
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    const el = boxRef.current;
    el?.classList.remove("is-moving");
    if (!g.moved) return;
    const store = usePostitsStore.getState();
    if (g.kind === "move") {
      const share = toShare(g.nx, g.ny, g.w, vw, vh);
      store.update(id, share);
      // What React is about to render, written now: should the share round back to the very place
      // React last drew, it would see nothing to change and leave the element where the pointer put it.
      const next = layoutPostit({ ...note, ...share }, vw, vh);
      if (el) el.style.transform = `translate3d(${next.x}px, ${next.y}px, 0)`;
    } else {
      store.update(id, { w: g.nw, h: g.nh, ...toShare(g.x, g.y, g.nw, vw, vh) });
    }
  };

  return (
    <div
      ref={boxRef}
      className="cf-postit"
      data-color={note.color}
      onPointerDown={() => usePostitsStore.getState().front(id)}
      style={{
        transform: `translate3d(${box.x}px, ${box.y}px, 0)`,
        width: box.w,
        height: box.h,
        zIndex: note.z,
      }}
    >
      <div className="cf-postit-paper" style={delay ? { animationDelay: `${delay}ms` } : undefined}>
        <div className="cf-postit-grab" onPointerDown={(e) => begin(e, "move")} onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
          <button
            type="button"
            data-no-initial-focus
            className="cf-postit-tool"
            aria-label={t("postits.changeColor")}
            title={t("postits.changeColor")}
            onClick={() => usePostitsStore.getState().update(id, { color: (note.color + 1) % POSTIT_COLORS })}
          >
            <span
              className="cf-postit-swatch block h-3 w-3 rounded-full"
              data-color={(note.color + 1) % POSTIT_COLORS}
              style={{ boxShadow: "0 0 0 1.5px currentColor" }}
            />
          </button>
          <span aria-hidden className="flex gap-[3px] opacity-35">
            <span className="h-1 w-1 rounded-full bg-current" />
            <span className="h-1 w-1 rounded-full bg-current" />
            <span className="h-1 w-1 rounded-full bg-current" />
          </span>
          <button
            type="button"
            data-no-initial-focus
            className="cf-postit-tool"
            aria-label={t("postits.delete")}
            title={t("postits.delete")}
            onClick={() => onRemove(id)}
          >
            <Trash2 size={14} aria-hidden />
          </button>
        </div>
        <textarea
          ref={textRef}
          data-no-initial-focus
          className="cf-postit-text"
          value={note.text}
          placeholder={t("postits.placeholder")}
          aria-label={t("postits.title")}
          spellCheck={false}
          onChange={(event) => usePostitsStore.getState().update(id, { text: event.target.value })}
        />
      </div>
      <span
        aria-hidden
        title={t("postits.resize")}
        className="cf-postit-size"
        onPointerDown={(e) => begin(e, "size")}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
          <path d="M13 7l-6 6M13 11l-2 2" />
        </svg>
      </span>
    </div>
  );
});
