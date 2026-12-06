/**
 * A note that cites something gone — a file of one of the workspace's repositories that git knows
 * was there and is not any more — says so quietly: a count in the status bar, and a dotted
 * underline on the citation in the preview. No toast, no colour that asks for attention: the note
 * is not wrong, it is older than the code, and whether that matters is the reader's call.
 *
 * The check runs in Rust (`docs_check`), on the note as it was last saved, without a model and
 * without sending anything anywhere. It is asked when the note opens and again after each save.
 */
import { useEffect, useRef, useState, type RefObject } from "react";
import { Unlink } from "lucide-react";
import { markedLines } from "../../lib/quality/docs";
import { notesCheckCitations, type NoteCitationMark } from "../../lib/tauri/docsCheckCommands";
import { useDismissOnOutside } from "../../lib/useDismissOnOutside";
import { useT } from "../../state/languageStore";
import { popoverClass } from "../common/recipes";

/** What a note cites that is gone, as of its last save. Empty while it is being asked. */
export function useStaleCitations(noteId: string | null, savedAt: string | null | undefined): NoteCitationMark[] {
  const [marks, setMarks] = useState<NoteCitationMark[]>([]);
  useEffect(() => {
    setMarks([]);
  }, [noteId]);
  useEffect(() => {
    if (!noteId) return;
    let cancelled = false;
    // After a save settles, not on it: a note saved every few seconds while it is written is
    // asked about once the writing pauses.
    const timer = setTimeout(() => {
      void notesCheckCitations(noteId)
        .then((found) => {
          if (!cancelled) setMarks(found);
        })
        // A side note, not an error: a lookup that fails marks nothing.
        .catch(() => {});
    }, 900);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [noteId, savedAt]);
  return marks;
}

/** Underlines, in the rendered note, the citations that are gone. `renderedOf` is whatever the
 *  preview was rendered from: the marks are put back each time it is drawn again. */
export function useMarkedPreview(pane: RefObject<HTMLElement | null>, marks: readonly NoteCitationMark[], renderedOf: string, hint: (mark: NoteCitationMark) => string): void {
  useEffect(() => {
    const root = pane.current;
    if (!root) return;
    const frame = requestAnimationFrame(() => {
      for (const element of root.querySelectorAll<HTMLElement>("[data-stale-citation]")) {
        element.removeAttribute("data-stale-citation");
        element.style.textDecoration = "";
        element.removeAttribute("title");
      }
      if (marks.length === 0) return;
      for (const element of root.querySelectorAll<HTMLElement>("code, a, img")) {
        if (element.closest("pre")) continue;
        const written = element instanceof HTMLImageElement ? element.getAttribute("src") : element instanceof HTMLAnchorElement ? (element.getAttribute("href") ?? element.textContent) : element.textContent;
        const mark = marks.find((candidate) => candidate.cited === written?.trim());
        if (!mark) continue;
        element.setAttribute("data-stale-citation", "");
        element.style.textDecoration = "underline dotted var(--cf-text-faint)";
        element.title = hint(mark);
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [pane, marks, renderedOf, hint]);
}

/** The status bar's count, and behind it the list: what each citation was, and what to do. */
export function StaleCitationsChip({ marks, onGoToLine }: { marks: readonly NoteCitationMark[]; onGoToLine?: (line: number) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useDismissOnOutside(open, () => setOpen(false), [button, list]);
  useEffect(() => {
    if (marks.length === 0) setOpen(false);
  }, [marks.length]);
  if (marks.length === 0) return null;
  const lines = markedLines(marks);
  return (
    <span className="relative">
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        className="flex items-center gap-1 rounded px-1 text-[11px] text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--cf-accent)]"
        onClick={() => setOpen(!open)}
        onKeyDown={(event) => {
          if (event.key === "Escape") setOpen(false);
        }}
      >
        <Unlink size={11} className="shrink-0" aria-hidden />
        {t(marks.length === 1 ? "notes.staleOne" : "notes.staleMany", { n: marks.length })}
      </button>
      {open && (
        <div ref={list} role="dialog" aria-label={t("notes.staleTitle")} className={`${popoverClass} absolute bottom-full left-0 z-30 mb-1 max-h-[320px] w-[420px] max-w-[80vw] overflow-y-auto p-2.5`}>
          <p className="mb-1.5 text-[12px] font-medium text-[var(--cf-text)]">{t("notes.staleTitle")}</p>
          <p className="mb-2 text-[11.5px] leading-snug text-[var(--cf-text-muted)]">{t("notes.staleHint", { lines: lines.length })}</p>
          <ul className="space-y-2">
            {marks.map((mark, index) => (
              <li key={`${mark.line}:${mark.cited}:${index}`} className="text-[12px]">
                <p className="text-[var(--cf-text)] [overflow-wrap:anywhere]">{mark.title}</p>
                <p className="text-[11.5px] text-[var(--cf-text-muted)] [overflow-wrap:anywhere]">
                  {mark.repository}
                  {mark.detail ? ` · ${mark.detail}` : ""}
                </p>
                {mark.fix && <p className="text-[11.5px] text-[var(--cf-text-muted)] [overflow-wrap:anywhere]">{mark.fix}</p>}
                {onGoToLine && mark.line > 0 && (
                  <button
                    type="button"
                    className="text-[11.5px] text-[var(--cf-accent)] hover:underline"
                    onClick={() => {
                      onGoToLine(mark.line);
                      setOpen(false);
                    }}
                  >
                    {t("notes.staleGoTo", { line: mark.line })}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </span>
  );
}
