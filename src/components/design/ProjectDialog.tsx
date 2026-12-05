/**
 * Taking a design to a repository, three ways:
 * - «Implementar con el chat»: the repository's chat gets the design and is asked to build it with
 *   the repository's own components (it reads the design through `design_read` / `design_export`).
 * - «Exportar código»: TSX with CSS Modules or Tailwind, previewed file by file, written into a
 *   folder of the repository — nothing committed.
 * - «Adjuntar al repo»: the design becomes `design/<name>.cfdesign.json` there and travels with it.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Code2, Copy, Folder, FolderGit2, GitBranch, MessageSquare, MessageSquarePlus, RefreshCw, Search, X } from "lucide-react";
import type { DesignExportFile, DesignStack } from "../../types/design";
import { useDesignStore } from "../../state/designStore";
import { useActiveProjects } from "../../state/workspaceStore";
import { useT } from "../../state/languageStore";
import { useDialog } from "../../lib/useFocusTrap";
import { allScreens } from "../../lib/design/tree";
import { askInRepoChat } from "../../lib/aiPanelNav";
import { designAttachCheck, designExportPreview, designExportWrite, designLinkToRepo, designUnlink } from "../../lib/tauri/designCommands";
import { Select } from "../common/Select";
import { pushErrorToast, pushSuccessToast } from "../../state/toastStore";
import { Button } from "../common/Button";
import { Segmented } from "../common/Segmented";
import { fieldClass } from "../common/recipes";
import { initiallyOpen, marksReplaced, treeRows, type ExportFilter } from "./exportTree";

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
  /** The file shown, by path; the tree's search, filter and open folders; the files left out. */
  const [file, setFile] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ExportFilter>("all");
  const [open, setOpen] = useState<Set<string> | null>(null);
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  const [note, setNote] = useState("");
  const [path, setPath] = useState("");
  /** What attaching to the typed path would do, asked as it is typed. */
  const [check, setCheck] = useState<{ path: string; taken: boolean; same: boolean } | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);

  useEffect(() => {
    if (!current || tab !== "attach" || !projectId) return;
    let alive = true;
    const timer = window.setTimeout(() => {
      designAttachCheck(current.id, projectId, path.trim())
        .then((c) => alive && (setCheck(c), setCheckError(null)))
        .catch((e) => alive && (setCheck(null), setCheckError(String(e))));
    }, 200);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [current?.id, tab, projectId, path]);

  useEffect(() => {
    if (!current || tab !== "export" || !projectId) return;
    let alive = true;
    designExportPreview({ id: current.id, screens: [...chosen], projectId, folder, styling: styling === "auto" ? null : styling })
      .then((p) => {
        if (!alive) return;
        setPreview(p);
        const paths = p.files.map((f) => f.path);
        // The file shown stays while it is still exported; else the first screen's, else the first.
        setFile((f) => (f && paths.includes(f) ? f : (paths.find((x) => !x.includes("/") && x.endsWith(".tsx")) ?? paths[0] ?? null)));
        setOpen((o) => o ?? initiallyOpen(paths));
        setSkipped((s) => new Set([...s].filter((x) => paths.includes(x))));
      })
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
      const written = await designExportWrite({ id: current.id, screens: [...chosen], projectId: project.id, folder, styling: styling === "auto" ? null : styling, skip: [...skipped] });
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
  const defaultPath = `design/${current.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "diseno"}.cfdesign.json`;
  // The line under the path: what is wrong with it, or how it is read.
  const attachProblem = checkError ? checkError : check?.taken ? t("design.attachTaken", { path: check.path }) : null;
  const notDesign = !!check && !check.path.endsWith(".cfdesign.json");
  const attachHint = attachProblem ?? (notDesign ? t("design.attachNotDesign") : t("design.attachPathHint"));

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/30 p-4" onClick={onClose}>
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className={`cf-fade-in flex max-h-[calc(100vh-2rem)] ${tab === "export" ? "h-[760px] w-[1180px]" : tab === "attach" ? "h-[620px] w-[1000px]" : "w-[860px]"} max-w-[95vw] flex-col overflow-hidden rounded-[14px] border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] shadow-[var(--cf-shadow-modal)]`}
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
        <div className={`grid min-h-0 flex-1 ${tab === "export" ? "grid-cols-[220px_1fr]" : "grid-cols-[240px_1fr]"}`}>
          <div className="grid content-start gap-3 overflow-y-auto border-r border-[var(--cf-border)] p-4">
            <label className="grid gap-1 text-[12px] text-[var(--cf-text-muted)]">
              {t("design.repository")}
              <Select value={projectId} onChange={setProjectId} size="field" ariaLabel={t("design.repository")} options={projects.map((p) => ({ value: p.id, label: p.name, icon: Folder }))} />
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
                  <Select
                    value={styling}
                    onChange={(v) => setStyling(v as typeof styling)}
                    size="field"
                    ariaLabel={t("design.styling")}
                    options={[
                      { value: "auto", label: t("design.stylingAuto", { found: preview?.stack?.styling ?? "—" }) },
                      { value: "css-modules", label: "CSS Modules" },
                      { value: "tailwind", label: "Tailwind" },
                    ]}
                  />
                </label>
                <label className="grid gap-1 text-[12px] text-[var(--cf-text-muted)]">
                  {t("design.folder")}
                  <input value={folder} onChange={(e) => setFolder(e.target.value)} className={fieldClass()} />
                </label>
              </>
            )}
          </div>
          <div className={`flex min-h-[360px] min-w-0 flex-col ${tab === "implement" ? "p-4" : ""}`}>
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
            {tab === "export" && preview && <ExportFiles preview={preview} file={file} setFile={setFile} query={query} setQuery={setQuery} filter={filter} setFilter={setFilter} open={open ?? new Set()} setOpen={setOpen} skipped={skipped} setSkipped={setSkipped} folder={folder} canWrite={!!project && chosen.size > 0} onWrite={() => void write()} />}
            {tab === "attach" && (
              <div className="flex min-h-0 flex-1 flex-col">
                <div className="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto p-5">
                  <div className="grid gap-1">
                    <h2 className="text-[15px] font-semibold text-[var(--cf-text)]">{t("design.attachTitle")}</h2>
                    <p className="max-w-[640px] text-[12.5px] leading-relaxed text-[var(--cf-text-muted)]">{t("design.attachLead")}</p>
                  </div>
                  <div className="grid grid-cols-3 gap-2.5">
                    {(
                      [
                        [GitBranch, "design.attachTravels", "design.attachTravelsHint"],
                        [MessageSquare, "design.attachChat", "design.attachChatHint"],
                        [RefreshCw, "design.attachSync", "design.attachSyncHint"],
                      ] as const
                    ).map(([Icon, title, hint]) => (
                      <div key={title} className="grid content-start gap-1 rounded-[10px] border border-[var(--cf-border)] bg-[var(--cf-surface)] p-3">
                        <Icon size={15} className="text-[var(--cf-accent)]" />
                        <span className="text-[12.5px] font-medium text-[var(--cf-text)]">{t(title)}</span>
                        <span className="text-[11.5px] leading-snug text-[var(--cf-text-muted)]">{t(hint)}</span>
                      </div>
                    ))}
                  </div>
                  {linkedTo && (
                    <div className="flex items-center gap-2 rounded-md bg-[var(--cf-hover)] p-2 text-[12px] text-[var(--cf-text)]">
                      <FolderGit2 size={14} /> {t("design.attachedNow", { repo: linkedTo.name, path: current.originPath ?? "" })}
                      <Button size="sm" variant="ghost" className="ml-auto" onClick={() => void detach()}>
                        {t("design.detach")}
                      </Button>
                    </div>
                  )}
                  <label className="grid gap-1.5 text-[12px] text-[var(--cf-text-muted)]">
                    {t("design.pathInRepo")}
                    <span className="flex items-stretch overflow-hidden rounded-md border border-[var(--cf-field-border)] bg-[var(--cf-field)] focus-within:border-[var(--cf-accent)]">
                      <span className="flex items-center whitespace-nowrap border-r border-[var(--cf-field-border)] bg-[var(--cf-hover)] px-2.5 text-[12.5px] text-[var(--cf-text-muted)]">{project?.name ?? "—"} /</span>
                      <input value={path} onChange={(e) => setPath(e.target.value)} placeholder={defaultPath} className="h-[30px] min-w-0 flex-1 bg-transparent px-2.5 font-mono text-[12px] text-[var(--cf-text)] outline-none" />
                    </span>
                    <span className={`text-[11.5px] ${attachProblem ? "text-[var(--cf-danger)]" : notDesign ? "text-[var(--cf-warning)]" : "text-[var(--cf-text-faint)]"}`}>{attachHint}</span>
                  </label>
                  {check && (
                    <div className="grid gap-1.5">
                      <span className="text-[12px] text-[var(--cf-text-muted)]">{t("design.attachWhere")}</span>
                      <div className="rounded-[10px] border border-[var(--cf-border)] bg-[var(--cf-sunken)] px-3.5 py-2.5 font-mono text-[12px] leading-[1.9]">
                        <div className="text-[var(--cf-text-muted)]">{project?.name}/</div>
                        {check.path.split("/").map((part, i, all) => {
                          const last = i === all.length - 1;
                          return (
                            <div key={i} className={`flex items-center gap-2 whitespace-pre ${last ? "text-[var(--cf-text)]" : "text-[var(--cf-text-muted)]"}`}>
                              {"   ".repeat(i)}└ {last ? part : `${part}/`}
                              {last && (
                                <span
                                  className={`rounded-full px-1.5 font-sans text-[10.5px] ${
                                    check.taken
                                      ? "bg-[color-mix(in_srgb,var(--cf-danger)_14%,transparent)] text-[var(--cf-danger)]"
                                      : check.same
                                        ? "bg-[var(--cf-hover)] text-[var(--cf-text-muted)]"
                                        : "bg-[color-mix(in_srgb,var(--cf-success)_14%,transparent)] text-[var(--cf-success)]"
                                  }`}
                                >
                                  {t(check.taken ? "design.attachTakenBadge" : check.same ? "design.attachSameBadge" : "design.exportNew")}
                                </span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-3 border-t border-[var(--cf-border)] px-4 py-2.5 text-[12px] text-[var(--cf-text-muted)]">
                  {t("design.attachFooter")}
                  <Button className="ml-auto" variant="primary" disabled={!project || !!check?.taken || !!checkError} onClick={() => void attach()}>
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

/**
 * «Exportar código»'s files: a tree to find and pick them (search, «Nuevos» / «Reemplazan», a box to
 * leave each file or folder out), the chosen file beside it, and what writing will do below.
 */
function ExportFiles(props: {
  preview: { files: DesignExportFile[]; stack: DesignStack | null; existing: string[] };
  file: string | null;
  setFile: (f: string) => void;
  query: string;
  setQuery: (q: string) => void;
  filter: ExportFilter;
  setFilter: (f: ExportFilter) => void;
  open: Set<string>;
  setOpen: (o: Set<string>) => void;
  skipped: Set<string>;
  setSkipped: (s: Set<string>) => void;
  folder: string;
  canWrite: boolean;
  onWrite: () => void;
}) {
  const t = useT();
  const { preview, file, open, skipped, setSkipped, folder } = props;
  const entries = useMemo(() => marksReplaced(preview.files.map((f) => f.path), preview.existing), [preview]);
  const rows = treeRows(entries, { query: props.query, filter: props.filter, open });
  const shown = preview.files.find((f) => f.path === file) ?? null;
  const replaces = new Set(entries.filter((e) => e.replaces).map((e) => e.path));
  const nReplace = replaces.size;
  const writing = preview.files.length - skipped.size;
  const base = folder.trim().replace(/\/+$/, "") || "src/design";
  const lines = shown && !shown.binary ? shown.content.split("\n").length : 0;
  const toggle = (paths: string[], leaveOut: boolean) => {
    const next = new Set(skipped);
    for (const p of paths) {
      if (leaveOut) next.add(p);
      else next.delete(p);
    }
    setSkipped(next);
  };
  const chip = (id: ExportFilter, label: string, count: number) => (
    <button
      key={id}
      type="button"
      aria-pressed={props.filter === id}
      onClick={() => props.setFilter(id)}
      className={`rounded-full border px-2 py-[1px] text-[11px] ${props.filter === id ? "border-[var(--cf-accent)] bg-[var(--cf-accent-soft)] text-[var(--cf-text)]" : "border-[var(--cf-border)] text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)]"}`}
    >
      {label} <span className="opacity-60">{count}</span>
    </button>
  );
  const badge = (replace: boolean) =>
    replace ? (
      <span className="shrink-0 rounded-full bg-[color-mix(in_srgb,var(--cf-warning)_14%,transparent)] px-1.5 text-[10px] text-[var(--cf-warning)]">{t("design.exportReplaces")}</span>
    ) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1">
        <div className="flex w-[270px] shrink-0 flex-col border-r border-[var(--cf-border)]">
          <div className="grid gap-2 border-b border-[var(--cf-border)] p-2.5">
            <label className="flex items-center gap-1.5 rounded-md border border-[var(--cf-field-border)] bg-[var(--cf-field)] px-2 focus-within:border-[var(--cf-accent)]">
              <Search size={12} className="shrink-0 text-[var(--cf-text-faint)]" />
              <input value={props.query} onChange={(e) => props.setQuery(e.target.value)} placeholder={t("design.exportSearch")} aria-label={t("design.exportSearch")} className="h-7 min-w-0 flex-1 bg-transparent text-[12px] text-[var(--cf-text)] outline-none" />
            </label>
            <div className="flex flex-wrap gap-1">
              {chip("all", t("design.exportAll"), entries.length)}
              {chip("fresh", t("design.exportFresh"), entries.length - nReplace)}
              {chip("replace", t("design.exportReplacing"), nReplace)}
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto py-1" role="tree">
            {rows.length === 0 && <div className="p-3 text-[12px] text-[var(--cf-text-muted)]">{t("design.exportNoMatch")}</div>}
            {rows.map((r) =>
              r.kind === "folder" ? (
                <div key={`d:${r.key}`} role="treeitem" aria-expanded={r.open} className="flex items-center gap-1.5 py-[3px] pr-2.5 hover:bg-[var(--cf-hover)]" style={{ paddingLeft: 10 + r.depth * 16 }}>
                  <input type="checkbox" aria-label={t("design.exportInclude", { name: r.name })} checked={r.files.every((p) => !skipped.has(p))} onChange={(e) => toggle(r.files, !e.target.checked)} />
                  <button
                    type="button"
                    onClick={() => {
                      const next = new Set(open);
                      if (next.has(r.key)) next.delete(r.key);
                      else next.add(r.key);
                      props.setOpen(next);
                    }}
                    className="flex min-w-0 flex-1 items-center gap-1 text-left text-[12px] text-[var(--cf-text)]"
                  >
                    {r.open ? <ChevronDown size={12} className="shrink-0 text-[var(--cf-text-faint)]" /> : <ChevronRight size={12} className="shrink-0 text-[var(--cf-text-faint)]" />}
                    <Folder size={13} className="shrink-0 text-[var(--cf-text-muted)]" />
                    <span className="truncate font-medium">{r.name}</span>
                    <span className="ml-auto shrink-0 text-[10.5px] text-[var(--cf-text-faint)]">
                      {r.count}
                      {r.replacing > 0 && ` · ${t("design.exportReplacingCount", { count: r.replacing })}`}
                    </span>
                  </button>
                </div>
              ) : (
                <div
                  key={`f:${r.path}`}
                  role="treeitem"
                  aria-selected={r.path === file}
                  className={`flex items-center gap-1.5 py-[3px] pr-2.5 ${r.path === file ? "bg-[var(--cf-accent-soft)] shadow-[inset_2px_0_0_var(--cf-accent)]" : "hover:bg-[var(--cf-hover)]"}`}
                  style={{ paddingLeft: 10 + r.depth * 16 }}
                >
                  <input type="checkbox" aria-label={t("design.exportInclude", { name: r.name })} checked={!skipped.has(r.path)} onChange={(e) => toggle([r.path], !e.target.checked)} />
                  <button type="button" onClick={() => props.setFile(r.path)} className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[12px]" title={r.path}>
                    <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${r.replaces ? "bg-[var(--cf-warning)]" : "bg-[var(--cf-success)]"} ${skipped.has(r.path) ? "opacity-30" : ""}`} />
                    <span className={`truncate ${skipped.has(r.path) ? "text-[var(--cf-text-faint)] line-through" : "text-[var(--cf-text)]"}`}>{r.name}</span>
                    <span className="ml-auto" />
                    {badge(r.replaces)}
                  </button>
                </div>
              ),
            )}
          </div>
        </div>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex min-h-[41px] items-center gap-2 border-b border-[var(--cf-border)] px-3 text-[12px]">
            {shown && (
              <>
                <span className="min-w-0 truncate">
                  <span className="text-[var(--cf-text-faint)]">{base}/</span>
                  <span className="font-medium text-[var(--cf-text)]">{shown.path}</span>
                </span>
                {replaces.has(shown.path) ? (
                  <span className="shrink-0 rounded-full bg-[color-mix(in_srgb,var(--cf-warning)_14%,transparent)] px-1.5 text-[10.5px] text-[var(--cf-warning)]">{t("design.exportReplacesRepo")}</span>
                ) : (
                  <span className="shrink-0 rounded-full bg-[color-mix(in_srgb,var(--cf-success)_14%,transparent)] px-1.5 text-[10.5px] text-[var(--cf-success)]">{t("design.exportNew")}</span>
                )}
                <span className="ml-auto shrink-0 text-[11px] text-[var(--cf-text-faint)]">{shown.binary ? null : t("design.exportLines", { count: lines })}</span>
                <Button size="sm" variant="ghost" disabled={shown.binary} onClick={() => void navigator.clipboard.writeText(shown.content)}>
                  <Copy size={12} /> {t("design.copyFile")}
                </Button>
              </>
            )}
          </div>
          {shown?.binary ? (
            <div className="grid min-h-0 flex-1 place-items-center bg-[var(--cf-sunken)] p-3">
              <img alt="" className="max-h-full max-w-full rounded" src={`data:image/${shown.path.endsWith(".png") ? "png" : shown.path.endsWith(".webp") ? "webp" : "jpeg"};base64,${shown.content}`} />
            </div>
          ) : (
            <pre className="min-h-0 flex-1 overflow-auto bg-[var(--cf-sunken)] p-3 font-mono text-[11.5px] leading-[1.55] text-[var(--cf-text)]">{shown?.content}</pre>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-[var(--cf-border)] px-3 py-2.5 text-[12px]">
        <span className="text-[var(--cf-text)]">{t("design.exportFiles", { count: entries.length })}</span>
        <span className="flex items-center gap-1 text-[var(--cf-text-muted)]">
          <span className="h-1.5 w-1.5 rounded-full bg-[var(--cf-success)]" />
          {t("design.exportFreshCount", { count: entries.length - nReplace })}
        </span>
        {nReplace > 0 && (
          <span className="flex items-center gap-1 text-[var(--cf-text-muted)]">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--cf-warning)]" />
            {t("design.exportReplacingCount", { count: nReplace })}
          </span>
        )}
        {skipped.size > 0 && <span className="text-[var(--cf-text-muted)]">{t("design.exportSkipped", { count: skipped.size })}</span>}
        {preview.stack && !preview.stack.lucide && <span className="text-[11.5px] text-[var(--cf-text-faint)]">{t("design.noLucide")}</span>}
        <Button className="ml-auto" variant="primary" disabled={!props.canWrite || writing === 0} onClick={props.onWrite}>
          {t("design.exportWrite", { count: writing, folder: base })}
        </Button>
      </div>
    </div>
  );
}
