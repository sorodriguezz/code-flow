import {
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { ChevronDown, Pin, Trash2 } from "lucide-react";
import { iconButtonClass } from "../common/Button";
import { useT } from "../../state/languageStore";
import { useClipboardHistoryStore } from "../../state/clipboardHistoryStore";
import { pushErrorToast, pushInfoToast } from "../../state/toastStore";
import { useShortcutHint } from "../../lib/useShortcutHint";
import {
  clipboardHistoryClear,
  clipboardHistoryPin,
  clipboardHistoryRemove,
  type ClipItem,
} from "../../lib/tauri/clipboardHistoryCommands";
import {
  ago,
  deliver,
  firstLine,
  KIND_COLOR,
  KIND_LABEL,
  leaving,
  MONO_KINDS,
} from "../../lib/clipboardHistory";

/** How far the pointer travels before a press on a card is a drag rather than a click. */
const DRAG_PX = 5;

/** Ticks the clock the cards read their age from: every second while a secret counts down, every
 *  half minute otherwise. */
function useNow(fast: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(
      () => setNow(Date.now()),
      fast ? 1000 : 30_000,
    );
    return () => window.clearInterval(timer);
  }, [fast]);
  return now;
}

/**
 * «Portapapeles»: the last ten things copied, in a strip above the status bar. A flex child of the
 * window's column, not a layer, so it pushes the work up instead of covering the composer or the
 * editor's last lines.
 *
 * Click a card to put it back on the clipboard; drag it onto a chat or a terminal to attach a picture
 * or a file, or onto any field, the editor or a terminal to type a text there (`deliver`). No
 * settings: ten, the eleventh pushes out the oldest that is not pinned.
 */
export function ClipboardTray() {
  const open = useClipboardHistoryStore((s) => s.trayOpen);
  if (!open) return null;
  return <Tray />;
}

function Tray() {
  const t = useT();
  const hint = useShortcutHint();
  const items = useClipboardHistoryStore((s) => s.items);
  const now = useNow(items.some((item) => item.kind === "secret"));
  const pinned = items.filter((item) => item.pinned).length;
  const next = leaving(items);
  const [drag, setDrag] = useState<{
    item: ClipItem;
    x: number;
    y: number;
  } | null>(null);

  const fail = (error: unknown) => pushErrorToast(String(error));
  const clear = () => void clipboardHistoryClear().catch(fail);

  return (
    <section
      data-clipboard-tray
      aria-label={t("clip.title")}
      className="relative flex shrink-0 flex-col border-t border-[var(--cf-border)] bg-[var(--cf-surface)]"
    >
      <header className="flex h-7 items-center gap-3 px-3 text-[11px]">
        <span className="font-medium text-[var(--cf-text)]">
          {t("clip.title")}
        </span>
        <span className="text-[var(--cf-text-faint)]">
          · {t("clip.lastTen")}
        </span>
        <span
          className="flex items-center gap-0.5"
          aria-label={t("clip.slots", { n: items.length })}
          title={t("clip.slots", { n: items.length })}
        >
          {Array.from({ length: 10 }, (_, i) => (
            <span
              key={i}
              className="h-1.5 w-2.5 rounded-sm"
              style={{
                background:
                  i < pinned
                    ? "var(--cf-accent)"
                    : i < items.length
                      ? "var(--cf-text-muted)"
                      : "var(--cf-border)",
              }}
            />
          ))}
        </span>
        {next && (
          <span className="min-w-0 truncate text-[var(--cf-text-faint)]">
            {t("clip.nextOut")}{" "}
            <span className="text-[var(--cf-text-muted)]">
              {firstLine(next) || t(KIND_LABEL[next.kind])}
            </span>
          </span>
        )}
        <div className="flex-1" />
        {items.length > pinned && (
          <button
            type="button"
            onClick={clear}
            className="rounded px-2 py-0.5 text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
          >
            {t("clip.clear")}
          </button>
        )}
        <button
          type="button"
          aria-label={t("clip.close")}
          title={hint("clipboard.quickPaste", t("clip.close"))}
          onClick={() => useClipboardHistoryStore.getState().setTray(false)}
          className={iconButtonClass({
            size: "sm",
            className:
              "text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]",
          })}
        >
          <ChevronDown size={14} />
        </button>
      </header>
      {items.length === 0 ? (
        <p className="px-3 pb-2 text-[11px] text-[var(--cf-text-faint)]">
          {t("clip.empty")}
        </p>
      ) : (
        <ol className="flex gap-1.5 overflow-x-auto px-3 pb-2">
          {items.map((item, index) => (
            <Card
              key={item.id}
              item={item}
              index={index}
              now={now}
              dragging={drag?.item.id === item.id}
              onDrag={(x, y) => setDrag(x < 0 ? null : { item, x, y })}
            />
          ))}
        </ol>
      )}
      {drag && (
        <div
          aria-hidden
          className="pointer-events-none fixed z-[90] max-w-[220px] truncate rounded-md border border-[var(--cf-accent-line)] bg-[var(--cf-surface-raised)] px-2 py-1 text-xs text-[var(--cf-text)] shadow-[var(--cf-shadow-lift)]"
          style={{ left: drag.x + 12, top: drag.y + 12 }}
        >
          {firstLine(drag.item) || t(KIND_LABEL[drag.item.kind])}
        </div>
      )}
    </section>
  );
}

/** What a delivery says, when it says anything: typed text speaks for itself. */
export function announce(
  result: Awaited<ReturnType<typeof deliver>>,
  t: ReturnType<typeof useT>,
) {
  if (result === "copied") pushInfoToast(t("clip.toast.copied"));
  else if (result === "attached") pushInfoToast(t("clip.toast.attached"));
  else if (result === "refused") pushInfoToast(t("clip.toast.secret"));
}

function Card({
  item,
  index,
  now,
  dragging,
  onDrag,
}: {
  item: ClipItem;
  index: number;
  now: number;
  dragging: boolean;
  /** The pointer while dragging; `(-1, -1)` when the drag ends. */
  onDrag: (x: number, y: number) => void;
}) {
  const t = useT();
  const press = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const when = ago(item.at, now);
  const secret = item.kind === "secret";
  const left =
    secret && item.expiresAt
      ? Math.max(0, Math.ceil((item.expiresAt - now) / 1000))
      : null;
  const fail = (error: unknown) => pushErrorToast(String(error));

  const endDrag = () => {
    document.body.classList.remove("cf-dragging");
    onDrag(-1, -1);
  };
  // Leaving the window mid-drag (⌘Tab) ends it, or the whole app keeps the grabbing hand.
  useEffect(() => {
    const cancel = () => {
      if (!press.current?.moved) return;
      press.current = null;
      endDrag();
    };
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("blur", cancel);
      document.body.classList.remove("cf-dragging");
    };
  }, []);

  const onPointerDown = (event: ReactPointerEvent<HTMLLIElement>) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest("button"))
      return;
    // No text selection from a press on a card: without this the press starts one, and the drag
    // that follows sweeps it across the whole window. It also keeps the focus where it was, which
    // is where a click's copy is meant to be pasted.
    event.preventDefault();
    press.current = { x: event.clientX, y: event.clientY, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLLIElement>) => {
    const p = press.current;
    if (!p || secret) return;
    if (
      !p.moved &&
      Math.hypot(event.clientX - p.x, event.clientY - p.y) < DRAG_PX
    )
      return;
    if (!p.moved) {
      p.moved = true;
      // The closed hand everywhere and no selection anywhere while it lasts — the same class the
      // explorer and the tab strip drag with (`index.css`), which also beats Monaco's own rules.
      document.body.classList.add("cf-dragging");
      window.getSelection()?.removeAllRanges();
    }
    onDrag(event.clientX, event.clientY);
  };
  const onPointerUp = (event: ReactPointerEvent<HTMLLIElement>) => {
    const p = press.current;
    press.current = null;
    if (!p) return;
    if (!p.moved) {
      void deliver(item, null).then((result) => announce(result, t), fail);
      return;
    }
    endDrag();
    // The card holds the pointer capture, so the event's target is the card: ask the page what is
    // under the pointer instead.
    const under = document.elementFromPoint(event.clientX, event.clientY);
    if (under?.closest("[data-clipboard-tray]")) return;
    void deliver(item, under).then((result) => announce(result, t), fail);
  };

  return (
    <li
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => {
        press.current = null;
        endDrag();
      }}
      title={`${item.image ? `${item.image.width}×${item.image.height}` : t("clip.chars", { n: item.chars })} · ${secret ? t("clip.secretHint") : t("clip.cardHint")}`}
      className={`group flex w-[168px] shrink-0 cursor-grab select-none flex-col rounded-md border bg-[var(--cf-surface-raised)] transition-colors active:cursor-grabbing ${
        item.pinned
          ? "border-[var(--cf-accent-line)]"
          : "border-[var(--cf-border)] hover:border-[var(--cf-border-strong)]"
      } ${dragging ? "opacity-50" : ""}`}
    >
      {/* One row on top, two lines of preview under it, nothing else: the strip stays about as tall
          as the status bar is wide (user, 2026-12-15). The size and the count of characters live in
          the tooltip; pin and remove show on hover where the age is. */}
      <div className="flex h-5 items-center gap-1.5 px-2 pt-1 text-[10px]">
        <span className="font-mono text-[var(--cf-text-faint)]">
          {index === 9 ? 0 : index + 1}
        </span>
        <span className="font-medium" style={{ color: KIND_COLOR[item.kind] }}>
          {t(KIND_LABEL[item.kind])}
        </span>
        {item.source && (
          <span className="min-w-0 truncate text-[var(--cf-text-faint)]">
            · {item.source}
          </span>
        )}
        <span className="ml-auto shrink-0 text-[var(--cf-text-faint)] group-hover:hidden">
          {item.pinned ? (
            <Pin size={10} className="text-[var(--cf-accent)]" />
          ) : (
            t(when.key, { n: when.n })
          )}
        </span>
        <span className="ml-auto hidden shrink-0 items-center group-hover:flex">
          {!secret && (
            <button
              type="button"
              aria-label={item.pinned ? t("clip.unpin") : t("clip.pin")}
              aria-pressed={item.pinned}
              title={item.pinned ? t("clip.unpin") : t("clip.pin")}
              onClick={() =>
                void clipboardHistoryPin(item.id, !item.pinned).catch(fail)
              }
              className={`flex h-4 w-4 items-center justify-center rounded hover:bg-[var(--cf-hover)] ${
                item.pinned
                  ? "text-[var(--cf-accent)]"
                  : "text-[var(--cf-text-faint)] hover:text-[var(--cf-text)]"
              }`}
            >
              <Pin size={10} />
            </button>
          )}
          <button
            type="button"
            aria-label={t("clip.remove")}
            title={t("clip.remove")}
            onClick={() => void clipboardHistoryRemove(item.id).catch(fail)}
            className="flex h-4 w-4 items-center justify-center rounded text-[var(--cf-text-faint)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-danger)]"
          >
            <Trash2 size={10} />
          </button>
        </span>
      </div>
      <div className="mx-2 mb-1.5 mt-0.5 h-[30px] overflow-hidden">
        <Preview item={item} left={left} />
      </div>
    </li>
  );
}

function Preview({ item, left }: { item: ClipItem; left: number | null }) {
  const t = useT();
  if (item.image) {
    return item.image.thumb ? (
      <img
        src={item.image.thumb}
        alt=""
        draggable={false}
        className="h-full w-full rounded object-contain"
      />
    ) : (
      <div className="h-full w-full rounded bg-[var(--cf-sunken)]" />
    );
  }
  if (item.kind === "secret") {
    return (
      <div className="flex h-full items-center gap-2 rounded bg-[var(--cf-sunken)] px-1.5">
        <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[var(--cf-text-muted)]">
          {item.text}
        </span>
        {left !== null && (
          <span className="shrink-0 text-[10px] text-[var(--cf-danger)]">
            {t("clip.secretLeaves", { n: left })}
          </span>
        )}
      </div>
    );
  }
  if (item.kind === "color") {
    return (
      <div className="flex h-full items-center gap-2">
        <span
          className="h-6 w-6 shrink-0 rounded border border-[var(--cf-border)]"
          style={{ background: item.text.trim() }}
        />
        <span className="truncate font-mono text-xs text-[var(--cf-text)]">
          {item.text.trim()}
        </span>
      </div>
    );
  }
  const mono = MONO_KINDS.has(item.kind);
  return (
    <p
      className={`line-clamp-2 h-full whitespace-pre-wrap break-words text-[11px] leading-[1.35] ${
        mono
          ? "rounded bg-[var(--cf-sunken)] px-1.5 py-px font-mono text-[var(--cf-text)]"
          : "text-[var(--cf-text-muted)]"
      } ${item.kind === "link" ? "text-[var(--cf-accent)]" : ""}`}
    >
      {item.text.slice(0, 400)}
    </p>
  );
}
