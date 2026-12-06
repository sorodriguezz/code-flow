/**
 * What surrounds an open tool and is the same for all of them: the header that says what the tool is
 * for, and the guide folded under it.
 *
 * Both are drawn from data (`lib/toolbox/catalog`, `lib/toolbox/help`), not by the tools: a tool is
 * its controls and its panes, and none of them had to change for every one to get a header that
 * explains it, a favourite toggle and — where it has one — an example to load.
 */
import { useId, useState } from "react";
import { ChevronRight, Lock, Star } from "lucide-react";
import { useT } from "../../state/languageStore";
import { useToolboxStore, useToolField } from "../../state/toolboxStore";
import { pushErrorToast } from "../../state/toastStore";
import { CATEGORY_LABEL_KEY, type ToolEntry } from "../../lib/toolbox/catalog";
import { resolveExample, toolHelp, type ToolGuide as Guide } from "../../lib/toolbox/help";
import { buttonClass, iconButtonClass } from "../common/Button";
import { Tooltip } from "../common/Tooltip";

/**
 * The tool's header: icon, where it sits in the toolbox, its name with the favourite toggle, and
 * the whole description — it used to share one line with the title and end in an ellipsis, which
 * is the one place a description must not be cut.
 *
 * «No sale de tu equipo» is on every tool because it is true of every tool, and it is the reason to
 * paste a production token here rather than into a website.
 */
export function ToolHeader({ tool }: { tool: ToolEntry }) {
  const t = useT();
  const favorites = useToolboxStore((s) => s.favorites);
  const toggleFavorite = useToolboxStore((s) => s.toggleFavorite);
  const goHome = useToolboxStore((s) => s.goHome);
  const patchInputs = useToolboxStore((s) => s.patchInputs);
  const [loading, setLoading] = useState(false);
  const help = toolHelp(tool.id);
  const starred = favorites.includes(tool.id);
  const Icon = tool.icon;
  const loadExample = () => {
    if (!help.example) return;
    setLoading(true);
    void resolveExample(help.example)
      .then((fields) => patchInputs(tool.id, fields))
      .catch((e: unknown) => pushErrorToast(String(e)))
      .finally(() => setLoading(false));
  };
  return (
    <header className="flex shrink-0 flex-wrap items-start gap-x-3.5 gap-y-2.5 border-b border-[var(--cf-border)] bg-[linear-gradient(180deg,color-mix(in_oklab,var(--cf-accent)_6%,var(--cf-surface)),var(--cf-surface))] px-5 py-3.5">
      <div className="grid h-10 w-10 shrink-0 place-items-center rounded-[10px] border border-[var(--cf-accent-line)] bg-[var(--cf-accent-soft)] text-[var(--cf-accent)]">
        <Icon size={20} aria-hidden />
      </div>
      <div className="min-w-0 flex-[1_1_20rem]">
        <nav aria-label={t("tabbar.toolbox")} className="flex items-center gap-1 text-[11.5px] text-[var(--cf-text-faint)]">
          <button type="button" className="rounded-sm text-[var(--cf-text-muted)] hover:text-[var(--cf-accent)] hover:underline" onClick={goHome}>
            {t("tabbar.toolbox")}
          </button>
          <ChevronRight size={11} aria-hidden />
          <span>{t(CATEGORY_LABEL_KEY[tool.category])}</span>
        </nav>
        <div className="flex items-center gap-1.5">
          <h1 className="min-w-0 text-[17px] font-semibold leading-tight text-[var(--cf-text)] [text-wrap:balance]">{t(tool.titleKey)}</h1>
          <Tooltip label={starred ? t("toolbox.unfavorite") : t("toolbox.favorite")}>
            <button
              type="button"
              aria-pressed={starred}
              aria-label={starred ? t("toolbox.unfavorite") : t("toolbox.favorite")}
              // Its own classes when lit: the icon-button recipe sets the muted colour, and two
              // colour utilities on one element is a coin toss on which one wins.
              className={
                starred
                  ? "cf-press inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-md text-[var(--cf-warning)] transition-colors duration-100 hover:bg-[var(--cf-hover)]"
                  : iconButtonClass({ size: "xs" })
              }
              onClick={() => toggleFavorite(tool.id)}
            >
              <Star size={14} className={starred ? "fill-current" : ""} />
            </button>
          </Tooltip>
        </div>
        <p className="mt-1 max-w-[72ch] text-[13px] leading-snug text-[var(--cf-text-muted)]">{t(help.about ?? tool.descriptionKey)}</p>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <Tooltip label={t("toolbox.local")} description={t("toolbox.localHint")}>
          <span className="inline-flex h-6 items-center gap-1.5 rounded-full border border-[color-mix(in_oklab,var(--cf-success)_35%,var(--cf-border))] px-2.5 text-[11.5px] font-medium text-[var(--cf-success)]">
            <Lock size={12} aria-hidden />
            {t("toolbox.local")}
          </span>
        </Tooltip>
        {help.example ? (
          <button type="button" className={buttonClass({ size: "sm" })} disabled={loading} onClick={loadExample}>
            {t("toolbox.loadExample")}
          </button>
        ) : null}
      </div>
    </header>
  );
}

/**
 * The guide under a tool: a table that answers «¿cuál conviene usar?», folded until it is wanted.
 *
 * It sits under the tool's area rather than at the end of it. Tools size themselves to the space
 * they are given and scroll inside their panes; something placed after them in the same column
 * would be pushed around — or drawn over — by a tool whose contents run long. Docked, it is in the
 * same place for every tool, and opening it takes room from the tool instead of from the page.
 */
export function ToolGuide({ tool, guide }: { tool: string; guide: Guide }) {
  const t = useT();
  const [open, setOpen] = useToolField(tool, "_guideOpen", false);
  const body = useId();
  return (
    <section className="shrink-0 px-4 pb-4">
      <div className="overflow-hidden rounded-lg border border-[var(--cf-border)] bg-[var(--cf-surface)]">
        <h2>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={body}
            className="flex h-9 w-full items-center gap-2 px-3.5 text-left text-[13px] font-semibold text-[var(--cf-text)] hover:bg-[var(--cf-hover)]"
            onClick={() => setOpen(!open)}
          >
            <ChevronRight size={13} aria-hidden className={`shrink-0 text-[var(--cf-text-faint)] transition-transform duration-100 motion-reduce:transition-none ${open ? "rotate-90" : ""}`} />
            {t(guide.title)}
          </button>
        </h2>
        <div id={body} hidden={!open} className="max-h-[38vh] overflow-auto border-t border-[var(--cf-border)]">
          <table className="w-full min-w-[520px] border-collapse text-left text-[12.5px]">
            <thead>
              <tr>
                {guide.columns.map((column) => (
                  <th key={column} scope="col" className="border-b border-[var(--cf-border)] px-3.5 py-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--cf-text-faint)]">
                    {t(column)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {guide.rows.map((row, i) => (
                <tr key={i} className="border-b border-[var(--cf-border)] last:border-b-0">
                  {row.map((cell, j) => {
                    const text = typeof cell === "string" ? t(cell) : cell.text;
                    // The first cell names the row: the option being weighed.
                    return j === 0 ? (
                      <th key={j} scope="row" className="whitespace-nowrap px-3.5 py-1.5 align-top font-semibold text-[var(--cf-text)]">
                        {text}
                      </th>
                    ) : (
                      <td key={j} className={`px-3.5 py-1.5 align-top text-[var(--cf-text-muted)] ${typeof cell === "string" ? "" : "whitespace-nowrap tabular-nums"}`}>
                        {text}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
