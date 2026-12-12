import { memo, useMemo } from "react";
import {
  Bold,
  BookMarked,
  Code,
  Code2,
  Heading1,
  Heading2,
  Heading3,
  Image,
  Italic,
  Link2,
  List,
  ListChecks,
  ListOrdered,
  Minus,
  Quote,
  Strikethrough,
  Table,
  type LucideIcon,
} from "lucide-react";
import { AiSparkles } from "../common/AiGlyph";
import type { MarkdownTool } from "../../lib/notes/markdownTools";
import type { TranslationKey } from "../../lib/i18n/translations";
import { ICON_BUTTON, ICON_BUTTON_ACCENT } from "./notesChrome";
import { chordLabel } from "../../lib/keys";
import type { ShortcutId } from "../../lib/shortcuts";
import { bindingFor, useShortcutsStore } from "../../state/shortcutsStore";
import { useT } from "../../state/languageStore";

/**
 * The formatting toolbar.
 *
 * The set is chosen, not exhaustive: these are the marks that are genuinely faster to press than
 * to type, plus the three blocks nobody remembers the syntax of (table, fenced code, rule). A
 * button for every construct in CommonMark would be a ribbon, and the two it would add — footnotes,
 * definition lists — are things you look up once and then type.
 *
 * Every entry is a `MarkdownTool`, so this file has no formatting logic at all; it says what the
 * buttons are and `lib/notes/markdownTools` says what they do. That split is what lets the same
 * operations be bound to keyboard chords without a second implementation.
 */

interface Tool {
  icon: LucideIcon;
  labelKey: TranslationKey;
  tool: MarkdownTool;
  /** The registry command that applies it from the keyboard — its key, as the user has it, is what
   *  the tooltip shows. `NoteEditor` registers the handlers (scope `notes.editor`). */
  command?: NoteMarkCommand;
  /** Draws a hairline before this button. */
  separated?: boolean;
  /** What the tour spotlights, for the one button it has a step about. */
  dataTour?: string;
}

/** The marks with a key of their own, and what each one applies. */
export type NoteMarkCommand = "notes.bold" | "notes.italic" | "notes.strike" | "notes.inlineCode" | "notes.link";

export const NOTE_MARKS: Record<NoteMarkCommand, MarkdownTool> = {
  "notes.bold": { kind: "wrap", before: "**", after: "**" },
  "notes.italic": { kind: "wrap", before: "_", after: "_" },
  "notes.strike": { kind: "wrap", before: "~~", after: "~~" },
  "notes.inlineCode": { kind: "wrap", before: "`", after: "`" },
  "notes.link": { kind: "link" },
};

const TOOLS: Tool[] = [
  { icon: Bold, labelKey: "md.bold", tool: NOTE_MARKS["notes.bold"], command: "notes.bold" },
  { icon: Italic, labelKey: "md.italic", tool: NOTE_MARKS["notes.italic"], command: "notes.italic" },
  { icon: Strikethrough, labelKey: "notes.tool.strike", tool: NOTE_MARKS["notes.strike"], command: "notes.strike" },
  { icon: Code, labelKey: "md.code", tool: NOTE_MARKS["notes.inlineCode"], command: "notes.inlineCode" },

  { icon: Heading1, labelKey: "notes.tool.h1", tool: { kind: "line", prefix: "# " }, separated: true },
  { icon: Heading2, labelKey: "notes.tool.h2", tool: { kind: "line", prefix: "## " } },
  { icon: Heading3, labelKey: "notes.tool.h3", tool: { kind: "line", prefix: "### " } },

  { icon: List, labelKey: "md.bullets", tool: { kind: "line", prefix: "- " }, separated: true },
  { icon: ListOrdered, labelKey: "md.numbers", tool: { kind: "ordered" } },
  { icon: ListChecks, labelKey: "notes.tool.task", tool: { kind: "line", prefix: "- [ ] " } },
  { icon: Quote, labelKey: "md.quote", tool: { kind: "line", prefix: "> " } },

  { icon: Link2, labelKey: "md.link", tool: NOTE_MARKS["notes.link"], command: "notes.link", separated: true },
  {
    icon: BookMarked,
    labelKey: "notes.tool.reference",
    tool: { kind: "noteLink" },
    dataTour: "notes-link",
  },
  { icon: Image, labelKey: "notes.tool.image", tool: { kind: "image" } },
  {
    icon: Table,
    labelKey: "notes.tool.table",
    // Three columns and one body row: the smallest table that still *looks* like a table in the
    // preview, so the user can see what they got before filling it in. `Header 1` is selected on
    // insert, so the first keystroke starts replacing it.
    tool: {
      kind: "block",
      text: "| Header 1 | Header 2 | Header 3 |\n| --- | --- | --- |\n|  |  |  |\n",
      select: "Header 1",
    },
  },
  {
    icon: Code2,
    labelKey: "notes.tool.codeBlock",
    // The language slot is what is selected: an unlabelled fence is the commonest thing people
    // leave behind, and it is the one that costs the highlighting.
    tool: { kind: "block", text: "```lang\n\n```\n", select: "lang" },
  },
  { icon: Minus, labelKey: "notes.tool.rule", tool: { kind: "block", text: "---\n" } },
];

export const NoteToolbar = memo(function NoteToolbar({
  onApply,
  onAi,
  aiOpen,
  disabled,
}: {
  onApply: (tool: MarkdownTool) => void;
  /** Opens the AI window over the editor. It lives here, at the end of the marks, rather than up in
   *  the note's header: "write this bit for me" is a thing you do *to the text* while writing, like
   *  bolding a word — not a property of the note like pinning it or exporting it. */
  onAi: () => void;
  /** The window is up: the button reads as pressed, and pressing it again closes it. */
  aiOpen?: boolean;
  /** On in preview mode: the marks have nothing to act on when the source isn't showing. */
  disabled?: boolean;
}) {
  const t = useT();
  const overrides = useShortcutsStore((s) => s.overrides);
  const aiChord = bindingFor("notes.ai", overrides);
  // The keys are the registry's — rebinding one in Ajustes › Atajos moves its hint here — and
  // platform-dependent (⌘ vs Ctrl), so they are worked out once per change rather than per render.
  const labels = useMemo(
    () =>
      TOOLS.map(({ labelKey, command }) => {
        const chord = command ? bindingFor(command as ShortcutId, overrides) : null;
        return chord ? `${t(labelKey)} · ${chordLabel(chord)}` : t(labelKey);
      }),
    [t, overrides],
  );
  const aiLabel = aiChord ? `${t("notes.ai.action")} · ${chordLabel(aiChord)}` : t("notes.ai.action");

  return (
    <div
      className="flex shrink-0 flex-wrap items-center gap-0.5 border-b border-[var(--cf-border)] px-1.5 py-1"
      role="toolbar"
      aria-label={t("notes.formatting")}
    >
      {TOOLS.map(({ icon: Icon, tool, separated, dataTour }, index) => (
        <span key={labels[index]} className="flex items-center">
          {separated && <span className="mx-1 h-4 w-px shrink-0 bg-[var(--cf-border)]" aria-hidden />}
          <button
            type="button"
            // The press must not take focus off the editor, or the selection the tool is about to
            // wrap is gone before it runs.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onApply(tool)}
            disabled={disabled}
            title={labels[index]}
            aria-label={labels[index]}
            data-tour={dataTour}
            className={ICON_BUTTON}
          >
            <Icon size={13} />
          </button>
        </span>
      ))}

      <span className="mx-1 h-4 w-px shrink-0 bg-[var(--cf-border)]" aria-hidden />
      <button
        type="button"
        // Same reason as the marks: the selection the AI window is about to be told to replace is
        // captured on click, and it is gone if the press moves focus out of Monaco first.
        onMouseDown={(event) => event.preventDefault()}
        onClick={onAi}
        disabled={disabled}
        aria-pressed={aiOpen}
        title={aiLabel}
        aria-label={aiLabel}
        data-tour="notes-ai"
        className={`${ICON_BUTTON_ACCENT} ${aiOpen ? "bg-[var(--cf-accent-soft)]" : ""}`}
      >
        <AiSparkles size={13} />
      </button>
    </div>
  );
});
