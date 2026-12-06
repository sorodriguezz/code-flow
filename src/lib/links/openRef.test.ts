import { describe, expect, it } from "vitest";
import { LINK_KINDS, type LinkCard, type LinkKind } from "../../types/links";
import { planOf, takeStoryFocus } from "./openRef";

const card = (ref: string, over: Partial<LinkCard> = {}): LinkCard => ({
  ref,
  kind: ref.slice(0, ref.indexOf(":")) as LinkKind,
  stage: "origin",
  title: "x",
  subtitle: "",
  state: "",
  workspaceId: "w1",
  projectId: null,
  url: "",
  nav: {},
  ...over,
});

describe("where a reference opens", () => {
  it("has a destination for every kind", () => {
    const sample: Record<LinkKind, LinkCard> = {
      note: card("note:n1"),
      meeting: card("meeting:m1", { nav: { noteId: "n1" } }),
      story: card("story:s1", { nav: { batchId: "b1" } }),
      ticket: card("ticket:jira:https://acme.atlassian.net:ABC-5", { url: "https://acme.atlassian.net/browse/ABC-5" }),
      backlog: card("backlog:k1"),
      design: card("design:d1"),
      diagram: card("diagram:g1", { nav: { format: "mxgraph" } }),
      doc: card("doc:p1"),
      task: card("task:t1"),
      chain: card("chain:c1"),
      team_run: card("team_run:r1"),
      sandbox: card("sandbox:x1", { nav: { runtime: "podman" } }),
      chat: card("chat:panel:p1:s-9", { nav: { surface: "panel", projectId: "p1", conversationId: "s-9" } }),
      artifact: card("artifact:w1:plan-de-pruebas"),
      review: card("review:rv1", { nav: { projectId: "p1", prId: 42 } }),
      branch: card("branch:p1:feature/ABC-5-citas"),
      pr: card("pr:p1:42"),
      check: card("check:q1", { nav: { projectId: "p1", source: "tests" } }),
      repo: card("repo:p1"),
      commit: card("commit:p1:9fceb02d"),
      pipeline_run: card("pipeline_run:p1:github:8841"),
      api_collection: card("api_collection:col1"),
      api_request: card("api_request:rq1"),
      db_connection: card("db_connection:db1"),
      flow: card("flow:fl1"),
    };
    for (const kind of LINK_KINDS) {
      const plan = planOf(sample[kind]);
      const goes = plan.target.view ?? plan.target.select ?? plan.target.openAiPanel ?? plan.step;
      expect(goes, kind).toBeTruthy();
    }
  });

  it("opens a meeting in its note and a review on its pull request", () => {
    expect(planOf(card("meeting:m1", { nav: { noteId: "n1" } })).target).toEqual({ view: "notes", select: { kind: "note", id: "n1" } });
    expect(planOf(card("review:rv1", { nav: { projectId: "p1", prId: 42 } })).target.select).toEqual({ kind: "pullRequest", id: "p1::42" });
    expect(planOf(card("pr:p1:42")).target).toEqual({ projectId: "p1", select: { kind: "pullRequest", id: "p1::42" } });
  });

  it("opens a run of a check on its row of its repository's «Estado del commit»", () => {
    expect(planOf(card("check:q1", { nav: { projectId: "p1", source: "tests" } }))).toEqual({ target: { view: "reviewer", projectId: "p1" }, step: { kind: "commitStatus", source: "tests" } });
    // One that belongs to no repository has nowhere of its own.
    expect(planOf(card("check:q2", { projectId: null, nav: { source: "design" } })).target).toEqual({});
  });

  it("sends an architecture document to Arquitectura and any other diagram to Diagramas", () => {
    expect(planOf(card("diagram:g1", { nav: { format: "arch" } }))).toEqual({ target: { view: "architecture" }, step: { kind: "architecture", id: "g1" } });
    expect(planOf(card("diagram:g1", { nav: { format: "dbml" } })).target).toEqual({ view: "diagrams", select: { kind: "diagram", id: "g1" } });
  });

  it("opens each kind of chat where it lives", () => {
    expect(planOf(card("chat:panel:p1:s-9", { nav: { surface: "panel", projectId: "p1", conversationId: "s-9" } })).target).toEqual({
      openAiPanel: true,
      projectId: "p1",
      select: { kind: "chatConversation", id: "s-9" },
    });
    expect(planOf(card("chat:ws:cv1", { nav: { surface: "ws", conversationId: "cv1" } })).target.select).toEqual({ kind: "workspaceChat", id: "w1::cv1" });
    expect(planOf(card("chat:chat:cv9", { nav: { surface: "chat", conversationId: "cv9" } })).target).toEqual({ view: "chat", select: { kind: "chatAppConversation", id: "cv9" } });
  });

  it("keeps a ticket's whole id, address and all", () => {
    const plan = planOf(card("ticket:jira:https://acme.atlassian.net:ABC-5", { url: "https://acme.atlassian.net/browse/ABC-5" }));
    expect(plan.step).toEqual({ kind: "boardTicket", uid: "jira:https://acme.atlassian.net:ABC-5" });
    expect(plan.url).toBe("https://acme.atlassian.net/browse/ABC-5");
  });

  it("names the story to bring into view inside its batch", () => {
    const plan = planOf(card("story:s1", { nav: { batchId: "b1" } }));
    expect(plan.target.select).toEqual({ kind: "batch", id: "b1" });
    expect(plan.step).toEqual({ kind: "story", batchId: "b1", storyId: "s1" });
    expect(takeStoryFocus("b1", "s1")).toBe(false);
  });

  it("opens what the other apps hold where each lives", () => {
    expect(planOf(card("repo:p1"))).toEqual({ target: { view: "graph", projectId: "p1" } });
    expect(planOf(card("commit:p1:9fceb02d"))).toEqual({ target: { view: "graph", projectId: "p1" }, step: { kind: "commit", sha: "9fceb02d" }, url: undefined });
    // The whole id is the key the pipelines view opens a run by.
    expect(planOf(card("pipeline_run:p1:github:8841")).target).toEqual({ view: "pipelines", projectId: "p1", select: { kind: "pipelineRun", id: "p1:github:8841" } });
    expect(planOf(card("api_request:rq1"))).toEqual({ target: { view: "api" }, step: { kind: "apiRequest", id: "rq1" } });
    expect(planOf(card("api_collection:col1")).step).toEqual({ kind: "apiCollection" });
    expect(planOf(card("db_connection:db1"))).toEqual({ target: { view: "api" }, step: { kind: "dbConnection", id: "db1" } });
    expect(planOf(card("flow:fl1"))).toEqual({ target: { view: "flows" }, step: { kind: "flow", id: "fl1" } });
  });

  it("splits a branch and an artifact at the first colon only", () => {
    expect(planOf(card("branch:p1:feature/a:b")).target).toEqual({ view: "graph", projectId: "p1" });
    expect(planOf(card("artifact:w1:plan-de-pruebas")).step).toEqual({ kind: "artifact", workspaceId: "w1", name: "plan-de-pruebas", projectId: null });
  });
});
