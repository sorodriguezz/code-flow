import { useCallback, useEffect, useRef, useState } from "react";
import { BookText, Pencil, X } from "lucide-react";
import { MAX_SAVED_PROMPTS, freePromptName, promptName, suggestPromptName, type SavedPrompt } from "../../lib/savedPrompts";
import { isMac } from "../../lib/platform";
import type { TranslationKey } from "../../lib/i18n/translations";
import { useT } from "../../state/languageStore";
import { EMPTY_PROMPTS, useSavedPromptsStore, type PromptOutcome } from "../../state/savedPromptsStore";
import { useToastStore } from "../../state/toastStore";
import { roundButton } from "./ComposerActions";
import { ComposerMenu } from "./ComposerMenu";

export const PROMPT_ERROR: Record<Exclude<PromptOutcome, "ok">, TranslationKey> = {
  badName: "chat.savePromptBadName",
  taken: "chat.prompts.taken",
  full: "chat.prompts.full",
  failed: "chat.prompts.failed",
};

/** Deletes a saved prompt, with «Deshacer» in the notice. From «Prompts» and from the `/` menu. */
export function useDeletePrompt(workspaceId: string | null | undefined) {
  const t = useT();
  return async (name: string) => {
    if (!workspaceId) return;
    const { pushToast } = useToastStore.getState();
    const store = useSavedPromptsStore.getState();
    const removed = await store.remove(workspaceId, name);
    if (!removed) return pushToast(t("chat.prompts.failed"));
    pushToast(t("chat.prompts.deleted", { name }), "info", {
      action: {
        label: t("common.undo"),
        run: () =>
          void store.restore(workspaceId, removed).then((outcome) => {
            if (outcome !== "ok") pushToast(t(PROMPT_ERROR[outcome], { max: MAX_SAVED_PROMPTS }));
          }),
      },
    });
  };
}

const FIELD = "min-w-0 rounded-md border border-[var(--cf-border)] bg-[var(--cf-surface)] px-1.5 text-[12px] text-[var(--cf-text)] outline-none focus:border-[var(--cf-accent)]";
const PRIMARY =
  "h-6 shrink-0 rounded-md bg-[var(--cf-accent-fill)] px-2 text-[11.5px] text-[var(--cf-on-accent)] enabled:hover:bg-[color-mix(in_oklab,var(--cf-accent-fill)_86%,var(--cf-text))] disabled:opacity-50";
const ICON = "flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)]";

/**
 * «Prompts», inside the box: keep what is written under a name, and the workspace's saved ones to
 * use, change or delete. The `/` menu offers the same list to whoever types.
 */
export function PromptsButton({ workspaceId, draft, onUse }: { workspaceId: string; draft: string; onUse: (text: string) => void }) {
  const t = useT();
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <button
        ref={anchor}
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          useSavedPromptsStore.getState().ensureLoaded(workspaceId);
          setOpen((was) => !was);
        }}
        title={`${t("chat.prompts.title")}\n${t("chat.prompts.hint")}`}
        aria-label={t("chat.prompts.title")}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={roundButton(open)}
      >
        <BookText size={14} />
      </button>
      <ComposerMenu anchor={anchor} open={open} onClose={close} width={Math.min(330, window.innerWidth - 16)} role="dialog" label={t("chat.prompts.title")} className="rounded-xl p-2.5">
        <PromptsPanel
          workspaceId={workspaceId}
          draft={draft}
          onUse={(text) => {
            close();
            onUse(text);
          }}
        />
      </ComposerMenu>
    </>
  );
}

function PromptsPanel({ workspaceId, draft, onUse }: { workspaceId: string; draft: string; onUse: (text: string) => void }) {
  const t = useT();
  const prompts = useSavedPromptsStore((s) => s.byWorkspace[workspaceId]) ?? EMPTY_PROMPTS;
  const remove = useDeletePrompt(workspaceId);
  const [editing, setEditing] = useState<string | null>(null);
  const canSave = draft.trim().length > 0 && !draft.trim().startsWith("/");
  return (
    <>
      {canSave ? (
        <SaveForm key={draft} workspaceId={workspaceId} draft={draft} prompts={prompts} />
      ) : (
        <p className="text-[11px] leading-snug text-[var(--cf-text-muted)]">{t("chat.prompts.writeToSave")}</p>
      )}
      <div className="mt-2.5 border-t border-[var(--cf-border)] pt-2">
        <p className="mb-1 text-[11px] font-semibold text-[var(--cf-text)]">{t("chat.commandsPrompts")}</p>
        {prompts.length === 0 && <p className="py-1 text-[11px] text-[var(--cf-text-muted)]">{t("chat.prompts.none")}</p>}
        <div className="-mx-1 max-h-[280px] overflow-y-auto">
          {prompts.map((prompt) =>
            editing === prompt.name ? (
              <EditForm key={prompt.name} workspaceId={workspaceId} prompt={prompt} onDone={() => setEditing(null)} />
            ) : (
              <div key={prompt.name} className="flex items-center rounded-md pr-0.5 hover:bg-[var(--cf-hover)]">
                <button type="button" onClick={() => onUse(prompt.text)} title={`${t("chat.prompts.use")}\n\n${prompt.text}`} className="min-w-0 flex-1 px-1 py-1 text-left">
                  <span className="block truncate font-mono text-[12px] text-[var(--cf-text)]">/{prompt.name}</span>
                  <span className="block truncate text-[11px] text-[var(--cf-text-muted)]">{prompt.text.replace(/\s+/g, " ")}</span>
                </button>
                <button type="button" onClick={() => setEditing(prompt.name)} title={t("common.edit")} aria-label={t("chat.prompts.edit", { name: prompt.name })} className={`${ICON} hover:text-[var(--cf-text)]`}>
                  <Pencil size={12} />
                </button>
                <button type="button" onClick={() => void remove(prompt.name)} title={t("common.delete")} aria-label={t("chat.deletePrompt", { name: prompt.name })} className={`${ICON} hover:text-[var(--cf-danger)]`}>
                  <X size={13} />
                </button>
              </div>
            ),
          )}
        </div>
      </div>
    </>
  );
}

function SaveForm({ workspaceId, draft, prompts }: { workspaceId: string; draft: string; prompts: readonly SavedPrompt[] }) {
  const t = useT();
  /** `null` until typed in: the suggestion follows the list, which may still be on its way. */
  const [typed, setTyped] = useState<string | null>(null);
  const [error, setError] = useState<PromptOutcome>("ok");
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const suggested = suggestPromptName(draft);
  const name = typed ?? (suggested && !saved ? freePromptName(prompts, suggested) : suggested);
  const exists = prompts.some((p) => p.name === promptName(name));
  if (saved) return <p role="status" className="text-[11.5px] text-[var(--cf-text-muted)]">{t("chat.promptSaved", { name: promptName(name) ?? name })}</p>;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (busy) return;
        setBusy(true);
        setTyped(name);
        void useSavedPromptsStore
          .getState()
          .save(workspaceId, name, draft, exists)
          .then((outcome) => {
            setBusy(false);
            setError(outcome);
            setSaved(outcome === "ok");
          });
      }}
    >
      <label className="block text-[11px] text-[var(--cf-text-muted)]" htmlFor="cf-save-prompt-name">
        {t("chat.prompts.saveDraft")}
      </label>
      <div className="mt-1 flex items-center gap-1.5">
        <span aria-hidden className="font-mono text-[12px] text-[var(--cf-text-muted)]">/</span>
        <input
          id="cf-save-prompt-name"
          aria-label={t("chat.savePromptName")}
          value={name}
          onChange={(e) => {
            setTyped(e.target.value);
            setError("ok");
          }}
          spellCheck={false}
          aria-invalid={error !== "ok"}
          className={`h-6 flex-1 font-mono ${FIELD}`}
        />
        <button type="submit" disabled={busy} className={PRIMARY}>
          {t(exists ? "chat.prompts.replace" : "common.save")}
        </button>
      </div>
      <PromptError outcome={error} />
    </form>
  );
}

function EditForm({ workspaceId, prompt, onDone }: { workspaceId: string; prompt: SavedPrompt; onDone: () => void }) {
  const t = useT();
  const [name, setName] = useState(prompt.name);
  const [text, setText] = useState(prompt.text);
  const [error, setError] = useState<PromptOutcome>("ok");
  const [busy, setBusy] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    area.current?.focus();
    area.current?.scrollIntoView({ block: "nearest" });
  }, []);
  const save = () => {
    if (busy || !text.trim()) return;
    setBusy(true);
    void useSavedPromptsStore
      .getState()
      .edit(workspaceId, prompt.name, name, text)
      .then((outcome) => {
        setBusy(false);
        setError(outcome);
        if (outcome === "ok") onDone();
      });
  };
  return (
    <form
      className="mx-1 my-1 rounded-lg border border-[var(--cf-border)] p-2"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      onKeyDown={(e) => {
        // Escape leaves the edit, not the whole panel.
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onDone();
        } else if (e.key === "Enter" && (isMac() ? e.metaKey : e.ctrlKey)) {
          e.preventDefault();
          save();
        }
      }}
    >
      <div className="flex items-center gap-1.5">
        <span aria-hidden className="font-mono text-[12px] text-[var(--cf-text-muted)]">/</span>
        <input value={name} onChange={(e) => { setName(e.target.value); setError("ok"); }} aria-label={t("chat.savePromptName")} spellCheck={false} className={`h-6 flex-1 font-mono ${FIELD}`} />
      </div>
      <textarea ref={area} value={text} onChange={(e) => setText(e.target.value)} aria-label={t("chat.prompts.text")} rows={5} className={`mt-1.5 w-full resize-y py-1 leading-snug ${FIELD}`} />
      <PromptError outcome={error} />
      <div className="mt-1 flex justify-end gap-1.5">
        <button type="button" onClick={onDone} className="h-6 rounded-md px-2 text-[11.5px] text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]">
          {t("common.cancel")}
        </button>
        <button type="submit" disabled={busy || !text.trim()} className={PRIMARY}>
          {t("common.save")}
        </button>
      </div>
    </form>
  );
}

function PromptError({ outcome }: { outcome: PromptOutcome }) {
  const t = useT();
  if (outcome === "ok") return null;
  return (
    <p role="alert" className="mt-1 text-[11px] text-[var(--cf-danger)]">
      {t(PROMPT_ERROR[outcome], { max: MAX_SAVED_PROMPTS })}
    </p>
  );
}
