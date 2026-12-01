import { describe, expect, it } from "vitest";
import { formatAgentLogLine, repeatsStatus, trackSubagents } from "./agentLog";

/** Lines from `claude -p /compact --output-format stream-json --verbose` on 2.1.266, trimmed. */
const COMPACTING = `{"type":"system","subtype":"status","status":"compacting","session_id":"cf5e83bd"}`;
const COMPACTED = `{"type":"system","subtype":"status","status":null,"compact_result":"success","session_id":"cf5e83bd"}`;
const HOOK = `{"type":"system","subtype":"hook_started","hook_name":"SessionStart:resume","session_id":"cf5e83bd"}`;

function boundary(pre: number, post: number): string {
  return JSON.stringify({
    type: "system",
    subtype: "compact_boundary",
    compact_metadata: { trigger: "manual", pre_tokens: pre, post_tokens: post },
  });
}

describe("formatAgentLogLine — compaction", () => {
  it("says the conversation is being compacted, once per status", () => {
    const line = formatAgentLogLine(COMPACTING);
    expect(line).toMatch(/^· /);
    expect(repeatsStatus(line ?? undefined, formatAgentLogLine(COMPACTING) ?? "")).toBe(true);
  });

  it("keeps hooks and the bare status change out of the log", () => {
    expect(formatAgentLogLine(HOOK)).toBeNull();
    expect(formatAgentLogLine(COMPACTED)).toBeNull();
  });

  it("gives the shrink as a percentage only when the context really shrank", () => {
    const shrunk = formatAgentLogLine(boundary(152_000, 9_100)) ?? "";
    expect(shrunk).toContain("94");
    const grew = formatAgentLogLine(boundary(292, 808)) ?? "";
    expect(grew).toMatch(/^· /);
    expect(grew).not.toMatch(/\d/);
  });

  it("never folds what the model or a tool said, however often it repeats", () => {
    expect(repeatsStatus("⏵ Bash: npm test", "⏵ Bash: npm test")).toBe(false);
    expect(repeatsStatus("· claude-opus-4-8", "· claude-haiku-4-5")).toBe(false);
  });
});

/** Lines Claude Code 2.1.266 printed around a background `Task`, captured against a fake API. */
const STARTED = `{"type":"system","subtype":"task_started","task_id":"a2d4","tool_use_id":"toolu_task1","description":"Revisar archivos","subagent_type":"general-purpose","is_backgrounded":true}`;
const PROGRESS = `{"type":"system","subtype":"task_progress","task_id":"a2d4","tool_use_id":"toolu_task1","description":"Running eco","last_tool_name":"Bash"}`;
const SUB_STEP = `{"type":"assistant","message":{"content":[{"type":"tool_use","id":"toolu_sub1","name":"Bash","input":{"command":"echo hola"}}]},"parent_tool_use_id":"toolu_task1"}`;
const DONE = `{"type":"system","subtype":"task_notification","task_id":"a2d4","tool_use_id":"toolu_task1","status":"completed","summary":"listo"}`;

describe("sub-agents", () => {
  it("are open from their start to their notification, with the step they reported last", () => {
    let open = trackSubagents({}, STARTED);
    expect(open).toEqual({ a2d4: { description: "Revisar archivos", progress: null } });
    open = trackSubagents(open, PROGRESS);
    expect(open.a2d4.progress).toBe("Running eco");
    expect(trackSubagents(open, SUB_STEP)).toBe(open);
    expect(trackSubagents(open, DONE)).toEqual({});
  });

  it("returns the same object for a line that says nothing about them", () => {
    const open = {};
    expect(trackSubagents(open, COMPACTING)).toBe(open);
    expect(trackSubagents(open, "plain text")).toBe(open);
  });

  it("show in the log as started and done, their own steps marked", () => {
    expect(formatAgentLogLine(STARTED)).toMatch(/^· .*Revisar archivos/);
    expect(formatAgentLogLine(PROGRESS)).toBeNull();
    expect(formatAgentLogLine(SUB_STEP)).toBe("↳ ⏵ Bash: echo hola");
    expect(formatAgentLogLine(DONE)).toMatch(/^· /);
  });
});

/** Lines Claude Code 2.1.312 printed around a `run_in_background` shell, trimmed. */
const SHELL_LISTED = `{"type":"system","subtype":"background_tasks_changed","tasks":[{"task_id":"b78","task_type":"local_bash","description":"Run tests"}]}`;
const SHELL_STARTED = `{"type":"system","subtype":"task_started","task_id":"b78","tool_use_id":"toolu_01","description":"Run tests","is_backgrounded":true,"task_type":"local_bash"}`;
const SHELL_DONE = `{"type":"system","subtype":"task_notification","task_id":"b78","tool_use_id":"toolu_01","status":"completed","summary":"Background command \\"Run tests\\" completed (exit code 0)"}`;
const NOTHING_LISTED = `{"type":"system","subtype":"background_tasks_changed","tasks":[]}`;

describe("background shells", () => {
  it("are open from their start until the CLI says they ended, and are not sub-agents", () => {
    let open = trackSubagents({}, SHELL_LISTED);
    expect(open).toEqual({ b78: { description: "Run tests", progress: null, background: true } });
    expect(trackSubagents(open, SHELL_STARTED)).toEqual(open);
    expect(trackSubagents(open, SHELL_DONE)).toEqual({});
    open = trackSubagents({}, SHELL_STARTED);
    expect(trackSubagents(open, NOTHING_LISTED)).toEqual({});
  });

  it("leave the CLI's list alone when it names nothing new", () => {
    const open = trackSubagents({}, SHELL_LISTED);
    expect(trackSubagents(open, SHELL_LISTED)).toBe(open);
  });

  it("do not close a sub-agent when the list of shells changes", () => {
    const open = trackSubagents({}, STARTED);
    expect(trackSubagents(open, NOTHING_LISTED)).toBe(open);
  });

  it("show in the log as their own kind of task", () => {
    expect(formatAgentLogLine(SHELL_STARTED)).toMatch(/^· .*Run tests/);
    expect(formatAgentLogLine(SHELL_DONE)).toMatch(/^· /);
    expect(formatAgentLogLine(SHELL_DONE)).not.toBe(formatAgentLogLine(DONE));
  });
});

describe("CodeFlow's own engine", () => {
  const line = (event: Record<string, unknown>) => formatAgentLogLine(JSON.stringify({ type: "codeflow", ...event }));

  it("draws its tools under the names the run card already reads", () => {
    expect(line({ event: "tool", tool: "read_file", arg: "src/cart.js", ok: true })).toBe("⏵ Read: src/cart.js");
    expect(line({ event: "tool", tool: "edit_file", arg: "src/cart.js", ok: true })).toBe("⏵ Edit: src/cart.js");
    expect(line({ event: "tool", tool: "search", arg: "total", ok: true })).toBe("⏵ Grep: total");
    expect(line({ event: "tool", tool: "run_command", arg: "npm test", ok: true })).toBe("⏵ Bash: npm test");
  });

  it("reads the repository map's lookups as searches and listings, and says the map once", () => {
    expect(line({ event: "tool", tool: "find_symbol", arg: "applyDiscount", ok: true })).toBe("⏵ Grep: applyDiscount");
    expect(line({ event: "tool", tool: "find_usages", arg: "cartTotal", ok: true })).toBe("⏵ Grep: cartTotal");
    expect(line({ event: "tool", tool: "outline", arg: "src/cart.js", ok: true })).toBe("⏵ LS: src/cart.js");
    expect(line({ event: "map", files: 23, symbols: 30, parsed: 23, ms: 3 })).toMatch(/^· .*23.*3 ms$/);
  });

  it("keeps a failed call's reason off the path, on a line of its own", () => {
    expect(line({ event: "tool", tool: "edit_file", arg: "a.ts", ok: false, detail: "old_text was not found" })).toBe(
      "⏵ Edit: a.ts\n· old_text was not found",
    );
  });

  it("shows the model as the banner and its words as text", () => {
    expect(line({ event: "start", model: "qwen2.5-coder:7b" })).toBe("· qwen2.5-coder:7b");
    expect(line({ event: "text", text: "Voy a leer el archivo." })).toBe("Voy a leer el archivo.");
    expect(line({ event: "unknown" })).toBeNull();
  });
});

describe("formatAgentLogLine — the agent's plan", () => {
  const todoCall = JSON.stringify({
    type: "assistant",
    message: { content: [{ type: "tool_use", name: "TodoWrite", input: { todos: [{ content: "Fix it", status: "in_progress" }, { content: "Test it", status: "pending" }] } }] },
  });

  it("keeps the whole plan on a line of its own beside the tool's step", () => {
    const text = formatAgentLogLine(todoCall) ?? "";
    const lines = text.split("\n");
    expect(lines[0]).toMatch(/^⏵ TodoWrite/);
    expect(lines[1]).toBe('≡ [{"text":"Fix it","status":"active"},{"text":"Test it","status":"pending"}]');
  });

  it("a TodoWrite with nothing usable is only its step", () => {
    const empty = JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "TodoWrite", input: { todos: [] } }] } });
    expect((formatAgentLogLine(empty) ?? "").split("\n")).toHaveLength(1);
  });
});

/** A stream-json event the backend cut at its 2000-character line limit was shown as raw JSON in the
 * PR review's progress (2026-11-30): it is read off the fragment instead. */
describe("an event line cut at the line limit", () => {
  const cut = (event: object) => `${JSON.stringify(event).slice(0, 2000)}…`;

  it("says the model of a cut init, and nothing when the model was cut off too", () => {
    const tools = Array.from({ length: 400 }, (_, i) => `mcp__server__tool_${i}`);
    expect(formatAgentLogLine(cut({ type: "system", subtype: "init", model: "claude-sonnet-5", cwd: "/r", tools }))).toBe("· claude-sonnet-5");
    expect(formatAgentLogLine(cut({ type: "system", subtype: "init", cwd: "/r", tools, model: "claude-sonnet-5" }))).toBeNull();
  });

  it("keeps the prose of a cut assistant turn and hides other cut events", () => {
    const long = "Reviso el contrato del carrito. ".repeat(100);
    expect(formatAgentLogLine(cut({ type: "assistant", message: { content: [{ type: "text", text: long }] } }))).toMatch(/^Reviso el contrato del carrito\./);
    expect(formatAgentLogLine(cut({ type: "user", message: { content: [{ type: "tool_result", content: long }] } }))).toBeNull();
  });

  it("still shows plain text that merely starts with a brace", () => {
    expect(formatAgentLogLine("{ not json at all")).toBe("{ not json at all");
  });
});
