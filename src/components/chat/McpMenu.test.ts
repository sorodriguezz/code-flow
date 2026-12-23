import { describe, expect, it } from "vitest";
import type { McpServerView } from "../../lib/tauri/chatCommands";
import { appServersFirst } from "./McpMenu";

const server = (name: string, source: McpServerView["source"]) => ({ key: name, name, source, status: "", enabled: true, togglable: true });

describe("appServersFirst", () => {
  it("puts CodeFlow's servers first and keeps each group's order", () => {
    const list = [server("z", "user"), server("b", "app"), server("claude.ai Docs", "connector"), server("a", "app")];
    expect(appServersFirst(list).map((s) => s.name)).toEqual(["b", "a", "z", "claude.ai Docs"]);
    expect(list[0].name).toBe("z");
  });
});
