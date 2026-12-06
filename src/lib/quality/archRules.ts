/**
 * Architecture rules as a person edits them: said in plain words, read from the form's text
 * fields, and merged with what «Proponer desde el código» offers. The rules themselves and their
 * check are in Rust (`standards::architecture`); nothing here decides what breaks one.
 */
import type { TranslationKey } from "../i18n/translations";
import type { ArchProposal, ArchRule, ArchRuleKind, ArchRuleSet } from "../tauri/harnessCommands";

type Translate = (key: TranslationKey, params?: Record<string, string | number>) => string;

/** In the order the form offers them: the two a person reaches for first, then the two that take a list. */
export const ARCH_KINDS: readonly ArchRuleKind[] = ["forbid", "only", "layers", "acyclic"];

export const ARCH_KIND_LABEL: Record<ArchRuleKind, TranslationKey> = {
  forbid: "hdp.arch.kindForbid",
  only: "hdp.arch.kindOnly",
  layers: "hdp.arch.kindLayers",
  acyclic: "hdp.arch.kindAcyclic",
};

export function emptyRule(kind: ArchRuleKind): ArchRule {
  return { name: "", kind, from: [], to: [], among: [], layers: [], reason: "", severity: "blocking" };
}

/** `orders, billing` or one per line → the list. */
export function splitList(text: string): string[] {
  return text
    .split(/[,\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export const joinList = (items: readonly string[]) => items.join(", ");

/** One layer per line, top first; modules side by side on a line are separated by commas. */
export function parseLayers(text: string): string[][] {
  return text
    .split("\n")
    .map((line) => splitList(line))
    .filter((layer) => layer.length > 0);
}

export const formatLayers = (layers: readonly (readonly string[])[]) => layers.map((layer) => joinList(layer)).join("\n");

/** `name: glob, glob` per line → the modules. A line without a name is dropped. */
export function parseModules(text: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const line of text.split("\n")) {
    const at = line.indexOf(":");
    if (at < 1) continue;
    const name = line.slice(0, at).trim();
    const globs = splitList(line.slice(at + 1));
    if (name && globs.length) out[name] = globs;
  }
  return out;
}

export const formatModules = (modules: Record<string, string[]>) =>
  Object.keys(modules)
    .sort()
    .map((name) => `${name}: ${joinList(modules[name])}`)
    .join("\n");

const quoted = (items: readonly string[]) => items.map((item) => `«${item}»`).join(", ");

/** A rule in one sentence, the way it is listed. */
export function describeRule(rule: ArchRule, t: Translate): string {
  if (rule.kind === "forbid") return t("hdp.arch.sayForbid", { from: quoted(rule.from), to: quoted(rule.to) });
  if (rule.kind === "only") return t("hdp.arch.sayOnly", { from: quoted(rule.from), to: quoted(rule.to) });
  if (rule.kind === "acyclic") return t("hdp.arch.sayAcyclic", { among: quoted(rule.among) });
  return t("hdp.arch.sayLayers", { layers: rule.layers.map((layer) => layer.map((item) => `«${item}»`).join(" + ")).join(" → ") });
}

/** What a rule still lacks before it can be kept, or `null`. The backend validates the rest (globs). */
export function ruleIssue(rule: ArchRule, others: readonly ArchRule[]): TranslationKey | null {
  const name = rule.name.trim();
  if (!name) return "hdp.arch.issueName";
  if (others.some((other) => other.name.trim() === name)) return "hdp.arch.issueDuplicate";
  if ((rule.kind === "forbid" || rule.kind === "only") && (rule.from.length === 0 || rule.to.length === 0)) return "hdp.arch.issueFromTo";
  if (rule.kind === "acyclic" && rule.among.length < 2) return "hdp.arch.issueAmong";
  if (rule.kind === "layers" && rule.layers.length < 2) return "hdp.arch.issueLayers";
  return null;
}

/** The rule with only the fields its kind uses, trimmed — what is sent to be checked or saved. */
export function cleanRule(rule: ArchRule): ArchRule {
  const pair = rule.kind === "forbid" || rule.kind === "only";
  return {
    name: rule.name.trim(),
    kind: rule.kind,
    from: pair ? rule.from : [],
    to: pair ? rule.to : [],
    among: rule.kind === "acyclic" ? rule.among : [],
    layers: rule.kind === "layers" ? rule.layers : [],
    reason: rule.reason.trim(),
    severity: rule.severity === "advisory" ? "advisory" : "blocking",
  };
}

export function cleanRuleSet(set: ArchRuleSet): ArchRuleSet {
  const modules: Record<string, string[]> = {};
  for (const name of Object.keys(set.modules).sort()) modules[name] = set.modules[name];
  return { modules, rules: set.rules.map(cleanRule) };
}

/** Whether two sets say the same — what decides if there is anything to save. */
export const sameRules = (a: ArchRuleSet, b: ArchRuleSet) => JSON.stringify(cleanRuleSet(a)) === JSON.stringify(cleanRuleSet(b));

/** The module names and paths a rule mentions. */
export function mentions(rule: ArchRule): string[] {
  return [...rule.from, ...rule.to, ...rule.among, ...rule.layers.flat()];
}

/**
 * The current rules plus the proposed ones the person ticked (`accepted`, by name). A proposed
 * rule gets `reason`, a name no rule already has, and the modules it mentions come along — one
 * the person already named keeps the paths they gave it.
 */
export function mergeProposal(current: ArchRuleSet, proposal: ArchProposal, accepted: readonly string[], reason: string): ArchRuleSet {
  const modules = { ...current.modules };
  const rules = [...current.rules];
  for (const proposed of proposal.rules) {
    if (!accepted.includes(proposed.name)) continue;
    let name = proposed.name;
    for (let n = 2; rules.some((rule) => rule.name === name); n += 1) name = `${proposed.name}-${n}`;
    rules.push({ ...proposed, name, reason: proposed.reason || reason });
    for (const module of mentions(proposed)) {
      if (!(module in modules) && proposal.modules[module]) modules[module] = proposal.modules[module];
    }
  }
  return { modules, rules };
}

let wanted: string | null = null;

/** Asks the standards pane to open on a repository's rules: the Arquitectura app's «Reglas de este
 *  repositorio» leads to the same editor instead of having one of its own. */
export function requestArchRules(projectId: string) {
  wanted = projectId;
}

/** Whether `projectId`'s rules were asked for; the request is spent by the answer «yes». */
export function takeArchRulesRequest(projectId: string): boolean {
  if (wanted !== projectId) return false;
  wanted = null;
  return true;
}
