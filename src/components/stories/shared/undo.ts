import { specRestore, specSnapshot, type SpecKind } from "../../../lib/tauri/commands";
import { translate } from "../../../state/languageStore";
import { pushErrorToast, useToastStore } from "../../../state/toastStore";

/** How long a removal can be taken back from its card. */
export const UNDO_MS = 10_000;

/** The card that says something went, with «Deshacer» on it. */
export function offerUndo(message: string, undo: () => void | Promise<void>, label = translate("spec.undo")): void {
  useToastStore.getState().pushToast(message, "success", {
    action: {
      label,
      run: () => void Promise.resolve(undo()).catch((e: unknown) => pushErrorToast(String(e))),
    },
    lifetimeMs: UNDO_MS,
  });
}

/**
 * Removes something without asking first, and offers it back.
 *
 * The copy is taken before the removal and a copy that cannot be taken stops it: a card that
 * promises to undo and cannot is worse than the question it replaced. Resolves to whether it went;
 * a failure is already on screen.
 */
export async function removeWithUndo(input: {
  kind: SpecKind;
  id: string;
  message: string;
  remove: () => Promise<void>;
  /** Reads the thing back into the store, once the rows are there again. */
  restored: () => void | Promise<void>;
}): Promise<boolean> {
  try {
    const copy = await specSnapshot(input.kind, input.id);
    await input.remove();
    offerUndo(input.message, async () => {
      await specRestore(copy);
      await input.restored();
    });
    return true;
  } catch (e: unknown) {
    pushErrorToast(String(e));
    return false;
  }
}
