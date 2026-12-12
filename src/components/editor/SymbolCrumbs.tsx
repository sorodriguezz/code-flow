import { memo, useCallback, useEffect, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import type { editor as MonacoEditorNS } from "monaco-editor";
import { ContextMenu } from "../common/ContextMenu";
import {
  kindGlyph,
  normalizeSymbols,
  siblingsAt,
  symbolChainAt,
  toneColor,
  type OutlineSymbol,
  type RawDocumentSymbol,
} from "../../lib/outlineSymbols";
import { useEditorSymbolsStore } from "../../state/editorSymbolsStore";

/** How long typing has to pause before the symbols are asked for again. */
const REFRESH_MS = 450;

type CommandService = { executeCommand: (id: string, ...args: unknown[]) => Promise<unknown> };

/**
 * The open file's symbols, from whichever provider Monaco has for its language.
 *
 * Through Monaco's own `_executeDocumentSymbolProvider` — the command its quick outline (⌘⇧O) reads
 * — so the answer is the same one ⌘⇧O shows: the TypeScript worker or tsserver, a language server,
 * or Monaco's JSON/CSS/HTML support. The command service is the editor's internal one; a Monaco
 * that renames it leaves the trail and the panel empty, not broken.
 */
export async function fetchDocumentSymbols(editor: MonacoEditorNS.IStandaloneCodeEditor): Promise<OutlineSymbol[]> {
  const model = editor.getModel();
  const service = (editor as unknown as { _commandService?: CommandService })._commandService;
  if (!model || !service) return [];
  try {
    const raw = await service.executeCommand("_executeDocumentSymbolProvider", model.uri);
    return normalizeSymbols(Array.isArray(raw) ? (raw as RawDocumentSymbol[]) : []);
  } catch {
    return [];
  }
}

/** Moves the caret to a symbol's name and brings it into view, the way ⌘⇧O does. */
export function revealIn(editor: MonacoEditorNS.IStandaloneCodeEditor, line: number, column: number) {
  editor.setPosition({ lineNumber: line, column });
  editor.revealLineInCenterIfOutsideViewport(line);
  editor.focus();
}

/**
 * The symbols after the file name in the path bar — the function, class or method the caret is in,
 * outermost first — and the pane's symbols handed to the Outline panel while it is focused.
 *
 * A component of its own so the caret moving re-renders this trail and nothing else: the pane it
 * sits in is thousands of lines, and the trail changes only when the caret crosses into another
 * symbol (it is compared by key, not by position).
 */
export const SymbolCrumbs = memo(function SymbolCrumbs({
  editor,
  focused,
  groupId,
  path,
}: {
  /** `null` while Monaco is not what the pane shows (preview, diff, a file still loading). */
  editor: MonacoEditorNS.IStandaloneCodeEditor | null;
  focused: boolean;
  groupId: string;
  path: string | null;
}) {
  const [symbols, setSymbols] = useState<OutlineSymbol[]>([]);
  const [pending, setPending] = useState(true);
  const [chain, setChain] = useState<OutlineSymbol[]>([]);
  const [menu, setMenu] = useState<{ index: number; rect: DOMRect } | null>(null);
  const symbolsRef = useRef<OutlineSymbol[]>([]);

  const reveal = useCallback(
    (line: number, column: number) => {
      if (editor) revealIn(editor, line, column);
    },
    [editor],
  );

  // The trail: recomputed on every caret move, set only when it is a different list of symbols.
  const updateChain = useCallback(() => {
    const position = editor?.getPosition();
    const next = position ? symbolChainAt(symbolsRef.current, position.lineNumber, position.column) : [];
    setChain((prev) =>
      prev.length === next.length && prev.every((s, i) => s.name === next[i].name && s.startLine === next[i].startLine) ? prev : next,
    );
  }, [editor]);

  useEffect(() => {
    if (!editor || !path) {
      symbolsRef.current = [];
      setSymbols([]);
      setChain([]);
      setPending(true);
      return;
    }
    let alive = true;
    let timer = 0;
    const load = () => {
      void fetchDocumentSymbols(editor).then((next) => {
        if (!alive) return;
        symbolsRef.current = next;
        setSymbols(next);
        setPending(false);
        updateChain();
      });
    };
    const later = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(load, REFRESH_MS);
    };
    setPending(true);
    load();
    const subscriptions = [
      editor.onDidChangeModel(() => {
        setPending(true);
        load();
      }),
      editor.onDidChangeModelContent(later),
      editor.onDidChangeModelLanguage(later),
      editor.onDidChangeCursorPosition(updateChain),
    ];
    return () => {
      alive = false;
      window.clearTimeout(timer);
      for (const subscription of subscriptions) subscription.dispose();
    };
  }, [editor, path, updateChain]);

  // The Outline panel reads the focused pane's.
  useEffect(() => {
    if (!focused || !editor || !path) {
      useEditorSymbolsStore.getState().clear(groupId);
      return;
    }
    useEditorSymbolsStore.getState().publish({ groupId, path, symbols, pending, reveal });
  }, [focused, editor, path, symbols, pending, reveal, groupId]);
  useEffect(() => () => useEditorSymbolsStore.getState().clear(groupId), [groupId]);

  if (!editor || chain.length === 0) return null;
  return (
    <>
      {chain.map((symbol, index) => {
        const { glyph, tone } = kindGlyph(symbol.kind);
        return (
          <span key={`${symbol.name}-${symbol.startLine}`} className="flex min-w-0 shrink items-center gap-1">
            <ChevronRight size={12} className="shrink-0" />
            <button
              type="button"
              onClick={(e) => setMenu({ index, rect: e.currentTarget.getBoundingClientRect() })}
              className={`flex min-w-0 items-center gap-1 rounded px-1 py-px hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)] ${
                index === chain.length - 1 ? "text-[var(--cf-text)]" : ""
              } ${menu?.index === index ? "bg-[var(--cf-hover)]" : ""}`}
            >
              <span aria-hidden className="shrink-0 font-mono text-[10px] font-bold" style={{ color: toneColor(tone) }}>
                {glyph}
              </span>
              <span className="truncate">{symbol.name}</span>
            </button>
          </span>
        );
      })}
      {menu && (
        <ContextMenu
          x={menu.rect.left}
          y={menu.rect.bottom}
          anchor={{ top: menu.rect.top, bottom: menu.rect.bottom, left: menu.rect.left, right: menu.rect.right }}
          items={siblingsAt(symbols, chain, menu.index).map((symbol) => {
            const { glyph, tone } = kindGlyph(symbol.kind);
            return {
              label: symbol.name,
              leading: (
                <span aria-hidden className="inline-block w-3.5 text-center font-mono text-[10px] font-bold" style={{ color: toneColor(tone) }}>
                  {glyph}
                </span>
              ),
              onClick: () => reveal(symbol.nameLine, symbol.nameColumn),
            };
          })}
          onClose={() => setMenu(null)}
        />
      )}
    </>
  );
});
