import { useCallback, useRef, useState } from "react";
import { ListRestart } from "lucide-react";
import type { IterationPrefs } from "../../../lib/tauri/iterationCommands";
import { useT } from "../../../state/languageStore";
import { ComposerMenu } from "../ComposerMenu";
import { COMPOSER_CHIP_LABEL, COMPOSER_ICON, composerTrigger } from "../composerChip";

const ROWS = [
  { key: "planSteps", label: "iterate.pref.plan", hint: "iterate.pref.planHint" },
  { key: "alternatives", label: "iterate.pref.alternatives", hint: "iterate.pref.alternativesHint" },
  { key: "decisions", label: "iterate.pref.decisions", hint: "iterate.pref.decisionsHint" },
] as const;

/**
 * «Iterar», in the row under the box: what this chat asks of the engine beyond the question, each
 * with what it costs. Off, its instruction is not sent at all. The chip takes the accent colour only
 * for «Proponer alternativas», the one that is off by default and makes every answer longer.
 */
export function IteratePicker({ prefs, onChange, onDefault }: { prefs: IterationPrefs; onChange: (prefs: IterationPrefs) => void; onDefault: () => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const on = ROWS.filter((row) => prefs[row.key]).map((row) => t(row.label));
  const title = [t("iterate.pref.title"), on.join(" · ")].filter(Boolean).join(": ");
  return (
    <div className="relative shrink-0">
      <button
        ref={anchor}
        type="button"
        onClick={() => setOpen((was) => !was)}
        title={title}
        aria-label={title}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={composerTrigger(open || prefs.alternatives)}
      >
        <ListRestart {...COMPOSER_ICON} />
        <span className={COMPOSER_CHIP_LABEL}>{t("iterate.pref.title")}</span>
      </button>
      <ComposerMenu anchor={anchor} open={open} onClose={close} width={300} role="dialog" label={t("iterate.pref.title")} className="rounded-2xl px-3.5 pb-2.5 pt-3">
        <p className="mb-1.5 text-[12.5px] font-semibold text-[var(--cf-text)]">{t("iterate.pref.title")}</p>
        {ROWS.map((row) => (
          <div key={row.key} className="flex items-center gap-2 py-1.5">
            <span className="min-w-0 flex-1">
              <span className="block text-[12px] text-[var(--cf-text)]">{t(row.label)}</span>
              <span className="block text-[11px] leading-snug text-[var(--cf-text-muted)]">{t(row.hint)}</span>
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={prefs[row.key]}
              aria-label={t(row.label)}
              onClick={() => onChange({ ...prefs, [row.key]: !prefs[row.key] })}
              className="cf-sub-switch"
            />
          </div>
        ))}
        <button type="button" onClick={onDefault} className="-mx-1.5 mt-1 rounded-md px-1.5 py-1 text-left text-[11.5px] text-[var(--cf-accent)] hover:bg-[var(--cf-hover)]">
          {t("iterate.pref.default")}
        </button>
      </ComposerMenu>
    </div>
  );
}
