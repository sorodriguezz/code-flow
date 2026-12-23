import { useLayoutEffect, useRef, useState } from "react";
import { ArrowDown } from "lucide-react";
import { useT } from "../../state/languageStore";

/** How far from the bottom still counts as "reading the newest", for following a reply as it lands. */
const STICK_PX = 48;

/**
 * How a panel chat's transcript scrolls — one rule for the repository chat and the workspace chat.
 *
 * - **It opens on the newest turn, and follows the reply only while the reader is at the bottom.**
 *   Coming back to the tab lands on the newest turn too, wherever it was left: a hidden tab cannot
 *   be scrolled, so a reply that landed meanwhile was "followed" by a scroll that did nothing.
 * - **Reading back is left alone**, with a round ↓ for the way down that carries a dot once
 *   something landed below.
 * - **A size changing under a reader at the bottom keeps the newest in view**: the queue strip and
 *   the attachments grow the composer, a code block coloured or an image decoded after the render
 *   grows the turns — neither touches anything the store-driven effects watch.
 *
 * `pulse` is whatever changes when the transcript grows (message count, streamed length, sending).
 */
export function useChatScroll({ conversationId, active, pulse }: { conversationId: string; active: boolean; pulse: readonly unknown[] }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const [newBelow, setNewBelow] = useState(false);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_PX;
    setShowJump(!atBottom.current);
    if (atBottom.current) setNewBelow(false);
  };
  /** `smooth` for the button — a jump the eye can follow — and instant for following a reply. */
  const toBottom = (smooth = false) => {
    const el = scrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
    atBottom.current = true;
    setShowJump(false);
    setNewBelow(false);
  };

  // In the commit that shows the tab, so the first frame on screen is already the newest.
  useLayoutEffect(() => {
    if (active) toBottom();
    // `toBottom` only touches refs and state setters, none of which change between renders.
  }, [conversationId, active]);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    // Measured again for a transcript that got shorter (going back to a point): with nothing left
    // below, there is nothing to jump to.
    if (atBottom.current || (el && el.scrollHeight - el.scrollTop - el.clientHeight < STICK_PX)) toBottom();
    else {
      setShowJump(true);
      setNewBelow(true);
    }
  }, pulse);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const content = contentRef.current;
    if (!el || !content || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      // A hidden tab measures nothing; the effect above lands it when it is shown.
      if (atBottom.current && el.clientHeight > 0) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  return { scrollRef, contentRef, onScroll, toBottom, showJump, newBelow };
}

/**
 * The round ↓ above the composer, with a dot when something landed below while reading above.
 * While the chat is answering (`working`) the arrow gives way to three moving dots, so a reader
 * scrolled up sees the reply is still being written; a click still goes down to it.
 */
export function JumpToLatest({
  show,
  newBelow,
  working = false,
  onJump,
}: {
  show: boolean;
  newBelow: boolean;
  working?: boolean;
  onJump: () => void;
}) {
  const t = useT();
  if (!show) return null;
  const label = working ? t("chat.jumpToLatestWorking") : newBelow ? t("chat.jumpToLatestNew") : t("chat.jumpToLatest");
  return (
    <button
      type="button"
      onClick={onJump}
      title={label}
      aria-label={label}
      className={`absolute bottom-full left-1/2 z-10 mb-2 flex h-8 -translate-x-1/2 items-center justify-center rounded-full border border-[var(--cf-border)] cf-jump-latest text-[var(--cf-text)] shadow-[var(--cf-shadow)] transition-colors ${
        working ? "px-3" : "w-8"
      }`}
    >
      {working ? (
        <span aria-hidden className="flex items-center gap-[3px]">
          {[0, 1, 2].map((i) => (
            <span
              key={i}
              className="cf-bounce-dot h-1 w-1 rounded-full bg-[var(--cf-accent-fill)]"
              style={{ animationDelay: `${i * 0.15}s` }}
            />
          ))}
        </span>
      ) : (
        <>
          <ArrowDown size={15} />
          {newBelow && <span aria-hidden className="absolute right-0.5 top-0.5 h-2 w-2 rounded-full bg-[var(--cf-accent-fill)]" />}
        </>
      )}
    </button>
  );
}
