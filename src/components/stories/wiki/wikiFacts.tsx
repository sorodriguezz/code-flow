import { useEffect, useState } from "react";
import { ExternalLink, History } from "lucide-react";
import { Skeleton } from "../../common/Skeleton";
import { adoWikiPageDetail, openExternalUrl } from "../../../lib/tauri/commands";
import { useT } from "../../../state/languageStore";
import { pushErrorToast } from "../../../state/toastStore";
import type { AdoWikiPage, AdoWikiPageDetail } from "../../../types/domain";
import { wikiPathKey } from "./wikiPaths";

/**
 * What the wiki says about a page: who wrote it, when it last changed, how many times.
 *
 * The point of showing it is the publish that comes later. "Last changed by Marta on Tuesday" is
 * the fact that decides whether overwriting this page is fine or rude, and it is worth more on
 * screen while the document is being edited than in the confirmation dialog at the end.
 *
 * Every field is allowed to be missing — a token that can read pages cannot always read the
 * repository their history lives in — and a missing field says so rather than showing a blank.
 */
export function WikiPageFacts({ detail, loading }: { detail: AdoWikiPageDetail | null; loading: boolean }) {
  const t = useT();
  if (loading) return <Skeleton className="h-16 w-full" />;
  if (!detail) return null;

  const when = (iso: string) => (iso ? new Date(iso).toLocaleString() : "");
  const rows = [
    detail.modified_by || detail.modified_at
      ? t("docs.pageModified", { who: detail.modified_by || "—", when: when(detail.modified_at) || "—" })
      : null,
    detail.created_by || detail.created_at
      ? t("docs.pageCreated", { who: detail.created_by || "—", when: when(detail.created_at) || "—" })
      : null,
    detail.revisions > 0
      ? detail.history_truncated
        ? t("docs.pageRevisionsMany", { n: detail.revisions })
        : t("docs.pageRevisions", { n: detail.revisions })
      : t("docs.pageHistoryUnknown"),
  ].filter(Boolean);

  return (
    <div className="space-y-1 rounded-md border border-[var(--cf-border)] bg-[var(--cf-surface)] px-2 py-1.5">
      <p className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--cf-text)]">
        <History size={11} className="shrink-0 text-[var(--cf-text-muted)]" />
        {t("docs.pageExists")}
      </p>
      {rows.map((row) => (
        <p key={row} className="text-[10.5px] leading-snug text-[var(--cf-text-muted)]">
          {row}
        </p>
      ))}
      <button
        type="button"
        onClick={() => void openExternalUrl(detail.url).catch((e: unknown) => pushErrorToast(String(e)))}
        className="flex items-center gap-1 text-[10.5px] text-[var(--cf-text-muted)] hover:text-[var(--cf-accent)]"
      >
        <ExternalLink size={10} className="shrink-0" />
        {t("docs.openInWiki")}
      </button>
    </div>
  );
}

/**
 * Reads one wiki page by path, a moment after the user stops typing it.
 *
 * Debounced because the path is a field somebody types into character by character, and each
 * keystroke would otherwise be three requests to Azure. `null` while nothing resolves — including
 * while a request is in flight for a path that has since changed, which is what stops the panel
 * describing the page you were halfway through typing.
 *
 * `version` changes when the page was just written from here, and is read again.
 */
export function useWikiPageDetail(org: string, project: string, wiki: string, path: string, version = "") {
  const [detail, setDetail] = useState<AdoWikiPageDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!org || !project || !wiki || !path.startsWith("/") || path.length < 2) {
      setDetail(null);
      setError("");
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const timer = setTimeout(() => {
      void adoWikiPageDetail(org, project, wiki, path)
        .then((found) => {
          if (cancelled) return;
          setDetail(found);
          setError("");
        })
        .catch((e: unknown) => {
          if (cancelled) return;
          setDetail(null);
          setError(String(e));
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [org, project, wiki, path, version]);

  return { detail, loading, error };
}

/**
 * The pages of the wiki that are plausibly the one asked for, once the exact path has failed.
 *
 * The address bar is not quite a path — Azure writes a space as `-` there — so a pasted one comes
 * back 404 naming a page that does exist. Everything offered here is a path the wiki itself spelled,
 * so choosing one cannot miss. Whole matches first; failing those, the ones that end the same.
 */
export function similarPaths(pages: AdoWikiPage[], path: string): string[] {
  const want = wikiPathKey(path);
  if (want.length < 2) return [];
  const others = pages.filter((p) => p.path !== path);
  const exact = others.filter((p) => wikiPathKey(p.path) === want);
  if (exact.length > 0) return exact.map((p) => p.path);
  const leaf = want.slice(want.lastIndexOf("/") + 1);
  if (!leaf) return [];
  return others.filter((p) => wikiPathKey(p.path).endsWith(`/${leaf}`)).map((p) => p.path).slice(0, 5);
}
