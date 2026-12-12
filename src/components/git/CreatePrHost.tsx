import { CreatePrModal } from "../layout/CreatePrModal";
import { useAiPanelStore } from "../../state/aiPanelStore";
import { useCreatePrRequest } from "./createPrRequest";

/** The «Crear pull request» dialog the keyboard opens — see `createPrRequest`. Mounted once. */
export function CreatePrHost() {
  const project = useCreatePrRequest((s) => s.project);
  const close = useCreatePrRequest((s) => s.close);
  if (!project) return null;
  return (
    <CreatePrModal
      project={project}
      onClose={close}
      onCreated={(pr) => useAiPanelStore.getState().open({ kind: "pr", projectId: project.id, pr })}
    />
  );
}
