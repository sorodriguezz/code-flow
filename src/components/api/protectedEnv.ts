import { useApiStore } from "../../state/apiStore";
import { confirmAction } from "../../state/confirmStore";
import { translate } from "../../state/languageStore";

/**
 * The question a protected environment asks before anything is written in it. `true` when the active
 * environment is not protected, or the user said yes. What only reads is never asked about: the
 * caller decides that (`writes` in `lib/api/preflight`).
 */
export async function confirmProtectedWrite(what: string): Promise<boolean> {
  const { environments, activeEnvironmentId } = useApiStore.getState();
  const environment = environments.find((candidate) => candidate.id === activeEnvironmentId && !candidate.is_global);
  if (!environment?.protected) return true;
  return confirmAction(
    translate("api.env.confirmWrite", { name: environment.name, what }),
    true,
    translate("api.env.confirmWriteGo", { name: environment.name }),
  );
}
