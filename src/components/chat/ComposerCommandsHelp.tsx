import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Brain, MessagesSquare, Paperclip, Play, Search, SquareSlash, type LucideIcon } from "lucide-react";
import { Kbd } from "../common/Button";
import type { TranslationKey } from "../../lib/i18n/translations";
import { useT } from "../../state/languageStore";
import { commandsForSurface, type CommandSurface } from "./CommandMenu";

/** What a message can start with, besides `/`, in the assistant's chats (`useChatPrefixes`). */
const PREFIXES: readonly { mark: string; insert: string; descriptionKey: TranslationKey; panelOnly: boolean }[] = [
  { mark: ":", insert: ":", descriptionKey: "chat.help.prefix.app", panelOnly: true },
  { mark: "@", insert: "@", descriptionKey: "chat.help.prefix.mention", panelOnly: true },
  { mark: "#", insert: "#", descriptionKey: "chat.help.prefix.refs", panelOnly: true },
  { mark: "!", insert: "!", descriptionKey: "chat.help.prefix.shell", panelOnly: true },
  { mark: "&", insert: "&", descriptionKey: "chat.help.prefix.background", panelOnly: true },
  { mark: "+", insert: "+", descriptionKey: "chat.help.prefix.capture", panelOnly: true },
  { mark: "?", insert: "?", descriptionKey: "chat.help.prefix.ask", panelOnly: true },
  { mark: "//name", insert: "//", descriptionKey: "chat.help.prefix.cli", panelOnly: false },
];

/**
 * `text` at the start of `draft`: a command or a prefix acts only there. What was already written
 * stays after it, and the caret lands right after what was put in.
 */
export function startWith(draft: string, text: string): { draft: string; caret: number } {
  const rest = draft.trimStart();
  if (!rest) return { draft: text, caret: text.length };
  const joined = text.endsWith(" ") || /^[:@#!&+?]$/.test(text) || text === "//" ? text : `${text} `;
  return { draft: joined + rest, caret: joined.length };
}

/** The help list's groups, by what a command is for. A command not listed lands in the last. */
const GROUPS: readonly { id: string; icon: LucideIcon; labelKey: TranslationKey; commands: readonly string[] }[] = [
  { id: "conversation", icon: MessagesSquare, labelKey: "chat.help.group.conversation", commands: ["new", "export", "branch", "continue", "move"] },
  { id: "context", icon: Brain, labelKey: "chat.help.group.context", commands: ["compact", "caveman", "clear", "goal", "btw"] },
  { id: "attach", icon: Paperclip, labelKey: "chat.help.group.attach", commands: ["diff", "status", "problems", "term", "logs"] },
  { id: "run", icon: Play, labelKey: "chat.help.group.run", commands: ["run", "test", "pr", "ci", "repo", "mcp"] },
];

/** What a command that takes arguments expects, and an example of it — by command, without the `/`. */
const ARGS: Readonly<Record<string, { arg: TranslationKey; example: TranslationKey }>> = {
  continue: { arg: "chat.help.arg.continue", example: "chat.help.example.continue" },
  compact: { arg: "chat.help.arg.compact", example: "chat.help.example.compact" },
  caveman: { arg: "chat.help.arg.caveman", example: "chat.help.example.caveman" },
  goal: { arg: "chat.help.arg.goal", example: "chat.help.example.goal" },
  btw: { arg: "chat.help.arg.btw", example: "chat.help.example.btw" },
  diff: { arg: "chat.help.arg.diff", example: "chat.help.example.diff" },
  run: { arg: "chat.help.arg.run", example: "chat.help.example.run" },
  test: { arg: "chat.help.arg.test", example: "chat.help.example.test" },
  logs: { arg: "chat.help.arg.logs", example: "chat.help.example.logs" },
  repo: { arg: "chat.help.arg.repo", example: "chat.help.example.repo" },
  mcp: { arg: "chat.help.arg.mcp", example: "chat.help.example.mcp" },
};

type Tab = "commands" | "prefixes";

/**
 * The commands the help list shows for `needle` (lowercase, no `/`): the ones whose name or
 * description holds it, in their groups' order and, inside a group, in this chat's order. `group` is
 * the index in `GROUPS`; a command no group names lands in the last one.
 */
export function helpCommands<T extends { name: string }>(commands: readonly T[], needle: string, describe: (command: T) => string): { command: T; group: number }[] {
  const groupOf = (name: string) => {
    const at = GROUPS.findIndex((group) => group.commands.includes(name.slice(1)));
    return at === -1 ? GROUPS.length - 1 : at;
  };
  return commands
    .filter((command) => !needle || command.name.slice(1).includes(needle) || describe(command).toLowerCase().includes(needle))
    .map((command, order) => ({ command, group: groupOf(command.name), order }))
    .sort((a, b) => a.group - b.group || a.order - b.order)
    .map(({ command, group }) => ({ command, group }));
}

/**
 * The «/» among the composer's buttons: every command this chat answers and every way a message can
 * start — what the `/` menu shows only once you know to type `/`, and what the other prefixes never
 * show at all. A search on top, the commands by group with what each expects and, beside them, the
 * active one in full with an example; the prefixes on their own tab. A row is written into the box,
 * with a space after it so the typed `/` menu does not open over it; nothing runs from here — a
 * command runs when the line is sent. The words stay English (`command-words-english`); the
 * descriptions are translated.
 */
export function ComposerCommandsHelp({
  surface,
  onInsert,
  square = false,
}: {
  surface: CommandSurface;
  /** Puts the text at the start of the box and focuses it. */
  onInsert: (text: string) => void;
  /** The Chat app's square buttons rather than the panel's round ones. */
  square?: boolean;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>("commands");
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const commands = commandsForSurface(surface);
  const prefixes = PREFIXES.filter((p) => !p.panelOnly || surface === "panel" || surface === "workspace");

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const needle = query.trim().toLowerCase().replace(/^\//, "");
  const shown = useMemo(() => helpCommands(commands, needle, (command) => t(command.descriptionKey)), [commands, needle, t]);
  const shownPrefixes = prefixes.filter((prefix) => !needle || prefix.mark.includes(needle) || t(prefix.descriptionKey).toLowerCase().includes(needle));
  const count = tab === "commands" ? shown.length : shownPrefixes.length;
  const at = Math.min(active, Math.max(count - 1, 0));

  useEffect(() => {
    list.current?.querySelector<HTMLElement>('[data-active="true"]')?.scrollIntoView({ block: "nearest" });
  }, [at, tab, open]);

  const show = () => {
    setTab("commands");
    setQuery("");
    setActive(0);
    setOpen(true);
  };
  const pick = (text: string) => {
    setOpen(false);
    onInsert(text.endsWith(" ") ? text : `${text} `);
  };
  const pickActive = () => {
    if (tab === "commands") {
      const row = shown[at];
      if (row) pick(row.command.name);
    } else {
      const prefix = shownPrefixes[at];
      if (prefix) pick(prefix.insert);
    }
  };
  const switchTo = (next: Tab) => {
    setTab(next);
    setActive(0);
  };
  const onKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (count > 0) setActive((at + (e.key === "ArrowDown" ? 1 : -1) + count) % count);
    } else if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      pickActive();
    } else if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
    } else if ((e.key === "ArrowRight" || e.key === "ArrowLeft") && !query) {
      e.preventDefault();
      switchTo(e.key === "ArrowRight" ? "prefixes" : "commands");
    }
  };

  const activeCommand = tab === "commands" ? shown[at]?.command : undefined;
  const activeArgs = activeCommand ? ARGS[activeCommand.name.slice(1)] : undefined;
  const tabClass = (on: boolean) =>
    `whitespace-nowrap rounded-md px-2 py-1 text-[11.5px] ${on ? "bg-[var(--cf-accent-soft)] font-semibold text-[var(--cf-accent)]" : "text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"}`;
  const heading = "flex items-center gap-1.5 px-2 pb-1 pt-2 text-[10.5px] font-semibold uppercase tracking-wide text-[var(--cf-text-muted)]";

  return (
    <div ref={box} className="relative">
      <button
        type="button"
        // The caret stays in the box until the menu's search takes it.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => (open ? setOpen(false) : show())}
        title={t("chat.help.title")}
        aria-label={t("chat.help.title")}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={`flex shrink-0 items-center justify-center transition-colors hover:bg-[var(--cf-hover)] ${
          square ? "h-[26px] w-[26px] rounded-md" : "h-6 w-6 rounded-full"
        } ${open ? "bg-[var(--cf-hover)] text-[var(--cf-text)]" : "text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]"}`}
      >
        <SquareSlash size={square ? 15 : 14} />
      </button>
      {open && (
        <div
          role="dialog"
          aria-label={t("chat.help.title")}
          className="absolute bottom-8 left-0 z-30 flex max-h-[min(460px,64vh)] w-[min(600px,92vw)] flex-col overflow-hidden rounded-xl border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] text-[12px] shadow-[var(--cf-shadow)]"
        >
          <div className="flex shrink-0 items-center gap-2 border-b border-[var(--cf-border)] px-2.5 py-2">
            <label className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-[var(--cf-field-border)] bg-[var(--cf-field)] px-2 py-1 focus-within:border-[var(--cf-accent)]">
              <Search size={13} className="shrink-0 text-[var(--cf-text-muted)]" />
              <input
                autoFocus
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setActive(0);
                }}
                onKeyDown={onKey}
                placeholder={t("chat.help.search")}
                aria-label={t("chat.help.search")}
                className="min-w-0 flex-1 bg-transparent text-[12.5px] text-[var(--cf-text)] outline-none placeholder:text-[var(--cf-text-muted)]"
              />
            </label>
            <div role="tablist" className="flex shrink-0 gap-0.5">
              {commands.length > 0 && (
                <button type="button" role="tab" aria-selected={tab === "commands"} onClick={() => switchTo("commands")} className={tabClass(tab === "commands")}>
                  {t("chat.help.tabCommands")}
                  <span className="ml-1 font-normal opacity-70">{shown.length}</span>
                </button>
              )}
              <button type="button" role="tab" aria-selected={tab === "prefixes"} onClick={() => switchTo("prefixes")} className={tabClass(tab === "prefixes")}>
                {t("chat.help.tabPrefixes")}
                <span className="ml-1 font-normal opacity-70">{shownPrefixes.length}</span>
              </button>
            </div>
          </div>

          <div className="flex min-h-0 flex-1">
            <div ref={list} role="listbox" className={`min-h-0 overflow-y-auto px-1.5 pb-1.5 pt-0.5 ${activeCommand ? "w-[56%] shrink-0 border-r border-[var(--cf-border)]" : "flex-1"}`}>
              {count === 0 && <p className="px-3 py-7 text-center text-[var(--cf-text-muted)]">{t("chat.help.none", { query: query.trim() })}</p>}
              {tab === "commands" &&
                shown.map(({ command, group }, index) => {
                  const Icon = command.icon;
                  const on = index === at;
                  const header = index === 0 || shown[index - 1].group !== group ? GROUPS[group] : null;
                  const args = ARGS[command.name.slice(1)];
                  return (
                    <div key={command.name}>
                      {header && (
                        <p className={heading}>
                          <header.icon size={11} />
                          {t(header.labelKey)}
                        </p>
                      )}
                      <button
                        type="button"
                        role="option"
                        aria-selected={on}
                        data-active={on}
                        onMouseMove={() => index !== at && setActive(index)}
                        onClick={() => pick(command.name)}
                        className={`grid w-full grid-cols-[14px_max-content_minmax(0,1fr)] items-center gap-x-2 rounded-md px-2 py-1 text-left ${on ? "bg-[var(--cf-accent-soft)]" : ""}`}
                      >
                        <Icon size={13} className={on ? "text-[var(--cf-accent)]" : "text-[var(--cf-text-muted)]"} />
                        <code className="whitespace-nowrap font-mono text-[11.5px] text-[var(--cf-accent)]">
                          {command.name}
                          {args && <span className="text-[var(--cf-text-muted)]"> ‹{t(args.arg)}›</span>}
                        </code>
                        <span className={`truncate ${on ? "text-[var(--cf-text)]" : "text-[var(--cf-text-muted)]"}`}>{t(command.descriptionKey)}</span>
                      </button>
                    </div>
                  );
                })}
              {tab === "prefixes" && count > 0 && (
                <div className="grid grid-cols-2 gap-1.5 px-0.5 py-2">
                  {shownPrefixes.map((prefix, index) => {
                    const on = index === at;
                    return (
                      <button
                        key={prefix.mark}
                        type="button"
                        role="option"
                        aria-selected={on}
                        data-active={on}
                        onMouseMove={() => index !== at && setActive(index)}
                        onClick={() => pick(prefix.insert)}
                        className={`flex items-start gap-2.5 rounded-lg border px-2.5 py-2 text-left ${
                          on ? "border-[var(--cf-accent)] bg-[var(--cf-accent-soft)]" : "border-[var(--cf-border)] bg-[var(--cf-surface)]"
                        }`}
                      >
                        <code className="min-w-[22px] text-center font-mono text-[14px] font-semibold leading-tight text-[var(--cf-accent)]">{prefix.mark}</code>
                        <span className="text-[11.5px] leading-snug text-[var(--cf-text)]">{t(prefix.descriptionKey)}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
            {activeCommand && (
              <div className="flex min-w-0 flex-1 flex-col gap-2.5 overflow-y-auto p-3.5">
                <p className="flex items-center gap-2 font-mono text-[14px] text-[var(--cf-accent)]">
                  <activeCommand.icon size={15} />
                  {activeCommand.name}
                  {activeArgs && <span className="text-[11.5px] text-[var(--cf-text-muted)]">‹{t(activeArgs.arg)}›</span>}
                </p>
                <p className="text-[12.5px] leading-relaxed text-[var(--cf-text)]">{t(activeCommand.descriptionKey)}</p>
                {activeArgs ? (
                  <div>
                    <p className="mb-1 text-[10.5px] font-semibold uppercase tracking-wide text-[var(--cf-text-muted)]">{t("chat.help.example")}</p>
                    <code className="block rounded-md border border-[var(--cf-border)] bg-[var(--cf-field)] px-2 py-1.5 font-mono text-[11.5px] text-[var(--cf-text)]">{t(activeArgs.example)}</code>
                  </div>
                ) : (
                  <span className="self-start rounded-full bg-[var(--cf-hover)] px-2 text-[10.5px] leading-[18px] text-[var(--cf-text-muted)]">{t("chat.help.noArgs")}</span>
                )}
                <p className="mt-auto text-[11px] text-[var(--cf-text-muted)]">{t(activeArgs ? "chat.help.writesWithArgs" : "chat.help.writes")}</p>
              </div>
            )}
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-x-3.5 gap-y-1 border-t border-[var(--cf-border)] px-3 py-1.5 text-[11px] text-[var(--cf-text-muted)]">
            <span className="flex items-center gap-1">
              <Kbd>↑</Kbd>
              <Kbd>↓</Kbd>
              {t("chat.help.keyMove")}
            </span>
            <span className="flex items-center gap-1">
              <Kbd>↵</Kbd>
              {t("chat.help.keyWrite")}
            </span>
            <span className="flex items-center gap-1">
              <Kbd>Esc</Kbd>
              {t("chat.help.keyClose")}
            </span>
            <span className="ml-auto">{t("chat.help.foot")}</span>
          </div>
        </div>
      )}
    </div>
  );
}
