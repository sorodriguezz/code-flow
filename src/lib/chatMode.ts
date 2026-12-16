/**
 * The composer's mode, one chip that a click walks through: «Editar» (the turn reads and changes
 * things — the default), «Plan» (read-only, answers with a plan to carry out) and «Guía» (read-only,
 * answers with a step-by-step for the person to do by hand: which file to open or create, what to
 * paste where, what to run, how to check it).
 *
 * Stored as two flags so everything that already keyed on plan mode keeps working: `plan` is "this
 * turn is read-only" — the permissions lock, the badge, the engine's read-only tools — and `guide`
 * only says how a read-only turn answers. `guide` without `plan` means nothing and reads as Editar.
 */
export type ChatMode = "edit" | "plan" | "guide";

export const CHAT_MODES: readonly ChatMode[] = ["edit", "plan", "guide"];

export function chatModeOf(plan: boolean | undefined, guide: boolean | undefined): ChatMode {
  if (!plan) return "edit";
  return guide ? "guide" : "plan";
}

/** The mode a click on the chip (or ⇧Tab in the text box) moves to. */
export function nextChatMode(mode: ChatMode): ChatMode {
  return CHAT_MODES[(CHAT_MODES.indexOf(mode) + 1) % CHAT_MODES.length];
}

/** The two stored flags for `mode`. */
export function chatModeFlags(mode: ChatMode): { plan: boolean; guide: boolean } {
  return { plan: mode !== "edit", guide: mode === "guide" };
}
