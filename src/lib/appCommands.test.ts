import { describe, expect, it } from "vitest";
import { APP_TARGETS, parseAppCommand, resolveWorkspace, suggestAppCommands, targetOf, type AppCmdContext } from "./appCommands";
import { APPS, appKey } from "./railApps";

const ctx: AppCmdContext = {
  workspaces: [
    { id: "w1", name: "AGENDA" },
    { id: "w2", name: "TRANSPORTE" },
    { id: "w3", name: "Templates" },
  ],
  projects: [
    { id: "p1", name: "api", workspaceId: "w1" },
    { id: "p2", name: "web", workspaceId: "w1" },
    { id: "p3", name: "api", workspaceId: "w2" },
    { id: "p4", name: "rutas", workspaceId: "w2" },
    { id: "p5", name: "My App", workspaceId: "w3" },
  ],
  activeWorkspaceId: "w1",
  items: (list) =>
    ({
      notes: [
        { id: "n1", name: "Diario" },
        { id: "n2", name: "Plan Q1" },
      ],
      hosts: [{ id: "h1", name: "prod-1" }],
    })[list] ?? null,
};

describe("app targets", () => {
  it("name every app of the rail once, with the rail's global flag", () => {
    const keys = APP_TARGETS.map((t) => t.appKey);
    expect(new Set(keys).size).toBe(keys.length);
    expect([...keys].sort()).toEqual(APPS.map(appKey).sort());
    for (const target of APP_TARGETS) {
      const app = APPS.find((a) => appKey(a) === target.appKey)!;
      expect(Boolean(target.global)).toBe(Boolean(app.global));
    }
  });

  it("are English words only", () => {
    for (const target of APP_TARGETS) {
      for (const word of [target.name, ...(target.aliases ?? [])]) expect(word).toMatch(/^[a-z0-9-]+$/);
    }
    expect(targetOf("notas")).toBeNull();
    expect(targetOf("NOTES")).toEqual({ kind: "app", app: APP_TARGETS.find((t) => t.name === "notes") });
  });
});

describe("parseAppCommand", () => {
  it("opens an app here, in an island, and on another workspace", () => {
    expect(parseAppCommand(":notes", ctx)).toEqual({ kind: "app", appKey: "notes", isle: false, workspaceId: null });
    expect(parseAppCommand(":notes isle", ctx)).toEqual({ kind: "app", appKey: "notes", isle: true, workspaceId: null });
    expect(parseAppCommand(":notes isle TRANSPORTE", ctx)).toEqual({ kind: "app", appKey: "notes", isle: true, workspaceId: "w2" });
    // Any order, any case, a unique start of the name.
    expect(parseAppCommand(":notes transp isle", ctx)).toEqual({ kind: "app", appKey: "notes", isle: true, workspaceId: "w2" });
    expect(parseAppCommand(":db TRANSPORTE", ctx)).toEqual({ kind: "app", appKey: "api:database", isle: false, workspaceId: "w2" });
    expect(parseAppCommand("  :notes island", ctx)).toMatchObject({ isle: true });
  });

  it("refuses a workspace it cannot tell apart, and words that are not commands", () => {
    expect(parseAppCommand(":notes isle XYZ", ctx)).toBeNull();
    // "t" starts both TRANSPORTE and Templates.
    expect(parseAppCommand(":notes t", ctx)).toBeNull();
    expect(parseAppCommand(":notas isle TRANSPORTE", ctx)).toBeNull();
    expect(parseAppCommand(":)", ctx)).toBeNull();
    expect(parseAppCommand("notes", ctx)).toBeNull();
  });

  it("finds a repository of any workspace", () => {
    expect(parseAppCommand(":repo rutas", ctx)).toEqual({ kind: "repo", projectId: "p4", workspaceId: "w2", isle: false });
    expect(parseAppCommand(":repo rutas isle", ctx)).toEqual({ kind: "repo", projectId: "p4", workspaceId: "w2", isle: true });
    expect(parseAppCommand(":repo My App isle", ctx)).toEqual({ kind: "repo", projectId: "p5", workspaceId: "w3", isle: true });
  });

  it("takes a shared repository name from this workspace, or from the one named after it", () => {
    expect(parseAppCommand(":repo api", ctx)).toMatchObject({ projectId: "p1" });
    expect(parseAppCommand(":repo api isle TRANSPORTE", ctx)).toEqual({ kind: "repo", projectId: "p3", workspaceId: "w2", isle: true });
    expect(parseAppCommand(":repo api", { ...ctx, activeWorkspaceId: "w3" })).toBeNull();
    expect(parseAppCommand(":repo nope", ctx)).toBeNull();
  });

  it("switches workspace", () => {
    expect(parseAppCommand(":ws transporte", ctx)).toEqual({ kind: "ws", workspaceId: "w2" });
    expect(parseAppCommand(":ws", ctx)).toBeNull();
  });
});

describe("verbs", () => {
  it("every app has verbs, all English, and can come back from its island", () => {
    for (const target of APP_TARGETS) {
      expect(target.verbs.some((v) => v.name === "back")).toBe(true);
      for (const verb of target.verbs) for (const word of [verb.name, ...(verb.aliases ?? [])]) expect(word).toMatch(/^[a-z0-9-]+$/);
    }
  });

  it("names an item by a unique part of its name, with its id", () => {
    expect(parseAppCommand(":notes open diario", ctx)).toEqual({ kind: "app", appKey: "notes", isle: false, workspaceId: null, verb: "open", arg: "Diario", itemId: "n1" });
    expect(parseAppCommand(":notes watch plan", ctx)).toMatchObject({ verb: "open", itemId: "n2" });
    expect(parseAppCommand(":remote shell prod", ctx)).toMatchObject({ appKey: "remote", verb: "shell", itemId: "h1" });
    expect(parseAppCommand(":notes open nada", ctx)).toBeNull();
  });

  it("takes isle and a workspace before the verb, and isle after it", () => {
    expect(parseAppCommand(":notes isle TRANSPORTE open Plan", ctx)).toMatchObject({ isle: true, workspaceId: "w2", verb: "open", itemId: "n2" });
    expect(parseAppCommand(":notes open Diario isle", ctx)).toMatchObject({ isle: true, verb: "open", itemId: "n1" });
  });

  it("passes a name through when the list is not read here", () => {
    expect(parseAppCommand(":client open Login", ctx)).toMatchObject({ appKey: "api:requests", verb: "open", arg: "Login" });
    expect(parseAppCommand(":client open Login", ctx)).not.toHaveProperty("itemId");
  });

  it("takes free text and fixed choices", () => {
    expect(parseAppCommand(":notes new Mi idea", ctx)).toMatchObject({ verb: "new", arg: "Mi idea" });
    expect(parseAppCommand(":diagram new drawio", ctx)).toMatchObject({ appKey: "diagrams", verb: "new", arg: "drawio" });
    expect(parseAppCommand(":diagram new foo", ctx)).toBeNull();
    expect(parseAppCommand(":container kubernetes pods", ctx)).toMatchObject({ verb: "kubernetes", arg: "pods" });
    expect(parseAppCommand(":keys lock", ctx)).toMatchObject({ verb: "lock", quiet: true });
    expect(parseAppCommand(":tools jwt", ctx)).toMatchObject({ appKey: "toolbox", verb: "jwt" });
  });

  it("opens settings, the terminal and a repository's tab", () => {
    expect(parseAppCommand(":settings keybindings", ctx)).toEqual({ kind: "settings", section: "keybindings" });
    expect(parseAppCommand(":settings shortcuts", ctx)).toEqual({ kind: "settings", section: "keybindings" });
    expect(parseAppCommand(":term new", ctx)).toEqual({ kind: "term", verb: "new" });
    // The services panel by its own name, the same as `:term services`; nothing goes after it.
    expect(parseAppCommand(":services", ctx)).toEqual({ kind: "term", verb: "services" });
    expect(parseAppCommand(":service", ctx)).toEqual({ kind: "term", verb: "services" });
    expect(parseAppCommand(":services algo", ctx)).toBeNull();
    expect(suggestAppCommands(":serv", ctx)[0]).toMatchObject({ text: ":services", command: { kind: "term", verb: "services" } });
    expect(parseAppCommand(":repo api changes", ctx)).toMatchObject({ projectId: "p1", view: "changes" });
    expect(parseAppCommand(":repo api back", ctx)).toMatchObject({ projectId: "p1", back: true });
  });
});

describe("resolveWorkspace", () => {
  it("prefers the exact name, then a unique start, then a unique part", () => {
    expect(resolveWorkspace("agenda", ctx.workspaces)?.id).toBe("w1");
    expect(resolveWorkspace("tem", ctx.workspaces)?.id).toBe("w3");
    expect(resolveWorkspace("porte", ctx.workspaces)?.id).toBe("w2");
    expect(resolveWorkspace("t", ctx.workspaces)).toBeNull();
  });
});

describe("suggestAppCommands", () => {
  const texts = (text: string, c = ctx) => suggestAppCommands(text, c).map((s) => s.text);

  it("lists the targets the first word starts, the exact one first", () => {
    expect(texts(":no")).toEqual([":notes"]);
    expect(texts(":d")[0]).toBe(":db");
    // By name first, then by alias (`requests`, `requirements`).
    expect(texts(":re")).toEqual([":remote", ":repo", ":client", ":specs"]);
    expect(texts(":")).toContain(":ws");
  });

  it("completes an app with isle and the workspaces, this one first", () => {
    const rows = texts(":notes ");
    expect(rows[0]).toBe(":notes");
    expect(rows).toContain(":notes open");
    expect(rows).toContain(":notes isle");
    expect(rows.indexOf(":notes AGENDA")).toBeLessThan(rows.indexOf(":notes TRANSPORTE"));
    expect(texts(":notes isle tr")).toEqual([":notes isle trash", ":notes isle TRANSPORTE"]);
    expect(texts(":notes is")).toEqual([":notes isle"]);
  });

  it("puts what was typed whole first, so Enter runs it", () => {
    expect(texts(":notes isle TRANSPORTE")[0]).toBe(":notes isle TRANSPORTE");
  });

  it("offers no workspace rows for an app that has none", () => {
    const rows = texts(":keys ");
    expect(rows).toContain(":keys isle");
    expect(rows.some((r) => r.includes("AGENDA"))).toBe(false);
  });

  it("names every workspace's repositories, with the workspace only when two share a name", () => {
    const rows = texts(":repo ");
    expect(rows).toContain(":repo rutas");
    expect(rows).toContain(":repo rutas isle");
    expect(rows).toContain(":repo api AGENDA");
    expect(rows).toContain(":repo api isle TRANSPORTE");
    expect(texts(":repo api tr")).toEqual([":repo api TRANSPORTE", ":repo api isle TRANSPORTE"]);
  });

  it("marks the words that need more after them", () => {
    const repo = suggestAppCommands(":rep", ctx).find((s) => s.text === ":repo")!;
    expect(repo.command).toBeNull();
    expect(repo.complete).toBe(":repo ");
  });

  it("always offers the next word", () => {
    expect(texts(":notes o")).toEqual([":notes open"]);
    expect(texts(":notes open ")).toEqual([":notes open Diario", ":notes open Plan Q1"]);
    expect(texts(":notes isle open di")).toEqual([":notes isle open Diario"]);
    expect(texts(":settings key")).toEqual([":settings keybindings"]);
    expect(texts(":term ")).toContain(":term new");
    expect(texts(":repo api ")).toContain(":repo api changes");
    expect(texts(":container docker ")).toContain(":container docker images");
    const open = suggestAppCommands(":notes o", ctx)[0];
    expect(open.command).toBeNull();
    expect(open.complete).toBe(":notes open ");
  });

  it("answers nothing to a word that is not a command", () => {
    expect(texts(":rama release")).toEqual([]);
    expect(texts("notes")).toEqual([]);
  });
});
