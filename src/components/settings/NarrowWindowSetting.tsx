import { segItemClass, segTrackClass } from "../common/recipes";
import { useLayoutStore } from "../../state/layoutStore";
import { useT } from "../../state/languageStore";
import type { KeepFirst } from "../../lib/panelFit";
import { onRadioKeys, PaneBlock } from "./settingsNav";

const CHOICES: { id: KeepFirst; label: "layout.short.list" | "layout.short.assistant" }[] = [
  { id: "list", label: "layout.short.list" },
  { id: "assistant", label: "layout.short.assistant" },
];

/** «Si falta espacio, dejar a la vista»: what folds last in a narrow window (`fitShell`). */
export function NarrowWindowSetting() {
  const t = useT();
  const keep = useLayoutStore((s) => s.keepFirst);
  const setKeep = useLayoutStore((s) => s.setKeepFirst);
  return (
    <PaneBlock title={t("layout.short.title")} hint={t("layout.short.hint")}>
      <div role="radiogroup" aria-label={t("layout.short.title")} onKeyDown={onRadioKeys} className={segTrackClass()}>
        {CHOICES.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={keep === id}
            tabIndex={keep === id ? 0 : -1}
            onClick={() => setKeep(id)}
            className={`${segItemClass(keep === id)} ${keep === id ? "bg-[var(--cf-control)] shadow-sm" : ""}`}
          >
            {t(label)}
          </button>
        ))}
      </div>
    </PaneBlock>
  );
}
