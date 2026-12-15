import { describe, expect, it } from "vitest";
import {
  findRefs,
  goalOf,
  makeTargets,
  outputFileName,
  packageScripts,
  parseGoal,
  parsePrefix,
  prefixOf,
  refsNote,
  testCommand,
  testFailures,
  withGoal,
  type PrefixRepo,
} from "./chatPrefixes";

const one: PrefixRepo[] = [{ id: "a", name: "api", path: "/c/api" }];
const two: PrefixRepo[] = [...one, { id: "w", name: "web", path: "/c/web-app" }];

describe("parsePrefix", () => {
  it("! and & run, with the repository named first in a workspace", () => {
    expect(parsePrefix("!pnpm test", two)).toEqual({ kind: "shell", command: "pnpm test", repoId: null });
    expect(parsePrefix("![captura](shot.png) mira esto", two)).toBeNull();
    expect(prefixOf("![captura](shot.png)")).toBeNull();
    expect(parsePrefix("!web pnpm dev", two)).toEqual({ kind: "shell", command: "pnpm dev", repoId: "w" });
    expect(parsePrefix("!web-app ls", two)).toEqual({ kind: "shell", command: "ls", repoId: "w" });
    expect(parsePrefix("&pnpm dev", two)).toEqual({ kind: "background", command: "pnpm dev", repoId: null });
    // In a repository chat the first word is the command.
    expect(parsePrefix("!api status", one)).toEqual({ kind: "shell", command: "api status", repoId: null });
    expect(parsePrefix("!", two)).toBeNull();
    expect(parsePrefix("! ", two)).toBeNull();
  });
  it("+ only with a capture word, always in English", () => {
    expect(parsePrefix("+postit revisar timeout", one)).toEqual({ kind: "capture", what: "postit", text: "revisar timeout" });
    expect(parsePrefix("+Note", one)).toEqual({ kind: "capture", what: "note", text: "" });
    expect(parsePrefix("+task llamar a soporte", one)).toEqual({ kind: "capture", what: "task", text: "llamar a soporte" });
    expect(parsePrefix("+1 me gusta", one)).toBeNull();
    // The Spanish words are not commands: a message that starts with them is a message.
    expect(parsePrefix("+nota algo", one)).toBeNull();
    expect(parsePrefix("+tarea algo", one)).toBeNull();
    expect(parsePrefix("+pósit algo", one)).toBeNull();
  });
  it("? and : are questions and actions, not punctuation", () => {
    expect(parsePrefix("?qué es ECONNRESET", one)).toEqual({ kind: "ask", text: "qué es ECONNRESET" });
    expect(parsePrefix("??", one)).toBeNull();
    expect(parsePrefix(":rama release", one)).toEqual({ kind: "action", query: "rama release" });
    expect(parsePrefix(":)", one)).toBeNull();
    expect(parsePrefix("> cita", one)).toBeNull();
  });
  it("prefixOf follows the first character", () => {
    expect(prefixOf("!")).toBe("!");
    expect(prefixOf("  &x")).toBe("&");
    expect(prefixOf("??")).toBeNull();
    expect(prefixOf("> cita")).toBeNull();
  });
});

describe("refs", () => {
  it("finds PRs, work items, commits and runs, not headings or colours", () => {
    expect(findRefs("mira #482 y #AB-1931, el #a3f9c2e y #ci-1290")).toEqual([
      { token: "482", kind: "pr" },
      { token: "AB-1931", kind: "workItem" },
      { token: "a3f9c2e", kind: "commit" },
      { token: "ci-1290", kind: "run" },
    ]);
    expect(findRefs("# Título\ncolor #fff y #00ff00 y #deadbeef")).toEqual([]);
    expect(refsNote([], ["api"])).toBe("");
    expect(refsNote(findRefs("#12"), ["api"])).toContain("#12: el pull request");
  });
});

describe("goal", () => {
  it("parses a goal and its condition", () => {
    expect(parseGoal("dejar el login con SSO")).toEqual({ text: "dejar el login con SSO", check: null });
    expect(parseGoal("!pnpm test")).toEqual({ text: "Que `pnpm test` termine sin errores", check: "pnpm test" });
    expect(parseGoal("tests verdes !pnpm test --filter api")).toEqual({ text: "tests verdes", check: "pnpm test --filter api" });
    expect(parseGoal("  ")).toBeNull();
  });
  it("round-trips through pinned instructions, keeping the user's", () => {
    const pinned = withGoal("Responde en español.", { text: "tests verdes", check: "pnpm test" });
    expect(pinned.startsWith("Responde en español.")).toBe(true);
    expect(goalOf(pinned)).toEqual({ text: "tests verdes", check: "pnpm test" });
    expect(withGoal(pinned, null)).toBe("Responde en español.");
    expect(goalOf(withGoal("", { text: "SSO", check: null }))).toEqual({ text: "SSO", check: null });
  });
});

describe("scripts and tests", () => {
  it("reads package.json and Makefile", () => {
    expect(packageScripts('{"scripts":{"build":"tsc","test":"vitest run"}}', "pnpm").map((s) => s.command)).toEqual(["pnpm run build", "pnpm run test"]);
    expect(packageScripts("{", "npm")).toEqual([]);
    expect(makeTargets(".PHONY: test\nbuild:\n\tgo build\ntest: build\nX := 1\n").map((s) => s.name)).toEqual(["build", "test"]);
  });
  it("finds the test command", () => {
    expect(testCommand(packageScripts('{"scripts":{"test":"jest"}}', "yarn"), [])).toBe("yarn run test");
    expect(testCommand([], ["Cargo.toml"])).toBe("cargo test");
    expect(testCommand([], ["README.md"])).toBeNull();
  });
  it("keeps the failures of a failed run", () => {
    const out = ["ok 1", "ok 2", "ok 3", "ok 4", "ok 5", "FAIL src/a.test.ts", "  Expected: 1", "  Received: 2", ...Array.from({ length: 40 }, (_, i) => `line ${i}`)].join("\n");
    const kept = testFailures(out, 1);
    expect(kept).toContain("FAIL src/a.test.ts");
    expect(kept).toContain("line 39");
    expect(kept).not.toContain("ok 1");
  });
  it("names an output file", () => {
    expect(outputFileName("pnpm test --filter api")).toBe("salida-pnpm-test-filter-api.txt");
    expect(outputFileName("ñ")).toBe("salida-n.txt");
  });
});
