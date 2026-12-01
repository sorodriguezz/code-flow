import { useEffect, useRef, useState } from "react";
import { Users } from "lucide-react";

import { scopeSharesOf } from "../../lib/tauri/commands";
import { useDialog } from "../../lib/useFocusTrap";
import { useT } from "../../state/languageStore";
import { useScopeShareStore } from "../../state/scopeShareStore";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { buttonClass } from "./Button";
import { Checkbox } from "./Checkbox";
import { Segmented } from "./Segmented";

/**
 * Which workspaces see a note book, an API collection, a database connection or group.
 *
 * «Todos» is kept as its own choice rather than as every box ticked: it also covers the
 * workspaces made later, which a list of today's cannot — and which is exactly what someone
 * keeping a client's connection out of the other clients' workspaces does not want.
 */
export function ScopeShareModal() {
  const panelRef = useRef<HTMLDivElement>(null);
  const request = useScopeShareStore((s) => s.request);
  const close = useScopeShareStore((s) => s.close);
  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const t = useT();

  const [mode, setMode] = useState<"all" | "some">("some");
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!request) return;
    setMode(request.scope === "global" ? "all" : "some");
    setChosen(new Set([request.home]));
    if (request.scope !== "shared") return;
    let live = true;
    setLoading(true);
    scopeSharesOf(request.rowIds)
      .then((ids) => {
        if (live) setChosen(new Set([request.home, ...ids]));
      })
      .catch(() => {})
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [request]);

  // Above the early return, as in `PromptModal`: a hook after it breaks the render that opens it.
  useDialog(panelRef, request !== null, close);

  if (!request) return null;

  const apply = () => {
    if (mode === "all") request.onAll();
    else request.onSome([...chosen]);
    close();
  };
  const toggle = (id: string, on: boolean) =>
    setChosen((previous) => {
      const next = new Set(previous);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/30 p-4" onClick={close}>
      <div
        ref={panelRef}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={t("scope.shareTitle", { name: request.name })}
        tabIndex={-1}
        className="cf-fade-in flex max-h-[calc(100vh-2rem)] w-[420px] max-w-[90vw] flex-col rounded-[14px] border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] p-5 shadow-[var(--cf-shadow-modal)]"
      >
        <div className="mb-3 flex items-start gap-3">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--cf-accent-soft)] text-[var(--cf-accent)]">
            <Users size={15} />
          </span>
          <div className="min-w-0 flex-1 pt-0.5">
            <p className="truncate text-[13px] font-medium text-[var(--cf-text)]">
              {t("scope.shareTitle", { name: request.name })}
            </p>
            <p className="text-[11.5px] leading-snug text-[var(--cf-text-muted)]">{t("scope.shareHint")}</p>
          </div>
        </div>

        <Segmented
          layoutId="scope-share-mode"
          full
          value={mode}
          onChange={setMode}
          options={[
            { value: "some", label: t("scope.shareSome") },
            { value: "all", label: t("scope.shareAll") },
          ]}
        />

        {mode === "all" ? (
          <p className="mt-3 text-[12px] leading-relaxed text-[var(--cf-text-muted)]">{t("scope.shareAllHint")}</p>
        ) : (
          <ul className="mt-3 min-h-0 flex-1 space-y-0.5 overflow-y-auto" aria-busy={loading}>
            {workspaces.map((workspace) => {
              const home = workspace.id === request.home;
              return (
                <li key={workspace.id}>
                  <label
                    className={`flex items-center gap-2.5 rounded-[8px] px-2 py-1.5 text-[12.5px] ${
                      home ? "text-[var(--cf-text-muted)]" : "cursor-pointer hover:bg-[var(--cf-hover)]"
                    }`}
                  >
                    <Checkbox
                      checked={chosen.has(workspace.id)}
                      disabled={home || loading}
                      onChange={(on) => toggle(workspace.id, on)}
                    />
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: workspace.color }} />
                    <span className="min-w-0 flex-1 truncate text-[var(--cf-text)]">{workspace.name}</span>
                    {home && <span className="text-[11px]">{t("scope.shareHome")}</span>}
                  </label>
                </li>
              );
            })}
          </ul>
        )}

        <div className="mt-4 flex justify-end gap-2">
          <button onClick={close} className={buttonClass({ variant: "ghost" })}>
            {t("common.cancel")}
          </button>
          <button onClick={apply} disabled={loading} className={buttonClass({ variant: "primary" })}>
            {t("scope.shareApply")}
          </button>
        </div>
      </div>
    </div>
  );
}
