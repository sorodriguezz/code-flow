import { useFocusMode } from "./notificationFocus";
import { useNoticeAppearanceStore } from "../state/noticeAppearanceStore";

/**
 * Presentation mode (Ajustes › Notificaciones › Entrega): while it is on, a floating notice says its
 * title and nothing else — no detail line, no workspace, no raw error under «Ver detalle» — so a
 * shared screen shows that something happened, not what. Buttons that answer a question stay: an
 * approval has to be answerable whoever is watching.
 *
 * On by hand (its switch or shortcut), or together with focus mode when the user asks for that.
 */
export function usePresentationActive(): boolean {
  const presentation = useNoticeAppearanceStore((s) => s.presentation);
  const withFocus = useNoticeAppearanceStore((s) => s.presentationWithFocus);
  const focus = useFocusMode();
  return presentation || (withFocus && focus.active);
}

export function togglePresentation(): void {
  const { presentation, setBehavior } = useNoticeAppearanceStore.getState();
  void setBehavior({ presentation: !presentation });
}
