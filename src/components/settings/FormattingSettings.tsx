import { useEffect } from "react";
import { Checkbox } from "../common/Checkbox";
import { useEditorFormatStore } from "../../state/editorFormatStore";
import { useEslintStore } from "../../state/eslintStore";
import { useT } from "../../state/languageStore";

/**
 * Settings › Editor › Formatting. Two switches: whether a save formats the file first, and whether
 * it applies the repository's ESLint fixes. Which formatter answers is not a setting — the
 * repository's own Prettier when it has one, the language's formatter otherwise (`lib/formatting`) —
 * and the pane's hint says so.
 */
export function FormattingSettings() {
  const t = useT();
  const formatOnSave = useEditorFormatStore((s) => s.formatOnSave);
  const setFormatOnSave = useEditorFormatStore((s) => s.setFormatOnSave);
  const fixOnSave = useEslintStore((s) => s.fixOnSave);

  // Read here too: the Settings window may be the first thing to ask for it.
  useEffect(() => {
    void useEditorFormatStore.getState().init();
    void useEslintStore.getState().init();
  }, []);

  return (
    <div className="flex flex-col gap-3">
      <label className="flex cursor-pointer items-start gap-2">
        <span className="mt-[1px] shrink-0">
          <Checkbox checked={formatOnSave} onChange={(value) => void setFormatOnSave(value)} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[13px] leading-snug text-[var(--cf-text)]">{t("editor.formatOnSave")}</span>
          <span className="mt-0.5 block text-[11px] leading-snug text-[var(--cf-text-muted)]">
            {t("editor.formatOnSaveTip")}
          </span>
        </span>
      </label>
      <label className="flex cursor-pointer items-start gap-2">
        <span className="mt-[1px] shrink-0">
          <Checkbox checked={fixOnSave} onChange={(value) => void useEslintStore.getState().setFixOnSave(value)} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[13px] leading-snug text-[var(--cf-text)]">{t("eslint.fixOnSave")}</span>
          <span className="mt-0.5 block text-[11px] leading-snug text-[var(--cf-text-muted)]">{t("eslint.fixOnSaveTip")}</span>
        </span>
      </label>
    </div>
  );
}
