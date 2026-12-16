import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { Pin } from "lucide-react";
import { useT } from "../../state/languageStore";
import { useClipboardHistoryStore } from "../../state/clipboardHistoryStore";
import { pushErrorToast } from "../../state/toastStore";
import { isMac } from "../../lib/platform";
import type { ClipItem } from "../../lib/tauri/clipboardHistoryCommands";
import {
  ago,
  deliver,
  firstLine,
  KIND_COLOR,
  KIND_LABEL,
  ordered,
} from "../../lib/clipboardHistory";
import { announce } from "./ClipboardTray";

/**
 * Quick paste (⌃⌘V · Alt+Shift+V): what was copied, in the strip's order (pinned first), in a short list at the top of the window, typed into the field it
 * was opened from. ↑↓ and Enter, or ⌘1–⌘9 and ⌘0 straight to one; the filter narrows by text; Tab
 * opens the tray instead; Escape gives the focus back untouched.
 *
 * The keys are handled on the list itself with `preventDefault`, which is what the app's shortcut
 * dispatcher defers to — so ⌘1 picks the first copy here instead of switching repository tab.
 */
export function ClipboardQuickPaste() {
  const quick = useClipboardHistoryStore((s) => s.quick);
  if (!quick) return null;
  return <QuickList target={quick.target} />;
}

function QuickList({ target }: { target: HTMLElement | null }) {
  const t = useT();
  const stored = useClipboardHistoryStore((s) => s.items);
  // The strip's order, so ⌘1 is the same copy here and there — a pinned one keeps its key.
  const items = useMemo(() => ordered(stored), [stored]);
  const [filter, setFilter] = useState("");
  const [cursor, setCursor] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const now = useMemo(() => Date.now(), []);

  const shown = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    const numbered = items.map((item, index) => ({ item, index }));
    if (!needle) return numbered;
    return numbered.filter(
      ({ item }) =>
        item.text.toLowerCase().includes(needle) ||
        (item.source ?? "").toLowerCase().includes(needle),
    );
  }, [items, filter]);

  useEffect(() => input.current?.focus(), []);
  useEffect(
    () => setCursor((c) => Math.min(c, Math.max(0, shown.length - 1))),
    [shown.length],
  );

  const close = (refocus: boolean) => {
    useClipboardHistoryStore.getState().closeQuick();
    if (refocus) target?.focus();
  };

  const pick = (item: ClipItem | undefined) => {
    if (!item) return;
    close(false);
    // Back to the field first: `deliver` types where the caret is, and the caret is in `target`.
    target?.focus();
    void deliver(item, target).then(
      (result) => announce(result, t),
      (error) => pushErrorToast(String(error)),
    );
  };

  const onKeyDown = (event: ReactKeyboardEvent) => {
    const mod = isMac() ? event.metaKey : event.ctrlKey;
    const digit = /^Digit([0-9])$/.exec(event.code);
    let handled = true;
    if (event.key === "Escape") close(true);
    else if (event.key === "ArrowDown")
      setCursor((c) => Math.min(c + 1, shown.length - 1));
    else if (event.key === "ArrowUp") setCursor((c) => Math.max(c - 1, 0));
    else if (event.key === "Enter") pick(shown[cursor]?.item);
    else if (event.key === "Tab") {
      close(true);
      useClipboardHistoryStore.getState().setTray(true);
    } else if (mod && digit) {
      const n = Number(digit[1]);
      pick(items[n === 0 ? 9 : n - 1]);
    } else handled = false;
    if (handled) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  return (
    <div
      className="fixed inset-0 z-[80] flex justify-center bg-black/25 pt-[12vh]"
      onMouseDown={() => close(true)}
    >
      <div
        role="dialog"
        aria-modal
        aria-label={t("clip.quickTitle")}
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={onKeyDown}
        className="flex h-fit max-h-[70vh] w-[min(560px,92vw)] flex-col overflow-hidden rounded-xl border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] shadow-[var(--cf-shadow-modal)]"
      >
        <input
          ref={input}
          value={filter}
          onChange={(event) => {
            setFilter(event.target.value);
            setCursor(0);
          }}
          placeholder={t("clip.quickFilter")}
          spellCheck={false}
          className="h-10 shrink-0 border-b border-[var(--cf-border)] bg-transparent px-3 text-sm text-[var(--cf-text)] outline-none placeholder:text-[var(--cf-text-faint)]"
        />
        {shown.length === 0 ? (
          <p className="px-3 py-4 text-xs text-[var(--cf-text-faint)]">
            {items.length === 0 ? t("clip.empty") : t("clip.quickNone")}
          </p>
        ) : (
          <ul role="listbox" className="overflow-y-auto py-1">
            {shown.map(({ item, index }, row) => {
              const when = ago(item.at, now);
              const active = row === cursor;
              return (
                <li
                  key={item.id}
                  role="option"
                  aria-selected={active}
                  onMouseMove={() => setCursor(row)}
                  onClick={() => pick(item)}
                  className={`mx-1 flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs ${
                    active ? "bg-[var(--cf-accent-soft)]" : ""
                  }`}
                >
                  <kbd className="w-8 shrink-0 font-mono text-[10px] text-[var(--cf-text-faint)]">
                    {index < 10 && `${isMac() ? "⌘" : "Ctrl+"}${index === 9 ? 0 : index + 1}`}
                  </kbd>
                  {item.image?.thumb ? (
                    <img
                      src={item.image.thumb}
                      alt=""
                      className="h-6 w-9 shrink-0 rounded object-cover"
                    />
                  ) : item.kind === "color" ? (
                    <span
                      className="h-4 w-4 shrink-0 rounded border border-[var(--cf-border)]"
                      style={{ background: item.text.trim() }}
                    />
                  ) : null}
                  <span className="min-w-0 flex-1 truncate font-mono text-[var(--cf-text)]">
                    {firstLine(item) || t(KIND_LABEL[item.kind])}
                  </span>
                  {item.pinned && (
                    <Pin
                      size={11}
                      className="shrink-0 text-[var(--cf-accent)]"
                    />
                  )}
                  <span
                    className="shrink-0 text-[10px]"
                    style={{ color: KIND_COLOR[item.kind] }}
                  >
                    {t(KIND_LABEL[item.kind])}
                  </span>
                  <span className="w-12 shrink-0 text-right text-[10px] text-[var(--cf-text-faint)]">
                    {t(when.key, { n: when.n })}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        <footer className="flex shrink-0 gap-3 border-t border-[var(--cf-border)] px-3 py-1.5 text-[10px] text-[var(--cf-text-faint)]">
          <span>{t("clip.quickKeys")}</span>
          <span className="ml-auto">{t("clip.quickTab")}</span>
        </footer>
      </div>
    </div>
  );
}
