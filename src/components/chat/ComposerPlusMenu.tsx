import { useEffect, useRef, useState, type ReactNode } from "react";
import { BookmarkPlus, Paperclip, Pin, Plus } from "lucide-react";
import { useT } from "../../state/languageStore";

/**
 * The composer's «+»: what you add to the message — files, and the MCP servers the turn may use — in
 * one place inside the box, where the paperclip and the plug used to sit among the model and mode
 * chips (user request, 2026-11-18). Dropping and pasting files still work on the box as before; this
 * is only the button.
 *
 * `mcp` is the host's `McpMenu` element; it is cloned in with `embedded`, so the switches are the
 * same ones, saved the same way. It stays mounted while the menu is shut, which is what lets the
 * button show how many servers are on.
 */
export function ComposerPlusMenu({
  onAttach,
  attachTitle,
  renderMcp,
  savePrompt,
  onPinContext,
}: {
  onAttach: () => void;
  attachTitle: string;
  /** «Fijar contexto…»: opens what is pinned to this chat. Absent where a chat has no pins (the
   *  Chat app's composer). */
  onPinContext?: () => void;
  /**
   * «Guardar como prompt»: keeps what is in the box under a name, to bring back from the `/` menu.
   * Absent where there is no workspace to keep it in. `onSave` answers `false` for a name it cannot
   * use, and the form says so instead of closing.
   */
  savePrompt?: { canSave: boolean; suggest: () => string; onSave: (name: string) => boolean };
  /** Builds the embedded MCP section, told whether the menu is open and where to report its count. */
  renderMcp?: (visible: boolean, onActive: (n: number) => void) => ReactNode;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [mcpOn, setMcpOn] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  /** The name being typed for a prompt, while its form is open; `null` shows the menu item. */
  const [promptName, setPromptName] = useState<string | null>(null);
  const [promptRefused, setPromptRefused] = useState(false);
  useEffect(() => {
    if (open) return;
    setPromptName(null);
    setPromptRefused(false);
  }, [open]);
  const commitPrompt = () => {
    if (promptName === null || !savePrompt) return;
    if (savePrompt.onSave(promptName)) setOpen(false);
    else setPromptRefused(true);
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      // Escape inside the prompt's name form leaves the form (its own handler), not the menu.
      if (event.key === "Escape" && !(event.target instanceof HTMLInputElement && box.current?.contains(event.target))) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={box} className="relative">
      <button
        type="button"
        // The caret stays in the box: adding a file is part of writing the message.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setOpen((v) => !v)}
        title={t("chat.plusMenu")}
        aria-label={t("chat.plusMenu")}
        aria-haspopup="menu"
        aria-expanded={open}
        className={`relative flex h-6 w-6 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-[var(--cf-hover)] ${
          open ? "bg-[var(--cf-hover)] text-[var(--cf-text)]" : "text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]"
        }`}
      >
        <Plus size={15} />
        {mcpOn > 0 && (
          <span
            aria-hidden
            title={t("chat.mcpActive", { n: String(mcpOn) })}
            className="absolute -right-0.5 -top-0.5 flex h-3 min-w-3 items-center justify-center rounded-full bg-[var(--cf-accent-fill)] px-[3px] text-[8px] font-semibold leading-none text-[var(--cf-on-accent)]"
          >
            {mcpOn}
          </span>
        )}
      </button>

      {/* Kept mounted while shut (hidden), so the MCP section can report its count to the badge. */}
      <div
        role="menu"
        hidden={!open}
        className="absolute bottom-8 left-0 z-30 w-[min(300px,80vw)] rounded-xl border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] p-1.5 text-[12px] shadow-[var(--cf-shadow)]"
      >
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            setOpen(false);
            onAttach();
          }}
          title={attachTitle}
          className="flex w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-left text-[12px] text-[var(--cf-text)] hover:bg-[var(--cf-hover)]"
        >
          <Paperclip size={13} className="shrink-0 text-[var(--cf-text-muted)]" />
          <span className="min-w-0 flex-1 truncate">{t("chat.attachMenu")}</span>
        </button>
        {onPinContext && (
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onPinContext();
            }}
            title={t("chatPins.menuHint")}
            className="flex w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-left text-[12px] text-[var(--cf-text)] hover:bg-[var(--cf-hover)]"
          >
            <Pin size={13} className="shrink-0 text-[var(--cf-text-muted)]" />
            <span className="min-w-0 flex-1 truncate">{t("chatPins.menu")}</span>
          </button>
        )}
        {savePrompt &&
          (promptName === null ? (
            <button
              type="button"
              role="menuitem"
              disabled={!savePrompt.canSave}
              onClick={() => {
                setPromptRefused(false);
                setPromptName(savePrompt.suggest());
              }}
              title={savePrompt.canSave ? t("chat.savePromptHint") : t("chat.savePromptEmpty")}
              className="flex w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-left text-[12px] text-[var(--cf-text)] hover:bg-[var(--cf-hover)] disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent"
            >
              <BookmarkPlus size={13} className="shrink-0 text-[var(--cf-text-muted)]" />
              <span className="min-w-0 flex-1 truncate">{t("chat.savePrompt")}</span>
            </button>
          ) : (
            <form
              className="px-1.5 py-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                commitPrompt();
              }}
            >
              <label className="block text-[11px] text-[var(--cf-text-muted)]" htmlFor="cf-save-prompt-name">
                {t("chat.savePromptName")}
              </label>
              <div className="mt-1 flex items-center gap-1.5">
                <span aria-hidden className="font-mono text-[12px] text-[var(--cf-text-muted)]">/</span>
                <input
                  id="cf-save-prompt-name"
                  // The form replaced the item the pointer was on: the name is what is typed next.
                  autoFocus
                  value={promptName}
                  onChange={(e) => {
                    setPromptName(e.target.value);
                    setPromptRefused(false);
                  }}
                  onKeyDown={(e) => {
                    // Escape leaves the form, not the whole menu.
                    if (e.key === "Escape") {
                      e.stopPropagation();
                      setPromptName(null);
                    }
                  }}
                  spellCheck={false}
                  aria-invalid={promptRefused}
                  className="h-6 min-w-0 flex-1 rounded-md border border-[var(--cf-border)] bg-[var(--cf-surface)] px-1.5 font-mono text-[12px] text-[var(--cf-text)] outline-none focus:border-[var(--cf-accent)]"
                />
                <button
                  type="submit"
                  className="h-6 shrink-0 rounded-md bg-[var(--cf-accent-fill)] px-2 text-[11.5px] text-[var(--cf-on-accent)] hover:bg-[color-mix(in_oklab,var(--cf-accent-fill)_86%,var(--cf-text))]"
                >
                  {t("common.save")}
                </button>
              </div>
              {promptRefused && (
                <p role="alert" className="mt-1 text-[11px] text-[var(--cf-danger)]">
                  {t("chat.savePromptBadName")}
                </p>
              )}
            </form>
          ))}
        {renderMcp && (
          <McpSection>{renderMcp(open, setMcpOn)}</McpSection>
        )}
      </div>
    </div>
  );
}

/** A hairline before the MCP switches — drawn only when the section has something in it. */
function McpSection({ children }: { children: ReactNode }) {
  return <div className="mt-1 border-t border-[var(--cf-border)] pt-1.5 empty:hidden">{children}</div>;
}
