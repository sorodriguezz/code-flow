/**
 * What a send is checked for before it goes out: variables with no value, and whether it writes.
 *
 * A `{{variable}}` nobody defines is sent as the literal text it is written with, and what comes back
 * is a failure about something else — a host that does not resolve, a 401 — so it is worth stopping
 * for. Only what this send would really use is read: a disabled header, the body modes not selected
 * or an auth further up that is overridden cannot make it wrong.
 */
import type { ApiEnvironment, ApiRequestSpec, ApiVariable, AuthConfig, KeyValue } from "../../types/api";
import { findUnresolved, type VariableContext } from "./variables";

/** Every string this send reads `{{variables}}` from. */
function textsOf(spec: ApiRequestSpec, auth: AuthConfig): string[] {
  const rows = (list: KeyValue[]) =>
    list.filter((row) => row.enabled && row.key.trim() !== "").flatMap((row) => [row.key, row.type === "file" ? (row.src ?? "") : row.value]);
  const out = [spec.url, ...rows(spec.params), ...rows(spec.pathVars), ...rows(spec.headers)];
  const { body } = spec;
  if (body.mode === "raw") out.push(body.raw);
  else if (body.mode === "urlencoded") out.push(...rows(body.urlencoded));
  else if (body.mode === "formdata") out.push(...rows(body.formdata));
  else if (body.mode === "binary") out.push(body.binaryPath);
  else if (body.mode === "graphql") out.push(body.graphql.query, body.graphql.variables, body.graphql.operationName);
  // An OAuth 2 config also holds what a *new* token would be asked with; a send only uses the token.
  if (auth.type === "oauth2") out.push(auth.oauth2?.accessToken ?? "");
  else collectStrings(auth, out);
  return out;
}

function collectStrings(value: unknown, out: string[]): void {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) value.forEach((item) => collectStrings(item, out));
  else if (value !== null && typeof value === "object") Object.values(value).forEach((item) => collectStrings(item, out));
}

/**
 * The variables this send would leave as they are written, in the order they appear.
 *
 * One a pre-request script names is left out: it is most likely the script that gives it a value,
 * and that only happens once the send has begun.
 */
export function unresolvedFor(spec: ApiRequestSpec, auth: AuthConfig, ctx: VariableContext, preScripts: string[]): string[] {
  const found: string[] = [];
  for (const text of textsOf(spec, auth)) {
    for (const name of findUnresolved(text, ctx)) if (!found.includes(name)) found.push(name);
  }
  return found.filter((name) => !preScripts.some((code) => code.includes(name)));
}

const READS = new Set(["GET", "HEAD", "OPTIONS", "TRACE"]);

/** Whether a send changes something on the server, as far as its verb says. A GraphQL one says so in
 *  its query, whatever verb carries it. */
export function writes(spec: ApiRequestSpec, method: string): boolean {
  if (spec.protocol === "graphql" || spec.body.mode === "graphql") {
    const query = spec.body.graphql.query.replace(/#.*$/gm, "");
    return /(^|[\s}])mutation\b/.test(query);
  }
  return !READS.has((method.trim() || "GET").toUpperCase());
}

export interface ValueElsewhere {
  environment: string;
  value: string;
  secret: boolean;
}

/** The first other environment of the workspace that has a value for `name`, to offer it. */
export function valueElsewhere(name: string, environments: ApiEnvironment[], activeId: string | null): ValueElsewhere | null {
  for (const environment of environments) {
    if (environment.id === activeId || environment.is_global) continue;
    let rows: ApiVariable[] = [];
    try {
      const parsed: unknown = JSON.parse(environment.variables);
      if (Array.isArray(parsed)) rows = parsed as ApiVariable[];
    } catch {
      continue;
    }
    const row = rows.find((candidate) => candidate.key === name);
    const value = row ? row.currentValue || row.initialValue : "";
    if (row && value !== "") return { environment: environment.name, value, secret: row.secret };
  }
  return null;
}
