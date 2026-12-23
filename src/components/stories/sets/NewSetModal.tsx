import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, BookOpen, FileText, FileUp, FolderGit2, Link2, ListChecks, Loader2, ScanSearch, Search, X } from "lucide-react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { TaskModelTag } from "../../ai/ModelTag";
import { ApiModal, GhostButton, PrimaryButton } from "../../api/ApiModal";
import { AiGlyph } from "../../common/AiGlyph";
import { buttonClass, iconButtonClass } from "../../common/Button";
import { Checkbox } from "../../common/Checkbox";
import { chipClass, fieldClass } from "../../common/recipes";
import { Select } from "../../common/Select";
import { adoListWikiPages, adoListWikis, adoWikiPagesContent, listRepoFiles, readFileText, storySourceDocument, storySourceUrl } from "../../../lib/tauri/commands";
import { counted } from "../../../lib/stories/counted";
import { useT } from "../../../state/languageStore";
import { useStoriesStore } from "../../../state/storiesStore";
import { useActiveProjects, useWorkspaceStore } from "../../../state/workspaceStore";
import type { StorySourceKind } from "../../../types/domain";
import { ConnectAzure } from "../wiki/ConnectAzure";
import { wikiPathKey } from "../wiki/wikiPaths";
import { useWikiPages, useWikiTargets, WikiPageTree } from "../wiki/wikiSource";
import { LoadFailed } from "../shared/LoadFailed";
import { readWikiUrl, sniff } from "./newSource";
import { AREA_CLASS, LabeledField } from "./parts";

/** Markdown is what a specification is written in; everything else in a repo is code. */
const DOC_EXTENSIONS = [".md", ".markdown", ".mdx", ".txt"];
const FILE_EXTENSIONS = ["pdf", "docx", "doc", "odt", "rtf", "pptx", "xlsx", "epub", "md", "txt"];
/** A monorepo holds thousands of Markdown files: the search box narrows them, a scroll does not. */
const MAX_FILES = 300;

export interface SetSeed {
  title: string;
  text: string;
  /** Where the text came from, as the set will say it. */
  ref: string;
}

interface Source {
  kind: StorySourceKind;
  text: string;
  ref: string;
  name: string;
  projectId: string | null;
}

/** The heading each file goes under, so a story can say which one it came from. */
function fileSection(path: string, content: string): string {
  return `\n\n# === ${path} ===\n\n${content}\n`;
}

/**
 * What the stories come from: one box that takes a text or a link and works out which, and three
 * ways to choose instead of pasting. Nothing is asked for that was not chosen.
 */
export function NewSetModal({
  seed,
  onClose,
  onReviewItem,
}: {
  seed?: SetSeed;
  onClose: () => void;
  /** The pasted link is an item of the board, and the person wants that one reviewed. */
  onReviewItem: (link: string) => void;
}) {
  const t = useT();
  const projects = useActiveProjects();
  const activeProjectId = useWorkspaceStore((s) => s.activeProjectId);
  const [view, setView] = useState<"box" | "wiki" | "repo">("box");
  const [text, setText] = useState(seed?.text ?? "");
  const [name, setName] = useState(seed?.title ?? "");
  const [file, setFile] = useState<{ name: string; markdown: string; ref: string } | null>(null);
  const [reading, setReading] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  const [dropping, setDropping] = useState(false);

  // --- wiki ---
  const [org, setOrg] = useState("");
  const [project, setProject] = useState("");
  const [wikiId, setWikiId] = useState("");
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const targets = useWikiTargets(view === "wiki" || picked.size > 0 ? org : "", project);
  const wikiPages = useWikiPages(org, project, wikiId);
  // A list of one is not a question.
  useEffect(() => {
    if (!org && targets.orgs.length === 1) setOrg(targets.orgs[0]);
  }, [org, targets.orgs]);
  useEffect(() => {
    if (!project && targets.projects.length === 1) setProject(targets.projects[0].name);
  }, [project, targets.projects]);
  useEffect(() => {
    if (!wikiId && targets.wikis.length > 0) setWikiId(targets.wikis[0].id);
  }, [wikiId, targets.wikis]);

  // --- repository ---
  const [projectId, setProjectId] = useState(
    () => (activeProjectId && projects.some((p) => p.id === activeProjectId) ? activeProjectId : projects[0]?.id) ?? "",
  );
  const repo = projects.find((p) => p.id === projectId);
  const [files, setFiles] = useState<{ repo: string; paths: string[]; error: string } | null>(null);
  const [pickedFiles, setPickedFiles] = useState<string[]>([]);
  const [fileQuery, setFileQuery] = useState("");
  const repoPath = repo?.local_path ?? "";
  useEffect(() => {
    if (view !== "repo" || !repoPath) return;
    let stale = false;
    void listRepoFiles(repoPath)
      .then((all) => {
        const paths = all.filter((path) => DOC_EXTENSIONS.some((ext) => path.toLowerCase().endsWith(ext)));
        if (!stale) setFiles({ repo: repoPath, paths, error: "" });
      })
      .catch((e: unknown) => {
        if (!stale) setFiles({ repo: repoPath, paths: [], error: String(e) });
      });
    return () => {
      stale = true;
    };
  }, [view, repoPath]);
  const listed = files?.repo === repoPath ? files : null;
  const matching = useMemo(() => {
    const needle = fileQuery.trim().toLowerCase();
    return (listed?.paths ?? []).filter((path) => path.toLowerCase().includes(needle));
  }, [listed, fileQuery]);

  const pasted = seed ? "text" : sniff(text);

  const readDocument = async (path: string) => {
    setReading(true);
    setError("");
    try {
      const found = await storySourceDocument(path);
      if (!found.markdown.trim()) throw new Error(t("stories.sourceEmpty"));
      setFile({ ...found, ref: found.name || path });
      setView("box");
    } catch (e: unknown) {
      setError(String(e));
    } finally {
      setReading(false);
    }
  };
  const pickFile = async () => {
    const path = await openDialog({ multiple: false, filters: [{ name: t("stories.sourceDocument"), extensions: FILE_EXTENSIONS }] }).catch(() => null);
    if (typeof path === "string") await readDocument(path);
  };

  // Drops come on the webview's own channel, window-wide; while this is open nothing else can be
  // what they were aimed at.
  const dropped = useRef(readDocument);
  dropped.current = readDocument;
  useEffect(() => {
    if (seed) return;
    let stop: (() => void) | null = null;
    let gone = false;
    void getCurrentWebview()
      .onDragDropEvent(({ payload }) => {
        if (payload.type === "enter" || payload.type === "over") setDropping(true);
        else setDropping(false);
        if (payload.type === "drop" && payload.paths[0]) void dropped.current(payload.paths[0]);
      })
      .then((unlisten) => {
        if (gone) unlisten();
        else stop = unlisten;
      })
      .catch(() => {});
    return () => {
      gone = true;
      stop?.();
    };
  }, [seed]);

  const firstLine = (said: string) => said.trim().split("\n")[0].replace(/^#+\s*/, "");

  const gather = async (): Promise<Source> => {
    if (seed) return { kind: "text", text, ref: seed.ref, name: seed.title, projectId: null };
    if (picked.size > 0) {
      const paths = wikiPages.pages.filter((page) => picked.has(page.path)).map((page) => page.path);
      const wikiName = targets.wikis.find((w) => w.id === wikiId)?.name ?? wikiId;
      return {
        kind: "wiki",
        text: await adoWikiPagesContent(org, project, wikiId, paths),
        ref: `${project} · ${wikiName} · ${paths.join(", ")}`,
        name: wikiPages.pages.find((page) => page.path === paths[0])?.title ?? wikiName,
        projectId: null,
      };
    }
    if (pickedFiles.length > 0 && repo) {
      const parts = await Promise.all(pickedFiles.map(async (path) => fileSection(path, await readFileText(repo.local_path, path))));
      return {
        kind: "files",
        text: parts.join("").trimStart(),
        ref: `${repo.name} · ${pickedFiles.join(", ")}`,
        name: pickedFiles[0].split("/").pop() ?? repo.name,
        projectId: repo.id,
      };
    }
    if (file) return { kind: "document", text: file.markdown, ref: file.ref, name: file.name, projectId: null };
    if (pasted === "wiki") {
      const at = readWikiUrl(text);
      if (!at) throw new Error(t("stories.wikiLinkUnread"));
      const wiki = (await adoListWikis(at.org, at.project)).find((w) => w.id === at.wiki || w.name.toLowerCase() === at.wiki.toLowerCase());
      if (!wiki) throw new Error(t("stories.wikiLinkUnread"));
      // The address spells a space as a dash, so the page is taken from the wiki's own list.
      const page = (await adoListWikiPages(at.org, at.project, wiki.id)).find((p) => wikiPathKey(p.path) === wikiPathKey(at.path));
      if (!page) throw new Error(t("stories.wikiLinkUnread"));
      return {
        kind: "wiki",
        text: await adoWikiPagesContent(at.org, at.project, wiki.id, [page.path]),
        ref: `${at.project} · ${wiki.name} · ${page.path}`,
        name: page.title,
        projectId: null,
      };
    }
    if (pasted === "page" || pasted === "item") {
      const found = await storySourceUrl(text.trim());
      if (!found.markdown.trim()) throw new Error(t("stories.sourceEmpty"));
      return { kind: "url", text: found.markdown, ref: text.trim(), name: found.name, projectId: null };
    }
    return { kind: "text", text, ref: "", name: firstLine(text), projectId: null };
  };

  const ready = !starting && !reading && (picked.size > 0 || pickedFiles.length > 0 || file !== null || pasted !== "empty");

  const start = async (generate: boolean) => {
    if (!ready) return;
    setStarting(true);
    setError("");
    try {
      const source = await gather();
      const store = useStoriesStore.getState();
      const batch = await store.create({
        projectId: source.projectId,
        title: name.trim() || source.name,
        sourceKind: source.kind,
        sourceRef: source.ref,
        sourceText: source.text,
        instructions: "",
      });
      store.setStep(batch.id, generate ? "stories" : "source");
      if (generate) void store.generate(batch.id);
      onClose();
    } catch (e: unknown) {
      setError(String(e));
      setStarting(false);
    }
  };

  const chosen =
    picked.size > 0
      ? { icon: BookOpen, label: counted(t, "stories.pagesChosen", picked.size), edit: () => setView("wiki"), clear: () => setPicked(new Set()) }
      : pickedFiles.length > 0
        ? { icon: FolderGit2, label: counted(t, "stories.filesChosen", pickedFiles.length, { repo: repo?.name ?? "" }), edit: () => setView("repo"), clear: () => setPickedFiles([]) }
        : file
          ? { icon: FileText, label: file.name || file.ref, clear: () => setFile(null) }
          : null;
  const ChosenIcon = chosen?.icon;

  const search = (value: string, set: (next: string) => void, label: string) => (
    <div className="relative min-w-0 flex-1">
      <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--cf-text-muted)]" />
      <input autoFocus value={value} onChange={(e) => set(e.target.value)} placeholder={label} aria-label={label} className={fieldClass({ className: "w-full pl-8" })} />
    </div>
  );
  const back = (
    <button type="button" onClick={() => setView("box")} title={t("stories.back")} aria-label={t("stories.back")} className={iconButtonClass({ size: "md" })}>
      <ArrowLeft size={15} />
    </button>
  );
  const listBox = "h-[min(380px,46vh)] overflow-y-auto rounded-lg border border-[var(--cf-border)] p-1";
  const waiting = (
    <p className="flex items-center justify-center gap-1.5 px-2 py-6 text-[12px] text-[var(--cf-text-muted)]">
      <Loader2 size={12} className="animate-spin" />
      {t("stories.loadingPages")}
    </p>
  );

  return (
    <ApiModal
      icon={ListChecks}
      title={t("stories.writeStories")}
      width="max-w-2xl"
      maxHeight="max-h-[90vh]"
      busy={starting}
      dismissOnBackdrop={false}
      onClose={onClose}
      footer={
        <div className="flex w-full flex-wrap items-center gap-2">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("stories.nameOptional")}
            aria-label={t("stories.batchName")}
            className={fieldClass({ className: "min-w-0 flex-1 basis-44" })}
          />
          <GhostButton onClick={() => void start(false)} disabled={!ready}>
            {t("stories.createOnly")}
          </GhostButton>
          <PrimaryButton onClick={() => void start(true)} disabled={!ready}>
            {starting ? <Loader2 size={13} className="animate-spin" /> : <AiGlyph size={13} onFill />}
            {t(starting ? "stories.preparing" : "stories.generateStories")}
          </PrimaryButton>
        </div>
      }
    >
      <div className="@container min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3.5">
        {view === "wiki" ? (
          <>
            <div className="flex items-center gap-1.5">
              {back}
              {search(query, setQuery, t("stories.searchPages"))}
            </div>
            {targets.orgs.length === 0 && !targets.loading ? (
              targets.error ? <LoadFailed title={t("stories.wikisFailed")} detail={targets.error} onRetry={targets.retry} /> : <ConnectAzure />
            ) : (
              <>
                <div className="grid grid-cols-1 gap-2 @md:grid-cols-3">
                  <LabeledField label={t("stories.organization")}>
                    <Select
                      size="field"
                      value={org}
                      placeholder={t("stories.pickOrganization")}
                      ariaLabel={t("stories.organization")}
                      onChange={(next) => {
                        setOrg(next);
                        setProject("");
                        setWikiId("");
                        setPicked(new Set());
                      }}
                      options={targets.orgs.map((value) => ({ value, label: value }))}
                    />
                  </LabeledField>
                  <LabeledField label={t("stories.project")}>
                    <Select
                      size="field"
                      value={project}
                      disabled={!org}
                      placeholder={t("stories.pickProject")}
                      ariaLabel={t("stories.project")}
                      onChange={(next) => {
                        setProject(next);
                        setWikiId("");
                        setPicked(new Set());
                      }}
                      options={targets.projects.map((p) => ({ value: p.name, label: p.name }))}
                    />
                  </LabeledField>
                  <LabeledField label={t("stories.wiki")}>
                    <Select
                      size="field"
                      value={wikiId}
                      disabled={targets.wikis.length === 0}
                      placeholder={t("stories.pickWiki")}
                      ariaLabel={t("stories.wiki")}
                      onChange={(next) => {
                        setWikiId(next);
                        setPicked(new Set());
                      }}
                      options={targets.wikis.map((wiki) => ({ value: wiki.id, label: wiki.name }))}
                    />
                  </LabeledField>
                </div>
                <p className="text-[12px] text-[var(--cf-text-muted)]">{picked.size > 0 ? counted(t, "stories.pagesChosen", picked.size) : t("stories.subpagesToo")}</p>
                <div className={listBox}>
                  {targets.error || wikiPages.error ? (
                    <LoadFailed title={t("stories.wikisFailed")} detail={targets.error || wikiPages.error} onRetry={targets.error ? targets.retry : wikiPages.retry} />
                  ) : wikiPages.loading || targets.loading ? (
                    waiting
                  ) : wikiId ? (
                    <WikiPageTree pages={wikiPages.pages} query={query} selected={picked} onChange={setPicked} />
                  ) : (
                    <p className="px-2 py-6 text-center text-[12px] text-[var(--cf-text-muted)]">{t(project ? "stories.noWikis" : "stories.pickProjectFirst")}</p>
                  )}
                </div>
              </>
            )}
          </>
        ) : view === "repo" ? (
          <>
            <div className="flex flex-wrap items-center gap-1.5">
              {back}
              <div className="w-44">
                <Select
                  size="field"
                  value={projectId}
                  ariaLabel={t("stories.repository")}
                  onChange={(next) => {
                    setProjectId(next);
                    setPickedFiles([]);
                  }}
                  options={projects.map((p) => ({ value: p.id, label: p.name }))}
                />
              </div>
              {search(fileQuery, setFileQuery, t("stories.filesSearchPlaceholder"))}
            </div>
            <div className={listBox}>
              {listed?.error ? (
                <p role="alert" className="px-2 py-3 text-[12px] text-[var(--cf-danger)]">{listed.error}</p>
              ) : !listed && repo ? (
                waiting
              ) : matching.length === 0 ? (
                <p className="px-2 py-6 text-center text-[12px] text-[var(--cf-text-muted)]">{t(repo ? "stories.noDocFiles" : "stories.noProjects")}</p>
              ) : (
                matching.slice(0, MAX_FILES).map((path) => (
                  <label key={path} title={path} className="flex min-h-7 cursor-pointer items-center gap-2 rounded px-2 py-1 text-[12px] text-[var(--cf-text)] hover:bg-[var(--cf-hover)]">
                    <Checkbox
                      checked={pickedFiles.includes(path)}
                      onChange={() => setPickedFiles((now) => (now.includes(path) ? now.filter((p) => p !== path) : [...now, path]))}
                    />
                    <span className="min-w-0 truncate">{path}</span>
                  </label>
                ))
              )}
            </div>
            {matching.length > MAX_FILES && (
              <p className="text-[12px] text-[var(--cf-text-muted)]">{t("stories.filesTruncated", { shown: MAX_FILES, total: matching.length })}</p>
            )}
          </>
        ) : (
          <>
            {seed && (
              <span className={chipClass("neutral", "max-w-full")}>
                <BookOpen size={12} className="shrink-0" />
                <span className="min-w-0 truncate">{seed.ref}</span>
              </span>
            )}
            {chosen && ChosenIcon ? (
              <div className="flex items-center gap-2.5 rounded-lg border border-[var(--cf-border)] py-2 pl-3 pr-2 text-[13px] text-[var(--cf-text)]">
                <ChosenIcon size={15} className="shrink-0 text-[var(--cf-text-muted)]" />
                <span className="min-w-0 flex-1 truncate">{chosen.label}</span>
                {chosen.edit && (
                  <button type="button" onClick={chosen.edit} className={buttonClass({ variant: "ghost", size: "sm" })}>
                    {t("stories.changeChoice")}
                  </button>
                )}
                <button type="button" onClick={chosen.clear} title={t("stories.removeChoice")} aria-label={t("stories.removeChoice")} className={iconButtonClass({ size: "xs" })}>
                  <X size={13} />
                </button>
              </div>
            ) : (
              <>
                <textarea
                  autoFocus
                  value={text}
                  rows={9}
                  onChange={(e) => setText(e.target.value)}
                  placeholder={t("stories.pasteAnything")}
                  aria-label={t("stories.pasteAnything")}
                  className={`${AREA_CLASS} ${dropping ? "border-[var(--cf-accent)]! bg-[var(--cf-accent-soft)]!" : ""}`}
                />
                {!seed && pasted !== "empty" && pasted !== "text" && (
                  <div role="status" className="flex flex-wrap items-center gap-2 text-[12.5px] text-[var(--cf-text-muted)]">
                    <Link2 size={13} className="shrink-0" />
                    <span className="min-w-0">{t(pasted === "item" ? "stories.looksItem" : pasted === "wiki" ? "stories.looksWiki" : "stories.looksPage")}</span>
                    {pasted === "item" && (
                      <button type="button" onClick={() => onReviewItem(text.trim())} className={buttonClass({ variant: "secondary", size: "sm" })}>
                        <ScanSearch size={12} />
                        {t("stories.reviewIt")}
                      </button>
                    )}
                  </div>
                )}
                {!seed && pasted === "empty" && (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[12.5px] text-[var(--cf-text-muted)]">{t("stories.orChoose")}</span>
                    <button type="button" onClick={() => setView("wiki")} className={buttonClass({ variant: "secondary" })}>
                      <BookOpen size={13} />
                      {t("stories.wikiPages")}
                    </button>
                    <button type="button" disabled={reading} onClick={() => void pickFile()} className={buttonClass({ variant: "secondary" })}>
                      {reading ? <Loader2 size={13} className="animate-spin" /> : <FileUp size={13} />}
                      {t("stories.aFile")}
                    </button>
                    {projects.length > 0 && (
                      <button type="button" onClick={() => setView("repo")} className={buttonClass({ variant: "secondary" })}>
                        <FolderGit2 size={13} />
                        {t("stories.repoFiles")}
                      </button>
                    )}
                  </div>
                )}
              </>
            )}
            <div className="flex items-center gap-2 text-[12px] text-[var(--cf-text-muted)]">
              <TaskModelTag task="stories" title={t("stories.modelTagHint")} />
            </div>
          </>
        )}
        {error && (
          <p role="alert" className="break-words rounded-lg bg-[color-mix(in_oklab,var(--cf-danger)_9%,transparent)] px-2.5 py-2 text-[12px] leading-snug text-[var(--cf-danger)]">
            {error}
          </p>
        )}
      </div>
    </ApiModal>
  );
}
