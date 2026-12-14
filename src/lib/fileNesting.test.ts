import { describe, expect, it } from "vitest";
import { DEFAULT_NESTING_PATTERNS, resolveNesting } from "./fileNesting";
import type { FileEntry } from "../types/domain";

const file = (name: string): FileEntry => ({ name, path: `/repo/env/${name}`, is_dir: false }) as FileEntry;

describe("JSON configuration nesting", () => {
  const entries = [
    ".gitignore",
    "appsettings.json",
    "appsettings.project.schema.json",
    "appsettings.schema.json",
    "dev.env.json",
    "dev.local.env.json",
    "qa.env.json",
    "README.md",
  ].map(file);
  const layout = resolveNesting(entries, DEFAULT_NESTING_PATTERNS);
  const under = (name: string) => (layout.childrenOf.get(`/repo/env/${name}`) ?? []).map((entry) => entry.name);

  it("puts the variants and schemas of appsettings.json under it", () => {
    expect(under("appsettings.json")).toEqual(["appsettings.project.schema.json", "appsettings.schema.json"]);
  });

  it("puts a local override under the environment it overrides, and nothing else", () => {
    expect(under("dev.env.json")).toEqual(["dev.local.env.json"]);
    expect(layout.parentOf.has("/repo/env/qa.env.json")).toBe(false);
  });

  it("loses no file", () => {
    const nested = [...layout.childrenOf.values()].reduce((sum, list) => sum + list.length, 0);
    expect(layout.roots.length + nested).toBe(entries.length);
  });

  it("nests a JSON file's schema but not its siblings", () => {
    const other = resolveNesting(["user.json", "user.schema.json", "user.admin.json"].map(file), DEFAULT_NESTING_PATTERNS);
    expect((other.childrenOf.get("/repo/env/user.json") ?? []).map((entry) => entry.name)).toEqual(["user.schema.json"]);
  });
});
