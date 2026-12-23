/**
 * The parts every tool in «Herramientas» is built from, so sixty tools look and behave as one app:
 * a pane that is a card with a title and a line of help, its copy / paste / clear, the size of what
 * it holds, an inline error line, option rows, results tables whose rows can be copied or sent to
 * another tool, and a hook that runs async transforms as you type without letting a slow answer
 * overwrite a newer one.
 *
 * What a tool does not say about itself comes from here: a pane with no hint of its own gets the
 * tool's (`lib/toolbox/help`) or a generic one, so a tool written before any of this existed still
 * explains its input and its output.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useShortcutHandlers } from "../../lib/shortcutHandlers";
import { Check, ClipboardPaste, Copy, Eraser, Forward, TriangleAlert } from "lucide-react";
import { buttonClass, iconButtonClass } from "../common/Button";
import { Tooltip } from "../common/Tooltip";
import { popoverClass } from "../common/recipes";
import { useLanguageStore, useT } from "../../state/languageStore";
import { useToolboxStore } from "../../state/toolboxStore";
import { clipboardReadText } from "../../lib/tauri/commands";
import { writeClipboardText } from "../../lib/clipboard";
import { pushErrorToast } from "../../state/toastStore";
import { searchTools, TOOL_INPUT, toolById } from "../../lib/toolbox/catalog";
import { detectTools } from "../../lib/toolbox/detect";
import { scrollMoves } from "../../lib/scrollMoves";
import { toolHelp } from "../../lib/toolbox/help";

export const monoArea =
  "min-h-0 w-full flex-1 resize-none bg-transparent px-3 py-2.5 font-mono text-[12.5px] leading-[1.55] text-[var(--cf-text)] outline-none placeholder:text-[var(--cf-text-faint)] [tab-size:2]";

/** A text pane's area: `monoArea` with a floor of about four lines instead of none. */
const TEXT_PANE_AREA = monoArea.replace("min-h-0", "min-h-[5.5rem]");

export const paneClass =
  "flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border border-[var(--cf-border)] bg-[var(--cf-surface)]";

/** A quiet fact about what a pane holds — «128 caracteres». */
const pillClass =
  "inline-flex h-[22px] items-center rounded-full border border-[var(--cf-border)] bg-[var(--cf-sunken)] px-2 text-[11px] tabular-nums text-[var(--cf-text-muted)]";

/** A result's name when it is short enough to be a label — an algorithm, a format. */
const badgeClass =
  "inline-flex h-6 items-center rounded-md border border-[var(--cf-accent-line)] bg-[var(--cf-accent-soft)] px-2 text-[12px] font-semibold text-[var(--cf-text)]";

/** A result that should not be relied on for security, said beside it rather than in a manual. */
export function WeakNote({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1 text-[var(--cf-warning)]">
      <TriangleAlert size={11} aria-hidden />
      {children}
    </span>
  );
}

/**
 * How long a computation took, for the line over a set of results. Under a millisecond is said in
 * words: «0 ms» reads as a broken timer.
 */
export function useElapsedLabel(): (ms: number | null | undefined) => string {
  const t = useT();
  return (ms) => (ms === null || ms === undefined ? "" : ms < 1 ? t("toolbox.elapsedFast") : t("toolbox.elapsed", { ms: Math.round(ms) }));
}

/**
 * Characters as people count them (code points, so an emoji is one and not two), UTF-8 bytes — what
 * the text weighs in a file or a request — and lines.
 */
export function textSize(text: string): { chars: number; bytes: number; lines: number } {
  let chars = 0;
  let lines = text ? 1 : 0;
  for (const ch of text) {
    chars++;
    if (ch === "\n") lines++;
  }
  return { chars, bytes: new TextEncoder().encode(text).length, lines };
}

/** Under a text pane: how much is in it, and for an output how long it took to make. */
function PaneFoot({ text, elapsedMs }: { text: string; elapsedMs?: number | null }) {
  const t = useT();
  const language = useLanguageStore((s) => s.language);
  const elapsed = useElapsedLabel();
  const size = useMemo(() => textSize(text), [text]);
  const n = (value: number) => value.toLocaleString(language);
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-t border-[var(--cf-border)] px-3 py-1.5">
      <span className={pillClass}>{t(size.chars === 1 ? "toolbox.stats.char" : "toolbox.stats.chars", { n: n(size.chars) })}</span>
      <span className={pillClass}>{t(size.bytes === 1 ? "toolbox.stats.byte" : "toolbox.stats.bytes", { n: n(size.bytes) })}</span>
      <span className={pillClass}>{t(size.lines === 1 ? "toolbox.stats.line" : "toolbox.stats.lines", { n: n(size.lines) })}</span>
      {elapsedMs !== null && elapsedMs !== undefined ? <span className="pl-1 text-[11px] tabular-nums text-[var(--cf-text-faint)]">{elapsed(elapsedMs)}</span> : null}
    </div>
  );
}

/**
 * Writes to the clipboard and reports it for a moment. Through `writeClipboardText`, which falls
 * back to the native clipboard when WebKit refuses the write — and says so when both fail, instead
 * of a button that silently did nothing.
 */
function useCopy(): [boolean, (text: string) => void] {
  const t = useT();
  const [done, setDone] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const copy = (text: string) => {
    void writeClipboardText(text).then(
      () => {
        setDone(true);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setDone(false), 1200);
      },
      (e: unknown) => pushErrorToast(`${t("toolbox.copyFailed")}: ${String(e)}`),
    );
  };
  return [done, copy];
}

/** `output`: the button of a tool's result pane, which ⌘⇧C («Copiar la salida») presses too — the
 *  pane with the focus first, else the newest on screen; an empty one lets the key go on. */
export function CopyButton({ text, label, output = false }: { text: string; label?: string; output?: boolean }) {
  const t = useT();
  const [done, copy] = useCopy();
  const ref = useRef<HTMLButtonElement>(null);
  useShortcutHandlers(
    {
      "toolbox.copyOutput": () => {
        if (!text) return false;
        copy(text);
      },
    },
    { root: ref, enabled: output },
  );
  return (
    <Tooltip label={label ?? t("toolbox.copy")}>
      <button ref={ref} type="button" disabled={!text} aria-label={label ?? t("toolbox.copy")} className={iconButtonClass({ size: "xs" })} onClick={() => copy(text)}>
        {done ? <Check size={13} className="text-[var(--cf-success)]" /> : <Copy size={13} />}
      </button>
    </Tooltip>
  );
}

/** «Copiar todos»: a set of results as one text, a line each. Worded, because it is not one value. */
export function CopyAllButton({ text }: { text: string }) {
  const t = useT();
  const [done, copy] = useCopy();
  return (
    <button type="button" disabled={!text} className={buttonClass({ size: "sm" })} onClick={() => copy(text)}>
      {done ? <Check size={13} className="text-[var(--cf-success)]" /> : <Copy size={13} />}
      {t(done ? "toolbox.copied" : "toolbox.copyAll")}
    </button>
  );
}

/**
 * Read natively, not through `navigator.clipboard.readText()`: on macOS WebKit answers that read
 * with its own «Paste» bubble beside the pointer, a second tooltip over the button's, and pastes
 * only once that is clicked too (user report, 2026-11-23). The native read has no such step.
 */
function PasteButton({ onPaste }: { onPaste: (text: string) => void }) {
  const t = useT();
  return (
    <Tooltip label={t("toolbox.paste")}>
      <button
        type="button"
        aria-label={t("toolbox.paste")}
        className={iconButtonClass({ size: "xs" })}
        onClick={() => void clipboardReadText().then(onPaste).catch(() => {})}
      >
        <ClipboardPaste size={13} />
      </button>
    </Tooltip>
  );
}

const SEND_MENU_WIDTH = 256;
/** The room the menu wants under its button before it opens upwards instead. */
const SEND_MENU_ROOM = 320;

/**
 * «Enviar a…»: an output becomes the input of another tool — Base64 decoded into the JSON formatter,
 * a URL into its parser — without a copy and a paste between them. The tools that recognise the
 * text come first; the rest are a type-to-filter list.
 *
 * The menu is drawn on `document.body`, placed from the button's rectangle: it also sits on the rows
 * of a results table, whose pane clips and scrolls, and a menu inside that would be cut off at the
 * last row.
 */
export function SendToButton({ text }: { text: string }) {
  const t = useT();
  const [place, setPlace] = useState<{ left: number; top?: number; bottom?: number } | null>(null);
  const [filter, setFilter] = useState("");
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const open = place !== null;
  const current = useToolboxStore((s) => s.activeId);
  const options = useMemo(() => {
    if (!open) return [];
    const suggested = detectTools(text).map((d) => d.tool);
    // A tool is a target when it has a main input, or when the text was recognised as something
    // that goes in another of its fields (a digest, into the hash tool's comparison).
    const all = searchTools(filter, (tool) => t(tool.titleKey)).filter((tool) => (TOOL_INPUT[tool.id] || suggested.includes(tool.id)) && tool.id !== current);
    return [...all.filter((tool) => suggested.includes(tool.id)), ...all.filter((tool) => !suggested.includes(tool.id))].map((tool) => ({
      tool,
      suggested: suggested.includes(tool.id),
    }));
  }, [open, text, filter, current, t]);

  useEffect(() => {
    if (!open) return;
    const inside = (target: EventTarget | null) => target instanceof Node && (menu.current?.contains(target) || button.current?.contains(target));
    const onPointer = (event: PointerEvent) => {
      if (!inside(event.target)) setPlace(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setPlace(null);
      button.current?.focus();
    };
    // The menu is placed once, from where the button was: when the button moves, the menu goes.
    // Only a scroll that carries the button counts — the menu's own list scrolls too.
    const onScroll = (event: Event) => {
      if (scrollMoves(event, button.current)) setPlace(null);
    };
    const onResize = () => setPlace(null);
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open]);

  const toggle = () => {
    if (open || !button.current) return setPlace(null);
    const rect = button.current.getBoundingClientRect();
    const left = Math.min(Math.max(8, rect.right - SEND_MENU_WIDTH), window.innerWidth - SEND_MENU_WIDTH - 8);
    const below = window.innerHeight - rect.bottom;
    setFilter("");
    setPlace(below < SEND_MENU_ROOM && rect.top > below ? { left, bottom: window.innerHeight - rect.top + 4 } : { left, top: rect.bottom + 4 });
  };
  const send = (id: string) => {
    setPlace(null);
    // The target's direction is left as it was: sent text is as often to encode as to decode.
    const detection = detectTools(text).find((d) => d.tool === id);
    useToolboxStore.getState().sendTo(id, text, detection?.extra, detection?.field);
  };
  /** Arrow keys walk the field and the rows as one list, the way a menu is expected to. */
  const walk = (event: ReactKeyboardEvent) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const stops = Array.from(menu.current?.querySelectorAll<HTMLElement>("input, [role='menuitem']") ?? []);
    const at = stops.indexOf(document.activeElement as HTMLElement);
    const next = stops[at + (event.key === "ArrowDown" ? 1 : -1)];
    if (next) {
      event.preventDefault();
      next.focus();
    }
  };
  return (
    <>
      <Tooltip label={t("toolbox.sendTo")} disabled={open}>
        <button
          ref={button}
          type="button"
          disabled={!text}
          aria-label={t("toolbox.sendTo")}
          aria-haspopup="menu"
          aria-expanded={open}
          className={iconButtonClass({ size: "xs", active: open })}
          onClick={toggle}
        >
          <Forward size={13} />
        </button>
      </Tooltip>
      {place
        ? createPortal(
            <div
              ref={menu}
              role="menu"
              aria-label={t("toolbox.sendTo")}
              style={{ position: "fixed", width: SEND_MENU_WIDTH, ...place }}
              className={`z-[9999] ${popoverClass}`}
              onKeyDown={walk}
            >
              <input
                autoFocus
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && options[0]) send(options[0].tool.id);
                }}
                placeholder={t("toolbox.search")}
                aria-label={t("toolbox.search")}
                spellCheck={false}
                className="mb-1 h-7 w-full rounded-md border border-[var(--cf-field-border)] bg-[var(--cf-field)] px-2 text-[12px] text-[var(--cf-text)] outline-none focus:border-[var(--cf-accent)]"
              />
              <div className="max-h-64 overflow-y-auto">
                {options.map(({ tool, suggested }) => {
                  const Icon = toolById(tool.id)?.icon ?? Forward;
                  return (
                    <button
                      key={tool.id}
                      type="button"
                      role="menuitem"
                      onClick={() => send(tool.id)}
                      className="flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-[12.5px] text-[var(--cf-text)] hover:bg-[var(--cf-hover)]"
                    >
                      <Icon size={13} className={`shrink-0 ${suggested ? "text-[var(--cf-accent)]" : "text-[var(--cf-text-muted)]"}`} />
                      <span className="min-w-0 flex-1 truncate">{t(tool.titleKey)}</span>
                    </button>
                  );
                })}
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

function ClearButton({ onClear, disabled }: { onClear: () => void; disabled: boolean }) {
  const t = useT();
  return (
    <Tooltip label={t("toolbox.clear")}>
      <button type="button" disabled={disabled} aria-label={t("toolbox.clear")} className={iconButtonClass({ size: "xs" })} onClick={onClear}>
        <Eraser size={13} />
      </button>
    </Tooltip>
  );
}

/**
 * A pane's head: what it is, a line saying what goes in it or what comes out, and its controls on
 * the right. `flush` drops the hairline under it, for a pane whose body is one field — the text
 * area already reads as the card's content, and a rule between the two cut the card in half.
 */
export function PaneHead({ label, hint, children, flush = false }: { label: ReactNode; hint?: ReactNode; children?: ReactNode; flush?: boolean }) {
  return (
    <div className={`flex shrink-0 gap-2 pl-3.5 pr-1.5 ${hint ? "items-start pb-2 pt-2.5" : "min-h-9 items-center py-1"} ${flush ? "" : "border-b border-[var(--cf-border)]"}`}>
      <div className="min-w-0 flex-1">
        <h2 className="truncate text-[13px] font-semibold text-[var(--cf-text)]">{label}</h2>
        {hint ? <p className="mt-px text-[12px] leading-snug text-[var(--cf-text-muted)]">{hint}</p> : null}
      </div>
      {children ? <div className="flex shrink-0 items-center gap-0.5">{children}</div> : null}
    </div>
  );
}

/**
 * A text pane. Editable (with paste and clear) when it has `onChange`; read-only (with copy and
 * «Enviar a…») when it does not. `error` replaces nothing — it sits under the text, so the last good
 * output and the reason the new one failed are both on screen.
 *
 * The hint is the pane's own when it is given one, otherwise the tool's for its input or its output
 * (`lib/toolbox/help`), otherwise a generic line. `compact` is for the secondary panes of a tool
 * with several — a key, an extra header — and for panes held to a few lines: the title alone, with
 * no hint over the text and no sizes under it.
 */
export function TextPane({
  label,
  hint,
  value,
  onChange,
  placeholder,
  error,
  extra,
  className = "",
  wrap = true,
  compact = false,
  elapsedMs,
}: {
  label: ReactNode;
  hint?: ReactNode;
  value: string;
  onChange?: (value: string) => void;
  placeholder?: string;
  error?: string | null;
  extra?: ReactNode;
  className?: string;
  wrap?: boolean;
  compact?: boolean;
  /** For an output: how long it took to compute, shown beside its size. */
  elapsedMs?: number | null;
}) {
  const t = useT();
  const help = toolHelp(useToolboxStore((s) => s.activeId));
  // ⌘K clears an input pane — the one with the focus, else the newest on screen. Always taken while
  // one is on screen, even empty, so the key never falls through to the app's ⌘K sequences here.
  const paneRef = useRef<HTMLDivElement>(null);
  useShortcutHandlers({ "toolbox.clear": () => onChange?.("") }, { root: paneRef, enabled: !!onChange });
  const shownHint = compact ? null : (hint ?? t(onChange ? (help.inputHint ?? "toolbox.hint.input") : (help.outputHint ?? "toolbox.hint.output")));
  // `flex-1`: in a column of panes each takes its share of the height. Without it a pane sat at its
  // content's size and the textarea, free to shrink, folded to two lines (user, 2026-10-23: «esto
  // apenas se ve», the JWT builder's payload). A floor under the textarea keeps a few lines in view
  // when the window is short; a pane meant to stay small still caps itself with `max-h-*`.
  return (
    <div ref={paneRef} className={`${paneClass} flex-1 ${className}`}>
      <PaneHead label={label} hint={shownHint} flush={!compact}>
        {extra}
        {onChange ? (
          <>
            <PasteButton onPaste={onChange} />
            <ClearButton onClear={() => onChange("")} disabled={!value} />
          </>
        ) : (
          <SendToButton text={value} />
        )}
        <CopyButton text={value} output={!onChange} />
      </PaneHead>
      <textarea
        className={`${TEXT_PANE_AREA} ${wrap ? "" : "whitespace-pre"}`}
        value={value}
        readOnly={!onChange}
        placeholder={placeholder}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        wrap={wrap ? "soft" : "off"}
        aria-label={typeof label === "string" ? label : undefined}
        onChange={onChange ? (e) => onChange(e.target.value) : undefined}
      />
      <ErrorLine error={error} />
      {/* An input always says its size, even empty; an output only once there is one. */}
      {!compact && (onChange || value) ? <PaneFoot text={value} elapsedMs={onChange ? null : elapsedMs} /> : null}
    </div>
  );
}

export function ErrorLine({ error }: { error?: string | null }) {
  if (!error) return null;
  return (
    <div role="alert" className="shrink-0 border-t border-[var(--cf-border)] bg-[color-mix(in_oklab,var(--cf-danger)_8%,transparent)] px-3 py-1.5 text-[12px] text-[var(--cf-danger)]">
      {error}
    </div>
  );
}

/** A row of options above the panes. */
export function OptionsRow({ children }: { children: ReactNode }) {
  return <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2">{children}</div>;
}

export function Labeled({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <label className="inline-flex items-center gap-2 text-[12px] text-[var(--cf-text-muted)]">
      <span className="shrink-0">{label}</span>
      {children}
    </label>
  );
}

/**
 * Two panes side by side, stacked when the window is narrow.
 *
 * The floor is what one pane needs to show its head, four lines and its sizes — twice that when
 * they are stacked. Below it the tool's area scrolls instead of squeezing the panes until the text
 * is a sliver between a title and a footer.
 */
export function Split({ children, rows = false }: { children: ReactNode; rows?: boolean }) {
  return (
    <div className={`grid flex-1 gap-3 ${rows ? "min-h-[22rem] grid-rows-2" : "min-h-[22rem] grid-cols-1 grid-rows-2 fit-xl:min-h-[11rem] fit-xl:grid-cols-2 fit-xl:grid-rows-1"}`}>{children}</div>
  );
}

/** A result with what there is to know about it beyond its value. */
export interface FactRowData {
  label: ReactNode;
  value: string | null | undefined;
  /** Under the label, quieter: its size, what it is not good for. */
  meta?: ReactNode;
  /** The row the user was looking for — the digest that matched the one pasted. */
  hit?: boolean;
}

export type FactRow = [ReactNode, string | null | undefined] | FactRowData;

const factRow = (row: FactRow): FactRowData => (Array.isArray(row) ? { label: row[0], value: row[1] } : row);

/**
 * Label / value rows — results that are a set of facts rather than a text. Each value can be copied
 * or sent to another tool from its row, and the head counts them, says how long they took when the
 * caller knows, and copies them all at once.
 *
 * `plain` drops the head, for a table inside something that already has a title (a calculator's
 * card, the row of facts under a form). `send={false}` is for rows that are reference rather than
 * results — nobody sends a regex token to the JSON formatter.
 */
export function FactTable({
  rows,
  className = "",
  title,
  status,
  elapsedMs,
  plain = false,
  badges = false,
  send = true,
  empty,
}: {
  rows: FactRow[];
  className?: string;
  /** «Resultados» unless the table is something more specific. */
  title?: ReactNode;
  /** Replaces the count in the head — «3 hashes» says more than «3 valores». */
  status?: string;
  elapsedMs?: number | null;
  plain?: boolean;
  /** Labels as badges: for short names (an algorithm), not for phrases. */
  badges?: boolean;
  send?: boolean;
  /** What to say instead of an empty table. */
  empty?: ReactNode;
}) {
  const t = useT();
  const elapsed = useElapsedLabel();
  const shown = rows.map(factRow).filter((row) => row.value !== null && row.value !== undefined);
  const filled = shown.filter((row) => row.value);
  // One line per result, with its name in front when the name is text.
  const all = filled.map((row) => (typeof row.label === "string" ? `${row.label}  ${row.value}` : row.value)).join("\n");
  const count = filled.length ? t(filled.length === 1 ? "toolbox.results.one" : "toolbox.results.many", { n: filled.length }) : "";
  return (
    <div className={`${paneClass} ${className}`}>
      {plain ? null : (
        <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1 border-b border-[var(--cf-border)] py-1 pl-3.5 pr-2">
          <h2 className="text-[13px] font-semibold text-[var(--cf-text)]">{title ?? t("toolbox.results")}</h2>
          <span className="min-w-0 flex-1 truncate text-[12px] tabular-nums text-[var(--cf-text-muted)]">
            {[status ?? count, filled.length ? elapsed(elapsedMs) : ""].filter(Boolean).join(" · ")}
          </span>
          {filled.length > 1 ? <CopyAllButton text={all} /> : null}
        </div>
      )}
      <div className="min-h-0 overflow-auto">
        {shown.length === 0 && empty ? (
          <p className="px-3.5 py-5 text-[12.5px] text-[var(--cf-text-muted)]">{empty}</p>
        ) : (
          <table className="w-full border-collapse text-[12.5px]">
            <tbody>
              {shown.map((row, i) => (
                <tr
                  key={i}
                  className={`group border-b border-[var(--cf-border)] last:border-b-0 ${row.hit ? "bg-[color-mix(in_oklab,var(--cf-success)_9%,transparent)]" : ""}`}
                >
                  <td className="w-[1%] whitespace-nowrap py-1.5 pl-3.5 pr-2 align-top text-[var(--cf-text-muted)]">
                    {badges ? <span className={badgeClass}>{row.label}</span> : row.label}
                    {row.meta ? <div className="mt-1 text-[11px] tabular-nums text-[var(--cf-text-faint)]">{row.meta}</div> : null}
                  </td>
                  <td className={`select-text break-all px-1 align-top font-mono text-[var(--cf-text)] ${badges ? "py-2.5" : "py-1.5"}`}>{row.value}</td>
                  <td className="w-[1%] whitespace-nowrap py-1 pl-1 pr-1.5 align-top">
                    {/* Quiet until the row is under the pointer or holds the focus: a column of
                        lit buttons down a table of ten values outweighed the values. */}
                    <span className="flex items-center gap-0.5 opacity-55 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                      {send ? <SendToButton text={row.value ?? ""} /> : null}
                      <CopyButton text={row.value ?? ""} />
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

/**
 * The value of an async computation of `input`, recomputed as it changes. A result that arrives
 * after a newer input has been typed is dropped, so a slow decompress never overwrites a fast one.
 *
 * `ms` is how long the computation itself took — the wait before it starts is the debounce, not
 * work, and is left out.
 */
export function useAsyncResult<T>(
  compute: () => Promise<T> | T,
  deps: unknown[],
  delay = 120,
): { value: T | null; error: string | null; busy: boolean; ms: number | null } {
  const [state, setState] = useState<{ value: T | null; error: string | null; busy: boolean; ms: number | null }>({ value: null, error: null, busy: false, ms: null });
  const run = useRef(0);
  useEffect(() => {
    const id = ++run.current;
    setState((s) => ({ ...s, busy: true }));
    const timer = setTimeout(() => {
      const started = performance.now();
      Promise.resolve()
        .then(compute)
        .then(
          (value) => id === run.current && setState({ value, error: null, busy: false, ms: performance.now() - started }),
          (err: unknown) => id === run.current && setState({ value: null, error: err instanceof Error ? err.message : String(err), busy: false, ms: null }),
        );
    }, delay);
    return () => clearTimeout(timer);
  }, deps);
  return state;
}

/** Sync variant: compute during render, catching the error for the inline line. */
export function attempt<T>(compute: () => T): { value: T | null; error: string | null } {
  try {
    return { value: compute(), error: null };
  } catch (err) {
    return { value: null, error: err instanceof Error ? err.message : String(err) };
  }
}

export const smallInput =
  "h-[26px] min-w-0 rounded-md border border-[var(--cf-field-border)] bg-[var(--cf-field)] px-2 text-[12px] text-[var(--cf-text)] outline-none focus:border-[var(--cf-accent)]";
