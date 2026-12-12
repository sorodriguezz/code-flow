import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react";
import { Keyboard, Search, Settings, X } from "lucide-react";
import { useLanguageStore, useT } from "../../state/languageStore";
import { useUiStore } from "../../state/uiStore";
import { useShortcutsStore, bindingsFor, type BindingOverrides } from "../../state/shortcutsStore";
import { useQuickAskHotkeyStore } from "../../state/quickAskHotkeyStore";
import {
  SHORTCUT_COMMANDS,
  SHORTCUT_GROUP_LABELS,
  shortcutName,
  type ShortcutCommand,
  type ShortcutGroup,
} from "../../lib/shortcuts";
import { bindingKeycapGroups, chordLabel, SEQUENCE_SEPARATOR } from "../../lib/keys";
import { acceleratorKeycaps } from "../../lib/globalHotkey";
import { isMac } from "../../lib/platform";
import { useDialog } from "../../lib/useFocusTrap";
import { scopeChain } from "../../lib/shortcutScopes";
import { scopeName } from "../../lib/shortcutScopeLabels";
import { useKeyboardLayoutStore } from "../../lib/keyboardLayout";
import type { Binding } from "../../lib/shortcutTypes";
import { buttonClass, iconButtonClass } from "../common/Button";

/** Every group, in the order the type declares them — the app-wide ones first, then each app's. */
const GROUP_ORDER = Object.keys(SHORTCUT_GROUP_LABELS) as ShortcutGroup[];

export function Keycap({ children }: { children: string }) {
  return <kbd className="cf-kbd">{children}</kbd>;
}

/** One binding as key caps — a sequence's keystrokes apart, with `▸` between them. */
export function BindingKeys({ binding }: { binding: Binding }) {
  const groups = bindingKeycapGroups(binding);
  return (
    <span className="flex items-center gap-1">
      {groups.map((group, index) => (
        <Fragment key={index}>
          {index > 0 && <span className="text-[10px] text-[var(--cf-text-faint)]">{SEQUENCE_SEPARATOR}</span>}
          <span className="flex items-center gap-0.5">
            {group.map((cap, capIndex) => (
              <Keycap key={`${cap}-${capIndex}`}>{cap}</Keycap>
            ))}
          </span>
        </Fragment>
      ))}
    </span>
  );
}

function Row({ label, hint, bindings, keys }: { label: string; hint?: string; bindings: Binding[]; keys?: string[] }) {
  const t = useT();
  return (
    <div className="flex min-h-[26px] items-center gap-3">
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] text-[var(--cf-text)]">{label}</span>
        {hint && <span className="block truncate text-[11px] text-[var(--cf-text-faint)]">{hint}</span>}
      </span>
      <span className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
        {keys ? (
          keys.map((key, i) => <Keycap key={`${key}-${i}`}>{key}</Keycap>)
        ) : bindings.length > 0 ? (
          bindings.map((binding, index) => (
            <Fragment key={binding}>
              {index > 0 && <span className="text-[11px] text-[var(--cf-text-faint)]">/</span>}
              <BindingKeys binding={binding} />
            </Fragment>
          ))
        ) : (
          <span className="text-[12px] italic text-[var(--cf-text-faint)]">{t("shortcuts.unbound")}</span>
        )}
      </span>
    </div>
  );
}

/** Folds accents and case, so "busqueda" finds "Búsqueda". */
function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
}

/**
 * What a binding can be searched by: as drawn (`⌘⇧P`), as stored (`Mod+Shift+P`), and in words
 * (`cmd shift p`, `ctrl shift p`) — someone types the keys the way they think of them.
 */
export function bindingSearchText(binding: Binding): string {
  const words = binding
    .replace(/Mod/g, isMac() ? "cmd command ⌘" : "ctrl")
    .replace(/Ctrl/g, "ctrl control ⌃")
    .replace(/Alt/g, isMac() ? "alt option opt ⌥" : "alt")
    .replace(/Shift/g, "shift ⇧")
    .replace(/\+/g, " ");
  return `${chordLabel(binding)} ${binding} ${words}`;
}

/** Whether a command matches every word of a query, by name or by key. */
export function commandMatches(command: ShortcutCommand, bindings: Binding[], query: string): boolean {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = fold(`${shortcutName(command)} ${bindings.map(bindingSearchText).join(" ")}`);
  const compact = haystack.replace(/\s+/g, "");
  return words.every((word) => haystack.includes(word) || compact.includes(word));
}

/**
 * The cheat sheet. Read live from the user's bindings, so it always says what the keyboard does.
 *
 * - **Aquí, first**: the commands that work where the focus was when it opened — the scopes around
 *   it (`scopeChain`), without the app-wide ones, which have their own sections below.
 * - Every group after it, all of them.
 * - A search over names and keys: "commit", "⌘K", "ctrl shift p".
 *
 * `shortcutsModalGroups` narrows it: opened from the editor's own keyboard button the question is
 * "what can I press *here*", and the answer is one section.
 */
export function ShortcutsModal({ onClose }: { onClose: () => void }) {
  const t = useT();
  const language = useLanguageStore((s) => s.language);
  const overrides = useShortcutsStore((s) => s.overrides);
  // The key caps follow the keyboard setting (`lib/keyboardLayout`).
  useKeyboardLayoutStore((s) => `${s.preference}:${s.detected}`);
  const openSettings = useUiStore((s) => s.openSettings);
  const narrowed = useUiStore((s) => s.shortcutsModalGroups);
  const quickAsk = useQuickAskHotkeyStore((s) => s.accelerator);
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const [query, setQuery] = useState("");

  // Where the focus was when the sheet opened: read on the first render, before the dialog takes it.
  const [here] = useState(() => {
    const chain = scopeChain(typeof document === "undefined" ? null : document.activeElement);
    return chain.scopes.filter((scope) => scope !== "global");
  });

  useEffect(() => {
    void useQuickAskHotkeyStore.getState().load();
  }, []);

  // Tab stays in the sheet and Escape closes it — only while it is the top layer.
  useDialog(panelRef, true, onClose);

  const sections = useMemo(
    () => buildSections(overrides, query, here, narrowed, language),
    [overrides, query, here, narrowed, language],
  );

  const showQuickAsk = !!quickAsk && (!narrowed || narrowed.includes("general")) && (!query.trim() || fold(t("quickAsk.hotkeyLabel")).includes(fold(query.trim())));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        // ⌘⌥K closes it again — the one app chord that may run over it.
        data-shortcut-owner="app.shortcuts"
        onClick={(e) => e.stopPropagation()}
        // Sized to the window, not to the list: a laptop screen shows the header — and its ✕ — with
        // the list scrolling under it.
        className="flex max-h-[min(720px,calc(100vh-32px))] w-full max-w-3xl flex-col overflow-hidden rounded-[14px] border border-[var(--cf-border)] bg-[var(--cf-surface)] shadow-[var(--cf-shadow-modal)]"
      >
        <div className="flex shrink-0 items-center gap-2.5 border-b border-[var(--cf-border)] py-2 pl-4 pr-2">
          <Keyboard size={15} className="shrink-0 text-[var(--cf-accent)]" />
          <h2 id={titleId} className="shrink-0 text-[15px] font-semibold">{t("shortcuts.title")}</h2>
          <label className="ml-2 flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md bg-[var(--cf-bg)] px-2.5 shadow-[inset_0_0_0_1px_var(--cf-border)] focus-within:shadow-[inset_0_0_0_1px_var(--cf-accent)]">
            <Search size={13} className="shrink-0 text-[var(--cf-text-faint)]" />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={language === "es" ? "Buscar por nombre o tecla (⌘K, ctrl shift p)…" : "Search by name or key (⌘K, ctrl shift p)…"}
              aria-label={language === "es" ? "Buscar atajos" : "Search shortcuts"}
              className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-[var(--cf-text-faint)]"
            />
          </label>
          <button
            onClick={() => {
              openSettings("keybindings");
              onClose();
            }}
            className={buttonClass({ variant: "ghost", size: "sm", className: "shrink-0" })}
          >
            <Settings size={13} />
            {t("shortcuts.customize")}
          </button>
          <button onClick={onClose} aria-label={t("common.close")} title={t("common.close")} className={iconButtonClass({ size: "md", className: "shrink-0" })}>
            <X size={16} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-auto p-4">
          {sections.length === 0 && !showQuickAsk ? (
            <p className="py-8 text-center text-[13px] text-[var(--cf-text-muted)]">
              {language === "es" ? "Ningún atajo coincide." : "No shortcut matches."}
            </p>
          ) : (
            <div className="columns-1 gap-8 md:columns-2">
              {sections.map((section) => (
                <div key={section.key} className="mb-4 break-inside-avoid">
                  <p
                    className={`mb-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] ${
                      section.key === "here" ? "text-[var(--cf-accent)]" : "text-[var(--cf-text-faint)]"
                    }`}
                  >
                    {section.title}
                  </p>
                  <div className="space-y-1">
                    {/* The system-wide one, with the app's own general chords: it is the other way in. */}
                    {section.key === "general" && showQuickAsk && (
                      <Row label={t("quickAsk.hotkeyLabel")} bindings={[]} keys={acceleratorKeycaps(quickAsk, isMac())} />
                    )}
                    {section.rows.map((row) => (
                      <Row key={row.command.id} label={shortcutName(row.command)} hint={row.hint} bindings={row.bindings} />
                    ))}
                  </div>
                </div>
              ))}
              {/* The quick-ask row lives under General; with General filtered out it still shows. */}
              {showQuickAsk && !sections.some((s) => s.key === "general") && (
                <div className="mb-4 break-inside-avoid">
                  <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--cf-text-faint)]">
                    {shortcutName(SHORTCUT_GROUP_LABELS.general)}
                  </p>
                  <Row label={t("quickAsk.hotkeyLabel")} bindings={[]} keys={acceleratorKeycaps(quickAsk!, isMac())} />
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

interface Section {
  key: string;
  title: string;
  rows: { command: ShortcutCommand; bindings: Binding[]; hint?: string }[];
}

function buildSections(
  overrides: BindingOverrides,
  query: string,
  here: string[],
  narrowed: ShortcutGroup[] | null,
  language: "es" | "en",
): Section[] {
  const matching = SHORTCUT_COMMANDS.map((command) => ({ command, bindings: bindingsFor(command.id, overrides) })).filter(
    ({ command, bindings }) => commandMatches(command, bindings, query),
  );
  const sections: Section[] = [];

  // «Aquí»: commands whose scope is one of the focus's — the most specific first. Not when the sheet
  // was opened onto given groups (that is already "here"), nor with nothing around the focus.
  if (!narrowed && here.length > 0) {
    const rank = (scope: string) => here.indexOf(scope);
    const rows = matching
      .filter(({ command }) => rank(command.scope) >= 0)
      .sort((a, b) => rank(a.command.scope) - rank(b.command.scope))
      .map((row) => ({ ...row, hint: scopeName(row.command.scope, language) }));
    if (rows.length > 0) {
      sections.push({ key: "here", title: language === "es" ? "Aquí" : "Here", rows });
    }
  }

  for (const group of GROUP_ORDER) {
    if (narrowed && !narrowed.includes(group)) continue;
    const rows = matching
      .filter(({ command }) => command.group === group)
      .map((row) => ({ ...row, hint: row.command.scope === "global" ? undefined : scopeName(row.command.scope, language) }));
    if (rows.length === 0) continue;
    sections.push({ key: group, title: shortcutName(SHORTCUT_GROUP_LABELS[group]), rows });
  }
  return sections;
}
