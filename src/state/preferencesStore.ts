import { create } from "zustand";
import {
  defaultLockedBranchRules,
  getLockedBranchRules,
  getSettings,
  setLockedBranchRules,
  setSetting,
} from "../lib/tauri/commands";
import { useRepoStore } from "./repoStore";
import { watchSettings } from "../lib/settingsSync";
import {
  DEFAULT_NOTIFICATION_SOUND,
  DEFAULT_NOTIFICATION_VOLUME,
  isNotificationSoundId,
  type NotificationSoundId,
} from "../lib/notificationSound";

const NATIVE_NOTIFICATIONS_KEY = "native_notifications_enabled";
const NATIVE_ONLY_BACKGROUND_KEY = "native_notifications_only_background";
const MUTED_SOURCES_KEY = "muted_notification_sources";
/** Sources that show but do not sound (Notificaciones › Por origen › Sonido). */
const SILENT_SOURCES_KEY = "silent_notification_sources";
/** Sources the thinking mark reads aloud (› Voz) — none until chosen. */
const SPOKEN_SOURCES_KEY = "spoken_notification_sources";
/** Sources that are recorded and may sound, but never raise a card in the window. */
const CARDLESS_SOURCES_KEY = "cardless_notification_sources";
/** Sources that never reach the operating system's notifications, whatever the global switch says. */
const NATIVE_MUTED_SOURCES_KEY = "native_muted_notification_sources";
/** Focus mode turning itself on during a team call, a meeting being recorded, or a dictation. */
const FOCUS_AUTO_KEY = "notification_focus_auto";
/** Focus mode turned on by hand, from the bell or its shortcut. Survives a restart. */
const FOCUS_MANUAL_KEY = "notification_focus_manual";
const PIPELINE_POLL_KEY = "pipeline_poll_seconds";
const KEY = "auto_fetch_interval_seconds";
const SECRET_SCAN_KEY = "secret_scan_enabled";
const NOTIFICATION_SOUND_KEY = "notification_sound_enabled";
/** Which of the sounds in `lib/notificationSound` plays. Retired or unset selections use the current default. */
const NOTIFICATION_SOUND_ID_KEY = "notification_sound_id";
/** 0–100; unset means `DEFAULT_NOTIFICATION_VOLUME`, the level the sounds were tuned at. */
const NOTIFICATION_SOUND_VOLUME_KEY = "notification_sound_volume";
const BLAME_ANNOTATION_KEY = "blame_annotation_enabled";
/** Whether a chat with no repository may produce files. Unset means on — the Rust side reads the
 *  same key and defaults the same way; see `CHAT_FILE_GENERATION_KEY` in `chat_cmd.rs`. */
const CHAT_FILE_GENERATION_KEY = "chat_file_generation";
/** Whether a turn may compact its own conversation before running when it is close to a limit.
 *  Unset means on, and the Rust side defaults the same way; see `CHAT_AUTO_COMPACT_KEY` in
 *  `chat_cmd.rs`. */
const CHAT_AUTO_COMPACT_KEY = "chat_auto_compact";
/** Thousands of tokens past which a chat compacts itself once a turn has finished — set from the
 *  context meter's card. `0` or unset means no threshold. Frontend-only: the decision is taken in
 *  the chat stores, after the answer is in. */
const CHAT_COMPACT_THRESHOLD_KEY = "chat_compact_threshold_k";
/** Whether a chat composer sends with ⌘Enter / Ctrl+Enter (and Enter is a newline) instead of the
 *  default Enter-sends, ⇧Enter-newline. Unset means off. Frontend-only. */
const CHAT_SEND_WITH_MOD_ENTER_KEY = "chat_send_with_mod_enter";
/** Whether the Revisor tab is shown. On unless explicitly hidden in Settings. */
const REVIEWER_KEY = "reviewer_enabled";
export const MIN_AUTO_FETCH_SECONDS = 10;

interface PreferencesState {
  /** 0 means auto-fetch is disabled. */
  autoFetchSeconds: number;
  /** Whether the pre-commit secret scanner runs before each commit. Defaults to on. */
  secretScanEnabled: boolean;
  /**
   * Whether finished background work makes a sound. Defaults to **off**, unlike the scanner above:
   * a gate that protects you from committing a key is worth turning on for everyone, and a noise
   * an app makes on its own is worth asking for first. Nobody installs a developer tool hoping it
   * will start playing chords at them.
   */
  notificationSoundEnabled: boolean;
  /** Which sound plays — see `NOTIFICATION_SOUNDS`. Kept apart from the switch above, so turning the
   *  sound off and on again does not forget the choice. */
  notificationSoundId: NotificationSoundId;
  /** 0–100, where `DEFAULT_NOTIFICATION_VOLUME` is the level every sound was tuned at. */
  notificationSoundVolume: number;
  /**
   * Whether finished work also raises an operating-system notification.
   *
   * Defaults to **off** for the same reason the sound does, plus one of its own: turning it on is
   * what asks the OS for permission, and a permission prompt on first launch — before the user has
   * seen anything finish — is one people dismiss on reflex and can then only undo in System
   * Settings. So the prompt happens the moment somebody asks for the feature.
   */
  nativeNotificationsEnabled: boolean;
  /**
   * Whether a system notification is suppressed while the window is in front.
   *
   * On by default, because that is the whole point of the feature: a banner telling you about
   * something you are already looking at is noise. Off, every completion notifies — which some
   * people genuinely want on a second monitor.
   */
  nativeNotificationsOnlyBackground: boolean;
  /**
   * Sources whose completions are not recorded at all, by `NotificationSource` id.
   *
   * Suppressed rather than hidden: a muted source never reaches the bell, so the unread count
   * matches what the list will show. Stored as a comma-separated string because that is what a
   * settings row holds, and the set is a dozen short ids.
   */
  mutedNotificationSources: string[];
  /** Sources that are recorded and shown but play no tone — the «Sonido» column of «Por origen». */
  silentNotificationSources: string[];
  /** Sources whose arrivals the thinking mark says aloud — the «Voz» column. Off for all by default. */
  spokenNotificationSources: string[];
  /** Sources recorded in the bell without a card in the window — see `CARDLESS_SOURCES_KEY`. */
  cardlessNotificationSources: string[];
  /** Sources kept out of the system's notifications — see `NATIVE_MUTED_SOURCES_KEY`. */
  nativeMutedNotificationSources: string[];
  /** Focus mode follows calls, recordings and dictation. On unless turned off. */
  notificationFocusAuto: boolean;
  /** Focus mode turned on by hand. */
  notificationFocusManual: boolean;
  /**
   * How often a live pipeline run is re-read, in seconds.
   *
   * The Pipelines tab is this app's only polling client, and the cost lands on somebody else's rate
   * limit — see `PIPELINE_POLL_CHOICES`. Five seconds is the default and the fastest offered.
   */
  pipelinePollSeconds: number;
  /**
   * Whether the editor annotates the caret's line, in the code, with who last changed it. Only that:
   * the Editor's status line says the same thing whatever this is (the user, 2026-09-25: "el check de
   * config es solo para el ultima vez en codigo"), so the blame runs either way and this no longer
   * decides anything about cost.
   *
   * Still **off** by default. It used to be off because "off" meant no blame call at all, and a git
   * revwalk behind the caret was the thing to opt into. Now it is off because the status line already
   * answers the question, and a label trailing whatever line you land on is the louder of the two.
   */
  blameAnnotationEnabled: boolean;
  /**
   * Whether a conversation with no repository may write files into its own working directory.
   *
   * On by default. It is what turns "here is a CSV in a code block" into "here is the .xlsx I
   * built", and what the header badge stops promising read-only about — so a user who wants the
   * narrower behaviour back turns it off here rather than discovering it was never offered.
   */
  chatFileGenerationEnabled: boolean;
  /**
   * Whether a turn may summarise its own conversation before running, when what it is about to send
   * is close to a limit.
   *
   * On by default, because the alternative is silent: past `REPLAY_CHAR_BUDGET` the backend drops
   * the oldest turns and answers anyway, and a resumed session that overflows is refused by the CLI
   * or truncated by it. Both read as the model becoming forgetful rather than as a limit being
   * reached. Off, the meter still shows the size and the button is still there — the user just does
   * it themselves.
   */
  chatAutoCompactEnabled: boolean;
  /**
   * The user's own line, in thousands of tokens: once a finished turn measured more than this, the
   * conversation is compacted right away rather than waiting to be nearly full. `0` is no line.
   *
   * Separate from {@link chatAutoCompactEnabled}, which is the backstop near the window's end. This
   * one is about cost, not about fitting: a conversation re-read at 300k every turn is paying for
   * 300k every turn, however much room is left.
   */
  chatCompactThresholdK: number;
  /**
   * Whether every chat composer sends with ⌘Enter (Ctrl+Enter on Windows) rather than Enter. Off by
   * default: Enter sends and ⇧Enter is a newline, as in every chat app. On, Enter is a newline too —
   * for people who write long messages and send by accident. See `components/chat/composerKeys`.
   */
  chatSendWithModEnter: boolean;
  /**
   * Whether the Revisor tab sits beside Editor — the project's quality pipeline (build, tests,
   * SonarQube, Quality Gate).
   *
   * On by default; Settings › Revisor can hide it and manages the optional SonarQube download.
   */
  reviewerEnabled: boolean;
  /**
   * Branch-name patterns whose branches come locked in every repository, without anyone having
   * clicked a padlock on them — `main`, `master`, `develop` and `release/*` out of the box.
   *
   * Above workspaces and repositories on purpose: "nothing merges into main" is true of every repo
   * the user will ever open, and a per-branch switch makes them re-assert it on each one, from
   * memory, before the first mistake rather than after it. The per-branch padlock stays exactly
   * what it was — the exception to this list, in both directions.
   *
   * Kept in sync with a process-wide mirror on the Rust side, which is what the git-layer guards
   * actually read; every write goes through the backend rather than through `setSetting`, so the
   * two can't drift.
   *
   * `null` means "we don't know yet" — still loading, or the read failed. Distinct from `[]`,
   * which is a real, saved answer ("protect nothing by default"). Collapsing the two would let the
   * settings screen show an empty list the backend is not enforcing, and then let the first added
   * pattern save that empty list over rules the user still has.
   */
  lockedBranchRules: string[] | null;
  init: () => Promise<void>;
  setAutoFetchSeconds: (seconds: number) => Promise<void>;
  setSecretScanEnabled: (enabled: boolean) => Promise<void>;
  setNotificationSoundEnabled: (enabled: boolean) => Promise<void>;
  setNotificationSoundId: (id: NotificationSoundId) => Promise<void>;
  setNotificationSoundVolume: (volume: number) => Promise<void>;
  setNativeNotificationsEnabled: (enabled: boolean) => Promise<void>;
  setNativeNotificationsOnlyBackground: (enabled: boolean) => Promise<void>;
  setNotificationSourceMuted: (source: string, muted: boolean) => Promise<void>;
  setNotificationSourceSilent: (source: string, silent: boolean) => Promise<void>;
  setNotificationSourceSpoken: (source: string, spoken: boolean) => Promise<void>;
  setNotificationSourceCardless: (source: string, cardless: boolean) => Promise<void>;
  setNotificationSourceNativeMuted: (source: string, muted: boolean) => Promise<void>;
  setNotificationFocusAuto: (enabled: boolean) => Promise<void>;
  setNotificationFocusManual: (enabled: boolean) => Promise<void>;
  setPipelinePollSeconds: (seconds: number) => Promise<void>;
  setBlameAnnotationEnabled: (enabled: boolean) => Promise<void>;
  setChatFileGenerationEnabled: (enabled: boolean) => Promise<void>;
  setChatAutoCompactEnabled: (enabled: boolean) => Promise<void>;
  setChatCompactThresholdK: (thousands: number) => Promise<void>;
  setChatSendWithModEnter: (enabled: boolean) => Promise<void>;
  setReviewerEnabled: (enabled: boolean) => Promise<void>;
  /** Saves the list and adopts the normalised version the backend stored. */
  setLockedBranchRules: (rules: string[]) => Promise<void>;
  /** Puts the shipped defaults back, asking the backend what they are so they're named once. */
  restoreLockedBranchRules: () => Promise<void>;
  /** Re-reads the list after a failed load, for the settings screen's retry. */
  reloadLockedBranchRules: () => Promise<void>;
}

/** A stored volume, as a whole number from 0 to 100; anything unreadable is the tuned default. */
function clampVolume(raw: string | undefined | null): number {
  if (raw == null || raw === "") return DEFAULT_NOTIFICATION_VOLUME;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return DEFAULT_NOTIFICATION_VOLUME;
  return Math.max(0, Math.min(100, Math.round(parsed)));
}

function clamp(seconds: number): number {
  if (!Number.isFinite(seconds) || seconds <= 0) return 0;
  return Math.max(MIN_AUTO_FETCH_SECONDS, Math.round(seconds));
}

/** A whole number of thousands, `0` for anything that is not a positive one — a typo in the box or
 *  a hand-edited setting reads as "no threshold", never as one the user did not choose. Capped at
 *  10M tokens, past every window this app knows of. */
function clampThresholdK(raw: unknown): number {
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(n, 10_000);
}

export const usePreferencesStore = create<PreferencesState>((set, get) => ({
  autoFetchSeconds: 0,
  secretScanEnabled: true,
  chatFileGenerationEnabled: true,
  chatAutoCompactEnabled: true,
  chatCompactThresholdK: 0,
  chatSendWithModEnter: false,
  notificationSoundEnabled: false,
  notificationSoundId: DEFAULT_NOTIFICATION_SOUND,
  notificationSoundVolume: DEFAULT_NOTIFICATION_VOLUME,
  nativeNotificationsEnabled: false,
  nativeNotificationsOnlyBackground: true,
  mutedNotificationSources: [],
  silentNotificationSources: [],
  spokenNotificationSources: [],
  cardlessNotificationSources: [],
  nativeMutedNotificationSources: [],
  notificationFocusAuto: true,
  notificationFocusManual: false,
  pipelinePollSeconds: 5,
  blameAnnotationEnabled: false,
  reviewerEnabled: true,
  lockedBranchRules: null,

  init: async () => {
    // The plain settings go in one `getSettings`: separate `getSetting` calls inside a
    // `Promise.all` looked concurrent but weren't, since each one takes the database mutex on the
    // Rust side — which is also why a new flag joins this array rather than adding a call. The rules
    // stay a separate command — it is not a settings row, it re-seeds the cache the git guards read —
    // so it keeps its own slot in the `Promise.all`, where it really does overlap with the batch.
    const [stored, rules] = await Promise.all([
      getSettings([
        KEY,
        SECRET_SCAN_KEY,
        NOTIFICATION_SOUND_KEY,
        NOTIFICATION_SOUND_ID_KEY,
        NOTIFICATION_SOUND_VOLUME_KEY,
        NATIVE_NOTIFICATIONS_KEY,
        NATIVE_ONLY_BACKGROUND_KEY,
        MUTED_SOURCES_KEY,
        SILENT_SOURCES_KEY,
        SPOKEN_SOURCES_KEY,
        CARDLESS_SOURCES_KEY,
        NATIVE_MUTED_SOURCES_KEY,
        FOCUS_AUTO_KEY,
        FOCUS_MANUAL_KEY,
        PIPELINE_POLL_KEY,
        BLAME_ANNOTATION_KEY,
        CHAT_FILE_GENERATION_KEY,
        CHAT_AUTO_COMPACT_KEY,
        CHAT_COMPACT_THRESHOLD_KEY,
        CHAT_SEND_WITH_MOD_ENTER_KEY,
        REVIEWER_KEY,
      ]).catch(
        () => ({}) as Record<string, string>,
      ),
      // Deliberately no local fallback list: the defaults are named in Rust, and inventing them
      // here would mean the screen shows rules that may not be the ones being enforced. A failure
      // stays `null` and the settings screen says so rather than drawing an empty list.
      getLockedBranchRules().catch(() => null),
    ]);
    // `?? null` reproduces `getSetting`'s answer for an unset key, which `getSettings` reports by
    // omission — load-bearing just below, where `null` and `"false"` take different branches.
    const raw = stored[KEY] ?? null;
    const scanRaw = stored[SECRET_SCAN_KEY] ?? null;
    const soundRaw = stored[NOTIFICATION_SOUND_KEY] ?? null;
    set({
      autoFetchSeconds: raw ? clamp(Number(raw)) : 0,
      // Unset (first run) defaults to enabled — the gate is opt-out, not opt-in.
      secretScanEnabled: scanRaw === null ? true : scanRaw === "true",
      // The sound is the other way round: unset means silent, so `=== "true"` covers both an
      // absent setting and an explicit "false" without a special case for either.
      notificationSoundEnabled: soundRaw === "true",
      // An id this release does not know — written by a newer one, or by hand — plays the default
      // rather than nothing.
      notificationSoundId: isNotificationSoundId(stored[NOTIFICATION_SOUND_ID_KEY])
        ? (stored[NOTIFICATION_SOUND_ID_KEY] as NotificationSoundId)
        : DEFAULT_NOTIFICATION_SOUND,
      notificationSoundVolume: clampVolume(stored[NOTIFICATION_SOUND_VOLUME_KEY]),
      // Same shape: unset and explicit-false both mean "don't".
      nativeNotificationsEnabled: stored[NATIVE_NOTIFICATIONS_KEY] === "true",
      // The one boolean here that defaults to *on*, so unset has to be its own branch.
      nativeNotificationsOnlyBackground: (stored[NATIVE_ONLY_BACKGROUND_KEY] ?? null) === null
        ? true
        : stored[NATIVE_ONLY_BACKGROUND_KEY] === "true",
      pipelinePollSeconds: Number(stored[PIPELINE_POLL_KEY]) || 5,
      mutedNotificationSources: sourceList(stored[MUTED_SOURCES_KEY]),
      silentNotificationSources: sourceList(stored[SILENT_SOURCES_KEY]),
      spokenNotificationSources: sourceList(stored[SPOKEN_SOURCES_KEY]),
      cardlessNotificationSources: sourceList(stored[CARDLESS_SOURCES_KEY]),
      nativeMutedNotificationSources: sourceList(stored[NATIVE_MUTED_SOURCES_KEY]),
      // On unless explicitly turned off: a card popping up over a call is the case this exists for.
      notificationFocusAuto: (stored[FOCUS_AUTO_KEY] ?? null) === null ? true : stored[FOCUS_AUTO_KEY] === "true",
      notificationFocusManual: stored[FOCUS_MANUAL_KEY] === "true",
      // Same one-liner, same reason: unset and explicit-false are both "don't blame anything".
      blameAnnotationEnabled: stored[BLAME_ANNOTATION_KEY] === "true",
      // Unset is on, like `secretScanEnabled` and unlike most of the booleans above: this one is a
      // capability the chat workspace is built around rather than an extra to opt into.
      chatFileGenerationEnabled: (stored[CHAT_FILE_GENERATION_KEY] ?? null) === null
        ? true
        : stored[CHAT_FILE_GENERATION_KEY] === "true",
      // Same shape, same reason: a protection is on until somebody says otherwise.
      chatAutoCompactEnabled: (stored[CHAT_AUTO_COMPACT_KEY] ?? null) === null
        ? true
        : stored[CHAT_AUTO_COMPACT_KEY] === "true",
      chatCompactThresholdK: clampThresholdK(stored[CHAT_COMPACT_THRESHOLD_KEY]),
      chatSendWithModEnter: stored[CHAT_SEND_WITH_MOD_ENTER_KEY] === "true",
      // Show the tab by default, preserving an explicit choice to hide it.
      reviewerEnabled: stored[REVIEWER_KEY] !== "false",
      lockedBranchRules: rules,
    });
  },

  setAutoFetchSeconds: async (seconds) => {
    const value = clamp(seconds);
    set({ autoFetchSeconds: value });
    await setSetting(KEY, String(value));
  },

  setChatFileGenerationEnabled: async (enabled) => {
    set({ chatFileGenerationEnabled: enabled });
    await setSetting(CHAT_FILE_GENERATION_KEY, String(enabled));
  },

  setChatAutoCompactEnabled: async (enabled) => {
    set({ chatAutoCompactEnabled: enabled });
    await setSetting(CHAT_AUTO_COMPACT_KEY, String(enabled));
  },

  setChatSendWithModEnter: async (enabled) => {
    set({ chatSendWithModEnter: enabled });
    await setSetting(CHAT_SEND_WITH_MOD_ENTER_KEY, String(enabled));
  },

  setChatCompactThresholdK: async (thousands) => {
    const value = clampThresholdK(thousands);
    set({ chatCompactThresholdK: value });
    await setSetting(CHAT_COMPACT_THRESHOLD_KEY, String(value));
  },

  setSecretScanEnabled: async (enabled) => {
    set({ secretScanEnabled: enabled });
    await setSetting(SECRET_SCAN_KEY, String(enabled));
  },

  setNotificationSoundEnabled: async (enabled) => {
    set({ notificationSoundEnabled: enabled });
    await setSetting(NOTIFICATION_SOUND_KEY, String(enabled));
  },

  setNotificationSoundId: async (id) => {
    set({ notificationSoundId: id });
    await setSetting(NOTIFICATION_SOUND_ID_KEY, id);
  },

  setNotificationSoundVolume: async (volume) => {
    const value = clampVolume(String(volume));
    set({ notificationSoundVolume: value });
    await setSetting(NOTIFICATION_SOUND_VOLUME_KEY, String(value));
  },

  setNativeNotificationsEnabled: async (enabled) => {
    set({ nativeNotificationsEnabled: enabled });
    await setSetting(NATIVE_NOTIFICATIONS_KEY, String(enabled));
  },

  setNativeNotificationsOnlyBackground: async (enabled) => {
    set({ nativeNotificationsOnlyBackground: enabled });
    await setSetting(NATIVE_ONLY_BACKGROUND_KEY, String(enabled));
  },

  setPipelinePollSeconds: async (seconds) => {
    set({ pipelinePollSeconds: seconds });
    await setSetting(PIPELINE_POLL_KEY, String(seconds));
  },

  setNotificationSourceMuted: async (source, muted) => {
    const next = muted
      ? Array.from(new Set([...get().mutedNotificationSources, source]))
      : get().mutedNotificationSources.filter((entry) => entry !== source);
    set({ mutedNotificationSources: next });
    await setSetting(MUTED_SOURCES_KEY, next.join(","));
  },

  setNotificationSourceSilent: async (source, silent) => {
    const next = silent
      ? Array.from(new Set([...get().silentNotificationSources, source]))
      : get().silentNotificationSources.filter((entry) => entry !== source);
    set({ silentNotificationSources: next });
    await setSetting(SILENT_SOURCES_KEY, next.join(","));
  },

  setNotificationSourceSpoken: async (source, spoken) => {
    const next = spoken
      ? Array.from(new Set([...get().spokenNotificationSources, source]))
      : get().spokenNotificationSources.filter((entry) => entry !== source);
    set({ spokenNotificationSources: next });
    await setSetting(SPOKEN_SOURCES_KEY, next.join(","));
  },

  setNotificationSourceCardless: async (source, cardless) => {
    const next = cardless
      ? Array.from(new Set([...get().cardlessNotificationSources, source]))
      : get().cardlessNotificationSources.filter((entry) => entry !== source);
    set({ cardlessNotificationSources: next });
    await setSetting(CARDLESS_SOURCES_KEY, next.join(","));
  },

  setNotificationSourceNativeMuted: async (source, muted) => {
    const next = muted
      ? Array.from(new Set([...get().nativeMutedNotificationSources, source]))
      : get().nativeMutedNotificationSources.filter((entry) => entry !== source);
    set({ nativeMutedNotificationSources: next });
    await setSetting(NATIVE_MUTED_SOURCES_KEY, next.join(","));
  },

  setNotificationFocusAuto: async (enabled) => {
    set({ notificationFocusAuto: enabled });
    await setSetting(FOCUS_AUTO_KEY, String(enabled));
  },

  setNotificationFocusManual: async (enabled) => {
    set({ notificationFocusManual: enabled });
    await setSetting(FOCUS_MANUAL_KEY, String(enabled));
  },

  // Optimistic like the three above, and for the reason spelled out below `setLockedBranchRules`:
  // there is nothing for the backend to normalise about a boolean, so the value that comes back can
  // only ever be the one that went in — waiting for the write would put a SQLite round trip between
  // the click and the checkbox moving.
  setBlameAnnotationEnabled: async (enabled) => {
    set({ blameAnnotationEnabled: enabled });
    await setSetting(BLAME_ANNOTATION_KEY, String(enabled));
  },

  setReviewerEnabled: async (enabled) => {
    set({ reviewerEnabled: enabled });
    await setSetting(REVIEWER_KEY, String(enabled));
  },

  // Not optimistic, unlike the three above: the backend normalises the list on the way in, and
  // showing the typed version first would flash a duplicate or an untrimmed entry that is about to
  // disappear. The round trip is one SQLite write.
  setLockedBranchRules: async (rules) => {
    set({ lockedBranchRules: await setLockedBranchRules(rules) });
    await refreshOpenRepoBranches();
  },

  restoreLockedBranchRules: async () => {
    set({ lockedBranchRules: await setLockedBranchRules(await defaultLockedBranchRules()) });
    await refreshOpenRepoBranches();
  },

  // Refreshes the branches too, for the same reason the two writers above do: reading also
  // re-seeds the mirror the guards consult, so this can change what is enforced — after a restored
  // backup, most of all — and the padlocks on screen have to move with it.
  reloadLockedBranchRules: async () => {
    set({ lockedBranchRules: await getLockedBranchRules() });
    await refreshOpenRepoBranches();
  },
}));

// Every row `init` reads. Most are edited in Settings, which only the main window has, and several of
// them change what a detached window does — the blame annotation in a repository window's editor,
// the poll interval of its Pipelines tab, whether its chat may write files. `init` is the re-read.
watchSettings(
  [
    KEY,
    SECRET_SCAN_KEY,
    NOTIFICATION_SOUND_KEY,
    NOTIFICATION_SOUND_ID_KEY,
    NOTIFICATION_SOUND_VOLUME_KEY,
    NATIVE_NOTIFICATIONS_KEY,
    NATIVE_ONLY_BACKGROUND_KEY,
    MUTED_SOURCES_KEY,
    SILENT_SOURCES_KEY,
    SPOKEN_SOURCES_KEY,
    PIPELINE_POLL_KEY,
    BLAME_ANNOTATION_KEY,
    CHAT_FILE_GENERATION_KEY,
    CHAT_AUTO_COMPACT_KEY,
    CHAT_COMPACT_THRESHOLD_KEY,
    CHAT_SEND_WITH_MOD_ENTER_KEY,
    REVIEWER_KEY,
  ],
  () => usePreferencesStore.getState().init(),
);

/** Re-reads the open repository's branches so the padlocks in the sidebar, the status bar and the
 * branch switcher answer to the rule that has just changed. The lock is resolved backend-side, per
 * branch, so nothing on screen moves until the branches are asked again — and editing the list
 * with a repository open is the normal case, not the edge one.
 *
 * A no-op with no repository open, and its failure is deliberately swallowed: the rule *is* saved
 * by the time this runs, and an error toast about a refresh would report the save as failed. */
async function refreshOpenRepoBranches(): Promise<void> {
  await useRepoStore.getState().refreshBranches().catch(() => {});
}

/** A comma-separated settings row as source ids. */
function sourceList(stored: string | undefined): string[] {
  return (stored ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}
