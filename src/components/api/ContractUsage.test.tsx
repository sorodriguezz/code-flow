import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ContractCollectionCheck, ContractComparison, UsageVerdict } from "../../lib/tauri/contractCommands";

/**
 * A contract read against a collection, as the dialog shows it: what does not satisfy it and what
 * it does not describe are open, what is fine is folded, and the operations nobody exercises are
 * named. And in a comparison, a breaking change names the requests of the collection it reaches.
 */

vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => null }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {}, emit: async () => {} }));

const { ContractUsage } = await import("./ContractUsage");
const { ContractChanges } = await import("./ContractChanges");

const verdict = (patch: Partial<UsageVerdict>): UsageVerdict => ({ id: patch.name ?? "r", name: "Request", sent: "GET /orders", operation: "GET /orders", state: "satisfied", near: false, problems: [], ...patch });

const check = (patch: Partial<ContractCollectionCheck["usage"]> = {}, run: ContractCollectionCheck["run"] = null): ContractCollectionCheck => ({
  path: "openapi.yaml",
  format: "openapi",
  from: "",
  run,
  usage: {
    operations: 4,
    exercised: 2,
    unused: ["DELETE /orders/{id}", "GET /orders/export"],
    requests: [
      verdict({ name: "List orders" }),
      verdict({ name: "Create order", sent: "POST /orders", operation: "POST /orders", state: "unsatisfied", problems: [{ rule: "property.missing", at: "POST /orders · body · customer", message: "missing: the contract requires it" }] }),
      verdict({ name: "List invoices", sent: "GET /invoices", operation: null, state: "undescribed", problems: [{ rule: "operation.unknown", at: "", message: "the contract does not describe this address" }] }),
    ],
    ...patch,
  },
});

describe("ContractUsage", () => {
  it("opens what stands in the way, folds what is fine and names what nobody exercises", () => {
    const html = renderToStaticMarkup(<ContractUsage check={check()} />);
    expect(html).toContain("2 of 4 operations");
    expect(html).toContain("Create order");
    expect(html).toContain("POST /orders · body · customer");
    expect(html).toContain("the contract does not describe this address");
    expect(html).toContain("DELETE /orders/{id}");
    // A request that satisfies the contract is counted, and listed only when its group is opened.
    expect(html).toContain("1 satisfying it");
    expect(html).not.toContain("List orders");
    // A paste belongs to no repository: said, rather than leaving the missing run unexplained.
    expect(html).toContain("Not kept in «Commit status»");
  });

  it("says when every operation has a request", () => {
    const html = renderToStaticMarkup(<ContractUsage check={check({ exercised: 4, unused: [], requests: [verdict({ name: "List orders" })] })} />);
    expect(html).toContain("Every operation of the contract has at least one request.");
    expect(html).toContain("4 of 4 operations");
  });
});

describe("ContractChanges with a collection", () => {
  it("names the requests a breaking change reaches", () => {
    const comparison: ContractComparison = {
      path: "openapi.yaml",
      format: "openapi",
      base: "main",
      head: "",
      changes: [
        { level: "breaking", rule: "operation.removed", at: "DELETE /orders/{id}", message: "the operation was removed" },
        { level: "breaking", rule: "property.removed", at: "GET /orders · response 200 · note", message: "the property is no longer in the response" },
      ],
      tally: { breaking: 2, info: 0, safe: 0 },
      consumers: [],
      affected: [
        { at: "DELETE /orders/{id}", rule: "operation.removed", requests: [{ id: "r1", name: "Remove order", sent: "DELETE /orders/42", fails: true }] },
        { at: "GET /orders · response 200 · note", rule: "property.removed", requests: [{ id: "r2", name: "List orders", sent: "GET /orders", fails: false }] },
      ],
      error: null,
      run: null,
    };
    const html = renderToStaticMarkup(<ContractChanges comparison={comparison} />);
    expect(html).toContain("Requests of the collection it reaches");
    expect(html).toContain("Remove order");
    expect(html).toContain("stops satisfying it");
    expect(html).toContain("List orders");
    expect(html).toContain("uses it");
  });
});
