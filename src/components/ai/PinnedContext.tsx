import { useEffect, useMemo, useState } from "react";
import { FileText, NotebookText, Pin, TextQuote, X } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { ApiModal } from "../api/ApiModal";
import { Button } from "../common/Button";
import { MAX_PINS, PIN_TEXT_CHARS, cleanPinPath, pinLabel, type ChatPin } from "../../lib/chatPins";
import { locateRepoFile, locateWorkspaceFile } from "../../lib/openRepoFile";
import { readFileText } from "../../lib/tauri/commands";
import { notesLoadTree } from "../../lib/tauri/notesCommands";
import { NO_PINS, useChatPinsStore } from "../../state/chatPinsStore";
import { useEditorStatusStore } from "../../state/editorStatusStore";
import { useT } from "../../state/languageStore";
import { useWorkspaceStore } from "../../state/workspaceStore";

/** The repositories a chat's pinned files may come from: the repository chat's one, or the
 *  workspace chat's all. `spans` says which — a workspace chat names a file with its repository. */
export interface PinScope {
  conversationId: string;
  workspaceId: string | null;
  projects: readonly { id: string; name: string; local_path: string }[];
  spans: boolean;
}

const ICON: Record<ChatPin["kind"], LucideIcon> = { file: FileText, note: NotebookText, text: TextQuote };

/** A conversation's pins, read once its composer shows. */
export function useChatPins(conversationId: string): ChatPin[] {
  useEffect(() => useChatPinsStore.getState().ensureLoaded(conversationId), [conversationId]);
  return useChatPinsStore((s) => s.byChat[conversationId]) ?? NO_PINS;
}

function repoOf(pin: ChatPin, scope: PinScope): string | null {
  if (pin.kind !== "file" || !scope.spans) return null;
  return scope.projects.find((project) => project.id === pin.projectId)?.name ?? null;
}

function describe(pin: ChatPin, scope: PinScope): string {
  if (pin.kind === "file") {
    const repo = repoOf(pin, scope);
    return repo ? `${repo}/${pin.path}` : pin.path;
  }
  return pin.kind === "note" ? pin.title || pin.noteId : pin.text;
}

/**
 * The pins of a chat, as chips inside its composer: what the conversation keeps in mind without
 * being told again. Not drawn while there are none — the way in is the composer's pin button.
 */
export function PinnedChips({ scope, onOpen }: { scope: PinScope; onOpen: () => void }) {
  const t = useT();
  const pins = useChatPins(scope.conversationId);
  if (pins.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1 px-0.5" aria-label={t("chatPins.title")} role="group">
      <button
        type="button"
        onClick={onOpen}
        title={t("chatPins.title")}
        aria-label={t("chatPins.title")}
        className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--cf-accent)] hover:bg-[var(--cf-hover)]"
      >
        <Pin size={11} />
      </button>
      {pins.map((pin, index) => {
        const Icon = ICON[pin.kind];
        const name = pinLabel(pin, repoOf(pin, scope));
        return (
          <span
            key={`${pin.kind}:${index}`}
            title={`${t(`chatPins.kind.${pin.kind}`)}: ${describe(pin, scope)}`}
            className="flex h-5 max-w-[14rem] items-center gap-1 rounded border border-[var(--cf-border)] bg-[var(--cf-surface)] pl-1.5 pr-0.5 text-[11px] text-[var(--cf-text-muted)]"
          >
            <Icon size={10} className="shrink-0" />
            <span className="truncate">{name}</span>
            <button
              type="button"
              onClick={() => useChatPinsStore.getState().remove(scope.conversationId, index)}
              title={t("chatPins.remove", { name })}
              aria-label={t("chatPins.remove", { name })}
              className="flex h-4 w-4 shrink-0 items-center justify-center rounded hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
            >
              <X size={10} />
            </button>
          </span>
        );
      })}
    </div>
  );
}

const FIELD =
  "min-w-0 flex-1 rounded-md border border-[var(--cf-border)] bg-[var(--cf-surface)] px-2 py-1 text-[12px] outline-none focus:border-[var(--cf-accent)]";
const LABEL = "mb-1 block text-[11.5px] font-medium text-[var(--cf-text)]";
const HINT = "mt-1 text-[10.5px] leading-snug text-[var(--cf-text-muted)]";

/**
 * «Contexto fijado»: what is pinned to this chat, and the three things that can be — a few lines of
 * instructions, a file of a repository the chat reaches, a note of the workspace. What each pin
 * brings is decided when a turn runs (`context::pinned` in the backend); here the user only chooses.
 */
export function PinContextDialog({ scope, onClose }: { scope: PinScope; onClose: () => void }) {
  const t = useT();
  const pins = useChatPins(scope.conversationId);
  const full = pins.length >= MAX_PINS;
  const store = useChatPinsStore.getState();

  // ── Instructions: one slot, edited in place.
  const pinnedText = pins.find((pin) => pin.kind === "text");
  const [text, setText] = useState(pinnedText?.kind === "text" ? pinnedText.text : "");
  const pinText = () => {
    if (text.trim()) store.add(scope.conversationId, { kind: "text", text });
  };

  // ── A file: typed, or the one the editor has open when it is one of this chat's.
  const [path, setPath] = useState("");
  const [fileError, setFileError] = useState(false);
  const [checking, setChecking] = useState(false);
  const activeProjectId = useWorkspaceStore((s) => s.activeProjectId);
  const shown = useEditorStatusStore((s) => s.status?.path ?? null);
  const editorProject = scope.projects.find((project) => project.id === activeProjectId) ?? null;
  // A scratch tab's path starts with `/` and names no file of the repository.
  const editorFile = editorProject && shown && !shown.startsWith("/") ? cleanPinPath(shown) : null;

  const pinFile = async (projectId: string, relPath: string) => {
    const project = scope.projects.find((candidate) => candidate.id === projectId);
    const clean = cleanPinPath(relPath);
    if (!project || !clean) {
      setFileError(true);
      return;
    }
    setChecking(true);
    try {
      // Read once to know it is there and is text: a pin that names nothing would only tell the
      // engine "it no longer exists" on every new session.
      await readFileText(project.local_path, clean);
      const added = store.add(scope.conversationId, scope.spans ? { kind: "file", path: clean, projectId } : { kind: "file", path: clean });
      setFileError(!added);
      if (added) setPath("");
    } catch {
      setFileError(true);
    } finally {
      setChecking(false);
    }
  };
  const pinTyped = () => {
    const found = scope.spans
      ? locateWorkspaceFile(path, scope.projects, editorProject?.id)
      : locateRepoFile(path, scope.projects, scope.projects[0]?.id);
    if (!found) {
      setFileError(true);
      return;
    }
    void pinFile(found.projectId, found.relPath);
  };

  // ── A note of the workspace, found by its title.
  const [needle, setNeedle] = useState("");
  const [notes, setNotes] = useState<{ id: string; title: string; book: string }[]>([]);
  useEffect(() => {
    if (!scope.workspaceId) return;
    let live = true;
    void notesLoadTree(scope.workspaceId)
      .then((tree) => {
        const books = new Map(tree.books.map((book) => [book.id, book.name]));
        if (live)
          setNotes(
            tree.notes
              .filter((note) => note.title.trim())
              .map((note) => ({ id: note.id, title: note.title.trim(), book: note.book_id ? (books.get(note.book_id) ?? "") : "" })),
          );
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [scope.workspaceId]);
  const matches = useMemo(() => {
    const wanted = needle.trim().toLowerCase();
    if (!wanted) return [];
    return notes.filter((note) => note.title.toLowerCase().includes(wanted)).slice(0, 6);
  }, [needle, notes]);

  return (
    <ApiModal
      icon={Pin}
      title={t("chatPins.title")}
      subtitle={t("chatPins.subtitle")}
      width="max-w-xl"
      onClose={onClose}
      footer={
        <div className="flex w-full items-center gap-2">
          <span className="min-w-0 flex-1 text-[11.5px] text-[var(--cf-text-muted)]">{t("chatPins.count", { n: String(pins.length), max: String(MAX_PINS) })}</span>
          <Button variant="secondary" onClick={onClose}>
            {t("common.close")}
          </Button>
        </div>
      }
    >
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 text-[12px]">
        <p className="text-[11.5px] leading-relaxed text-[var(--cf-text-muted)]">{t("chatPins.lead")}</p>

        {pins.length === 0 ? (
          <p className="rounded-md border border-dashed border-[var(--cf-border)] px-3 py-2 text-[11.5px] text-[var(--cf-text-muted)]">{t("chatPins.none")}</p>
        ) : (
          <ul className="space-y-1">
            {pins.map((pin, index) => {
              const Icon = ICON[pin.kind];
              const name = pinLabel(pin, repoOf(pin, scope));
              return (
                <li key={`${pin.kind}:${index}`} className="flex items-start gap-2 rounded-md border border-[var(--cf-border)] px-2 py-1.5">
                  <Icon size={13} className="mt-0.5 shrink-0 text-[var(--cf-text-muted)]" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[10.5px] uppercase tracking-wide text-[var(--cf-text-muted)]">{t(`chatPins.kind.${pin.kind}`)}</span>
                    <span className={`block break-words ${pin.kind === "text" ? "line-clamp-3 whitespace-pre-wrap" : "font-mono text-[11.5px]"}`}>{describe(pin, scope)}</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => store.remove(scope.conversationId, index)}
                    title={t("chatPins.remove", { name })}
                    aria-label={t("chatPins.remove", { name })}
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
                  >
                    <X size={13} />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {full && <p className="text-[11.5px] text-[var(--cf-warning)]">{t("chatPins.full", { max: String(MAX_PINS) })}</p>}

        <div>
          <label htmlFor="cf-pin-text" className={LABEL}>
            {t("chatPins.text.label")}
          </label>
          <textarea
            id="cf-pin-text"
            value={text}
            onChange={(e) => setText(e.target.value.slice(0, PIN_TEXT_CHARS))}
            rows={3}
            placeholder={t("chatPins.text.placeholder")}
            className={`${FIELD} w-full resize-y leading-relaxed`}
          />
          <div className="mt-1.5 flex justify-end">
            <Button variant="secondary" onClick={pinText} disabled={!text.trim() || (full && !pinnedText) || text.trim() === (pinnedText?.kind === "text" ? pinnedText.text : null)}>
              {pinnedText ? t("chatPins.text.update") : t("chatPins.text.pin")}
            </Button>
          </div>
        </div>

        {scope.projects.length > 0 && (
          <div>
            <label htmlFor="cf-pin-file" className={LABEL}>
              {t("chatPins.file.label")}
            </label>
            <form
              className="flex items-center gap-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                pinTyped();
              }}
            >
              <input
                id="cf-pin-file"
                value={path}
                onChange={(e) => {
                  setPath(e.target.value);
                  setFileError(false);
                }}
                spellCheck={false}
                placeholder={t(scope.spans ? "chatPins.file.placeholderWorkspace" : "chatPins.file.placeholderRepo")}
                aria-invalid={fileError}
                aria-describedby="cf-pin-file-hint"
                className={`${FIELD} font-mono`}
              />
              <Button variant="secondary" type="submit" disabled={!path.trim() || full || checking}>
                {t("chatPins.file.pin")}
              </Button>
            </form>
            {fileError && (
              <p role="alert" className="mt-1 text-[11px] text-[var(--cf-danger)]">
                {t("chatPins.file.notFound")}
              </p>
            )}
            {editorProject && editorFile && (
              <button
                type="button"
                disabled={full || checking}
                onClick={() => void pinFile(editorProject.id, editorFile)}
                className="mt-1.5 flex max-w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-[11.5px] text-[var(--cf-accent)] hover:bg-[var(--cf-hover)] disabled:cursor-not-allowed disabled:opacity-45"
              >
                <FileText size={12} className="shrink-0" />
                <span className="truncate">{t("chatPins.file.open", { path: scope.spans ? `${editorProject.name}/${editorFile}` : editorFile })}</span>
              </button>
            )}
            <p id="cf-pin-file-hint" className={HINT}>
              {t("chatPins.file.hint")}
            </p>
          </div>
        )}

        {scope.workspaceId && (
          <div>
            <label htmlFor="cf-pin-note" className={LABEL}>
              {t("chatPins.note.label")}
            </label>
            <input
              id="cf-pin-note"
              value={needle}
              onChange={(e) => setNeedle(e.target.value)}
              placeholder={t("chatPins.note.placeholder")}
              aria-describedby="cf-pin-note-hint"
              className={`${FIELD} w-full`}
            />
            {needle.trim() &&
              (matches.length === 0 ? (
                <p className="mt-1 text-[11px] text-[var(--cf-text-muted)]">{t("chatPins.note.none")}</p>
              ) : (
                <ul className="mt-1 space-y-0.5">
                  {matches.map((note) => (
                    <li key={note.id}>
                      <button
                        type="button"
                        disabled={full}
                        onClick={() => {
                          if (store.add(scope.conversationId, { kind: "note", noteId: note.id, title: note.title })) setNeedle("");
                        }}
                        className="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left hover:bg-[var(--cf-hover)] disabled:cursor-not-allowed disabled:opacity-45"
                      >
                        <NotebookText size={12} className="shrink-0 text-[var(--cf-text-muted)]" />
                        <span className="min-w-0 flex-1 truncate">{note.title}</span>
                        {note.book && <span className="shrink-0 text-[10.5px] text-[var(--cf-text-muted)]">{note.book}</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              ))}
            <p id="cf-pin-note-hint" className={HINT}>
              {t("chatPins.note.hint")}
            </p>
          </div>
        )}
      </div>
    </ApiModal>
  );
}
