#!/usr/bin/env node
// Static check of HDP standards. The rules live in unit-contract.json and operations.json, which the
// Rust parser reads too (standards/contract.rs, standards/rules.rs); a conformance test runs both on
// the same variants and compares the rule hashes.
// Usage: node validate-units.mjs [id ...]        (no ids: every unit with "## Procedimiento" or with rules, and the library checks)
//        node validate-units.mjs --file <path>   (one standard file, exit 1 when invalid)
//        node validate-units.mjs --hash <path>   (the content hash of each rule of one file, as JSON)
//        node validate-units.mjs --inventory     (the rule inventory and coverage, as Markdown)
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.join(here, 'library');
const contract = JSON.parse(fs.readFileSync(path.join(here, 'unit-contract.json'), 'utf8'));
const operations = new Set(Object.keys(JSON.parse(fs.readFileSync(path.join(here, 'operations.json'), 'utf8'))));
const rulesContract = contract.rules;
const idPattern = new RegExp(rulesContract.idPattern);
const RULE_KEYS = new Set(['id', 'version', 'severity', 'authority', 'statement', 'rationale', 'applies', 'exceptions', 'related', 'supersedes', 'conflicts', 'verification', 'sources', 'status', 'review']);
const REVIEW_KEYS = new Set(['reviewed_at', 'basis', 'outcome', 'note']);
const APPLIES_KEYS = new Set(['all', 'any', 'none']);
const EXCEPTION_KEYS = new Set(['id', 'when', 'requires']);
const VERIFICATION_KEYS = new Set(['mode', 'verifiers', 'coverage']);
const SOURCE_KEYS = new Set(['url', 'title', 'kind', 'claim', 'version', 'reviewed_at', 'status']);
const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;
const REQUIREMENT_PART = /^\s*(=|>=|<=|>|<|~|\^)?\s*\d+(\.\d+){0,2}(-[0-9A-Za-z.-]+)?\s*$|^\s*\*\s*$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const chars = (text) => [...(text || '').trim()].length;
const unknownKeys = (object, allowed) => Object.keys(object || {}).filter((key) => !allowed.has(key));

function conditionProblem(text) {
  const condition = String(text).trim();
  if (rulesContract.conditionLiterals.includes(condition)) return null;
  if (condition.startsWith('stack:')) return condition.slice(6).trim() ? null : `condition «${condition}» is not one of stack:, package:, file:, operation: or signals`;
  if (condition.startsWith('file:')) return condition.slice(5).trim() ? null : `condition «${condition}» is not one of stack:, package:, file:, operation: or signals`;
  if (condition.startsWith('operation:')) return operations.has(condition.slice(10).trim()) ? null : `condition «${condition}» names an unknown operation`;
  if (condition.startsWith('package:')) {
    const at = condition.indexOf('@', 8);
    if (at < 0) return `condition «${condition}» needs package:<name>@<semver range>`;
    const name = condition.slice(8, at).trim();
    const parts = condition.slice(at + 1).split(',');
    return name && parts.every((part) => REQUIREMENT_PART.test(part)) ? null : `condition «${condition}» needs a package name and a valid SemVer range`;
  }
  return `condition «${condition}» is not one of stack:, package:, file:, operation: or signals`;
}

function sourceProblems(id, source) {
  const problems = [];
  if (!source.title?.trim() || !source.claim?.trim()) problems.push(`${id}: a source needs a title and the claim it supports`);
  const own = source.kind === 'codeflow';
  const hasUrl = /^https?:\/\//.test(source.url || '');
  if (!own && !hasUrl) problems.push(`${id}: an external source needs an http(s) url`);
  if (own && source.status !== 'policy') problems.push(`${id}: a CodeFlow source is policy, not a verified reference`);
  if (!own && source.status === 'policy') problems.push(`${id}: only a CodeFlow source has policy status`);
  if (source.status === 'verified' && !DATE.test(source.reviewed_at || '')) problems.push(`${id}: a verified source needs reviewed_at as YYYY-MM-DD`);
  return problems;
}

export function ruleProblems(rule) {
  const problems = [];
  const id = rule?.id ?? '?';
  for (const key of unknownKeys(rule, RULE_KEYS)) problems.push(`${id}: unknown field ${key}`);
  if (!idPattern.test(id)) problems.push(`rule id «${id}» must match ${rulesContract.idPattern}`);
  if (!SEMVER.test(rule.version || '')) problems.push(`${id}: version «${rule.version}» is not SemVer`);
  if (!rulesContract.severities.includes(rule.severity)) problems.push(`${id}: unknown severity ${rule.severity}`);
  if (!rulesContract.authorities.includes(rule.authority)) problems.push(`${id}: unknown authority ${rule.authority}`);
  const statement = chars(rule.statement);
  if (!statement || statement > rulesContract.statementMaxChars) problems.push(`${id}: statement is ${statement} chars (1..${rulesContract.statementMaxChars})`);
  const rationale = chars(rule.rationale);
  if (!rationale || rationale > rulesContract.rationaleMaxChars) problems.push(`${id}: rationale is ${rationale} chars (1..${rulesContract.rationaleMaxChars})`);
  const mandatory = rulesContract.mandatorySeverities.includes(rule.severity);
  const fits = mandatory ? rulesContract.mandatoryAuthorities.includes(rule.authority) : rulesContract.advisoryAuthorities.includes(rule.authority);
  if (!fits) problems.push(`${id}: a ${rule.severity} rule cannot have ${rule.authority} authority`);
  const applies = rule.applies || {};
  for (const key of unknownKeys(applies, APPLIES_KEYS)) problems.push(`${id}: unknown applies field ${key}`);
  for (const condition of [...(applies.all || []), ...(applies.any || []), ...(applies.none || [])]) {
    const problem = conditionProblem(condition);
    if (problem) problems.push(`${id}: ${problem}`);
  }
  const seen = new Set();
  for (const exception of rule.exceptions || []) {
    for (const key of unknownKeys(exception, EXCEPTION_KEYS)) problems.push(`${id}: unknown exception field ${key}`);
    if (!exception.id?.trim() || !exception.when?.trim() || !exception.requires?.trim()) problems.push(`${id}: an exception needs id, when and requires`);
    if (seen.has(exception.id)) problems.push(`${id}: exception «${exception.id}» repeats`);
    seen.add(exception.id);
  }
  const verification = rule.verification;
  if (!verification) problems.push(`${id}: missing verification`);
  else {
    for (const key of unknownKeys(verification, VERIFICATION_KEYS)) problems.push(`${id}: unknown verification field ${key}`);
    if (!rulesContract.verificationModes.includes(verification.mode)) problems.push(`${id}: unknown verification mode ${verification.mode}`);
    if (!rulesContract.coverages.includes(verification.coverage)) problems.push(`${id}: unknown coverage ${verification.coverage}`);
    for (const verifier of verification.verifiers || []) if (!contract.verifiers[verifier]) problems.push(`${id}: verifier «${verifier}» is not in the contract`);
  }
  if (!rule.sources?.length) problems.push(`${id}: at least one source`);
  for (const source of rule.sources || []) {
    for (const key of unknownKeys(source, SOURCE_KEYS)) problems.push(`${id}: unknown source field ${key}`);
    if (!rulesContract.sourceKinds.includes(source.kind)) problems.push(`${id}: unknown source kind ${source.kind}`);
    if (!rulesContract.sourceStatuses.includes(source.status)) problems.push(`${id}: unknown source status ${source.status}`);
    problems.push(...sourceProblems(id, source));
  }
  const related = [...(rule.related || []), ...(rule.supersedes || []), ...(rule.conflicts || [])];
  if (related.includes(id)) problems.push(`${id}: a rule cannot relate to itself`);
  problems.push(...reviewProblems(rule, id, mandatory));
  return problems;
}

function reviewProblems(rule, id, mandatory) {
  const problems = [];
  const status = rule.status ?? rulesContract.hashedWhenNotDefault.status;
  if (!rulesContract.statuses.includes(status)) problems.push(`${id}: unknown status ${status}`);
  const suspended = status === rulesContract.suspendedStatus;
  const review = rule.review;
  if (!review) {
    if (suspended) problems.push(`${id}: a suspended rule needs a review that says why`);
    return problems;
  }
  for (const key of unknownKeys(review, REVIEW_KEYS)) problems.push(`${id}: unknown review field ${key}`);
  if (!rulesContract.reviewBases.includes(review.basis)) problems.push(`${id}: unknown review basis ${review.basis}`);
  if (!rulesContract.reviewOutcomes.includes(review.outcome)) problems.push(`${id}: unknown review outcome ${review.outcome}`);
  if (!DATE.test(review.reviewed_at || '')) problems.push(`${id}: review reviewed_at must be YYYY-MM-DD`);
  const note = chars(review.note);
  if (!note || note > rulesContract.reviewNoteMaxChars) problems.push(`${id}: review note is ${note} chars (1..${rulesContract.reviewNoteMaxChars})`);
  if (suspended !== (review.outcome === rulesContract.suspendedOutcome)) problems.push(`${id}: status suspended and review outcome suspended go together`);
  if (review.basis === rulesContract.incorrectBasis && !suspended) problems.push(`${id}: a rule reviewed as incorrect must be suspended`);
  const critical = mandatory && rulesContract.criticalAuthorities.includes(rule.authority);
  if (review.basis === rulesContract.unprovenBasis && critical && !suspended) problems.push(`${id}: an unverified technical claim cannot be a ${rule.severity.replace('_', ' ')} of ${rule.authority} authority`);
  const verified = (rule.sources || []).some((source) => source.status === 'verified');
  if (review.basis === rulesContract.verifiedBasis && !verified) problems.push(`${id}: review basis verified-source needs a verified source`);
  return problems;
}

export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}

export function contentHash(rule) {
  const applies = rule.applies || {};
  const normative = {
    id: rule.id,
    version: rule.version,
    severity: rule.severity,
    authority: rule.authority,
    statement: rule.statement,
    applies: { all: applies.all || [], any: applies.any || [], none: applies.none || [] },
    exceptions: (rule.exceptions || []).map((exception) => ({ id: exception.id, when: exception.when, requires: exception.requires })),
    supersedes: rule.supersedes || [],
    conflicts: rule.conflicts || [],
  };
  for (const [field, fallback] of Object.entries(rulesContract.hashedWhenNotDefault)) {
    if (rule[field] !== undefined && rule[field] !== fallback) normative[field] = rule[field];
  }
  return crypto.createHash('sha256').update(canonical(normative)).digest('hex');
}

function frontOf(text) {
  const m = text.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!m) return null;
  let meta;
  try { meta = YAML.parse(m[1]); } catch (error) { return { error: String(error.message || error) }; }
  return { front: m[1], meta: meta || {}, body: m[2].trim() };
}

function unitProblems(front, body, expectedId) {
  const problems = [];
  const id = (front.match(/^id: (.+)$/m) || [])[1];
  if (expectedId && id !== expectedId) problems.push('id differs from the file name');
  for (const key of ['title:', 'description:', 'applies:', 'files:', 'origin:', 'unit:', '  domain:', '  version:', '  signals:', '  invariant:', '  sources:', '  reviewed_at:']) if (!front.includes(`\n${key}`) && !front.startsWith(key)) problems.push(`missing ${key.trim()}`);
  const invariant = (front.match(/^ {2}invariant: (.*)$/m) || [])[1] || '';
  if (!invariant || [...invariant].length > contract.invariantMaxChars) problems.push(`invariant length ${[...invariant].length} (1..${contract.invariantMaxChars})`);
  const version = (front.match(/^ {2}version: "(.*)"$/m) || [])[1] || '';
  if (!/^\d+\.\d+\.\d+$/.test(version)) problems.push('version is not SemVer');
  if (!/^ {2}reviewed_at: "\d{4}-\d{2}-\d{2}"$/m.test(front)) problems.push('reviewed_at must be "YYYY-MM-DD"');
  const signalLines = front.split('\n').filter((l) => /^ {4}- \[/.test(l));
  if (signalLines.length < contract.minSignalGroups) problems.push(`at least ${contract.minSignalGroups} signal groups`);
  const unitBlock = front.split(/\nrules:\n/)[0];
  const sources = unitBlock.match(/https?:\/\/[^"\s\]]+/g) || [];
  if (!sources.length) problems.push('no source URL');
  const headings = [...body.matchAll(/^## (.+)$/gm)].map((x) => x[1].trim());
  for (const h of contract.requiredSections) if (!headings.includes(h)) problems.push(`missing section "## ${h}"`);
  if ([...body].length > contract.bodyMaxChars) problems.push(`body ${[...body].length} chars (max ${contract.bodyMaxChars})`);
  for (const h of contract.codeSections) {
    const section = (body.split(new RegExp(`^## ${h}$`, 'm'))[1] || '').split(/^## /m)[0];
    if (!section.includes('```')) problems.push(`"${h}" has no code block`);
    const lines = (section.match(/```[\s\S]*?```/g) || []).join('\n').split('\n').length;
    if (lines > contract.codeMaxLines) problems.push(`"${h}" code is ${lines} lines (max ${contract.codeMaxLines})`);
  }
  return problems;
}

export const isProcedural = (text) => text.includes(`\n${contract.procedureMarker}`);

export function problemsOf(text, expectedId) {
  const parsed = frontOf(text);
  if (!parsed) return ['no front matter'];
  if (parsed.error) return [`front matter: ${parsed.error}`];
  const { front, meta, body } = parsed;
  const problems = [];
  if (meta.unit && isProcedural(text)) problems.push(...unitProblems(front, body, expectedId));
  else if (expectedId && meta.id !== expectedId) problems.push('id differs from the file name');
  const rules = meta.rules || [];
  if (!Array.isArray(rules)) return [...problems, 'rules must be a list'];
  if (rules.length > rulesContract.maxRulesPerStandard) problems.push(`a standard holds at most ${rulesContract.maxRulesPerStandard} rules`);
  const ids = new Set();
  for (const rule of rules) {
    problems.push(...ruleProblems(rule));
    if (ids.has(rule.id)) problems.push(`rule id «${rule.id}» repeats in this standard`);
    ids.add(rule.id);
  }
  return problems;
}

export function libraryProblems(standards) {
  const errors = [];
  const owners = new Map();
  for (const { id, meta } of standards) {
    const rules = meta.rules || [];
    const domain = meta.unit?.domain || meta.domain || '';
    if (rules.length && !String(domain).trim()) errors.push(`${id} declares rules without a domain`);
    for (const rule of rules) {
      if (owners.has(rule.id)) errors.push(`rule id «${rule.id}» is declared by both ${owners.get(rule.id)} and ${id}`);
      else owners.set(rule.id, id);
    }
  }
  const known = new Set(standards.map(({ id }) => id));
  for (const { id, meta } of standards) {
    for (const target of meta.unit?.related || []) if (!known.has(target)) errors.push(`${id} is related to the standard «${target}», which the library does not have`);
  }
  const rules = standards.flatMap(({ meta }) => meta.rules || []);
  for (const rule of rules) {
    for (const [relation, list] of [['related', rule.related], ['supersedes', rule.supersedes], ['conflicts', rule.conflicts]]) {
      for (const target of list || []) if (!owners.has(target)) errors.push(`${rule.id} ${relation} «${target}», which no standard declares`);
    }
  }
  const graph = new Map(rules.map((rule) => [rule.id, rule.supersedes || []]));
  for (const rule of rules) {
    const stack = [...(graph.get(rule.id) || [])];
    const seen = new Set();
    while (stack.length) {
      const next = stack.pop();
      if (next === rule.id) { errors.push(`${rule.id} is part of a supersession cycle`); break; }
      if (!seen.has(next)) { seen.add(next); stack.push(...(graph.get(next) || [])); }
    }
  }
  return errors;
}

function library() {
  return fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort().map((file) => {
    const text = fs.readFileSync(path.join(dir, file), 'utf8');
    const parsed = frontOf(text) || {};
    return { id: file.slice(0, -3), file, text, meta: parsed.meta || {} };
  });
}

function inventory() {
  const standards = library();
  const rows = [];
  const byDomain = new Map();
  const reviews = new Map();
  const statuses = new Map();
  for (const { id, meta } of standards) {
    const domain = meta.unit?.domain || meta.domain || '—';
    const rules = meta.rules || [];
    const entry = byDomain.get(domain) || { standards: 0, rules: 0, mandatory: 0 };
    entry.standards += 1;
    entry.rules += rules.length;
    entry.mandatory += rules.filter((rule) => rulesContract.mandatorySeverities.includes(rule.severity)).length;
    byDomain.set(domain, entry);
    for (const rule of rules) {
      const verified = (rule.sources || []).filter((source) => source.status === 'verified').length;
      const policy = (rule.sources || []).filter((source) => source.status === 'policy').length;
      const review = rule.review ? `${rule.review.basis} · ${rule.review.outcome}` : 'not reviewed';
      const status = rule.status ?? rulesContract.hashedWhenNotDefault.status;
      reviews.set(review, (reviews.get(review) || 0) + 1);
      statuses.set(status, (statuses.get(status) || 0) + 1);
      rows.push(`| ${rule.id} | ${id} | ${rule.severity} | ${rule.authority} | ${status} | ${review} | ${rule.verification?.mode} (${rule.verification?.coverage}) | ${(rule.verification?.verifiers || []).join(', ') || '—'} | ${verified}/${(rule.sources || []).length}${policy ? ' policy' : ''} |`);
    }
  }
  const out = ['| Domain | Standards | Rules | MUST / MUST NOT |', '|---|---|---|---|'];
  for (const [domain, entry] of [...byDomain.entries()].sort()) out.push(`| ${domain} | ${entry.standards} | ${entry.rules} | ${entry.mandatory} |`);
  out.push('', '| Status | Rules |', '|---|---|', ...[...statuses.entries()].sort().map(([status, count]) => `| ${status} | ${count} |`));
  out.push('', '| Review (basis · outcome) | Rules |', '|---|---|', ...[...reviews.entries()].sort().map(([review, count]) => `| ${review} | ${count} |`));
  out.push('', '| Rule | Standard | Severity | Authority | Status | Review | Verification | Verifiers | Sources verified |', '|---|---|---|---|---|---|---|---|---|', ...rows);
  return out.join('\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args[0] === '--file') {
    const problems = problemsOf(fs.readFileSync(args[1], 'utf8'));
    console.log(problems.length ? `FAIL ${args[1]}: ${problems.join('; ')}` : `ok   ${args[1]}`);
    process.exit(problems.length ? 1 : 0);
  }
  if (args[0] === '--hash') {
    const parsed = frontOf(fs.readFileSync(args[1], 'utf8'));
    const hashes = Object.fromEntries((parsed?.meta?.rules || []).map((rule) => [rule.id, contentHash(rule)]));
    console.log(JSON.stringify(hashes));
    process.exit(0);
  }
  if (args[0] === '--inventory') {
    console.log(inventory());
    process.exit(0);
  }
  const standards = library().filter(({ id }) => !args.length || args.includes(id));
  let bad = 0;
  for (const { id, file, text, meta } of standards) {
    if (!args.length && !isProcedural(text) && !(meta.rules || []).length) continue;
    const problems = problemsOf(text, id);
    if (problems.length) { bad++; console.log(`FAIL ${file}: ${problems.join('; ')}`); } else console.log(`ok   ${file}`);
  }
  const shared = args.length ? [] : libraryProblems(library());
  for (const problem of shared) console.log(`FAIL library: ${problem}`);
  const failed = bad + shared.length;
  console.log(failed ? `\n${failed} problem(s)` : '\nall valid');
  process.exit(failed ? 1 : 0);
}
