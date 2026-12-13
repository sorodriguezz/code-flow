import { create } from "zustand";
import { explainRaw } from "../lib/rawErrors";
import { traceProblem } from "../lib/diagnostics";

/** What pressing the card does, instead of closing it — "Undo". */
export interface ToastAction {
  label: string;
  run: () => void;
}

export interface Toast {
  id: string;
  message: string;
  /** `warning`: a caution — nothing failed, but the user should know (a step skipped, a limit hit). */
  type: "error" | "success" | "info" | "warning";
  /** The raw text as the tool printed it, kept when `message` is its plain-words rewrite — shown
   * behind «Ver detalle» and what «Copiar detalle» copies. */
  detail?: string;
  /** Makes the whole card a button. A toast with one is never merged with an identical twin: two
   * "deleted" cards are two things that can each be undone. */
  action?: ToastAction;
  /** How long the card stays, when it must outlast the default (an undo window). */
  lifetimeMs?: number;
}

interface ToastState {
  toasts: Toast[];
  /** `options.detail` marks `message` as already said in plain words (see `pushFailureToast`). */
  pushToast: (message: string, type?: Toast["type"], options?: Pick<Toast, "action" | "lifetimeMs" | "detail">) => void;
  dismissToast: (id: string) => void;
}

/**
 * The most toasts the store holds. A window that draws none (or a burst from a retry loop) would
 * otherwise grow the list for the whole session; past this many the oldest are already gone from
 * screen anyway.
 */
export const MAX_TOASTS = 20;

/**
 * The language store's reading, once it is bound. Not a static import: the store drags in the theme
 * transition, the motion store and Tauri's event bridge, and this module is imported by hundreds of
 * others (and their tests) that never needed any of that. Every window loads the store at boot, so
 * by the time a toast is worth explaining the binding is there.
 */
let currentLanguage: (() => string) | null = null;
let binding = false;

function bindLanguage(): void {
  if (currentLanguage || binding) return;
  binding = true;
  import("./languageStore")
    .then((m) => {
      currentLanguage = () => m.useLanguageStore.getState().language;
    })
    .catch(() => {
      // No store in this context (a test without a DOM to boot it): `<html lang>` stays the answer.
    });
}

/** Whether the UI speaks Spanish: the language store, then `<html lang>` — which the store keeps in
 * step, so the fallback only differs before the store has loaded. */
function speaksSpanish(): boolean {
  bindLanguage();
  try {
    const language = currentLanguage?.();
    if (language) return language === "es";
  } catch {
    // A partial mock of the language store.
  }
  return typeof document === "undefined" || (document.documentElement.lang || "es").startsWith("es");
}

export const useToastStore = create<ToastState>((set) => ({
  toasts: [],

  pushToast: (message, type = "error", options) => {
    // An error from git, the disk or the network, as the tool printed it, is said in plain words
    // where known; the original stays on the toast as its detail. The log keeps the tool's own words.
    let detail: string | undefined;
    if (type === "error") traceProblem("toast", options?.detail ?? message);
    if ((type === "error" || type === "warning") && !options?.detail) {
      const explained = explainRaw(message, speaksSpanish());
      if (explained.matched && explained.text !== message) detail = message;
      message = explained.text;
    }
    const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    set((s) => ({ toasts: [...s.toasts, { id, message, type, ...(detail ? { detail } : {}), ...options }].slice(-MAX_TOASTS) }));
  },

  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));

export const pushErrorToast = (message: string) => useToastStore.getState().pushToast(message, "error");

/** The text a thrown value carries: an Error's message, anything else as a string. */
function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * «What failed: why», with the why in plain words and the tool's own text kept as the detail.
 *
 * For a translated sentence in front of a raw error. Composing the two first and letting `pushToast`
 * explain the result would rewrite the whole line — and lose `what` — whenever the raw part is known.
 */
export function pushFailureToast(what: string, error: unknown, type: "error" | "warning" = "error"): void {
  const raw = errorText(error);
  const explained = explainRaw(raw, speaksSpanish());
  useToastStore
    .getState()
    .pushToast(`${what}: ${explained.text}`, type, explained.matched && explained.text !== raw ? { detail: raw } : undefined);
}

/**
 * A good outcome, said where the user is rather than where it happened.
 *
 * For work that finishes somewhere the user is no longer looking — an inline AI rewrite that lands
 * in a buffer after they switched to the Pipelines tab. The notification centre records it either
 * way; a toast is what makes it *arrive*.
 */
export const pushSuccessToast = (message: string) =>
  useToastStore.getState().pushToast(message, "success");

/** Good to know, nothing to celebrate: "nothing to fix", "already known". */
export const pushInfoToast = (message: string) => useToastStore.getState().pushToast(message, "info");

/** A caution — nothing failed, but the user should know before they go on. */
export const pushWarningToast = (message: string) => useToastStore.getState().pushToast(message, "warning");
