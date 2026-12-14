import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactElement } from "react";
import { AlertTriangle, FileUp, Keyboard, Plus, RotateCcw, Search, X } from "lucide-react";
import { useLanguageStore, useT } from "../../state/languageStore";
import type { TranslationKey } from "../../lib/i18n/translations";
import { useShortcutsStore, bindingsFor, type BindingOverrides } from "../../state/shortcutsStore";
import { useQuickAskHotkeyStore } from "../../state/quickAskHotkeyStore";
import {
  DEFAULT_LOCK_CHORD,
  LOCK_ARROWS,
  lockChordKeycaps,
  sameLockChord,
  usableLockChord,
  useSwitcherLockStore,
  type LockAxis,
} from "../../state/switcherLockStore";
import {
  SHORTCUT_BY_ID,
  SHORTCUT_COMMANDS,
  SHORTCUT_GROUP_LABELS,
  shortcutName,
  type ShortcutCommand,
  type ShortcutGroup,
  type ShortcutId,
} from "../../lib/shortcuts";
import { bindingChords, chordKeycaps, chordLabel, eventToChord, isBindable } from "../../lib/keys";
import { acceleratorFromKey, acceleratorKeycaps } from "../../lib/globalHotkey";
import { isMac } from "../../lib/platform";
import { scopeName, scopesLiveTogether } from "../../lib/shortcutScopeLabels";
import {
  effectiveLayout,
  useKeyboardLayoutStore,
  type KeyboardLayoutPreference,
} from "../../lib/keyboardLayout";
import { applyChange, planImport, readKeybindingsFile, type ImportPlan } from "../../lib/vscodeKeybindings";
import { chooseAction } from "../../state/confirmStore";
import { useDialog } from "../../lib/useFocusTrap";
import type { Binding, Chord } from "../../lib/shortcutTypes";
import { BindingKeys, commandMatches } from "../layout/ShortcutsModal";
import { Kbd, buttonClass, iconButtonClass } from "../common/Button";
import { Select } from "../common/Select";
import { Tooltip } from "../common/Tooltip";
import { SettingsRail, useSectionTab } from "./settingsNav";
import { Panel, SettingsHeader } from "../api/settingsChrome";
import { tabsFor } from "../../lib/settingsCatalog";
import { useSwapFade } from "../../lib/useSwapFade";

/** How long the recorder waits for a second key before the first one is the whole binding. */
const SEQUENCE_WAIT_MS = 1000;

/** Two words in the app's language — the strings this screen grew in 3.0.13, kept inline. */
function useWords(): (es: string, en: string) => string {
  const language = useLanguageStore((s) => s.language);
  return (es, en) => (language === "es" ? es : en);
}

/**
 * Records a binding: one keystroke, or two in a row — a second key pressed within
 * `SEQUENCE_WAIT_MS` of the first makes a sequence (⌘K ⌘S), the way VS Code writes them.
 *
 * Listens in the *capture* phase and swallows every key while active: the point is to record
 * combinations that are already bound to something (⌘B, ⌘,), which a bubble-phase listener would
 * only see after the app had acted on them. The dispatcher separately stands down while
 * `recordingId` is set. Esc cancels; a bare ⌫ (or Delete) clears.
 */
function useBindingRecorder(
  active: boolean,
  handlers: {
    onCommit: (binding: Binding) => void;
    onClear: () => void;
    onCancel: () => void;
    onProgress: (chords: Chord[]) => void;
  },
  allowSequence = true,
) {
  const latest = useRef(handlers);
  latest.current = handlers;
  useEffect(() => {
    if (!active) return;
    let chords: Chord[] = [];
    let timer: ReturnType<typeof setTimeout> | null = null;
    const stop = () => {
      if (timer) clearTimeout(timer);
      timer = null;
    };
    const finish = () => {
      stop();
      const binding = chords.join(" ");
      chords = [];
      if (binding) latest.current.onCommit(binding);
    };
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Shift" || e.key === "Control" || e.key === "Alt" || e.key === "Meta" || e.key === "AltGraph") return;
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      const bare = !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;
      if (bare && e.key === "Escape") {
        stop();
        chords = [];
        latest.current.onCancel();
        return;
      }
      // Backspace clears the binding rather than being recorded as one — a command with no key is a
      // legitimate choice, and there's no other way to say it.
      if (bare && (e.key === "Backspace" || e.key === "Delete")) {
        stop();
        chords = [];
        latest.current.onClear();
        return;
      }
      const chord = eventToChord(e);
      if (!chord) return;
      // The first key must carry a modifier (or be an F-key): a bare letter would swallow typing.
      // The second of a sequence may be bare — ⌃⇧G then P.
      if (chords.length === 0 && !isBindable(chord)) return;
      chords.push(chord);
      latest.current.onProgress([...chords]);
      stop();
      if (!allowSequence || chords.length >= 2) finish();
      else timer = setTimeout(finish, SEQUENCE_WAIT_MS);
    };
    window.addEventListener("keydown", handler, true);
    return () => {
      window.removeEventListener("keydown", handler, true);
      stop();
    };
  }, [active, allowSequence]);
}

const ACCELERATOR_ARROWS: Record<string, string> = { Up: "↑", Down: "↓", Left: "←", Right: "→" };

/**
 * A combination as the set of keys pressed, in this platform's spelling. The registry's chords, the
 * switcher's and the system-wide accelerator each have a vocabulary of their own; key caps are the
 * one form all three come out in, so it is the one they can be held against each other in.
 */
function pressedKeys(caps: string[]): string {
  return caps
    .map((cap) => ACCELERATOR_ARROWS[cap] ?? cap)
    .sort()
    .join(" ");
}

/**
 * The presses held by the chords outside the registry — the switcher's two drums and the quick-ask
 * hotkey — as `pressedKeys`. A registry chord on one of them never fires: the switcher takes the
 * press in the capture phase, and the system takes the quick-ask before the window ever sees it.
 */
function useReservedPresses(): Set<string> {
  const lock = useSwitcherLockStore((s) => s.chords);
  const quickAsk = useQuickAskHotkeyStore((s) => s.accelerator);
  const mac = isMac();
  const presses = new Set<string>();
  for (const axis of ["workspace", "repo"] as const) {
    const chord = lock[axis];
    if (!chord) continue;
    for (const arrow of LOCK_ARROWS[axis]) presses.add(pressedKeys([...lockChordKeycaps(chord, mac), ...chordKeycaps(arrow)]));
  }
  if (quickAsk) presses.add(pressedKeys(acceleratorKeycaps(quickAsk, mac)));
  return presses;
}

/** What each switcher row is called, explains, and shows after its chord. */
const LOCK_ROWS = {
  workspace: { label: "lock.workspaces", hint: "lock.hintWorkspaces", arrows: "←→" },
  repo: { label: "lock.repositories", hint: "lock.hintRepositories", arrows: "↑↓" },
} as const satisfies Record<LockAxis, { label: TranslationKey; hint: TranslationKey; arrows: string }>;

/**
 * The workspace and repository switcher's chords, one row per drum (split 2026-10-09 — one row for
 * both left a rebind guessing which it changed): what is held while ←/→ roll workspaces, and what
 * while ↑/↓ roll repositories. Their own rows because they are not registry commands: they act on
 * release, and spell Control literally on macOS (see `SwitcherLock`).
 */
function SwitcherLockRows() {
  useEffect(() => {
    void useSwitcherLockStore.getState().init();
    // Leaving the section mid-capture would otherwise keep the switcher standing down.
    return () => useSwitcherLockStore.getState().setRecording(null);
  }, []);
  return (
    <>
      <SwitcherLockRow axis="workspace" />
      <SwitcherLockRow axis="repo" />
    </>
  );
}

/** One drum's chord, recorded by pressing it with an arrow — the arrows are fixed. Backspace
 *  switches it off; two modifiers at least. */
function SwitcherLockRow({ axis }: { axis: LockAxis }) {
  const t = useT();
  const chord = useSwitcherLockStore((s) => s.chords[axis]);
  const recording = useSwitcherLockStore((s) => s.recording === axis);
  const mac = isMac();
  const row = LOCK_ROWS[axis];

  useEffect(() => {
    if (!recording) return;
    const store = useSwitcherLockStore.getState();
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Shift" || e.key === "Control" || e.key === "Alt" || e.key === "Meta") return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        store.setRecording(null);
        return;
      }
      if (e.key === "Backspace" || e.key === "Delete") {
        store.setRecording(null);
        void store.setChord(axis, null);
        return;
      }
      if (!e.key.startsWith("Arrow")) return;
      const next = { ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey, meta: e.metaKey };
      // One modifier alone stays listening: it belongs to the text under the cursor.
      if (!usableLockChord(next)) return;
      store.setRecording(null);
      void store.setChord(axis, next);
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [recording, axis]);

  const isDefault = sameLockChord(chord, DEFAULT_LOCK_CHORD);

  return (
    <div className="flex min-h-[42px] items-center gap-3 border-b border-[var(--cf-border)] py-1.5">
      <div className="min-w-0 flex-1">
        <Tooltip label={t(row.label)} description={t(row.hint)}>
          <p className="break-words text-[13px] leading-snug text-[var(--cf-text)]">{t(row.label)}</p>
        </Tooltip>
      </div>
      <button
        type="button"
        onClick={() => useSwitcherLockStore.getState().setRecording(recording ? null : axis)}
        aria-pressed={recording}
        aria-label={t(row.label)}
        className={`flex h-7 min-w-[120px] items-center justify-center gap-1 rounded-md px-2 transition-colors duration-100 ${
          recording
            ? "bg-[var(--cf-accent-soft)] text-[var(--cf-accent)] shadow-[inset_0_0_0_1px_var(--cf-accent)]"
            : "bg-[var(--cf-surface)] shadow-[inset_0_0_0_1px_var(--cf-border-strong)] hover:bg-[var(--cf-hover)]"
        }`}
      >
        {recording ? (
          <span className="text-[11px] font-medium">{t("shortcuts.recording")}</span>
        ) : chord ? (
          <>
            {lockChordKeycaps(chord, mac).map((key) => (
              <Kbd key={key}>{key}</Kbd>
            ))}
            <span className="pl-0.5 text-[11px] text-[var(--cf-text-muted)]">+ {row.arrows}</span>
          </>
        ) : (
          <span className="text-[11px] italic text-[var(--cf-text-faint)]">{t("shortcuts.unbound")}</span>
        )}
      </button>
      <Tooltip label={t("shortcuts.clear")}>
        <button
          type="button"
          onClick={() => void useSwitcherLockStore.getState().setChord(axis, null)}
          disabled={!chord}
          aria-label={t("shortcuts.clear")}
          className={iconButtonClass({ size: "md" })}
        >
          <X size={14} />
        </button>
      </Tooltip>
      <Tooltip label={t("shortcuts.resetOne")}>
        <button
          type="button"
          onClick={() => void useSwitcherLockStore.getState().reset(axis)}
          disabled={isDefault}
          aria-label={t("shortcuts.resetOne")}
          className={iconButtonClass({ size: "md" })}
        >
          <RotateCcw size={14} />
        </button>
      </Tooltip>
    </div>
  );
}

/**
 * The one shortcut that is not the app's: the system-wide chord that raises the quick-ask box from
 * any application. Its own row because it is bound with the operating system rather than listened
 * for in this window — recorded by physical key, refusable by the system (another app may own it),
 * and switchable off, which on Windows used to be the only fix for losing the system's own
 * Alt+Space window menu. See `quickAskHotkeyStore`.
 */
function QuickAskHotkeyRow() {
  const t = useT();
  const { accelerator, defaultAccelerator, loaded, error } = useQuickAskHotkeyStore();
  const [recording, setRecording] = useState(false);

  useEffect(() => {
    void useQuickAskHotkeyStore.getState().load();
  }, []);

  useEffect(() => {
    if (!recording) return;
    const store = useQuickAskHotkeyStore.getState();
    // Freed while recording: bound, the chord would raise the ask box instead of reaching here.
    void store.suspend();
    let settled = false;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Shift" || e.key === "Control" || e.key === "Alt" || e.key === "Meta") return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        setRecording(false);
        return;
      }
      if (e.key === "Backspace" || e.key === "Delete") {
        settled = true;
        setRecording(false);
        void store.turnOff();
        return;
      }
      const next = acceleratorFromKey(e, isMac());
      if (!next) return;
      settled = true;
      setRecording(false);
      void store.set(next);
    };
    window.addEventListener("keydown", handler, true);
    return () => {
      window.removeEventListener("keydown", handler, true);
      // Cancelled, or the section closed mid-capture: the chord it had goes back on.
      if (!settled) void store.resume();
    };
  }, [recording]);

  if (!loaded) return null;
  const isDefault = accelerator === defaultAccelerator;

  return (
    <div className="flex min-h-[42px] items-center gap-3 border-b border-[var(--cf-border)] py-1.5">
      <div className="min-w-0 flex-1">
        <Tooltip label={t("quickAsk.hotkeyLabel")} description={t("quickAsk.hotkeyHint")}>
          <p className="break-words text-[13px] leading-snug text-[var(--cf-text)]">{t("quickAsk.hotkeyLabel")}</p>
        </Tooltip>
        {error && !recording && (
          <p className="mt-0.5 flex items-center gap-1 text-[11px] text-[var(--cf-danger)]" title={error}>
            <AlertTriangle size={12} className="shrink-0" />
            {t("quickAsk.hotkeyRefused")}
          </p>
        )}
      </div>
      <button
        type="button"
        onClick={() => setRecording((on) => !on)}
        aria-pressed={recording}
        aria-label={t("quickAsk.hotkeyLabel")}
        className={`flex h-7 min-w-[120px] items-center justify-center gap-1 rounded-md px-2 transition-colors duration-100 ${
          recording
            ? "bg-[var(--cf-accent-soft)] text-[var(--cf-accent)] shadow-[inset_0_0_0_1px_var(--cf-accent)]"
            : "bg-[var(--cf-surface)] shadow-[inset_0_0_0_1px_var(--cf-border-strong)] hover:bg-[var(--cf-hover)]"
        }`}
      >
        {recording ? (
          <span className="text-[11px] font-medium">{t("shortcuts.recording")}</span>
        ) : accelerator ? (
          acceleratorKeycaps(accelerator, isMac()).map((key, i) => <Kbd key={`${key}-${i}`}>{key}</Kbd>)
        ) : (
          <span className="text-[11px] italic text-[var(--cf-text-faint)]">{t("quickAsk.hotkeyOff")}</span>
        )}
      </button>
      <Tooltip label={t("quickAsk.hotkeyTurnOff")}>
        <button
          type="button"
          onClick={() => void useQuickAskHotkeyStore.getState().turnOff()}
          disabled={!accelerator}
          aria-label={t("quickAsk.hotkeyTurnOff")}
          className={iconButtonClass({ size: "md" })}
        >
          <X size={14} />
        </button>
      </Tooltip>
      <Tooltip label={t("shortcuts.resetOne")}>
        <button
          type="button"
          onClick={() => void useQuickAskHotkeyStore.getState().reset()}
          disabled={isDefault}
          aria-label={t("shortcuts.resetOne")}
          className={iconButtonClass({ size: "md" })}
        >
          <RotateCcw size={14} />
        </button>
      </Tooltip>
    </div>
  );
}


/**
 * Which keyboard the key caps are drawn for — see `lib/keyboardLayout`. Display only: with a Spanish
 * or Latin American keyboard ⌘/ is drawn ⌘⇧7, which is the key that is pressed; what a key *does*
 * never depends on this.
 */
function KeyboardLayoutRow() {
  const w = useWords();
  const preference = useKeyboardLayoutStore((s) => s.preference);
  const detected = useKeyboardLayoutStore((s) => s.detected);
  const setPreference = useKeyboardLayoutStore((s) => s.setPreference);

  useEffect(() => {
    const store = useKeyboardLayoutStore.getState();
    void store.init().then(() => store.redetect());
  }, []);

  const names: Record<string, string> = {
    us: w("Inglés (EE.UU.)", "English (US)"),
    es: w("Español (España)", "Spanish (Spain)"),
    latam: w("Latinoamericano", "Latin American"),
  };
  const automatic = detected
    ? `${w("Automática", "Automatic")} — ${names[detected]}`
    : `${w("Automática", "Automatic")} — ${w("sin detectar", "not detected")}`;

  return (
    <div className="flex min-h-[42px] items-center gap-3 border-b border-[var(--cf-border)] py-1.5">
      <div className="min-w-0 flex-1">
        <p className="break-words text-[13px] leading-snug text-[var(--cf-text)]">{w("Teclado", "Keyboard")}</p>
        <p className="text-[11px] leading-snug text-[var(--cf-text-muted)]">
          {w(
            "Cómo se dibujan las teclas: con un teclado español «/» es ⇧7. Solo cambia lo que se muestra.",
            "How keys are drawn: on a Spanish keyboard “/” is ⇧7. Only changes what is shown.",
          )}
        </p>
      </div>
      {/* The width on a wrapper: the select's own button is `w-full`, which beat a width passed to
          it and took the row, squeezing the label beside it to a letter a line. */}
      <div className="w-[230px] shrink-0">
        <Select
          size="compact"
          ariaLabel={w("Teclado", "Keyboard")}
          value={preference}
          onChange={(value) => void setPreference(value as KeyboardLayoutPreference)}
          options={[
            { value: "auto", label: automatic },
            { value: "us", label: names.us },
            { value: "es", label: names.es },
            { value: "latam", label: names.latam },
          ]}
        />
      </div>
    </div>
  );
}

/** Which binding of which command is being recorded: `index` null adds another key. */
interface RecordTarget {
  id: ShortcutId;
  index: number | null;
}

/** Other commands holding `binding` where `command` is live too — see `scopesLiveTogether`. */
function liveConflicts(command: ShortcutCommand, binding: Binding, overrides: BindingOverrides): ShortcutCommand[] {
  return SHORTCUT_COMMANDS.filter(
    (other) =>
      other.id !== command.id &&
      scopesLiveTogether(other.scope, command.scope) &&
      bindingsFor(other.id, overrides).includes(binding),
  );
}

/** Whether a binding answers to a key filter: the same key, or a sequence that starts with it. */
function matchesKey(binding: Binding, filter: Binding): boolean {
  if (binding === filter) return true;
  const chords = bindingChords(binding);
  const wanted = bindingChords(filter);
  return wanted.every((chord, index) => chords[index] === chord);
}

export function ShortcutsSettings() {
  const t = useT();
  const w = useWords();
  const language = useLanguageStore((s) => s.language);
  const overrides = useShortcutsStore((s) => s.overrides);
  const setRecording = useShortcutsStore((s) => s.setRecording);
  const setBinding = useShortcutsStore((s) => s.setBinding);
  const setBindings = useShortcutsStore((s) => s.setBindings);
  const resetBinding = useShortcutsStore((s) => s.resetBinding);
  const resetGroup = useShortcutsStore((s) => s.resetGroup);
  const resetAll = useShortcutsStore((s) => s.resetAll);
  // Redrawn when the keyboard setting changes the key caps.
  useKeyboardLayoutStore((s) => `${s.preference}:${effectiveLayout(s)}`);

  const reserved = useReservedPresses();
  const [query, setQuery] = useState("");
  const [keyFilter, setKeyFilter] = useState<Binding | null>(null);
  const [target, setTarget] = useState<RecordTarget | null>(null);
  const [filtering, setFiltering] = useState(false);
  const [pending, setPending] = useState<Chord[]>([]);
  const [importing, setImporting] = useState(false);

  // Read here rather than only by their rows, which live in the General pane: the warnings below
  // need both chords on every pane.
  useEffect(() => {
    void useSwitcherLockStore.getState().init();
    void useQuickAskHotkeyStore.getState().load();
  }, []);

  // While anything here listens for keys, the app's own dispatcher stands down (`recordingId`) —
  // the key filter too, which borrows this screen's own command as the marker.
  useEffect(() => {
    setRecording(target ? target.id : filtering ? "app.keybindings" : null);
  }, [target, filtering, setRecording]);
  // Leaving the section mid-capture would otherwise keep the dispatcher disabled.
  useEffect(() => () => useShortcutsStore.getState().setRecording(null), []);

  const stopRecording = useCallback(() => {
    setTarget(null);
    setPending([]);
  }, []);

  /** Puts `binding` where the recorder was pointed, asking first if it takes a key from someone. */
  const commit = useCallback(
    async (record: RecordTarget, binding: Binding) => {
      const command = SHORTCUT_BY_ID.get(record.id);
      if (!command) return;
      const current = useShortcutsStore.getState().overrides;
      const mine = bindingsFor(record.id, current);
      const next =
        record.index === null ? [...mine, binding] : mine.map((b, index) => (index === record.index ? binding : b));
      const conflicts = liveConflicts(command, binding, current);
      if (conflicts.length === 0) {
        await setBinding(record.id, next);
        return;
      }
      const keys = chordLabel(binding);
      const answer = await chooseAction({
        message: w(
          `${keys} ya lo usa otro atajo que funciona donde funciona «${shortcutName(command)}». ¿Qué hacemos?`,
          `${keys} is already used by a shortcut that works where “${shortcutName(command)}” does. What should happen?`,
        ),
        items: conflicts.map((other) => `${shortcutName(other)} — ${scopeName(other.scope, language)}`),
        choices: [
          { id: "replace", label: w("Reemplazar", "Replace"), variant: "primary" },
          { id: "both", label: w("Mantener ambos", "Keep both"), variant: "secondary" },
        ],
      });
      if (answer === "replace") {
        const changes: Partial<Record<ShortcutId, readonly Binding[] | null>> = { [record.id]: next };
        for (const other of conflicts) changes[other.id] = bindingsFor(other.id, current).filter((b) => b !== binding);
        await setBindings(changes);
      } else if (answer === "both") {
        await setBinding(record.id, next);
      }
    },
    [language, setBinding, setBindings, w],
  );

  useBindingRecorder(target !== null, {
    onProgress: setPending,
    onCancel: stopRecording,
    onClear: () => {
      const record = target;
      stopRecording();
      if (!record || record.index === null) return;
      const rest = bindingsFor(record.id, useShortcutsStore.getState().overrides).filter((_, i) => i !== record.index);
      void setBinding(record.id, rest.length > 0 ? rest : null);
    },
    onCommit: (binding) => {
      const record = target;
      stopRecording();
      if (record) void commit(record, binding);
    },
  });

  useBindingRecorder(
    filtering,
    {
      onProgress: () => {},
      onCancel: () => setFiltering(false),
      onClear: () => {
        setFiltering(false);
        setKeyFilter(null);
      },
      onCommit: (binding) => {
        setFiltering(false);
        setKeyFilter(binding);
      },
    },
    false,
  );

  // Keys used twice in one scope (only the first would fire), and the presses the switcher and the
  // system-wide quick-ask take before any command — the row warnings.
  const clashes = useMemo(() => {
    const seen = new Map<string, ShortcutId>();
    const out = new Set<string>();
    for (const command of SHORTCUT_COMMANDS) {
      if (command.informational) continue;
      for (const binding of bindingsFor(command.id, overrides)) {
        const key = `${command.scope}\u0000${binding}`;
        const first = seen.get(key);
        if (first && first !== command.id) {
          out.add(`${first}\u0000${binding}`);
          out.add(`${command.id}\u0000${binding}`);
        } else seen.set(key, command.id);
      }
    }
    return out;
  }, [overrides]);

  const rowFor = (command: ShortcutCommand) => {
    const id = command.id;
    const bindings = bindingsFor(id, overrides);
    const customized = id in overrides;
    const recordingHere = target?.id === id;
    const clashing = bindings.some(
      (binding) => clashes.has(`${id}\u0000${binding}`) || reserved.has(pressedKeys(chordKeycaps(binding))),
    );
    const locked = command.informational === true;

    const well = (binding: Binding | null, index: number | null) => {
      const live = recordingHere && target?.index === index;
      return (
        <button
          type="button"
          disabled={locked}
          onClick={() => {
            setPending([]);
            setTarget(live ? null : { id, index });
          }}
          aria-pressed={live}
          aria-label={
            binding
              ? `${shortcutName(command)}: ${chordLabel(binding)} — ${w("cambiar", "change")}`
              : `${shortcutName(command)} — ${w("asignar una tecla", "assign a key")}`
          }
          className={`flex h-7 min-w-[96px] items-center justify-center gap-1 rounded-md px-2 transition-colors duration-100 disabled:cursor-default ${
            live
              ? "bg-[var(--cf-accent-soft)] text-[var(--cf-accent)] shadow-[inset_0_0_0_1px_var(--cf-accent)]"
              : "bg-[var(--cf-surface)] shadow-[inset_0_0_0_1px_var(--cf-border-strong)] hover:bg-[var(--cf-hover)] disabled:hover:bg-[var(--cf-surface)]"
          }`}
        >
          {live ? (
            pending.length > 0 ? (
              <span className="flex items-center gap-1">
                <BindingKeys binding={pending.join(" ")} />
                <span className="text-[11px]">…</span>
              </span>
            ) : (
              <span className="text-[11px] font-medium">{t("shortcuts.recording")}</span>
            )
          ) : binding ? (
            <BindingKeys binding={binding} />
          ) : (
            <span className="text-[11px] italic text-[var(--cf-text-faint)]">{t("shortcuts.unbound")}</span>
          )}
        </button>
      );
    };

    return (
      <div key={id} className="flex min-h-[46px] items-start gap-3 border-b border-[var(--cf-border)] py-2 last:border-0">
        <div className="min-w-0 flex-1 pt-0.5">
          {/* Wraps: the name of a shortcut is the only thing telling you which row you are rebinding. */}
          <p className="break-words text-[13px] leading-snug text-[var(--cf-text)]">{shortcutName(command)}</p>
          {/* «Dónde funciona»: two commands on one key in different places are two keys. */}
          <p className="text-[11px] leading-snug text-[var(--cf-text-faint)]">
            {scopeName(command.scope, language)}
            {locked && ` · ${w("la maneja el sistema; solo informativo", "handled elsewhere; listed for reference")}`}
          </p>
          {clashing && !recordingHere && (
            <p className="mt-0.5 flex items-center gap-1 text-[11px] text-[var(--cf-warning)]">
              <AlertTriangle size={12} className="shrink-0" />
              {t("shortcuts.conflict")}
            </p>
          )}
        </div>

        <div className="flex max-w-[60%] flex-wrap items-center justify-end gap-1.5">
          {bindings.length === 0 && !(recordingHere && target?.index === null) && well(null, null)}
          {bindings.map((binding, index) => (
            <span key={binding} className="flex items-center gap-0.5">
              {well(binding, index)}
              {!locked && (
                <Tooltip label={t("shortcuts.clear")}>
                  <button
                    type="button"
                    onClick={() => {
                      const rest = bindings.filter((_, i) => i !== index);
                      void setBinding(id, rest.length > 0 ? rest : null);
                    }}
                    aria-label={`${t("shortcuts.clear")}: ${chordLabel(binding)}`}
                    className={iconButtonClass({ size: "xs" })}
                  >
                    <X size={12} />
                  </button>
                </Tooltip>
              )}
            </span>
          ))}
          {recordingHere && target?.index === null && well(null, null)}
          {!locked && bindings.length > 0 && !(recordingHere && target?.index === null) && (
            <Tooltip label={w("Añadir otra tecla", "Add another key")}>
              <button
                type="button"
                onClick={() => {
                  setPending([]);
                  setTarget({ id, index: null });
                }}
                aria-label={`${shortcutName(command)} — ${w("añadir otra tecla", "add another key")}`}
                className={iconButtonClass({ size: "sm" })}
              >
                <Plus size={14} />
              </button>
            </Tooltip>
          )}
          <Tooltip label={t("shortcuts.resetOne")}>
            <button
              type="button"
              onClick={() => void resetBinding(id)}
              disabled={!customized}
              aria-label={`${t("shortcuts.resetOne")}: ${shortcutName(command)}`}
              className={iconButtonClass({ size: "sm" })}
            >
              <RotateCcw size={13} />
            </button>
          </Tooltip>
        </div>
      </div>
    );
  };

  const searching = query.trim().length > 0 || keyFilter !== null;
  const found = (command: ShortcutCommand) => {
    const bindings = bindingsFor(command.id, overrides);
    if (keyFilter && !bindings.some((binding) => matchesKey(binding, keyFilter))) return false;
    return commandMatches(command, bindings, query);
  };

  const toolbar = (
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <label className="flex h-[30px] min-w-[180px] flex-1 items-center gap-2 rounded-md bg-[var(--cf-bg)] px-2.5 shadow-[inset_0_0_0_1px_var(--cf-border)] focus-within:shadow-[inset_0_0_0_1px_var(--cf-accent)]">
        <Search size={13} className="shrink-0 text-[var(--cf-text-faint)]" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={w("Buscar en todos los atajos…", "Search every shortcut…")}
          aria-label={w("Buscar atajos", "Search shortcuts")}
          className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-[var(--cf-text-faint)]"
        />
        {query && (
          <button type="button" onClick={() => setQuery("")} aria-label={t("common.close")} className={iconButtonClass({ size: "xs" })}>
            <X size={12} />
          </button>
        )}
      </label>
      {/* By key: press it and see who has it. */}
      <button
        type="button"
        onClick={() => setFiltering((on) => !on)}
        aria-pressed={filtering}
        className={`flex h-[30px] items-center gap-1.5 rounded-md px-2.5 text-[12px] transition-colors ${
          filtering || keyFilter
            ? "bg-[var(--cf-accent-soft)] text-[var(--cf-accent)] shadow-[inset_0_0_0_1px_var(--cf-accent)]"
            : "text-[var(--cf-text-muted)] shadow-[inset_0_0_0_1px_var(--cf-border)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
        }`}
      >
        <Keyboard size={13} />
        {filtering ? (
          w("Pulsa la tecla…", "Press the key…")
        ) : keyFilter ? (
          <BindingKeys binding={keyFilter} />
        ) : (
          w("Buscar por tecla", "Search by key")
        )}
      </button>
      {keyFilter && !filtering && (
        <button
          type="button"
          onClick={() => setKeyFilter(null)}
          aria-label={w("Quitar el filtro de tecla", "Clear the key filter")}
          className={iconButtonClass({ size: "sm" })}
        >
          <X size={13} />
        </button>
      )}
      <button type="button" onClick={() => setImporting(true)} className={buttonClass({ variant: "ghost", size: "sm" })}>
        <FileUp size={13} />
        {w("Importar de VS Code", "Import from VS Code")}
      </button>
    </div>
  );

  const resetButtons = (tab: string) => {
    const groupChanged = SHORTCUT_COMMANDS.some((command) => command.group === tab && command.id in overrides);
    return (
      <div className="mt-4 flex flex-wrap gap-2 border-t border-[var(--cf-border)] pt-4">
        {!searching && (
          <button
            type="button"
            onClick={() => void resetGroup(tab)}
            disabled={!groupChanged}
            className={buttonClass({ variant: "secondary", size: "md" })}
          >
            <RotateCcw size={14} />
            {w("Restaurar este panel", "Restore this panel")}
          </button>
        )}
        <button
          type="button"
          onClick={() => void resetAll()}
          disabled={Object.keys(overrides).length === 0}
          className={buttonClass({ variant: "secondary", size: "md" })}
        >
          <RotateCcw size={14} />
          {t("shortcuts.resetAll")}
        </button>
      </div>
    );
  };

  // One pane per group — the panes are the catalog's, whose ids are `ShortcutGroup`s. A search looks
  // through every pane at once and lists what it finds under each group's name.
  return (
    <ShortcutsRailSection title={t("shortcuts.title")} hint={t("settings.keybindingsHint")}>
      {(tab) => (
        <>
          {toolbar}
          {searching ? (
            <SearchResults found={found} rowFor={rowFor} empty={w("Ningún atajo coincide.", "No shortcut matches.")} />
          ) : (
            <>
              {/* First in General: how keys are drawn, and the chords that are not commands. */}
              {tab === "general" && <KeyboardLayoutRow />}
              {tab === "general" && <QuickAskHotkeyRow />}
              {tab === "general" && <SwitcherLockRows />}
              {SHORTCUT_COMMANDS.filter((command) => command.group === tab).map(rowFor)}
              {SHORTCUT_COMMANDS.every((command) => command.group !== tab) && (
                <p className="py-6 text-center text-[12px] text-[var(--cf-text-muted)]">
                  {w("Este panel aún no tiene atajos.", "This panel has no shortcuts yet.")}
                </p>
              )}
            </>
          )}
          {resetButtons(tab)}
          {importing && <VsCodeImport onClose={() => setImporting(false)} />}
        </>
      )}
    </ShortcutsRailSection>
  );
}

/**
 * `RailSection`, with a rail that scrolls: one pane per group is twenty-six panes, taller than a
 * laptop's settings window, and the shared rail is drawn at its full height. Same header, same
 * pane-at-its-top and swap fade as every other section.
 */
function ShortcutsRailSection({
  title,
  hint,
  children,
}: {
  title: string;
  hint: string;
  children: (tab: string) => ReactElement;
}) {
  const t = useT();
  const tabs = tabsFor("keybindings");
  const [tab, setTab] = useSectionTab("keybindings", tabs, "general");
  const active = tabs.find((entry) => entry.id === tab) ?? tabs[0];
  const paneRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    paneRef.current?.scrollTo({ top: 0 });
  }, [tab]);
  useSwapFade(paneRef, tab);

  return (
    <section className="flex h-full min-h-0 flex-col">
      <div className="shrink-0">
        <SettingsHeader title={title} hint={hint} />
      </div>
      <div className="flex min-h-0 flex-1 gap-4">
        <div className="min-h-0 shrink-0 overflow-y-auto pb-6 [scrollbar-width:thin]">
          <SettingsRail tabs={tabs} active={tab} onSelect={setTab} layoutId="cf-keybindings-settings-pill" />
        </div>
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

function SearchResults({
  found,
  rowFor,
  empty,
}: {
  found: (command: ShortcutCommand) => boolean;
  rowFor: (command: ShortcutCommand) => ReactElement;
  empty: string;
}) {
  const groups = (Object.keys(SHORTCUT_GROUP_LABELS) as ShortcutGroup[])
    .map((group) => ({ group, commands: SHORTCUT_COMMANDS.filter((c) => c.group === group && found(c)) }))
    .filter((entry) => entry.commands.length > 0);
  if (groups.length === 0) return <p className="py-6 text-center text-[12px] text-[var(--cf-text-muted)]">{empty}</p>;
  return (
    <>
      {groups.map(({ group, commands }) => (
        <Fragment key={group}>
          <p className="mb-0.5 mt-3 text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--cf-text-faint)] first:mt-0">
            {shortcutName(SHORTCUT_GROUP_LABELS[group])}
          </p>
          {commands.map(rowFor)}
        </Fragment>
      ))}
    </>
  );
}

/**
 * «Importar de VS Code»: a `keybindings.json` pasted or picked, shown as what it would change, and
 * applied in one write. See `lib/vscodeKeybindings` for how keys and command ids are read.
 */
function VsCodeImport({ onClose }: { onClose: () => void }) {
  const t = useT();
  const w = useWords();
  const overrides = useShortcutsStore((s) => s.overrides);
  const setBindings = useShortcutsStore((s) => s.setBindings);
  const panelRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [plan, setPlan] = useState<ImportPlan | null>(null);

  useDialog(panelRef, true, onClose);

  const read = (source: string) => {
    setText(source);
    if (!source.trim()) {
      setPlan(null);
      setError(null);
      return;
    }
    try {
      setPlan(planImport(readKeybindingsFile(source), SHORTCUT_COMMANDS, isMac()));
      setError(null);
    } catch (e) {
      setPlan(null);
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const apply = async () => {
    if (!plan) return;
    const changes: Partial<Record<ShortcutId, readonly Binding[] | null>> = {};
    for (const change of plan.changes) changes[change.id] = applyChange(bindingsFor(change.id, overrides), change);
    await setBindings(changes);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[min(680px,calc(100vh-32px))] w-full max-w-2xl flex-col overflow-hidden rounded-[14px] border border-[var(--cf-border)] bg-[var(--cf-surface)] shadow-[var(--cf-shadow-modal)]"
      >
        <div className="flex shrink-0 items-center gap-2.5 border-b border-[var(--cf-border)] py-2 pl-4 pr-2">
          <FileUp size={15} className="text-[var(--cf-accent)]" />
          <h2 id={titleId} className="text-[15px] font-semibold">{w("Importar atajos de VS Code", "Import shortcuts from VS Code")}</h2>
          <button onClick={onClose} aria-label={t("common.close")} title={t("common.close")} className={iconButtonClass({ size: "md", className: "ml-auto" })}>
            <X size={16} />
          </button>
        </div>
        <div className="min-h-0 flex-1 space-y-3 overflow-auto p-4">
          <p className="text-[12px] leading-snug text-[var(--cf-text-muted)]">
            {w(
              "Pega tu keybindings.json (en VS Code: «Preferencias: Abrir atajos de teclado (JSON)») o elige el archivo. Se añaden las teclas de cada comando que CodeFlow tiene, y las entradas «-comando» quitan las suyas.",
              "Paste your keybindings.json (in VS Code: “Preferences: Open Keyboard Shortcuts (JSON)”) or pick the file. Each command CodeFlow has gets its keys added, and “-command” entries take keys off.",
            )}
          </p>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => fileRef.current?.click()} className={buttonClass({ variant: "secondary", size: "sm" })}>
              {w("Elegir archivo…", "Choose file…")}
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void file.text().then(read);
                e.target.value = "";
              }}
            />
          </div>
          <textarea
            value={text}
            onChange={(e) => read(e.target.value)}
            spellCheck={false}
            placeholder={'[\n  { "key": "cmd+k cmd+s", "command": "workbench.action.openGlobalKeybindings" }\n]'}
            aria-label="keybindings.json"
            className="h-32 w-full resize-y rounded-md bg-[var(--cf-bg)] p-2.5 font-mono text-[12px] outline-none shadow-[inset_0_0_0_1px_var(--cf-border)] focus:shadow-[inset_0_0_0_1px_var(--cf-accent)]"
          />
          {error && (
            <p className="flex items-center gap-1 text-[12px] text-[var(--cf-danger)]">
              <AlertTriangle size={12} className="shrink-0" />
              {error}
            </p>
          )}
          {plan && (
            <div className="space-y-2">
              <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--cf-text-faint)]">
                {w(`${plan.changes.length} cambios`, `${plan.changes.length} changes`)}
              </p>
              {plan.changes.map((change) => {
                const command = SHORTCUT_BY_ID.get(change.id);
                if (!command) return null;
                const before = bindingsFor(change.id, overrides);
                const after = applyChange(before, change);
                return (
                  <div key={change.id} className="flex items-center gap-3 border-b border-[var(--cf-border)] py-1.5 text-[12.5px]">
                    <span className="min-w-0 flex-1 truncate">{shortcutName(command)}</span>
                    <span className="flex flex-wrap items-center justify-end gap-1 text-[var(--cf-text-muted)]">
                      {before.length > 0 ? before.map((b) => <BindingKeys key={b} binding={b} />) : <span className="italic">{t("shortcuts.unbound")}</span>}
                      <span className="px-1">→</span>
                      {after.length > 0 ? after.map((b) => <BindingKeys key={b} binding={b} />) : <span className="italic">{t("shortcuts.unbound")}</span>}
                    </span>
                  </div>
                );
              })}
              {plan.unmapped.length > 0 && (
                <p className="text-[11.5px] leading-snug text-[var(--cf-text-muted)]">
                  {w("Sin equivalente en CodeFlow (se ignoran): ", "No CodeFlow equivalent (ignored): ")}
                  {plan.unmapped.join(", ")}
                </p>
              )}
              {plan.unreadable.length > 0 && (
                <p className="text-[11.5px] leading-snug text-[var(--cf-text-muted)]">
                  {w("Teclas que no se pueden escribir aquí: ", "Keys that cannot be written here: ")}
                  {plan.unreadable.join(", ")}
                </p>
              )}
            </div>
          )}
        </div>
        <div className="flex shrink-0 justify-end gap-2 border-t border-[var(--cf-border)] px-4 py-3">
          <button type="button" onClick={onClose} className={buttonClass({ variant: "ghost", size: "md" })}>
            {t("common.cancel")}
          </button>
          <button
            type="button"
            onClick={() => void apply()}
            disabled={!plan || plan.changes.length === 0}
            className={buttonClass({ variant: "primary", size: "md" })}
          >
            {w("Aplicar", "Apply")}
          </button>
        </div>
      </div>
    </div>
  );
}
