import { useState } from "react";
import * as monaco from "monaco-editor";
import { Check, Loader2 } from "lucide-react";
import { ContextMenu } from "../common/ContextMenu";
import { Tooltip } from "../common/Tooltip";
import { useEditorStatusStore } from "../../state/editorStatusStore";
import { useEditorPanelStore } from "../../state/editorPanelStore";
import { useEslintStore } from "../../state/eslintStore";
import { useT } from "../../state/languageStore";
import { runEslintFixAll } from "./useEslint";

/**
 * What the repository's ESLint says about the focused file, in the Editor's status line: «ESLint ·
 * 3», amber with warnings, red with errors, a check when it is clean. Nothing at all for a file
 * ESLint is not asked about, or a repository without it.
 *
 * Its menu holds the two things a person reaches for from there: fix everything ESLint can fix in
 * this file, and whether a save does that by itself.
 */
export function EslintStatusItem() {
  const t = useT();
  const status = useEditorStatusStore((s) => s.status);
  // Filed under the model URI's own spelling (`useEslint`), which may encode a path differently
  // from the model path the status line carries.
  const key = status ? monaco.Uri.parse(status.fileKey).toString() : "";
  const file = useEslintStore((s) => (key ? s.files[key] : undefined));
  const fixOnSave = useEslintStore((s) => s.fixOnSave);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  if (!status || !file) return null;

  const total = file.state === "linted" ? file.errors + file.warnings : 0;
  const tone =
    file.state === "error" || (file.state === "linted" && file.errors > 0)
      ? "text-[var(--cf-danger)]"
      : file.state === "linted" && file.warnings > 0
        ? "text-[var(--cf-warning)]"
        : "";
  const description =
    file.state === "linted"
      ? t("eslint.statusTip", { errors: file.errors, warnings: file.warnings, fixable: file.fixable })
      : file.state === "error"
        ? t("eslint.statusError", { error: file.message })
        : t("eslint.statusRunning");

  const fixAll = () => {
    const model = monaco.editor.getModel(monaco.Uri.parse(key));
    if (model) void runEslintFixAll(model);
  };

  return (
    <>
      <Tooltip side="top" label="ESLint" description={description}>
        <button
          aria-haspopup="menu"
          aria-label="ESLint"
          onClick={(event) => setAnchor(event.currentTarget.getBoundingClientRect())}
          className={`flex h-5 shrink-0 items-center gap-1 whitespace-nowrap rounded-[4px] px-1.5 tabular-nums hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)] ${tone}`}
        >
          ESLint
          {file.state === "running" ? (
            <Loader2 size={12} className="animate-spin" />
          ) : file.state === "linted" && total === 0 ? (
            <Check size={12} />
          ) : file.state === "linted" ? (
            <span>· {total}</span>
          ) : (
            <span>· !</span>
          )}
        </button>
      </Tooltip>
      {anchor && (
        <ContextMenu
          x={anchor.left}
          y={anchor.top}
          heading="ESLint"
          anchor={{ top: anchor.top, bottom: anchor.bottom, left: anchor.left, right: anchor.right }}
          onClose={() => setAnchor(null)}
          items={[
            {
              label: t("eslint.fixAll"),
              disabled: file.state !== "linted" || file.fixable === 0,
              onClick: fixAll,
            },
            {
              label: t("eslint.fixOnSave"),
              leading: (
                <span className="flex w-3.5 shrink-0 justify-center">{fixOnSave && <Check size={13} />}</span>
              ),
              separated: true,
              onClick: () => void useEslintStore.getState().setFixOnSave(!fixOnSave),
            },
            {
              label: t("eslint.showProblems"),
              onClick: () => useEditorPanelStore.getState().toggle("problems"),
            },
          ]}
        />
      )}
    </>
  );
}
