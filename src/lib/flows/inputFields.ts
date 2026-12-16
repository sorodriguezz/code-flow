/**
 * The fields of a node's input, as the paths a field-name parameter takes — a split's list, a sort
 * key, the fields a dedupe compares, Merge's and Compare's keys (`.from("inputFields")` in
 * `flows/params.rs`). Read from what the inspector already shows as the input: the newest run's
 * items, or the sample the node upstream declares it gives (`flows::outputs`) before anything ran.
 *
 * Nested objects give their dotted paths too (`cliente.email`), since every one of those parameters
 * reads a path; lists are offered whole (what a split takes), not their entries.
 */
import type { FlowChoice } from "../tauri/flowsCommands";

/** How deep nested objects are walked, and how many paths are offered at most. */
const MAX_DEPTH = 3;
const MAX_PATHS = 120;
/** Items read: the first few cover the fields that only some items carry. */
const ITEMS_READ = 5;

/** A key as a path segment: dotted only when it reads as one (no dots or spaces of its own). */
const plainKey = (key: string) => /^[A-Za-z_$][\w$-]*$/.test(key);

export function inputFieldChoices(items: unknown[]): FlowChoice[] {
  const seen = new Set<string>();
  const walk = (value: unknown, prefix: string, depth: number) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return;
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (seen.size >= MAX_PATHS) return;
      if (prefix && !plainKey(key)) continue;
      const path = prefix ? `${prefix}.${key}` : key;
      seen.add(path);
      if (depth + 1 < MAX_DEPTH) walk(child, path, depth + 1);
    }
  };
  for (const item of items.slice(0, ITEMS_READ)) walk(item, "", 0);
  return [...seen].map((value) => ({ value, label: value }));
}

/** The key a list of them is kept under for the session: the paths themselves. */
export function inputFieldsKey(choices: FlowChoice[]): string {
  return ["inputFields", ...choices.map((choice) => choice.value)].join("\u0001");
}
