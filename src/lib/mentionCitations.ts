import type { LinkCard, LinkKind } from "../types/links";

/**
 * The `@word:` citations that name a thing of the workspace by a link reference — a ticket, a pull
 * request, a pipeline run, a saved request, a commit — and the list of every category a bare `@`
 * offers. What a citation sends is decided by the backend (`links::cite`, `ai::commit_mentions`),
 * as the engine that will read it; this only writes the token.
 *
 * A database connection is not here on purpose: a model is told nothing about one.
 */
export type LinkMentionKind = "ticket" | "pr" | "pipeline" | "request" | "commit";

/** The word each is typed with — the same in both languages, as the backend reads them. */
export const LINK_MENTION_WORDS: Record<LinkMentionKind, string> = {
  ticket: "ticket:",
  pr: "pr:",
  pipeline: "pipeline:",
  request: "request:",
  commit: "commit:",
};

/** The kind of link reference each one searches. */
export const LINK_MENTION_REFS: Record<LinkMentionKind, LinkKind> = {
  ticket: "ticket",
  pr: "pr",
  pipeline: "pipeline_run",
  request: "api_request",
  commit: "commit",
};

/** Which of them `query` (what follows the `@`, lowercased or not) is typing, and what follows the word. */
export function linkMentionAt(query: string): { kind: LinkMentionKind; needle: string } | null {
  const lower = query.toLowerCase();
  for (const kind of Object.keys(LINK_MENTION_WORDS) as LinkMentionKind[]) {
    const word = LINK_MENTION_WORDS[kind];
    if (lower.startsWith(word)) return { kind, needle: query.slice(word.length).replace(/"/g, "").trim() };
  }
  return null;
}

/** A repository's name as one token — `ai::mention_name`. */
function repoToken(name: string): string {
  return name.trim().split(/\s+/).join("-");
}

function quoted(word: string, name: string): string {
  return /\s/.test(name) || name.includes('"') ? `${word}"${name.replace(/"/g, "")}"` : `${word}${name}`;
}

/** Everything after the last colon of a reference: a ticket's key, a run's number. */
function tail(ref: string): string {
  return ref.slice(ref.lastIndexOf(":") + 1);
}

/**
 * What goes after the `@` for `card`, or `null` when the card cannot be cited (a pull request with
 * no number). Short and readable where the backend can find it again: a ticket by its key, a pull
 * request and a run by `repo#number`, a request by its name — by its id when the name was cut —
 * and a commit by the start of its hash.
 */
export function linkCitation(kind: LinkMentionKind, card: LinkCard): string | null {
  const word = LINK_MENTION_WORDS[kind];
  switch (kind) {
    case "ticket": {
      const key = tail(card.ref);
      return key ? `${word}${key}` : null;
    }
    case "pr": {
      const number = card.nav.prId;
      if (typeof number !== "number") return null;
      const repo = repoToken(card.subtitle);
      return repo ? `${word}${repo}#${number}` : `${word}${number}`;
    }
    case "pipeline": {
      const run = tail(card.ref);
      if (!run) return null;
      // The subtitle reads «repo · provider».
      const repo = repoToken(card.subtitle.split(" · ")[0] ?? "");
      return repo ? `${word}${repo}#${run}` : `${word}${run}`;
    }
    case "request": {
      const id = card.ref.slice(card.ref.indexOf(":") + 1);
      return card.title.endsWith("…") || !card.title.trim() ? `${word}${id}` : quoted(word, card.title.trim());
    }
    case "commit": {
      const sha = typeof card.nav.sha === "string" ? card.nav.sha : tail(card.ref);
      return /^[0-9a-f]{7,40}$/i.test(sha) ? `${word}${sha.slice(0, 10)}` : null;
    }
  }
}

/** A commit of the repository's own log, cited by the start of its hash. */
export function commitCitation(sha: string): string {
  return `${LINK_MENTION_WORDS.commit}${sha.slice(0, 10)}`;
}

/** The commits whose hash starts with `needle` or whose subject holds it; all of them for none. */
export function matchCommits<T extends { id: string; summary: string }>(commits: readonly T[], needle: string): T[] {
  const wanted = needle.trim().toLowerCase();
  if (!wanted) return [...commits];
  return commits.filter((commit) => commit.id.toLowerCase().startsWith(wanted) || commit.summary.toLowerCase().includes(wanted));
}

/** One row of what a bare `@` lists: the word to type on into, and which sentence explains it. */
export interface MentionCategory {
  kind: "changes" | "branch" | "chat" | "artifact" | "design" | "story" | "architecture" | LinkMentionKind;
  /** What goes after the `@`: `changes`, `chat:`, `ticket:`… */
  word: string;
  group: "code" | "workspace";
}

/**
 * Every category a bare `@` offers, in the order listed: what the code has to say first, then the
 * things of the workspace. `repoChat`: the chat has one repository, so `@changes`, `@branch` and
 * `@commit:` mean something; `workspace`: there is one to cite from.
 *
 * The words are English whatever the interface language — every word typed after a prefix is (user,
 * 2026-12-15). The backend still reads the Spanish ones (`cambios`, `diseño:`…) older messages carry.
 */
export function mentionCategories(opts: { repoChat: boolean; workspace: boolean }): MentionCategory[] {
  const out: MentionCategory[] = [];
  if (opts.repoChat) {
    out.push({ kind: "changes", word: "changes", group: "code" });
    out.push({ kind: "branch", word: "branch", group: "code" });
  }
  if (opts.repoChat || opts.workspace) out.push({ kind: "commit", word: LINK_MENTION_WORDS.commit, group: "code" });
  if (!opts.workspace) return out;
  out.push({ kind: "pr", word: LINK_MENTION_WORDS.pr, group: "code" });
  out.push({ kind: "pipeline", word: LINK_MENTION_WORDS.pipeline, group: "code" });
  out.push({ kind: "ticket", word: LINK_MENTION_WORDS.ticket, group: "workspace" });
  out.push({ kind: "story", word: "story:", group: "workspace" });
  out.push({ kind: "design", word: "design:", group: "workspace" });
  out.push({ kind: "architecture", word: "architecture:", group: "workspace" });
  out.push({ kind: "request", word: LINK_MENTION_WORDS.request, group: "workspace" });
  out.push({ kind: "chat", word: "chat:", group: "workspace" });
  out.push({ kind: "artifact", word: "artifact:", group: "workspace" });
  return out;
}
