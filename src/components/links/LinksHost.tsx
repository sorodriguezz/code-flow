import { useEffect, useState } from "react";
import { watchLinks } from "../../state/linksStore";
import { onArtifactAsked, type ArtifactAsk } from "../../lib/links/openRef";
import { ArtifactViewer } from "../chat/ArtifactViewer";
import { ThreadView } from "./ThreadView";
import { useThreadViewStore } from "./threadViewStore";

/**
 * What «Hilo» needs once per window, whatever view is on screen: the thread someone asked to see,
 * the artifact a link opened, and the ear for `links:changed`.
 */
export function LinksHost() {
  const ask = useThreadViewStore((s) => s.open);
  const [artifact, setArtifact] = useState<ArtifactAsk | null>(null);

  useEffect(() => {
    watchLinks();
    return onArtifactAsked(setArtifact);
  }, []);

  return (
    <>
      {ask && <ThreadView ask={ask} />}
      {artifact && <ArtifactViewer workspaceId={artifact.workspaceId} name={artifact.name} projectId={artifact.projectId} onClose={() => setArtifact(null)} />}
    </>
  );
}
