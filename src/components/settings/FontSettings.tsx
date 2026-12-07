import { useEffect } from "react";
import { Check } from "lucide-react";
import { CODE_FONTS, UI_FONTS, defaultFontId, fontStack, type FontKind, type FontOption } from "../../lib/fonts";
import { useFontStore } from "../../state/fontStore";
import { useT } from "../../state/languageStore";
import { chipClass } from "../common/recipes";
import { PaneBlock, onRadioKeys } from "./settingsNav";

/** What a code card writes: an arrow, a comparison and a brace, where code faces differ most. */
const CODE_SAMPLE = "const ok = (a, b) => a !== b;";

/**
 * One face, drawn in itself: its name and a line of text in the face it offers, so picking one is
 * looking rather than guessing — the same idea as the scheme cards in «Temas del editor». Selected,
 * the same 2px accent ring as every other choice in Apariencia.
 */
function FontCard({ kind, option, selected, onPick }: { kind: FontKind; option: FontOption; selected: boolean; onPick: () => void }) {
  const t = useT();
  const stack = fontStack(kind, option);
  const name = option.id === "system" ? t("settings.fontsSystem") : option.name;
  const isDefault = option.id === defaultFontId(kind);
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      tabIndex={selected ? 0 : -1}
      onClick={onPick}
      className={`flex min-w-0 flex-col gap-1.5 rounded-lg px-3 py-2.5 text-left transition-[box-shadow,background-color] duration-100 ${
        selected
          ? "shadow-[0_0_0_2px_var(--cf-accent)]"
          : "shadow-[0_0_0_1px_var(--cf-border-strong)] hover:bg-[var(--cf-hover)]"
      }`}
    >
      <span className="flex min-w-0 items-center gap-2">
        <span aria-hidden className="shrink-0 text-[22px] font-medium leading-none text-[var(--cf-text)]" style={{ fontFamily: stack }}>
          Aa
        </span>
        <span className="min-w-0 truncate text-[13px] font-semibold text-[var(--cf-text)]" style={{ fontFamily: stack }}>
          {name}
        </span>
        {isDefault && <span className={chipClass("neutral", "shrink-0")}>{t("settings.fontsDefault")}</span>}
        {selected && <Check size={14} className="ml-auto shrink-0 text-[var(--cf-accent)]" />}
      </span>
      <span className="block truncate text-[12px] leading-snug text-[var(--cf-text-muted)]" style={{ fontFamily: stack }}>
        {kind === "ui" ? t("settings.fontsSample") : CODE_SAMPLE}
      </span>
    </button>
  );
}

function FontGrid({ kind }: { kind: FontKind }) {
  const t = useT();
  const selectedId = useFontStore((s) => (kind === "ui" ? s.uiFontId : s.codeFontId));
  const setFont = useFontStore((s) => s.setFont);
  const options = kind === "ui" ? UI_FONTS : CODE_FONTS;
  return (
    <div
      role="radiogroup"
      aria-label={t(kind === "ui" ? "settings.fontsUi" : "settings.fontsCode")}
      onKeyDown={onRadioKeys}
      className="grid grid-cols-1 gap-2.5 sm:grid-cols-2"
    >
      {options.map((option) => (
        <FontCard
          key={option.id}
          kind={kind}
          option={option}
          selected={option.id === selectedId}
          onPick={() => void setFont(kind, option.id)}
        />
      ))}
    </div>
  );
}

/**
 * Apariencia › Fuentes: the interface face and the code face, each a grid of cards that preview
 * themselves. Applies on the spot, to every window — see `fontStore`.
 */
export function FontSettings() {
  const t = useT();
  // Every face's `@font-face`, so each card can draw in its own: only this tab pays for that, and
  // only once — the CSS chunks are cached like any other import.
  useEffect(() => {
    for (const option of [...UI_FONTS, ...CODE_FONTS]) void option.load().catch(() => undefined);
  }, []);
  return (
    <>
      <PaneBlock title={t("settings.fontsUi")} hint={t("settings.fontsUiHint")}>
        <FontGrid kind="ui" />
      </PaneBlock>
      <PaneBlock title={t("settings.fontsCode")} hint={t("settings.fontsCodeHint")}>
        <FontGrid kind="code" />
      </PaneBlock>
    </>
  );
}
