import { describe, expect, it } from "vitest";
import { argTemplate, callFileName, directTool, parseToolArgs, splitMcpArgs } from "./chatMcp";

describe("splitMcpArgs", () => {
  it("takes the server's name, then the rest", () => {
    expect(splitMcpArgs("jira  ¿qué tengo abierto?")).toEqual({ server: "jira", rest: "¿qué tengo abierto?" });
    expect(splitMcpArgs(" jira ")).toEqual({ server: "jira", rest: "" });
    expect(splitMcpArgs("")).toEqual({ server: "", rest: "" });
  });
});

describe("directTool", () => {
  const tools = ["search_issues", "get_issue"];
  it("is a direct call when the first word is one of the server's tools", () => {
    expect(directTool('search_issues query="login"', tools)).toEqual({ tool: "search_issues", args: 'query="login"' });
    expect(directTool("Get_Issue key=A-1", tools)).toEqual({ tool: "get_issue", args: "key=A-1" });
  });
  it("is a question otherwise", () => {
    expect(directTool("qué tickets tengo", tools)).toBeNull();
    expect(directTool("search issues about login", tools)).toBeNull();
  });
});

describe("parseToolArgs", () => {
  it("reads key=value pairs, quoted values and JSON values", () => {
    expect(parseToolArgs('query="broken login" limit=5 open=true labels=["bug","p1"] who=ana')).toEqual({
      ok: true,
      value: { query: "broken login", limit: 5, open: true, labels: ["bug", "p1"], who: "ana" },
    });
  });
  it("takes a JSON object as it is", () => {
    expect(parseToolArgs('{"key": "A-1"}')).toEqual({ ok: true, value: { key: "A-1" } });
    expect(parseToolArgs("")).toEqual({ ok: true, value: {} });
  });
  it("refuses a word that names no argument, and broken JSON", () => {
    expect(parseToolArgs("login")).toEqual({ ok: false, error: "login" });
    expect(parseToolArgs("limit=5 login")).toEqual({ ok: false, error: "login" });
    expect(parseToolArgs('{"key": ')).toMatchObject({ ok: false });
  });
  it("keeps an empty value and a value with = in it", () => {
    expect(parseToolArgs("query= url=a=b")).toEqual({ ok: true, value: { query: "", url: "a=b" } });
  });
});

describe("argTemplate and callFileName", () => {
  it("writes the required arguments to fill in", () => {
    expect(argTemplate([{ name: "query", required: true }, { name: "limit", required: false }, { name: "project", required: true }])).toBe("query= project=");
  });
  it("names the answer's file after the server and the tool", () => {
    expect(callFileName("my jira", "search/issues")).toBe("mcp-my-jira-search-issues.txt");
  });
});
