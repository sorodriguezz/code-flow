import { useCallback, useEffect, useMemo, useState } from "react";
import { FileText } from "lucide-react";
import { Checkbox } from "../../common/Checkbox";
import { loadAdoConnections } from "../../../lib/adoConnections";
import { adoListProjects, adoListWikiPages, adoListWikis } from "../../../lib/tauri/commands";
import { useT } from "../../../state/languageStore";
import type { AdoWikiPage } from "../../../types/domain";
import { wikiPathKey } from "./wikiPaths";

interface Remote<T> {
  data: T;
  loading: boolean;
  error: string;
  retry: () => void;
}

/**
 * One list read from the host for one question (`key`), and only ever answered for that one.
 *
 * The answer carries the key it was asked with, so the project list of the organisation left behind
 * is never drawn under the new one — not even for the render before its own answer arrives.
 */
function useRemote<T>(key: string, empty: T, read: () => Promise<T>): Remote<T> {
  const [answer, setAnswer] = useState<{ key: string; data: T; error: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!key) return;
    let stale = false;
    setAnswer(null);
    read()
      .then((data) => {
        if (!stale) setAnswer({ key, data, error: "" });
      })
      .catch((e: unknown) => {
        if (!stale) setAnswer({ key, data: empty, error: String(e) });
      });
    return () => {
      stale = true;
    };
    // `read` and `empty` are rebuilt every render and say nothing `key` does not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, attempt]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const mine = answer?.key === key ? answer : null;
  return { data: mine?.data ?? empty, loading: Boolean(key) && !mine, error: mine?.error ?? "", retry };
}

const NO_NAMES: string[] = [];
const NO_PROJECTS: Awaited<ReturnType<typeof adoListProjects>> = [];
const NO_WIKIS: Awaited<ReturnType<typeof adoListWikis>> = [];
const NO_PAGES: AdoWikiPage[] = [];

/** The three dependent lists a wiki is chosen from. The same for reading a page and for writing one. */
export function useWikiTargets(org: string, project: string) {
  const orgs = useRemote("orgs", NO_NAMES, async () => (await loadAdoConnections()).map((c) => c.org));
  const projects = useRemote(org && `${org}`, NO_PROJECTS, () => adoListProjects(org));
  const wikis = useRemote(org && project && `${org}|${project}`, NO_WIKIS, () => adoListWikis(org, project));
  const failed = [orgs, projects, wikis].find((list) => list.error);
  return {
    orgs: orgs.data,
    projects: projects.data,
    wikis: wikis.data,
    loading: orgs.loading || projects.loading || wikis.loading,
    error: failed?.error ?? "",
    retry: failed?.retry ?? orgs.retry,
  };
}

/** Every page of one wiki, in the order the wiki shows them. */
export function useWikiPages(org: string, project: string, wikiId: string) {
  const { data, ...rest } = useRemote(org && project && wikiId && `${org}|${project}|${wikiId}`, NO_PAGES, () =>
    adoListWikiPages(org, project, wikiId),
  );
  return { pages: data, ...rest };
}

/** The pages whose title or path holds what was typed; all of them while nothing is. */
export function useFilteredPages(pages: AdoWikiPage[], query: string) {
  return useMemo(() => {
    const needle = wikiPathKey(query).replace(/^\//, "");
    if (!needle) return { rows: pages, filtering: false };
    return {
      rows: pages.filter((page) => wikiPathKey(page.path).includes(needle) || wikiPathKey(page.title).includes(needle)),
      filtering: true,
    };
  }, [pages, query]);
}

/** The folder a page hangs from, for a list that has stopped being a tree. */
export function parentOf(path: string): string {
  return path.slice(0, path.lastIndexOf("/")) || "/";
}

/**
 * The wiki's pages with a box each. Ticking one takes its subpages with it, as a folder does, and
 * a page left with only some of them ticked shows so.
 */
export function WikiPageTree({
  pages,
  query,
  selected,
  onChange,
}: {
  pages: AdoWikiPage[];
  query: string;
  selected: Set<string>;
  onChange: (next: Set<string>) => void;
}) {
  const t = useT();
  const { rows, filtering } = useFilteredPages(pages, query);
  const branch = (path: string) => pages.filter((p) => p.path === path || p.path.startsWith(`${path.replace(/\/$/, "")}/`));

  const toggle = (path: string) => {
    const next = new Set(selected);
    const on = selected.has(path);
    for (const page of branch(path)) {
      if (on) next.delete(page.path);
      else next.add(page.path);
    }
    onChange(next);
  };

  if (rows.length === 0) {
    return (
      <p className="px-2 py-4 text-center text-[12px] text-[var(--cf-text-muted)]">
        {t(filtering ? "docs.importNoMatch" : "stories.noPages")}
      </p>
    );
  }
  return (
    <div>
      {rows.map((page) => (
        <label
          key={page.path}
          title={page.path}
          style={{ paddingLeft: filtering ? 8 : 8 + page.depth * 16 }}
          className="flex min-h-7 w-full cursor-pointer items-center gap-2 rounded py-1 pr-2 text-[12px] text-[var(--cf-text)] hover:bg-[var(--cf-hover)]"
        >
          <Checkbox
            checked={selected.has(page.path)}
            indeterminate={!selected.has(page.path) && page.has_children && branch(page.path).some((p) => selected.has(p.path))}
            onChange={() => toggle(page.path)}
          />
          <FileText size={12} className="shrink-0 text-[var(--cf-text-muted)]" />
          <span className="min-w-0 truncate">{page.title}</span>
          {filtering && (
            <span className="min-w-0 truncate font-mono text-[10.5px] text-[var(--cf-text-faint)]">{parentOf(page.path)}</span>
          )}
        </label>
      ))}
    </div>
  );
}
