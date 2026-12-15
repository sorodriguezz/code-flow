import { useEffect, useRef, useState } from "react";
import { SquareSlash } from "lucide-react";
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

/**
 * The «/» beside the composer's «+»: every command this chat answers and every way a message can
 * start, in one list — what the `/` menu shows only once you know to type `/`, and what the other
 * prefixes never show at all. A row is written into the box, where its own menu takes over; nothing
 * runs from here. The words stay English (`command-words-english`); the descriptions are translated.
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
  const box = useRef<HTMLDivElement>(null);
  const commands = commandsForSurface(surface);
  const prefixes = PREFIXES.filter((p) => !p.panelOnly || surface === "panel" || surface === "workspace");

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const pick = (text: string) => {
    setOpen(false);
    onInsert(text);
  };
  const row = "flex w-full items-baseline gap-2 rounded-md px-1.5 py-1 text-left hover:bg-[var(--cf-hover)] focus-visible:bg-[var(--cf-hover)] focus-visible:outline-none";
  const heading = "px-1.5 pb-1 pt-1.5 text-[10.5px] font-semibold uppercase tracking-wide text-[var(--cf-text-muted)]";

  return (
    <div ref={box} className="relative">
      <button
        type="button"
        // The caret stays in the box: what is picked is written there.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setOpen((v) => !v)}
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
          className="absolute bottom-8 left-0 z-30 flex max-h-[min(420px,60vh)] w-[min(360px,85vw)] flex-col rounded-xl border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] text-[12px] shadow-[var(--cf-shadow)]"
        >
          <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
            {commands.length > 0 && (
              <>
                <p className={heading}>{t("chat.help.commands")}</p>
                {commands.map((command) => {
                  const Icon = command.icon;
                  return (
                    <button key={command.name} type="button" className={row} onClick={() => pick(command.takesArgs ? `${command.name} ` : command.name)}>
                      <Icon size={12} className="shrink-0 translate-y-[1px] text-[var(--cf-text-muted)]" />
                      <code className="w-[72px] shrink-0 font-mono text-[11.5px] text-[var(--cf-accent)]">{command.name}</code>
                      <span className="min-w-0 flex-1 text-[var(--cf-text)]">{t(command.descriptionKey)}</span>
                    </button>
                  );
                })}
              </>
            )}
            <p className={heading}>{t("chat.help.prefixes")}</p>
            {prefixes.map((prefix) => (
              <button key={prefix.mark} type="button" className={row} onClick={() => pick(prefix.insert)}>
                <span className="w-3 shrink-0" />
                <code className="w-[72px] shrink-0 font-mono text-[11.5px] text-[var(--cf-accent)]">{prefix.mark}</code>
                <span className="min-w-0 flex-1 text-[var(--cf-text)]">{t(prefix.descriptionKey)}</span>
              </button>
            ))}
          </div>
          <p className="shrink-0 border-t border-[var(--cf-border)] px-3 py-2 text-[11px] text-[var(--cf-text-muted)]">{t("chat.help.foot")}</p>
        </div>
      )}
    </div>
  );
}
