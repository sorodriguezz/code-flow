import { useMemo, useRef, useState, type ReactNode } from "react";
import { useShortcutHandlers } from "../../lib/shortcutHandlers";
import { Check, CircleX, Download, FlaskConical, GitCommitHorizontal, ListVideo, TextWrap, TriangleAlert } from "lucide-react";
import { ContextMenu, type MenuItem } from "../common/ContextMenu";
import { LanguagePicker } from "./LanguagePicker";
import { FileGlyph } from "../common/FileGlyph";
import { Tooltip } from "../common/Tooltip";
import { Kbd } from "../common/Button";
import { useShortcutChord } from "../../lib/useShortcutHint";
import { useEditorDisplayStore } from "../../state/editorDisplayStore";
import { useCursorBlameStore } from "../../state/cursorBlameStore";
import { useEditorStatusStore, type LineEnding } from "../../state/editorStatusStore";
import { extensionOf, useLanguageOverrideStore } from "../../state/languageOverrideStore";
import { useT } from "../../state/languageStore";
import { NotebookStatusItem } from "./notebook/kernelStatus";
import { EslintStatusItem } from "./EslintStatusItem";
import { countProblems, useProblemsStore } from "../../state/problemsStore";
import { useEditorPanelStore } from "../../state/editorPanelStore";
import { useRecommendedServer } from "./useRecommendedServer";
import { pushSuccessToast } from "../../state/toastStore";

/**
 * The Editor's own status line: who last changed the caret's line, where the caret is, how the file
 * is indented, its encoding and line endings, and what language it was opened as — the user's ask
 * (2026-09-25) with VS Code's bar as the reference, "una línea extra pero solo para Editor".
 *
 * A row of the Editor view rather than more items in the app's status bar: that bar is about the
 * repository and the machine and is on screen in every view, while all of this is about one file and
 * means nothing anywhere else. It describes the pane that has focus (see `editorStatusStore`) and is
 * empty while no pane shows a file in Monaco.
 *
 * The line blame moved here from the app bar for the same reason, and does not follow the setting:
 * that switch is the in-code annotation's alone (the user, 2026-09-25), so this always says who last
 * changed the caret's line. An empty text — a selection, several carets, a blame in flight on a newly
 * opened file — draws nothing.
 */
export function EditorStatusLine() {
  const t = useT();
  const status = useEditorStatusStore((s) => s.status);
  const actions = useEditorStatusStore((s) => s.actions);
  const blame = useCursorBlameStore((s) => s.entry?.text ?? "");
  const [menu, setMenu] = useState<{ items: MenuItem[]; heading: string; anchor: DOMRect } | null>(null);
  const [languageAnchor, setLanguageAnchor] = useState<DOMRect | null>(null);
  /** The language item, which ⌘K M opens the picker from (`editor.changeLanguage`). */
  const languageButtonRef = useRef<HTMLButtonElement>(null);
  useShortcutHandlers(
    {
      "editor.changeLanguage": () => {
        const button = languageButtonRef.current;
        if (!button || !status) return false;
        setLanguageAnchor(button.getBoundingClientRect());
      },
    },
    { root: languageButtonRef },
  );
  const picked = useLanguageOverrideStore((s) => (status ? s.files[status.fileKey] : undefined));
  const associated = useLanguageOverrideStore((s) => {
    const extension = status ? extensionOf(status.path) : null;
    return extension ? s.extensions[extension] : undefined;
  });

  const openMenu = (event: React.MouseEvent<HTMLButtonElement>, heading: string, items: MenuItem[]) => {
    setMenu({ heading, items, anchor: event.currentTarget.getBoundingClientRect() });
  };

  /** A check in a fixed-width box, so checked and unchecked rows line their labels up. */
  const mark = (on: boolean): ReactNode => (
    <span className="flex w-3.5 shrink-0 justify-center">{on && <Check size={13} />}</span>
  );

  const extension = status ? extensionOf(status.path) : null;
  const problemsByOwner = useProblemsStore((s) => s.byOwner);
  const problems = useMemo(() => countProblems(problemsByOwner), [problemsByOwner]);
  const problemsOpen = useEditorPanelStore((s) => s.open && s.tab === "problems");
  const panelTab = useEditorPanelStore((s) => (s.open ? s.tab : null));
  const wordWrap = useEditorDisplayStore((s) => s.wordWrap);
  const wrapKeys = useShortcutChord()("editor.toggleWordWrap");
  /** The repository's `.vscode/extensions.json` recommends a server for this file that is not here. */
  const missingServer = useRecommendedServer(status?.path ?? null, status?.languageId ?? null);

  return (
    <div className="flex h-6 shrink-0 items-center justify-end gap-0.5 border-t border-[var(--cf-border)] px-2 text-[12px] text-[var(--cf-text-muted)]">
      {/* The project's errors and warnings — every file, not just this one — at the far left where
          VS Code keeps them. The toggle for the Problems panel under the groups. */}
      <Tooltip
        side="top"
        label={t("editor.problems")}
        description={t("editor.status.problemsTip", { errors: problems.error, warnings: problems.warning })}
      >
        <button
          onClick={() => useEditorPanelStore.getState().toggle("problems")}
          aria-pressed={problemsOpen}
          aria-label={t("editor.problems")}
          className={`${itemClass} gap-2 tabular-nums`}
        >
          <span className="flex items-center gap-1">
            <CircleX size={13} className={problems.error > 0 ? "text-[var(--cf-danger)]" : ""} />
            {problems.error}
          </span>
          <span className="flex items-center gap-1">
            <TriangleAlert size={13} className={problems.warning > 0 ? "text-[var(--cf-warning)]" : ""} />
            {problems.warning}
          </span>
        </button>
      </Tooltip>
      {/* Beside Problems, as in VS Code's panel: the repository's tests and its tasks.json. */}
      <Tooltip side="top" label={t("tests.tab")}>
        <button
          onClick={() => useEditorPanelStore.getState().toggle("tests")}
          aria-pressed={panelTab === "tests"}
          aria-label={t("tests.tab")}
          className={itemClass}
        >
          <FlaskConical size={13} />
        </button>
      </Tooltip>
      <Tooltip side="top" label={t("tasks.tab")}>
        <button
          onClick={() => useEditorPanelStore.getState().toggle("tasks")}
          aria-pressed={panelTab === "tasks"}
          aria-label={t("tasks.tab")}
          className={`${itemClass} mr-auto`}
        >
          <ListVideo size={13} />
        </button>
      </Tooltip>
      {blame && (
        <span className="mr-1 flex min-w-0 shrink items-center gap-1.5 px-1.5" title={t("editor.status.blameTip")}>
          <GitCommitHorizontal size={13} className="shrink-0" />
          <span className="min-w-0 truncate">{blame}</span>
        </span>
      )}
      {/* The focused notebook's kernel — nothing for any other file. */}
      <NotebookStatusItem />
      {/* What the repository's ESLint says about this file — nothing without one. */}
      <EslintStatusItem />
      {status && actions && (
        <>
          <Tooltip side="top" label={t("editor.status.goToLine")}>
            <button onClick={actions.goToLine} className={itemClass}>
              <span className="tabular-nums">
                {t("editor.status.position", { line: status.line, column: status.column })}
                {status.cursors > 1
                  ? ` · ${t("editor.status.cursors", { count: status.cursors })}`
                  : status.selected > 0
                    ? ` ${t("editor.status.selected", { count: status.selected })}`
                    : ""}
              </span>
            </button>
          </Tooltip>

          <button
            className={itemClass}
            aria-haspopup="menu"
            onClick={(event) =>
              openMenu(event, t("editor.status.indentation"), [
                {
                  label: t("editor.status.indentUsingSpaces"),
                  leading: mark(status.insertSpaces),
                  onClick: () => actions.setIndentation(true, status.tabSize),
                },
                {
                  label: t("editor.status.indentUsingTabs"),
                  leading: mark(!status.insertSpaces),
                  onClick: () => actions.setIndentation(false, status.tabSize),
                },
                ...[2, 4, 8].map((size, at) => ({
                  label: t("editor.status.indentSize", { size }),
                  leading: mark(status.tabSize === size),
                  separated: at === 0,
                  onClick: () => actions.setIndentation(status.insertSpaces, size),
                })),
                {
                  label: t("editor.status.detectIndentation"),
                  leading: mark(false),
                  separated: true,
                  onClick: actions.detectIndentation,
                },
                {
                  label: status.insertSpaces ? t("editor.status.convertToSpaces") : t("editor.status.convertToTabs"),
                  leading: mark(false),
                  onClick: () => actions.convertIndentation(status.insertSpaces),
                },
              ])
            }
          >
            {status.insertSpaces
              ? t("editor.status.spaces", { size: status.tabSize })
              : t("editor.status.tabs", { size: status.tabSize })}
          </button>

          {/* VS Code's encoding item: reopen the file read as another encoding, or save it as one. A
              file not in UTF-8 is saved back in its own (`fsops::encode_as`). */}
          <button
            className={itemClass}
            aria-haspopup="menu"
            title={t("editor.status.encoding")}
            onClick={(event) => {
              const file = useEditorStatusStore.getState().fileActions;
              if (!file) return;
              const current = status.encoding.toLowerCase();
              const list = (pick: (encoding: string) => void) =>
                ENCODINGS.map(([id, label]) => ({
                  label: `${label} · ${id.toUpperCase()}`,
                  leading: mark(current === id),
                  onClick: () => pick(id),
                }));
              openMenu(event, t("editor.status.encodingMenu"), [
                {
                  label: t("editor.status.reopenWithEncoding"),
                  onClick: () => {},
                  children: list((id) => file.reopenWithEncoding(status.path, id)),
                },
                {
                  label: t("editor.status.saveWithEncoding"),
                  onClick: () => {},
                  children: list((id) => file.saveWithEncoding(status.path, id)),
                },
              ]);
            }}
          >
            {status.encoding}
          </button>

          <button
            className={itemClass}
            aria-haspopup="menu"
            title={t("editor.status.eolTip", { eol: status.eol })}
            onClick={(event) =>
              openMenu(
                event,
                t("editor.status.eol"),
                (["LF", "CRLF"] as LineEnding[]).map((eol) => ({
                  label: eol === "LF" ? t("editor.status.eolLf") : t("editor.status.eolCrlf"),
                  leading: mark(status.eol === eol),
                  onClick: () => {
                    if (eol !== status.eol) actions.setEol(eol);
                  },
                })),
              )
            }
          >
            {status.eol}
          </button>

          {/* Word wrap, where the rest of "how this file is laid out" already is — and lit while it
              is on, because a wrapped line looks like two and the reason should be on screen. The
              Editor's preference, not this file's: see `editorDisplayStore`. */}
          <Tooltip
            side="top"
            label={t("editor.wordWrap")}
            description={wordWrap ? t("editor.status.wordWrapOn") : t("editor.status.wordWrapOff")}
            trailing={wrapKeys ? <Kbd>{wrapKeys}</Kbd> : undefined}
          >
            <button
              onClick={() => void useEditorDisplayStore.getState().toggleWordWrap()}
              aria-pressed={wordWrap}
              aria-label={t("editor.wordWrap")}
              className={`${itemClass} ${wordWrap ? "text-[var(--cf-accent)]" : ""}`}
            >
              <TextWrap size={13} />
            </button>
          </Tooltip>

          {missingServer && (
            <Tooltip
              side="top"
              label={t("editor.status.recommendedServer", { name: missingServer.label })}
              description={missingServer.install}
            >
              <button
                onClick={() => {
                  const command = missingServer.install.split("·")[0].trim();
                  void navigator.clipboard.writeText(command).then(() => pushSuccessToast(t("editor.status.installCopied", { command })));
                }}
                aria-label={t("editor.status.recommendedServer", { name: missingServer.label })}
                className={`${itemClass} gap-1 text-[var(--cf-warning)]`}
              >
                <Download size={12} />
                {missingServer.label}
              </button>
            </Tooltip>
          )}

          {/* Chosen by hand from here (`LanguagePicker`), or detected — and the tooltip says which. The
              mousedown is kept from the picker's outside-click while it is open, so a second press on
              this closes it instead of closing and reopening it. */}
          <button
            ref={languageButtonRef}
            className={`${itemClass} gap-1.5`}
            aria-haspopup="dialog"
            aria-expanded={languageAnchor !== null}
            title={
              picked
                ? t("editor.status.languagePicked")
                : associated
                  ? t("editor.status.languageAssociated", { ext: extension ?? "" })
                  : extension
                    ? t("editor.status.languageByExt", { ext: extension })
                    : t("editor.status.languageByName")
            }
            onMouseDown={(event) => {
              if (languageAnchor) event.stopPropagation();
            }}
            onClick={(event) => {
              // Measured here, not inside the updater: React runs that later, by which time the
              // event's `currentTarget` has been cleared — reading it there took the whole view down.
              const rect = event.currentTarget.getBoundingClientRect();
              setLanguageAnchor((open) => (open ? null : rect));
            }}
          >
            <FileGlyph path={status.path} size={13} />
            {status.languageId === "plaintext" ? t("editor.status.plainText") : status.languageName}
          </button>
        </>
      )}
      {languageAnchor && status && (
        <LanguagePicker
          anchor={languageAnchor}
          path={status.path}
          fileKey={status.fileKey}
          onClose={() => setLanguageAnchor(null)}
        />
      )}
      {menu && (
        <ContextMenu
          x={menu.anchor.left}
          y={menu.anchor.top}
          heading={menu.heading}
          items={menu.items}
          anchor={{
            top: menu.anchor.top,
            bottom: menu.anchor.bottom,
            left: menu.anchor.left,
            right: menu.anchor.right,
            align: "end",
          }}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}

/** What the encoding menu offers — WHATWG names, as `encoding_rs` reads them, and what each is for. */
const ENCODINGS: [string, string][] = [
  ["utf-8", "Unicode"],
  ["utf-16le", "Unicode"],
  ["utf-16be", "Unicode"],
  ["windows-1252", "Western"],
  ["iso-8859-1", "Western"],
  ["iso-8859-15", "Western"],
  ["windows-1250", "Central European"],
  ["iso-8859-2", "Central European"],
  ["windows-1251", "Cyrillic"],
  ["koi8-r", "Cyrillic"],
  ["windows-1253", "Greek"],
  ["windows-1254", "Turkish"],
  ["shift_jis", "Japanese"],
  ["euc-jp", "Japanese"],
  ["gbk", "Simplified Chinese"],
  ["big5", "Traditional Chinese"],
  ["euc-kr", "Korean"],
];

const itemClass =
  "flex h-5 shrink-0 items-center whitespace-nowrap rounded-[4px] px-1.5 hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]";
