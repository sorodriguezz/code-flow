import { describe, expect, it } from "vitest";
import { turnAbilities, type TurnSetup } from "./turnAbilities";

const base: TurnSetup = { chat: "repo", provider: "claude", plan: false, permissions: "restricted", enforcesReadOnly: true, transportCli: false };
const of = (over: Partial<TurnSetup>) => Object.fromEntries(turnAbilities({ ...base, ...over }).map((row) => [row.id, row]));

describe("turnAbilities", () => {
  it("lists the five things in one order", () => {
    expect(turnAbilities(base).map((row) => row.id)).toEqual(["read", "edit", "run", "app", "browse"]);
  });

  it("lets a turn that may act do everything, asking for what is destructive", () => {
    const rows = of({});
    expect(Object.values(rows).map((row) => row.state)).toEqual(["yes", "yes", "yes", "yes", "yes"]);
    expect(rows.run.detail).toBe("turnCan.run.restricted");
    expect(rows.app.detail).toBe("turnCan.app.yes");
  });

  it("says a full-permission turn asks nothing", () => {
    const rows = of({ permissions: "full" });
    expect(rows.run.detail).toBe("turnCan.run.full");
    expect(rows.app.detail).toBe("turnCan.app.full");
  });

  it("makes plan mode read-only whatever the permissions say", () => {
    const rows = of({ plan: true, permissions: "full" });
    expect(rows.read.state).toBe("yes");
    expect(rows.edit).toMatchObject({ state: "no", detail: "turnCan.edit.plan" });
    expect(rows.run).toMatchObject({ state: "limited", detail: "turnCan.run.plan" });
    expect(rows.app).toMatchObject({ state: "limited", detail: "turnCan.app.queries" });
    expect(rows.browse).toMatchObject({ state: "limited", detail: "turnCan.browse.read" });
  });

  it("does not promise read-only where the engine is only asked", () => {
    expect(of({ provider: "opencode", plan: true, enforcesReadOnly: false }).edit.detail).toBe("turnCan.edit.planAsked");
  });

  it("names the repository or the workspace as what is read", () => {
    expect(of({}).read.detail).toBe("turnCan.read.repo");
    expect(of({ chat: "workspace" }).read.detail).toBe("turnCan.read.workspace");
  });

  it("gives Gemini the app's tools over ACP and only the queries on its CLI", () => {
    expect(of({ provider: "gemini", enforcesReadOnly: false }).app.state).toBe("yes");
    expect(of({ provider: "gemini", enforcesReadOnly: false, plan: true }).app).toMatchObject({ state: "limited", detail: "turnCan.app.queries" });
    expect(of({ provider: "gemini", enforcesReadOnly: false, transportCli: true }).app).toMatchObject({ state: "limited", detail: "turnCan.app.queries" });
    expect(of({ provider: "gemini", enforcesReadOnly: false, transportCli: true, plan: true }).app.state).toBe("no");
    // The file's token opens the queries alone: no page is promised from it.
    expect(of({ provider: "gemini", enforcesReadOnly: false, transportCli: true }).browse.state).toBe("no");
  });

  it("keeps a plan turn of Grok on its CLI, without the app's tools", () => {
    expect(of({ provider: "grok", plan: true }).app).toMatchObject({ state: "no", detail: "turnCan.app.no" });
    expect(of({ provider: "grok" }).app.state).toBe("yes");
  });

  it("says Gemini and Grok get passages, not tools, in a workspace chat", () => {
    for (const provider of ["gemini", "grok"]) {
      const rows = of({ chat: "workspace", provider });
      expect(rows.app).toMatchObject({ state: "limited", detail: "turnCan.app.passages" });
      expect(rows.browse.state).toBe("no");
    }
  });

  it("promises nothing of the app for an engine it does not serve", () => {
    const rows = of({ provider: "custom" });
    expect(rows.app.state).toBe("no");
    expect(rows.browse.state).toBe("no");
    expect(rows.edit.state).toBe("yes");
  });
});
