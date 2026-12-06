import { describe, expect, it } from "vitest";
import type { LinkCard } from "../types/links";
import { commitCitation, linkCitation, linkMentionAt, matchCommits, mentionCategories } from "./mentionCitations";

function card(over: Partial<LinkCard>): LinkCard {
  return { ref: "note:n1", kind: "note", stage: "origin", title: "", subtitle: "", state: "", workspaceId: "w1", projectId: null, url: "", nav: {}, ...over };
}

describe("linkMentionAt", () => {
  it("reads the word being typed and what follows it", () => {
    expect(linkMentionAt("ticket:AB")).toEqual({ kind: "ticket", needle: "AB" });
    expect(linkMentionAt('REQUEST:"Crear')).toEqual({ kind: "request", needle: "Crear" });
    expect(linkMentionAt("pr:")).toEqual({ kind: "pr", needle: "" });
    expect(linkMentionAt("tick")).toBeNull();
    expect(linkMentionAt("src/pr:1")).toBeNull();
  });
});

describe("linkCitation", () => {
  it("cites a ticket by its key, whatever its board's address holds", () => {
    expect(linkCitation("ticket", card({ ref: "ticket:jira:https://acme.atlassian.net:ABC-5", kind: "ticket" }))).toBe("ticket:ABC-5");
    expect(linkCitation("ticket", card({ ref: "ticket:ado:acme:1204", kind: "ticket" }))).toBe("ticket:1204");
  });

  it("cites a pull request and a pipeline run by repository and number", () => {
    expect(linkCitation("pr", card({ ref: "pr:p1:42", kind: "pr", subtitle: "mi api", nav: { projectId: "p1", prId: 42 } }))).toBe("pr:mi-api#42");
    expect(linkCitation("pr", card({ ref: "pr:p1:x", kind: "pr", subtitle: "web", nav: {} }))).toBeNull();
    expect(linkCitation("pipeline", card({ ref: "pipeline_run:p1:github:991", kind: "pipeline_run", subtitle: "web · github" }))).toBe("pipeline:web#991");
  });

  it("cites a request by name, quoted with spaces, and by id when the name was cut", () => {
    expect(linkCitation("request", card({ ref: "api_request:rq1", kind: "api_request", title: "Crear orden" }))).toBe('request:"Crear orden"');
    expect(linkCitation("request", card({ ref: "api_request:rq2", kind: "api_request", title: "Login" }))).toBe("request:Login");
    expect(linkCitation("request", card({ ref: "api_request:rq3", kind: "api_request", title: "Una request con un nombre muy…" }))).toBe("request:rq3");
  });

  it("cites a commit by the start of its hash", () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    expect(linkCitation("commit", card({ ref: `commit:p1:${sha}`, kind: "commit", nav: { projectId: "p1", sha } }))).toBe("commit:0123456789");
    expect(linkCitation("commit", card({ ref: "commit:p1:nope", kind: "commit" }))).toBeNull();
    expect(commitCitation(sha)).toBe("commit:0123456789");
  });
});

describe("matchCommits", () => {
  const commits = [
    { id: "abc1234def", summary: "Fix the orders total" },
    { id: "9f8e7d6c5b", summary: "Add the invoice export" },
  ];

  it("finds by the start of the hash or by words of the subject", () => {
    expect(matchCommits(commits, "ABC").map((c) => c.id)).toEqual(["abc1234def"]);
    expect(matchCommits(commits, "invoice").map((c) => c.id)).toEqual(["9f8e7d6c5b"]);
    expect(matchCommits(commits, "  ")).toHaveLength(2);
    expect(matchCommits(commits, "zzz")).toEqual([]);
  });
});

describe("mentionCategories", () => {
  it("lists the repository's own first, then the workspace's, in the user's language", () => {
    const words = mentionCategories("es", { repoChat: true, workspace: true }).map((c) => c.word);
    expect(words).toEqual(["cambios", "rama", "commit:", "pr:", "pipeline:", "ticket:", "historia:", "diseño:", "arquitectura:", "request:", "chat:", "artefacto:"]);
    expect(mentionCategories("en", { repoChat: true, workspace: true }).map((c) => c.word).slice(0, 2)).toEqual(["changes", "branch"]);
  });

  it("offers no diff words to a chat with no single repository, and nothing of a workspace there is not", () => {
    const ws = mentionCategories("es", { repoChat: false, workspace: true }).map((c) => c.word);
    expect(ws).not.toContain("cambios");
    expect(ws[0]).toBe("commit:");
    expect(mentionCategories("es", { repoChat: true, workspace: false }).map((c) => c.word)).toEqual(["cambios", "rama", "commit:"]);
  });

  it("never offers a database connection", () => {
    const all = mentionCategories("es", { repoChat: true, workspace: true });
    expect(all.some((c) => /db|conex|base/i.test(c.word))).toBe(false);
  });
});
