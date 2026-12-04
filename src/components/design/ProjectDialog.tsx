/**
 * Taking a design to a repository, three ways:
 * - «Implementar con el chat»: the repository's chat gets the design and is asked to build it with
 *   the repository's own components (it reads the design through `design_read` / `design_export`).
 * - «Exportar código»: TSX with CSS Modules or Tailwind, previewed file by file, written into a
 *   folder of the repository — nothing committed.
 * - «Adjuntar al repo»: the design becomes `design/<name>.cfdesign.json` there and travels with it.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Code2, FolderGit2, MessageSquarePlus, X } from "lucide-react";
import type { DesignExportFile, DesignStack } from "../../types/design";
import { useDesignStore } from "../../state/designStore";
import { useActiveProjects } from "../../state/workspaceStore";
import { useT } from "../../state/languageStore";
import { useDialog } from "../../lib/useFocusTrap";
import { allScreens } from "../../lib/design/tree";
import { askInRepoChat } from "../../lib/aiPanelNav";
import { designExportPreview, designExportWrite, designLinkToRepo, designUnlink } from "../../lib/tauri/designCommands";
import { pushErrorToast, pushSuccessToast } from "../../state/toastStore";
import { Button } from "../common/Button";
import { Segmented } from "../common/Segmented";
import { fieldClass } from "../common/recipes";

type Tab = "implement" | "export" | "attach";

export function ProjectDialog({ initial, onClose }: { initial: Tab; onClose: () => void }) {
  const t = useT();
  const panel = useRef<HTMLDivElement>(null);
  useDialog(panel, true, onClose);
  const current = useDesignStore((s) => s.current);
  const activeScreen = useDesignStore((s) => s.activeScreen);
  const replace = useDesignStore((s) => s.replace);
  const projects = useActiveProjects();
  const [tab, setTab] = useState<Tab>(initial);
  const [projectId, setProjectId] = useState<string>(current?.originProjectId ?? projects[0]?.id ?? "");
  const screens = useMemo(() => (current ? allScreens(current.doc) : []), [current]);
  const [chosen, setChosen] = useState<Set<string>>(() => new Set(activeScreen ? [activeScreen] : screens.map((s) => s.id)));
  const [styling, setStyling] = useState<"auto" | "css-modules" | "tailwind">("auto");
  const [folder, setFolder] = useState("src/design");
  const [preview, setPreview] = useState<{ files: DesignExportFile[]; stack: DesignStack | null; existing: string[] } | null>(null);
  const [file, setFile] = useState(0);
  const [note, setNote] = useState("");
  const [path, setPath] = useState("");

  useEffect(() => {
    if (!current || tab !== "export" || !projectId) return;
    let alive = true;
    designExportPreview({ id: current.id, screens: [...chosen], projectId, folder, styling: styling === "auto" ? null : styling })
      .then((p) => alive && (setPreview(p), setFile((f) => Math.min(f, p.files.length - 1))))
      .catch((e) => alive && pushErrorToast(String(e)));
    return () => {
      alive = false;
    };
  }, [current, tab, projectId, chosen, styling, folder]);

  if (!current) return null;
  const project = projects.find((p) => p.id === projectId);

  const implement = () => {
    if (!project) return;
    const names = screens.filter((s) => chosen.has(s.id)).map((s) => `«${s.name}»`);
    const text = t("design.implementPrompt", { design: current.name, screens: names.join(", ") || t("design.allScreens") }) + (note.trim() ? `\n\n${note.trim()}` : "");
    askInRepoChat(project.id, text, { send: true });
    onClose();
  };

  const write = async () => {
    if (!project) return;
    try {
      const written = await designExportWrite({ id: current.id, screens: [...chosen], projectId: project.id, folder, styling: styling === "auto" ? null : styling });
      pushSuccessToast(t("design.exported", { count: written.length, folder }));
      onClose();
    } catch (e) {
      pushErrorToast(String(e));
    }
  };

  const attach = async () => {
    if (!project) return;
    try {
      const row = await designLinkToRepo(current.id, project.id, path.trim() || undefined);
      replace(row);
      pushSuccessToast(t("design.attached", { path: row.originPath ?? "", repo: project.name }));
      onClose();
    } catch (e) {
      pushErrorToast(String(e));
    }
  };

  const detach = async () => {
    await designUnlink(current.id).catch((e) => pushErrorToast(String(e)));
    replace({ ...current, originProjectId: null, originPath: null });
  };

  const linkedTo = current.originProjectId ? projects.find((p) => p.id === current.originProjectId) : null;

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/30 p-4" onClick={onClose}>
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="cf-fade-in flex max-h-[calc(100vh-2rem)] w-[860px] max-w-[95vw] flex-col overflow-hidden rounded-[14px] border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] shadow-[var(--cf-shadow-modal)]"
      >
        <div className="flex items-center gap-3 border-b border-[var(--cf-border)] px-4 py-3">
          <Segmented
            layoutId="design-project-tab"
            value={tab}
            onChange={setTab}
            options={[
              { value: "implement", label: t("design.implement"), icon: MessageSquarePlus },
              { value: "export", label: t("design.exportCode"), icon: Code2 },
              { value: "attach", label: t("design.attach"), icon: FolderGit2 },
            ]}
          />
          <button type="button" className="ml-auto text-[var(--cf-text-muted)]" onClick={onClose} aria-label={t("design.close")}>
            <X size={16} />
          </button>
        </div>
        <div className="grid min-h-0 flex-1 grid-cols-[240px_1fr]">
          <div className="grid content-start gap-3 overflow-y-auto border-r border-[var(--cf-border)] p-4">
            <label className="grid gap-1 text-[12px] text-[var(--cf-text-muted)]">
              {t("design.repository")}
              <select value={projectId} onChange={(e) => setProjectId(e.target.value)} className={fieldClass({ size: "sm" })}>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            {tab !== "attach" && (
              <div className="grid gap-1">
                <span className="text-[12px] text-[var(--cf-text-muted)]">{t("design.screens")}</span>
                {screens.map((s) => (
                  <label key={s.id} className="flex items-center gap-1.5 text-[12px] text-[var(--cf-text)]">
                    <input
                      type="checkbox"
                      checked={chosen.has(s.id)}
                      onChange={(e) => {
                        const next = new Set(chosen);
                        if (e.target.checked) next.add(s.id);
                        else next.delete(s.id);
                        setChosen(next);
                      }}
                    />
                    <span className="truncate">{s.name}</span>
                    <span className="ml-auto text-[10.5px] text-[var(--cf-text-faint)]">{s.width}</span>
                  </label>
                ))}
              </div>
            )}
            {tab === "export" && (
              <>
                <label className="grid gap-1 text-[12px] text-[var(--cf-text-muted)]">
                  {t("design.styling")}
                  <select value={styling} onChange={(e) => setStyling(e.target.value as typeof styling)} className={fieldClass({ size: "sm" })}>
                    <option value="auto">{t("design.stylingAuto", { found: preview?.stack?.styling ?? "—" })}</option>
                    <option value="css-modules">CSS Modules</option>
                    <option value="tailwind">Tailwind</option>
                  </select>
                </label>
                <label className="grid gap-1 text-[12px] text-[var(--cf-text-muted)]">
                  {t("design.folder")}
                  <input value={folder} onChange={(e) => setFolder(e.target.value)} className={fieldClass({ size: "sm" })} />
                </label>
              </>
            )}
          </div>
          <div className="flex min-h-[360px] min-w-0 flex-col p-4">
            {tab === "implement" && (
              <div className="grid content-start gap-3">
                <p className="text-[13px] leading-relaxed text-[var(--cf-text)]">{t("design.implementHelp", { repo: project?.name ?? "—" })}</p>
                <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={5} placeholder={t("design.implementNote")} className="rounded-md border border-[var(--cf-field-border)] bg-[var(--cf-field)] p-2 text-[12.5px] text-[var(--cf-text)] outline-none focus:border-[var(--cf-accent)]" />
                <div className="flex justify-end">
                  <Button variant="primary" disabled={!project || chosen.size === 0} onClick={implement}>
                    <MessageSquarePlus size={14} /> {t("design.sendToChat")}
                  </Button>
                </div>
              </div>
            )}
            {tab === "export" && preview && (
              <>
                <div className="mb-2 flex flex-wrap gap-1">
                  {preview.files.map((f, i) => (
                    <button key={f.path} type="button" onClick={() => setFile(i)} className={`rounded px-2 py-0.5 text-[11.5px] ${i === file ? "bg-[var(--cf-accent-soft)] text-[var(--cf-accent)]" : "text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)]"}`}>
                      {f.path}
                    </button>
                  ))}
                </div>
                {preview.files[file]?.binary ? (
                  <div className="grid min-h-0 flex-1 place-items-center rounded-md bg-[var(--cf-sunken)] p-3">
                    <img alt="" className="max-h-full max-w-full rounded" src={`data:image/${preview.files[file].path.endsWith(".png") ? "png" : preview.files[file].path.endsWith(".webp") ? "webp" : "jpeg"};base64,${preview.files[file].content}`} />
                  </div>
                ) : (
                  <pre className="min-h-0 flex-1 overflow-auto rounded-md bg-[var(--cf-sunken)] p-3 font-mono text-[11.5px] leading-[1.5] text-[var(--cf-text)]">{preview.files[file]?.content}</pre>
                )}
                {preview.existing.length > 0 && <div className="mt-2 text-[11.5px] text-[var(--cf-warning)]">{t("design.willReplace", { files: preview.existing.join(", ") })}</div>}
                {preview.stack && !preview.stack.lucide && <div className="mt-1 text-[11.5px] text-[var(--cf-text-muted)]">{t("design.noLucide")}</div>}
                <div className="mt-3 flex justify-end gap-2">
                  <Button variant="ghost" disabled={!!preview.files[file]?.binary} onClick={() => void navigator.clipboard.writeText(preview.files[file]?.content ?? "")}>
                    {t("design.copyFile")}
                  </Button>
                  <Button variant="primary" disabled={!project || chosen.size === 0} onClick={() => void write()}>
                    {t("design.writeToRepo", { folder })}
                  </Button>
                </div>
              </>
            )}
            {tab === "attach" && (
              <div className="grid content-start gap-3">
                <p className="text-[13px] leading-relaxed text-[var(--cf-text)]">{t("design.attachHelp")}</p>
                {linkedTo && (
                  <div className="flex items-center gap-2 rounded-md bg-[var(--cf-hover)] p-2 text-[12px] text-[var(--cf-text)]">
                    <FolderGit2 size={14} /> {linkedTo.name} · {current.originPath}
                    <Button size="sm" variant="ghost" className="ml-auto" onClick={() => void detach()}>
                      {t("design.detach")}
                    </Button>
                  </div>
                )}
                <label className="grid gap-1 text-[12px] text-[var(--cf-text-muted)]">
                  {t("design.pathInRepo")}
                  <input value={path} onChange={(e) => setPath(e.target.value)} placeholder={`design/${current.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "diseno"}.cfdesign.json`} className={fieldClass({ size: "sm" })} />
                </label>
                <div className="flex justify-end">
                  <Button variant="primary" disabled={!project} onClick={() => void attach()}>
                    <FolderGit2 size={14} /> {t("design.attachTo", { repo: project?.name ?? "—" })}
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
