import { describe, expect, it } from "vitest";
import { byLevel, byState, consumersOf, reached, reachedBy, shortRev, tallyOf } from "./model";
import type { ContractChange, ContractComparison, ContractConsumer, UsageVerdict } from "../tauri/contractCommands";

const change = (level: ContractChange["level"], at: string): ContractChange => ({ level, rule: "x", at, message: "" });
const consumer = (projectName: string, at: string): ContractConsumer => ({ projectId: projectName, projectName, at, term: "t", hits: [{ path: "a.ts", line: 1, text: "" }] });
const file = (changes: ContractChange[], consumers: ContractConsumer[] = []): ContractComparison => ({
  path: "openapi.yaml",
  format: "openapi",
  base: "main",
  head: "",
  changes,
  tally: { breaking: changes.filter((c) => c.level === "breaking").length, info: changes.filter((c) => c.level === "info").length, safe: changes.filter((c) => c.level === "safe").length },
  consumers,
  affected: [],
  error: null,
  run: null,
});

describe("contract comparison", () => {
  it("reads what breaks first and leaves empty levels out", () => {
    const groups = byLevel([change("safe", "a"), change("breaking", "b"), change("safe", "c")]);
    expect(groups.map((group) => [group.level, group.changes.length])).toEqual([
      ["breaking", 1],
      ["safe", 2],
    ]);
    expect(byLevel([])).toEqual([]);
  });

  it("ties a consumer to the change that reaches it", () => {
    const consumers = [consumer("web", "DELETE /orders/{id}"), consumer("mobile", "GET /users")];
    expect(consumersOf(change("breaking", "DELETE /orders/{id}"), consumers).map((c) => c.projectName)).toEqual(["web"]);
    expect(consumersOf(change("breaking", "GET /nothing"), consumers)).toEqual([]);
  });

  it("adds up several contracts and names each repository once", () => {
    const files = [file([change("breaking", "a"), change("info", "b")], [consumer("web", "a")]), file([change("breaking", "c")], [consumer("web", "c"), consumer("mobile", "c")])];
    expect(tallyOf(files)).toEqual({ breaking: 2, info: 1, safe: 0 });
    expect(reached(files)).toEqual(["web", "mobile"]);
  });

  it("ties a request of the collection to the change that reaches it", () => {
    const removed = { ...change("breaking", "DELETE /orders/{id}"), rule: "operation.removed" };
    const affected = [{ at: "DELETE /orders/{id}", rule: "operation.removed", requests: [{ id: "r1", name: "Remove order", sent: "DELETE /orders/42", fails: true }] }];
    expect(reachedBy(removed, affected).map((request) => request.name)).toEqual(["Remove order"]);
    // The same place under another rule is another change.
    expect(reachedBy({ ...removed, rule: "operation.deprecated" }, affected)).toEqual([]);
    expect(reachedBy(removed, undefined)).toEqual([]);
  });

  it("reads a collection's requests with what stands in the way first", () => {
    const verdict = (name: string, state: UsageVerdict["state"]): UsageVerdict => ({ id: name, name, sent: "GET /orders", operation: null, state, near: false, problems: [] });
    const groups = byState([verdict("a", "satisfied"), verdict("b", "unsatisfied"), verdict("c", "satisfied"), verdict("d", "undescribed")]);
    expect(groups.map((group) => [group.state, group.requests.map((request) => request.name)])).toEqual([
      ["unsatisfied", ["b"]],
      ["undescribed", ["d"]],
      ["satisfied", ["a", "c"]],
    ]);
  });

  it("shows a commit short and a branch as it is", () => {
    expect(shortRev("0123456789abcdef0123456789abcdef01234567")).toBe("0123456");
    expect(shortRev("origin/main")).toBe("origin/main");
    expect(shortRev("")).toBe("");
  });
});
