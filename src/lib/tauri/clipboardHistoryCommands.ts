import { invoke } from "@tauri-apps/api/core";

/** One of the last ten things copied (`clipboard_history::view`). */
export interface ClipItem {
  id: string;
  kind:
    | "text"
    | "code"
    | "command"
    | "link"
    | "json"
    | "path"
    | "color"
    | "image"
    | "secret";
  /** The text, cut at 4 000 characters (`truncated`); a secret's comes masked. */
  text: string;
  truncated: boolean;
  chars: number;
  /** The app in front when it was copied (macOS). */
  source: string | null;
  /** Unix milliseconds of the last copy. */
  at: number;
  pinned: boolean;
  image: {
    width: number;
    height: number;
    bytes: number;
    file: string;
    thumb?: string;
  } | null;
  /** A secret's: when it leaves. */
  expiresAt: number | null;
}

/** The event the backend sends whenever the ten change. */
export const CLIPBOARD_CHANGED = "clipboard-history-changed";

export const clipboardHistoryList = () =>
  invoke<ClipItem[]>("clipboard_history_list", { withImages: true });
export const clipboardHistoryGet = (id: string) =>
  invoke<string>("clipboard_history_get", { id });
export const clipboardHistoryCopy = (id: string) =>
  invoke<void>("clipboard_history_copy", { id });
export const clipboardHistoryPin = (id: string, pinned: boolean) =>
  invoke<void>("clipboard_history_pin", { id, pinned });
export const clipboardHistoryRemove = (id: string) =>
  invoke<void>("clipboard_history_remove", { id });
export const clipboardHistoryClear = () =>
  invoke<void>("clipboard_history_clear");
/** How many loose (unpinned) copies are kept; pinned ones come on top. */
export const clipboardHistoryLimit = () =>
  invoke<number>("clipboard_history_limit");
/** Sets it (3–100); lowering it takes out the oldest loose ones. Answers the number in force. */
export const clipboardHistorySetLimit = (limit: number) =>
  invoke<number>("clipboard_history_set_limit", { limit });
