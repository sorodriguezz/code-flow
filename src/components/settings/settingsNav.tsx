/**
 * The vertical rail that five settings sections hang their panes off, and the hook that lets any of
 * them be opened straight onto one.
 *
 * It existed five times before this file: AI, Editor, Backup, the API client and the integrations
 * list each hand-rolled the same `motion.nav` with the same pill, the same 168px width and the same
 * `truncate` on the label. Which is how "Autocompletado con IA" came to render as "Autocompletado
 * co…" in one of them — the rail was two characters too narrow for one label in one language, and
 * there was no single place to fix it.
 *
 * **Labels wrap here; they are never cut.** That is the substantive change over the five copies,
 * and it is a deliberate reversal of what the old rails did. Truncating kept every row exactly one
 * line tall, which is tidy — but the name of a settings pane is not decoration, it is the only
 * thing telling you whether the pane is the one you want, and half of it is worse than a row of
 * uneven height. Wrapping also survives translation: a label that fits in English and not in
 * Spanish now takes two lines instead of losing its ending, and no width has to be re-tuned per
 * language. The rail is wider than it was (168 → 190) so most labels still take one line anyway.
 */

import { Fragment, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { motion } from "framer-motion";
import { ActivePill } from "../common/ActivePill";
import { Panel, SettingsHeader } from "../api/settingsChrome";
import { useUiStore, type SettingsSectionId } from "../../state/uiStore";
import { useT } from "../../state/languageStore";
import { tabsFor, type SettingsTabDef } from "../../lib/settingsCatalog";
import { useSwapFade } from "../../lib/useSwapFade";

/** Wide enough for every shipped label in both languages on one line, bar two that wrap. */
export const RAIL_WIDTH = 190;

/**
 * Which pane a section is showing, honouring a pending deep link from the settings search.
 *
 * The pending id is consumed once and cleared, so re-entering the section later lands on whatever
 * the user last picked rather than replaying an old search. An id that no longer matches a tab —
 * a pane renamed between releases, a stale link — falls through to the first tab instead of
 * rendering an empty pane.
 */
export function useSectionTab(
  section: SettingsSectionId,
  tabs: SettingsTabDef[],
  fallback: string,
): [string, (id: string) => void] {
  const pending = useUiStore((s) => (s.settingsSection === section ? s.settingsTab : null));
  const clearSettingsTab = useUiStore((s) => s.clearSettingsTab);
  const [tab, setTab] = useState<string>(fallback);

  useEffect(() => {
    if (!pending) return;
    if (tabs.some((entry) => entry.id === pending)) setTab(pending);
    clearSettingsTab();
  }, [pending, tabs, clearSettingsTab]);

  // A tab id that is no longer in the list (a pane removed in an update, with the old id still in
  // this component's state) would render nothing at all — fall back rather than blank the pane.
  const safe = tabs.some((entry) => entry.id === tab) ? tab : fallback;
  return [safe, setTab];
}

/**
 * One rail. `layoutId` must be unique per rail — two rails sharing one send the pill flying between
 * them the moment both are mounted.
 */
export function SettingsRail({
  tabs,
  active,
  onSelect,
  layoutId,
}: {
  tabs: SettingsTabDef[];
  active: string;
  onSelect: (id: string) => void;
  layoutId: string;
}) {
  const t = useT();
  return (
    // `layoutRoot`: the pill's before/after rects are measured against the rail, which never
    // scrolls, rather than against the pane beside it, which the arriving tab has just scrolled to
    // the top. Measured against the pane, the slide lands as a jump.
    <motion.nav
      layoutRoot
      style={{ width: RAIL_WIDTH }}
      className="shrink-0 self-start"
      aria-label={t("settings.sectionNavLabel")}
    >
      {tabs.map(({ id, labelKey, headingKey, icon: Icon }, index) => (
        <Fragment key={id}>
        {headingKey && (
          // A part of a long rail (Motores · Consumo): the nav's own group heading, a step smaller,
          // with a little more air above it than below — it belongs to the rows under it.
          <p
            className={`mb-1 px-2.5 text-[10.5px] font-semibold uppercase leading-[15px] tracking-[0.07em] text-[var(--cf-text-faint)] ${
              index === 0 ? "" : "mt-3"
            }`}
          >
            {t(headingKey)}
          </p>
        )}
        <button
          type="button"
          onClick={() => onSelect(id)}
          aria-current={active === id ? "page" : undefined}
          // Selection changes colour and nothing else — no weight change, which would re-measure
          // the label and reflow the row on every click. The selected row reads like every other
          // selected row in the app (`rowClass`): the soft accent fill, the label in full text and
          // only the glyph in the accent — an accent-coloured label on an accent wash was the one
          // row whose name got *harder* to read by being picked. 32px at least, one line or two.
          className={`relative mb-0.5 flex min-h-8 w-full items-start rounded-md px-2.5 py-1.5 text-left text-[13px] leading-[1.35] transition-colors duration-100 ${
            active === id
              ? "text-[var(--cf-text)]"
              : "text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
          }`}
        >
          {active === id && <ActivePill layoutId={layoutId} mark />}
          {/* Above the pill, which covers the whole button. */}
          <span className="relative flex min-w-0 flex-1 items-start gap-2">
            {/* `mt-[2px]` puts a 14px glyph on the cap height of the first line rather than
                centred against a label that may be two lines tall.
                In the open section's colour (`--cf-section-ink`, set by `SettingsView`): full
                when picked, toward the muted text when not — the panes read as that section's.
                A rail outside Settings has no section and keeps the accent and the muted text. */}
            <Icon
              size={14}
              className={`mt-[2px] shrink-0 ${
                active === id
                  ? "text-[var(--cf-section-ink,var(--cf-accent))]"
                  : "text-[color-mix(in_oklab,var(--cf-section-ink,var(--cf-text-muted))_65%,var(--cf-text-muted))]"
              }`}
            />
            {/* No `truncate`, and `break-words` so a single long word — a provider name, a
                language server id — wraps instead of pushing the rail wider. */}
            <span className="min-w-0 flex-1 break-words">{t(labelKey)}</span>
          </span>
        </button>
        </Fragment>
      ))}
    </motion.nav>
  );
}

/**
 * A section drawn as a rail of panes — the shape Editor and the AI section have, written once for
 * the sections that moved onto it (General, Appearance, Shortcuts, Git, Terminal, Remote) rather
 * than copied into each of them.
 *
 * The same three decisions as those two, which is the point of sharing it: the header and the rail
 * stay put and only the pane beside them scrolls; a pane arrives at its top, before the frame is
 * painted, rather than wherever the previous one was left; and the rail names the pane, so the pane
 * repeats no heading — only the one-line hint the label cannot say. Its section must be listed in
 * `SELF_SCROLLING_SECTIONS`, or there is no height for the pane to scroll within.
 */
export function RailSection({
  section,
  title,
  hint,
  fallback,
  aside,
  children,
}: {
  section: SettingsSectionId;
  title: string;
  hint: ReactNode;
  /** Beside the title — the workspace a workspace-only section belongs to. */
  aside?: ReactNode;
  /** The pane shown when nothing asked for another. */
  fallback: string;
  /** The pane for a tab id. */
  children: (tab: string) => ReactNode;
}) {
  const t = useT();
  const tabs = tabsFor(section);
  const [tab, setTab] = useSectionTab(section, tabs, fallback);
  const active = tabs.find((entry) => entry.id === tab) ?? tabs[0];

  const paneRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    paneRef.current?.scrollTo({ top: 0 });
  }, [tab]);
  useSwapFade(paneRef, tab);

  return (
    <section className="flex h-full min-h-0 flex-col">
      <div className="shrink-0">
        <SettingsHeader title={title} hint={hint} aside={aside} />
      </div>
      <div className="flex min-h-0 flex-1 gap-4">
        {/* One pane is a page, not a choice: no rail to pick it from. */}
        {tabs.length > 1 && <SettingsRail tabs={tabs} active={tab} onSelect={setTab} layoutId={`cf-${section}-settings-pill`} />}
        <div ref={paneRef} className="min-w-0 flex-1 overflow-y-scroll pb-6">
          <Panel>
            {active?.hintKey && (
              <p className="mb-3 max-w-[62ch] text-[12px] leading-snug text-[var(--cf-text-muted)]">{t(active.hintKey)}</p>
            )}
            {children(tab)}
          </Panel>
        </div>
      </div>
    </section>
  );
}

/**
 * One block of a pane that holds several: a heading, the line under it, and a rule above every
 * block but the first. For panes that keep together what is read together — General's preferences,
 * its help and updates — rather than giving every block a pane of its own.
 */
export function PaneBlock({
  title,
  hint,
  action,
  children,
}: {
  title: string;
  hint?: ReactNode;
  /** Beside the heading, on the right: a «Restablecer», say. */
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="mt-5 border-t border-[var(--cf-border)] pt-4 first:mt-0 first:border-t-0 first:pt-0">
      {/* Without a hint under it, the heading keeps the gap the hint would have left. */}
      <div className={`flex items-center justify-between gap-3 ${hint ? "mb-1" : "mb-2.5"}`}>
        <h3 className="text-[13px] font-semibold text-[var(--cf-text)]">{title}</h3>
        {action}
      </div>
      {hint && <p className="mb-3 max-w-[62ch] text-[12px] leading-snug text-[var(--cf-text-muted)]">{hint}</p>}
      {children}
    </div>
  );
}

/**
 * Arrow keys for a pane's radio group (`role="radiogroup"` around `role="radio"` buttons): they move
 * through it and pick as they go, the way the platform's own radio groups do, and Tab leaves it —
 * each button carries `tabIndex={selected ? 0 : -1}`. The move clicks the button it lands on, so
 * choosing by keyboard does exactly what clicking does, preview included.
 */
export function onRadioKeys(event: KeyboardEvent<HTMLElement>) {
  const step = ({ ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 } as Record<string, number>)[event.key];
  if (!step) return;
  const radios = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]'));
  const from = radios.indexOf(document.activeElement as HTMLElement);
  if (from < 0) return;
  event.preventDefault();
  const next = radios[(from + step + radios.length) % radios.length];
  next.focus();
  next.click();
}
