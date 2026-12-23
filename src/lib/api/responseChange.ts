/** How much a response differs from the one before it: what decides «Igual» or «Cambió: N». */
import type { ApiResponse } from "../../types/api";

function differences(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return 1;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  let total = 0;
  for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
    total += key in left && key in right ? differences(left[key], right[key]) : 1;
  }
  return total;
}

/**
 * Differing values between two bodies (fields of a JSON one, lines of any other), plus one for a
 * different status. Headers are left out: `Date` and its like change on every answer and say nothing.
 */
export function countChanges(
  before: Pick<ApiResponse, "status" | "body_text" | "body_base64">,
  after: Pick<ApiResponse, "status" | "body_text" | "body_base64">,
): number {
  const status = before.status === after.status ? 0 : 1;
  if ((before.body_base64 ?? "") !== (after.body_base64 ?? "")) return status + 1;
  if (before.body_text === after.body_text) return status;
  try {
    return status + differences(JSON.parse(before.body_text), JSON.parse(after.body_text));
  } catch {
    const old = before.body_text.split("\n");
    const now = after.body_text.split("\n");
    let lines = Math.abs(old.length - now.length);
    for (let i = 0; i < Math.min(old.length, now.length); i += 1) if (old[i] !== now[i]) lines += 1;
    return status + Math.max(1, lines);
  }
}
