#!/usr/bin/env node
// Validates the HDP experimental corpus without any model:
//   * task.json is complete and `expected_units` exist in the library;
//   * the check prints valid JSON and finishes quickly;
//   * the INITIAL code fails at least one invariant (there is something to fix);
//   * the SOLUTION overlay passes every invariant (the oracle is satisfiable);
//   * the NAIVE overlay (the plausible, obvious fix) fails exactly `naive_fails` — the invariants
//     that only the specific engineering decision satisfies. A control task has no `naive/`.
// Usage: node validate.mjs [task-id ...]   (no ids: every task)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const library = path.join(here, '..', '..', 'standards', 'library');
const unitIds = new Set(fs.readdirSync(library).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)));
// While the units are being written, the agreed ids in planned-units.json count as present.
if (process.env.HDP_STRICT_UNITS !== '1') for (const id of Object.keys(JSON.parse(fs.readFileSync(path.join(here, 'planned-units.json'), 'utf8')))) unitIds.add(id);
const DOMAINS = ['architecture', 'distributed', 'concurrency', 'database', 'security', 'language', 'framework', 'testing', 'performance'];
const ids = process.argv.slice(2);
const tasks = fs.readdirSync(here, { withFileTypes: true }).filter((d) => d.isDirectory() && (!ids.length || ids.includes(d.name))).map((d) => d.name).sort();

function copyTree(from, to) {
  if (!fs.existsSync(from)) return;
  fs.cpSync(from, to, { recursive: true });
}
function check(task, overlays) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hdp-val-'));
  copyTree(path.join(here, task, 'initial'), root);
  for (const overlay of overlays) copyTree(path.join(here, task, overlay), root);
  const dir = path.join(root, '.hdp-check');
  fs.mkdirSync(dir);
  fs.copyFileSync(path.join(here, '_harness.cjs'), path.join(dir, '_harness.cjs'));
  fs.copyFileSync(path.join(here, task, 'check.cjs'), path.join(dir, 'check.cjs'));
  const started = Date.now();
  const run = spawnSync('node', ['.hdp-check/check.cjs'], { cwd: root, encoding: 'utf8', timeout: 60000 });
  const ms = Date.now() - started;
  fs.rmSync(root, { recursive: true, force: true });
  const line = (run.stdout || '').trim().split('\n').pop();
  try { return { ms, invariants: JSON.parse(line).invariants }; } catch { return { ms, error: `no JSON line: ${(run.stderr || run.stdout || '').slice(0, 300)}` }; }
}

let failed = 0;
const say = (task, ok, text) => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${task}: ${text}`); };
for (const task of tasks) {
  let meta;
  try { meta = JSON.parse(fs.readFileSync(path.join(here, task, 'task.json'), 'utf8')); } catch (e) { say(task, false, `task.json: ${e.message}`); continue; }
  const problems = [];
  if (meta.id !== task) problems.push('id must equal the folder name');
  if (!DOMAINS.includes(meta.domain)) problems.push(`domain must be one of ${DOMAINS.join(',')}`);
  if (!['dev', 'held-out'].includes(meta.split)) problems.push('split must be dev or held-out');
  if (!meta.prompt || meta.prompt.length < 80) problems.push('prompt too short');
  if (!Array.isArray(meta.editable) || !meta.editable.length) problems.push('editable files missing');
  if (!meta.invariants || Object.keys(meta.invariants).length < 3) problems.push('at least 3 invariants');
  if (!Array.isArray(meta.expected_units)) problems.push('expected_units must be an array');
  for (const unit of meta.expected_units || []) if (!unitIds.has(unit)) problems.push(`expected unit "${unit}" is not in the library (yet)`);
  const control = meta.control === true;
  if (!control && !fs.existsSync(path.join(here, task, 'naive'))) problems.push('a non-control task needs naive/');
  if (!control && !(meta.naive_fails || []).length) problems.push('naive_fails missing');
  if (problems.length) { say(task, false, problems.join('; ')); continue; }
  const names = Object.keys(meta.invariants);
  const initial = check(task, []);
  if (initial.error) { say(task, false, `initial: ${initial.error}`); continue; }
  const initialFailing = names.filter((n) => initial.invariants[n] !== true);
  const solution = check(task, ['solution']);
  if (solution.error) { say(task, false, `solution: ${solution.error}`); continue; }
  const solutionFailing = names.filter((n) => solution.invariants[n] !== true);
  let naiveText = 'control';
  let naiveOk = true;
  if (!control) {
    const naive = check(task, ['naive']);
    if (naive.error) { say(task, false, `naive: ${naive.error}`); continue; }
    const naiveFailing = names.filter((n) => naive.invariants[n] !== true).sort();
    const want = [...meta.naive_fails].sort();
    naiveOk = JSON.stringify(naiveFailing) === JSON.stringify(want);
    naiveText = `naive fails [${naiveFailing}]${naiveOk ? '' : ` expected [${want}]`}`;
  }
  const ok = initialFailing.length > 0 && solutionFailing.length === 0 && naiveOk && Math.max(initial.ms, solution.ms) < 20000;
  say(task, ok, `initial fails ${initialFailing.length}/${names.length}, solution fails [${solutionFailing}], ${naiveText}, ${Math.max(initial.ms, solution.ms)} ms`);
}
console.log(failed ? `\n${failed} task(s) invalid` : `\n${tasks.length} task(s) valid`);
process.exit(failed ? 1 : 0);
