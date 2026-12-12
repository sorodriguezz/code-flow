import { lazy, Suspense } from "react";
import { useRevisionCompareStore } from "../../state/revisionCompareStore";
import { CreatePrHost } from "./CreatePrHost";

// Monaco's diff editor is a large chunk: loaded the first time a comparison is asked for.
const RevisionCompareModal = lazy(() => import("./RevisionCompareModal").then((m) => ({ default: m.RevisionCompareModal })));

/**
 * The window's one «Comparar con…» dialog — see `revisionCompareStore`. Mounted once, in `App`.
 *
 * It also carries the keyboard's «Crear pull request» dialog (`CreatePrHost`): another git dialog
 * that has to be mounted exactly once in the main window, and this is the git host `App` already has.
 */
export function RevisionCompareHost() {
  const request = useRevisionCompareStore((s) => s.request);
  return (
    <>
      {request && (
        <Suspense fallback={null}>
          <RevisionCompareModal repoPath={request.repoPath} path={request.path} revision={request.revision} />
        </Suspense>
      )}
      <CreatePrHost />
    </>
  );
}
