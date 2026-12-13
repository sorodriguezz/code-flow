import { tabKeyForSelect } from "./aiPanelNav";
import { windowOnScreen } from "./notifyOnScreen";
import { isTabVisible } from "../state/aiPanelStore";
import type { NotificationTarget } from "../state/notificationStore";

/**
 * Whether the assistant's tab a notification target selects — a pull request, a job, a finding — is
 * what the user is looking at: the window on screen, the panel open on that tab. Then the result
 * landed in front of them and the notification is a record, not a card.
 */
export function aiTargetOnScreen(target: NotificationTarget | undefined, workspaceId: string | null): boolean {
  if (!target?.select || !windowOnScreen()) return false;
  const key = tabKeyForSelect(target.select);
  return key !== null && isTabVisible(key, workspaceId);
}
