import { describe, expect, it } from "vitest";
import type { TranslationKey } from "../i18n/translations";
import { translations } from "../i18n/translations";
import type { ArchProposal, ArchRule, ArchRuleSet } from "../tauri/harnessCommands";
import {
  ARCH_KINDS,
  ARCH_KIND_LABEL,
  cleanRule,
  describeRule,
  emptyRule,
  formatLayers,
  formatModules,
  mergeProposal,
  parseLayers,
  parseModules,
  requestArchRules,
  ruleIssue,
  sameRules,
  splitList,
  takeArchRulesRequest,
} from "./archRules";

const t = (key: TranslationKey, params: Record<string, string | number> = {}) =>
  Object.entries(params).reduce((text, [name, value]) => text.replace(`{${name}}`, String(value)), translations.en[key]);

const rule = (change: Partial<ArchRule>): ArchRule => ({ ...emptyRule("forbid"), ...change });

describe("a rule in plain words", () => {
  it("says each kind in a sentence", () => {
    expect(describeRule(rule({ from: ["orders"], to: ["billing", "src/db/**"] }), t)).toBe("«orders» may not import from «billing», «src/db/**»");
    expect(describeRule(rule({ kind: "only", from: ["repositories"], to: ["db"] }), t)).toBe("Only «repositories» may import from «db»");
    expect(describeRule(rule({ kind: "acyclic", among: ["orders", "billing"] }), t)).toBe("No import cycles among «orders», «billing»");
    expect(describeRule(rule({ kind: "layers", layers: [["orders", "billing"], ["shared"]] }), t)).toBe(
      "Layers, top to bottom: «orders» + «billing» → «shared». A layer never imports from one above it",
    );
    for (const kind of ARCH_KINDS) expect(translations.en[ARCH_KIND_LABEL[kind]]).toBeTruthy();
  });
});

describe("the form's text fields", () => {
  it("read lists, layers and modules, and write them back the same", () => {
    expect(splitList(" orders, billing ,\n shared ,, ")).toEqual(["orders", "billing", "shared"]);
    const layers = parseLayers("orders, billing\n\n  shared \n");
    expect(layers).toEqual([["orders", "billing"], ["shared"]]);
    expect(parseLayers(formatLayers(layers))).toEqual(layers);
    const modules = parseModules("orders: src/orders/**\nbilling: src/billing/**, src/invoices/**\nno name here\n: nothing\nempty:");
    expect(modules).toEqual({ orders: ["src/orders/**"], billing: ["src/billing/**", "src/invoices/**"] });
    expect(parseModules(formatModules(modules))).toEqual(modules);
  });

  it("say what a rule lacks before it is kept", () => {
    expect(ruleIssue(rule({}), [])).toBe("hdp.arch.issueName");
    expect(ruleIssue(rule({ name: "a", from: ["x"] }), [])).toBe("hdp.arch.issueFromTo");
    expect(ruleIssue(rule({ name: "a", from: ["x"], to: ["y"] }), [rule({ name: " a " })])).toBe("hdp.arch.issueDuplicate");
    expect(ruleIssue(rule({ name: "a", kind: "acyclic", among: ["x"] }), [])).toBe("hdp.arch.issueAmong");
    expect(ruleIssue(rule({ name: "a", kind: "layers", layers: [["x"]] }), [])).toBe("hdp.arch.issueLayers");
    expect(ruleIssue(rule({ name: "a", from: ["x"], to: ["y"] }), [rule({ name: "b" })])).toBeNull();
  });

  it("send only what a rule's kind uses", () => {
    const changed = cleanRule({ ...rule({ name: " cycles ", kind: "acyclic", among: ["a", "b"], reason: " why " }), from: ["left over"], layers: [["x"]] });
    expect(changed).toEqual({ name: "cycles", kind: "acyclic", from: [], to: [], among: ["a", "b"], layers: [], reason: "why", severity: "blocking" });
    const set: ArchRuleSet = { modules: { b: ["b/**"], a: ["a/**"] }, rules: [rule({ name: "r", from: ["a"], to: ["b"] })] };
    expect(sameRules(set, { modules: { a: ["a/**"], b: ["b/**"] }, rules: [rule({ name: "r ", from: ["a"], to: ["b"] })] })).toBe(true);
    expect(sameRules(set, { ...set, rules: [rule({ name: "r", from: ["a"], to: ["b"], severity: "advisory" })] })).toBe(false);
  });
});

describe("a proposal", () => {
  const proposal: ArchProposal = {
    base: "src",
    modules: { orders: ["src/orders/**"], billing: ["src/billing/**"], shared: ["src/shared/**"] },
    uses: [["orders", "shared", 4]],
    cycles: [],
    rules: [
      { ...emptyRule("layers"), name: "layers", layers: [["orders", "billing"], ["shared"]] },
      { ...emptyRule("acyclic"), name: "no-cycles", among: ["orders", "billing"] },
    ],
  };

  it("adds only what was ticked, with a reason and the modules it names", () => {
    const current: ArchRuleSet = { modules: { orders: ["app/orders/**"] }, rules: [rule({ name: "layers", from: ["orders"], to: ["billing"] })] };
    const merged = mergeProposal(current, proposal, ["layers"], "Read off the code");
    expect(merged.rules.map((r) => [r.name, r.reason])).toEqual([
      ["layers", ""],
      ["layers-2", "Read off the code"],
    ]);
    // The person's own module keeps its paths; the ones the rule needs come along; the rest do not.
    expect(merged.modules).toEqual({ orders: ["app/orders/**"], billing: ["src/billing/**"], shared: ["src/shared/**"] });
    expect(mergeProposal(current, proposal, [], "x")).toEqual(current);
  });
});

describe("opening the editor from elsewhere", () => {
  it("is answered once, by the repository that was asked for", () => {
    requestArchRules("p1");
    expect(takeArchRulesRequest("p2")).toBe(false);
    expect(takeArchRulesRequest("p1")).toBe(true);
    expect(takeArchRulesRequest("p1")).toBe(false);
  });
});
