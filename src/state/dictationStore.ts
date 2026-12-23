import { create } from "zustand";
import { getSettings, setSetting } from "../lib/tauri/commands";
import {
  dictationCancel,
  dictationCancelInstall,
  dictationInstall,
  dictationRemove,
  dictationMicSettings,
  dictationStatus,
  MIC_DENIED,
  MIC_NONE,
  onDictationProgress,
  type DictationProgress,
  type DictationStatus,
} from "../lib/tauri/dictationCommands";
import { startRecording, type Recording } from "../lib/dictation/recorder";
import { aiFieldOf, insertDictation, type DictationField } from "../lib/dictation/insert";
import { writeClipboardText } from "../lib/clipboard";
import { watchSettings } from "../lib/settingsSync";
import { useLanguageStore, translate } from "./languageStore";
import { pushErrorToast, useToastStore } from "./toastStore";
import { useConfirmStore } from "./confirmStore";

/**
 * «Dictar»: what is installed (Settings), and the one recording that may be under way (the fields).
 *
 * **Ready means chosen and on disk.** Nothing is installed by default; until the engine and the
 * model the `dictation_model` setting names are both there, `dictationReady` is false and no
 * microphone is drawn anywhere.
 *
 * **One recording at a time, in one field.** A session belongs to the field it started in: the
 * transcript goes where its caret was then, even if focus wandered to the dictation bar's own
 * buttons meanwhile. `inline` says the field draws the bar itself (a composer with a send button);
 * otherwise `DictationOverlay` floats one beside it.
 */

const KEY_MODEL = "dictation_model";
const KEY_LANGUAGE = "dictation_language";
/** The input's id (`dictation::capture::InputDevice`); `""` follows the system's default. */
const KEY_DEVICE = "dictation_device";
/** How many levels the waveform keeps — more than any bar is wide. */
const LEVELS = 240;

export type DictationPhase = "idle" | "starting" | "recording" | "transcribing";

interface DictationStore {
  status: DictationStatus | null;
  /** `dictation_model`: the chosen model's id, `""` for none. */
  model: string;
  /** `dictation_language`: `""` follows the app's language, `"auto"` lets the model tell. */
  language: string;
  /** `dictation_device`: the microphone's id, `""` for the system's default. */
  device: string;
  /** Install progress by item (`"engine"` or a model id) — dropped when it settles. */
  progress: Record<string, DictationProgress>;
  /** The model whose install is under way: the engine's progress is drawn on its row. */
  installing: string | null;

  phase: DictationPhase;
  target: DictationField | null;
  inline: boolean;
  /** The microphone's level per buffer, newest last — the waveform. */
  levels: number[];

  load: () => Promise<void>;
  refresh: () => Promise<void>;
  install: (modelId: string) => Promise<void>;
  cancelInstall: () => Promise<void>;
  remove: (modelId: string) => Promise<void>;
  setModel: (modelId: string) => Promise<void>;
  setLanguage: (language: string) => Promise<void>;
  setDevice: (device: string) => Promise<void>;

  /** Starts recording for `field`. `inline` when the field's own surface draws the bar. */
  start: (field: DictationField, inline: boolean) => Promise<void>;
  /** Stops, transcribes and writes the text into the field — and sends it, with `send`. */
  finish: (send: boolean) => Promise<void>;
  /** Drops the recording (or the transcription under way). */
  cancel: () => void;
  /** The global shortcut: start in the focused AI field, or finish the recording under way. */
  toggle: () => void;
}

export function dictationReady(state: Pick<DictationStore, "status" | "model">): boolean {
  // `usable`: the model and the library that runs it — whisper's or sherpa-onnx's — are both in.
  return !!state.status?.models.some((model) => model.id === state.model && model.usable);
}

/** What a field does to send — registered by the composers that have a send button. */
const senders = new WeakMap<DictationField, () => void>();

/** Registers how `field` sends what is written in it; returns the undo. */
export function registerDictationSend(field: DictationField | null, send: () => void): () => void {
  if (!field) return () => {};
  senders.set(field, send);
  return () => senders.delete(field);
}

export function canSend(field: DictationField | null): boolean {
  return !!field && (senders.has(field) || field.closest("[data-ai-input]")?.getAttribute("data-ai-input") === "enter");
}

let recording: Recording | null = null;
let selection: { start: number; end: number } | null = null;
/** Bumped by every start and cancel, so a transcription that returns after its session ended
 *  writes nothing. */
let session = 0;
let subscribed = false;

function onEscape(event: KeyboardEvent) {
  // With the microphone menu open, Escape closes the menu — not the recording under it.
  if (event.key === "Escape" && !document.querySelector('[role="menu"]')) {
    event.preventDefault();
    event.stopPropagation();
    useDictationStore.getState().cancel();
  }
}

function language(written: string): string {
  if (written === "auto") return "auto";
  if (written) return written;
  return useLanguageStore.getState().language === "es" ? "es" : "en";
}

/**
 * The system refused the microphone: said in the app's own dialog, with the one button that undoes
 * it — the system's privacy page — rather than a toast spelling out where that page is.
 */
export async function offerMicSettings(): Promise<void> {
  const open = await useConfirmStore.getState().ask({
    message: translate("dictation.micBlocked"),
    confirmLabel: translate("dictation.openPrivacy"),
    danger: false,
  });
  if (open) await dictationMicSettings().catch((error) => pushErrorToast(String(error)));
}

/** Says why the microphone did not start — the refusal as a question, the rest as a toast. */
export function reportMicError(error: unknown): void {
  const message = String(error);
  if (message.includes(MIC_DENIED)) void offerMicSettings();
  else if (message.includes(MIC_NONE)) pushErrorToast(translate("dictation.noMic"));
  else pushErrorToast(translate("dictation.micFailed", { error: message }));
}

export const useDictationStore = create<DictationStore>((set, get) => ({
  status: null,
  model: "",
  language: "",
  device: "",
  progress: {},
  installing: null,
  phase: "idle",
  target: null,
  inline: false,
  levels: [],

  load: async () => {
    if (!subscribed) {
      subscribed = true;
      void onDictationProgress((event) => {
        set((current) => {
          if (event.phase === "done" || event.phase === "cancelled") {
            const { [event.item]: _settled, ...rest } = current.progress;
            return { progress: rest };
          }
          return { progress: { ...current.progress, [event.item]: event } };
        });
        if (event.phase === "done" || event.phase === "failed" || event.phase === "cancelled") void get().refresh();
      });
    }
    if (get().status) return;
    await get().refresh();
  },

  refresh: async () => {
    try {
      const [status, settings] = await Promise.all([dictationStatus(), getSettings([KEY_MODEL, KEY_LANGUAGE, KEY_DEVICE])]);
      set({ status, model: settings[KEY_MODEL] ?? "", language: settings[KEY_LANGUAGE] ?? "", device: settings[KEY_DEVICE] ?? "" });
    } catch {
      // Silent: the pane shows what it last knew, and the microphone stays hidden.
    }
  },

  install: async (modelId) => {
    set((current) => ({
      installing: modelId,
      progress: { ...current.progress, [modelId]: { item: modelId, phase: "downloading", done: 0, total: 0 } },
    }));
    try {
      await dictationInstall(modelId);
      // The first model installed is the one used; a later one waits for "Usar".
      const { status, model } = get();
      const current = status?.models.find((entry) => entry.id === model);
      if (!model || !current?.installed) await get().setModel(modelId);
    } catch (error) {
      const message = String(error);
      if (!message.includes("cancelled")) {
        set((current) => ({ progress: { ...current.progress, [modelId]: { item: modelId, phase: "failed", done: 0, total: 0, error: message } } }));
      }
    } finally {
      set({ installing: null });
      await get().refresh();
    }
  },

  cancelInstall: async () => {
    await dictationCancelInstall().catch((error) => pushErrorToast(String(error)));
  },

  remove: async (modelId) => {
    try {
      await dictationRemove(modelId);
      if (get().model === modelId) await setSetting(KEY_MODEL, "");
    } catch (error) {
      pushErrorToast(String(error));
    }
    await get().refresh();
  },

  setModel: async (modelId) => {
    set({ model: modelId });
    await setSetting(KEY_MODEL, modelId).catch((error) => pushErrorToast(String(error)));
  },

  setLanguage: async (next) => {
    set({ language: next });
    await setSetting(KEY_LANGUAGE, next).catch((error) => pushErrorToast(String(error)));
  },

  setDevice: async (next) => {
    const previous = get().device;
    set({ device: next });
    await setSetting(KEY_DEVICE, next).catch((error) => pushErrorToast(String(error)));
    // Chosen while recording: this recording goes on with it.
    const current = recording;
    if (!current || get().phase !== "recording" || next === previous) return;
    try {
      await current.switchTo(next);
      if (recording === current) set({ levels: [] });
    } catch (error) {
      // Finished or discarded meanwhile: there was nothing left to switch.
      if (recording !== current) return;
      set({ device: previous });
      await setSetting(KEY_DEVICE, previous).catch(() => {});
      reportMicError(error);
    }
  },

  start: async (field, inline) => {
    if (get().phase !== "idle" || !dictationReady(get())) return;
    const mine = ++session;
    selection = { start: field.selectionStart ?? field.value.length, end: field.selectionEnd ?? field.value.length };
    set({ phase: "starting", target: field, inline, levels: [] });
    try {
      const started = await startRecording(
        get().device,
        (level) => {
          if (session !== mine) return;
          set((current) => {
            const levels = current.levels.length >= LEVELS ? current.levels.slice(1) : current.levels.slice();
            levels.push(level);
            return { levels };
          });
        },
        () => {
          if (session !== mine) return;
          useToastStore.getState().pushToast(translate("dictation.limit"), "info");
          void get().finish(false);
        },
      );
      if (session !== mine) {
        started.cancel();
        return;
      }
      recording = started;
      set({ phase: "recording" });
      window.addEventListener("keydown", onEscape, true);
    } catch (error) {
      if (session === mine) set({ phase: "idle", target: null });
      reportMicError(error);
    }
  },

  finish: async (send) => {
    const { phase, target, model } = get();
    if (phase !== "recording" || !recording || !target) return;
    const mine = session;
    window.removeEventListener("keydown", onEscape, true);
    const current = recording;
    recording = null;
    set({ phase: "transcribing" });
    window.addEventListener("keydown", onEscape, true);
    try {
      // The backend releases the microphone first, then transcribes.
      const text = await current.finish(model, language(get().language));
      if (session !== mine) return;
      if (!text.trim()) {
        useToastStore.getState().pushToast(translate("dictation.noSpeech"), "info");
        target.focus();
        return;
      }
      if (!target.isConnected) {
        // Its panel was closed while it listened: what was said is not lost with it.
        await writeClipboardText(text.trim());
        useToastStore.getState().pushToast(translate("dictation.fieldGone"), "info");
        return;
      }
      insertDictation(target, text.trim(), selection);
      if (send) {
        const sender = senders.get(target);
        // After React has rendered the new text: the composers send what is in their state.
        setTimeout(() => {
          if (sender) sender();
          else target.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
        }, 0);
      }
    } catch (error) {
      if (session === mine && !String(error).includes("cancelled")) pushErrorToast(String(error));
    } finally {
      if (session === mine) {
        window.removeEventListener("keydown", onEscape, true);
        set({ phase: "idle", target: null, levels: [] });
      }
    }
  },

  cancel: () => {
    const { phase, target } = get();
    if (phase === "idle") return;
    session += 1;
    window.removeEventListener("keydown", onEscape, true);
    recording?.cancel();
    recording = null;
    if (phase === "transcribing") void dictationCancel().catch(() => {});
    set({ phase: "idle", target: null, levels: [] });
    target?.focus();
  },

  toggle: () => {
    const state = get();
    if (state.phase === "recording") {
      void state.finish(false);
      return;
    }
    if (state.phase !== "idle" || !dictationReady(state)) return;
    const field = aiFieldOf(document.activeElement);
    if (!field) return;
    void state.start(field, field.closest("[data-ai-input]")?.getAttribute("data-ai-input") === "inline");
  },
}));

// Another window chose a model, installed one or changed the language.
watchSettings([KEY_MODEL, KEY_LANGUAGE, KEY_DEVICE], () => {
  if (useDictationStore.getState().status) void useDictationStore.getState().refresh();
});
