import { lazy, Suspense, useEffect, useState } from "react";
import { useConflictEditorStore } from "../../state/conflictEditorStore";

/**
 * Lazy: the modal is four Monaco panes, and the places that host it are on the first frame — see
 * the note this used to carry in `ConflictsBanner`. The chunk is fetched when a conflict is opened.
 */
const ConflictResolveModal = lazy(() =>
  import("./ConflictResolveModal").then((m) => ({ default: m.ConflictResolveModal })),
);

let nextId = 0;

/**
 * Draws the three-way editor for `conflictEditorStore`'s file — if this is the first mounted host.
 *
 * Every place that can open it mounts one: each Changes panel (through its conflicts banner) and the
 * editor (for the «Comparar» lens over a conflict in an open file). The modal is portalled, so any
 * one of them can draw it; only the oldest does, so it is drawn once.
 */
export function ConflictModalHost() {
  const [id] = useState(() => ++nextId);
  const claimHost = useConflictEditorStore((s) => s.claimHost);
  const releaseHost = useConflictEditorStore((s) => s.releaseHost);
  const primary = useConflictEditorStore((s) => s.hosts[0] === id);
  const path = useConflictEditorStore((s) => s.path);
  const ai = useConflictEditorStore((s) => s.ai);
  const close = useConflictEditorStore((s) => s.close);
  useEffect(() => {
    claimHost(id);
    return () => releaseHost(id);
  }, [id, claimHost, releaseHost]);
  if (!primary || !path) return null;
  // No fallback: a skeleton flashing where a dialog is about to be is worse than the dialog simply
  // appearing a frame later. Keyed on the path so a second file opens a fresh editor rather than
  // inheriting the first one's result pane.
  return (
    <Suspense fallback={null}>
      <ConflictResolveModal key={path} filePath={path} autoAi={ai} onClose={close} />
    </Suspense>
  );
}
