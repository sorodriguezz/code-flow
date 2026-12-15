import { describe, expect, it } from "vitest";
import { commandsOf, isRunnableFence, pickRunRepo, type RunRepo } from "./chatCodeRun";

const repos: RunRepo[] = [
  { id: "a", name: "Ledger", path: "/code/ledger" },
  { id: "b", name: "billing-core", path: "/code/billing-core" },
];

describe("isRunnableFence", () => {
  it("takes shells and nothing else", () => {
    expect(isRunnableFence("bash")).toBe(true);
    expect(isRunnableFence("ZSH")).toBe(true);
    expect(isRunnableFence("console")).toBe(true);
    expect(isRunnableFence("json")).toBe(false);
    expect(isRunnableFence(null)).toBe(false);
  });
});

describe("commandsOf", () => {
  it("runs a console block's prompt lines only", () => {
    expect(commandsOf("console", "$ pnpm test\nok 12 tests\n$ echo hi\nhi")).toBe("pnpm test\necho hi");
  });
  it("drops a $ every line wears", () => {
    expect(commandsOf("bash", "$ cd web\n$ pnpm dev\n")).toBe("cd web\npnpm dev");
  });
  it("keeps the block as is otherwise, continuations included", () => {
    const block = 'docker run --rm \\\n  -e A="$(az account get-access-token)" ledger\necho $?\n';
    expect(commandsOf("bash", block)).toBe(block.trim());
  });
});

describe("pickRunRepo", () => {
  it("the only candidate", () => {
    expect(pickRunRepo([repos[0]], "ls", "")).toBe("a");
  });
  it("the folder the block cds into", () => {
    expect(pickRunRepo(repos, "cd ../billing-core && pnpm i", "")).toBe("b");
  });
  it("the repository the text before it names last", () => {
    expect(pickRunRepo(repos, "pnpm docker:build", "Compara con billing-core. Cada corrida se lanza desde la carpeta de Ledger:")).toBe("a");
  });
  it("by folder name too, and not inside a longer word", () => {
    expect(pickRunRepo(repos, "ls", "en ledger")).toBe("a");
    expect(pickRunRepo(repos, "ls", "billing-core-old")).toBeNull();
  });
  it("the fallback when nothing is named, and null when there is none", () => {
    expect(pickRunRepo(repos, "ls", "nada", "b")).toBe("b");
    expect(pickRunRepo(repos, "ls", "nada")).toBeNull();
    expect(pickRunRepo([], "ls", "", "z")).toBe("z");
  });
});
