/**
 * Where a failed test run says it failed, and the line worth reading — what the editor shows under
 * the failing assertion (`useTestLens`). Pure: it reads the runner's output as text.
 *
 * Runners print a location in the test file for the failing assertion — vitest as `❯ file:10:47`,
 * jest as `at … (file:10:47)`, pytest as `file:10: AssertionError` — and say what was expected in
 * their own words. Only the first failure is taken: the line under the code is a pointer, and the
 * whole report is one click away in the Tests tab.
 */

export interface TestFailure {
  /** 1-based line in `path`, or `null` when the output names none. */
  line: number | null;
  /** «Esperado 12 · Recibido 11.89», or the assertion's own first line. */
  message: string;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const clean = (text: string) => text.replace(/\u001b\[[0-9;]*m/g, "");

export function parseTestFailure(output: string, path: string): TestFailure | null {
  const text = clean(output);
  const name = path.slice(path.lastIndexOf("/") + 1);
  const at = new RegExp(`${escapeRegExp(name)}:(\\d+)(?::\\d+)?`);
  const lineMatch = at.exec(text);
  const line = lineMatch ? Number(lineMatch[1]) : null;

  // jest / vitest's own diff header: «Expected: 12» / «Received: 11.89».
  const expected = /^\s*Expected[^:\n]*:\s*(.+)$/m.exec(text);
  const received = /^\s*Received[^:\n]*:\s*(.+)$/m.exec(text);
  if (expected && received) return { line, message: `Expected ${expected[1].trim()} · Received ${received[1].trim()}` };
  // vitest / chai: «AssertionError: expected 11.89 to be 12 // Object.is equality».
  const chai = /AssertionError:\s*(expected .+?)(?:\s*\/\/.*)?$/m.exec(text);
  if (chai) return { line, message: chai[1].trim() };
  // pytest: «E       assert 11.89 == 12».
  const pytest = /^E\s+(.+)$/m.exec(text);
  if (pytest) return { line, message: pytest[1].trim() };
  const error = /^\s*(?:\w*Error|FAIL(?:ED)?)\b[:\s]+(.+)$/m.exec(text);
  if (error) return { line, message: error[1].trim().slice(0, 200) };
  return line === null ? null : { line, message: "" };
}
