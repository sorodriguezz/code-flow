/**
 * Datadog Synthetic API tests, both ways.
 *
 * The shape is the one Datadog's own API reads and writes (`/api/v1/synthetics/tests`): a test, a
 * `{ "tests": [...] }` list or a bare array of them. An HTTP test is a request plus assertions; a
 * multistep one is a folder whose requests hand values to the next.
 *
 * Whatever has no counterpart on the other side becomes a warning. Nothing is dropped silently.
 */

import { translate } from "../../state/languageStore";
import {
  defaultAuth,
  defaultRequestSpec,
  type ApiAssertion,
  type ApiCollection,
  type ApiFolder,
  type ApiRequestRow,
  type ApiRequestSpec,
  type ApiVariable,
  type AuthConfig,
  type AssertionOperator,
  type ImportedCollection,
  type ImportedItem,
  type ImportResult,
  type JwtAlgorithm,
  type KeyValue,
  type RawLanguage,
} from "../../types/api";
import { childrenOf, readAuthJson, readSpec, readVariables, splitUrl, type ExportView } from "./exporters";
import { pathToAccessor } from "./jsonPath";

type Json = Record<string, unknown>;

const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const objs = (v: unknown): Json[] => (Array.isArray(v) ? v.filter(isObj) : []);
const str = (v: unknown): string =>
  typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : "";

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

const isTest = (v: unknown): boolean =>
  isObj(v) && isObj(v.config) && ["api", "browser", "mobile"].includes(str(v.type)) && ("options" in v || "locations" in v || "subtype" in v);

/** `GET /api/v1/synthetics/variables`: the global variables, which carry a value object each. */
const isVariableList = (doc: Json): boolean =>
  Array.isArray(doc.variables) && doc.variables.length > 0 && objs(doc.variables).every((v) => typeof v.name === "string" && isObj(v.value));

export function looksLikeDatadog(doc: unknown): boolean {
  if (Array.isArray(doc)) return doc.some(isTest);
  if (!isObj(doc)) return false;
  return isTest(doc) || (Array.isArray(doc.tests) && doc.tests.some(isTest)) || isVariableList(doc);
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

function row(key: string, value: string): KeyValue {
  return { id: crypto.randomUUID(), key, value, description: "", enabled: true, type: "text" };
}

function rowsOf(v: unknown): KeyValue[] {
  return isObj(v) ? Object.entries(v).map(([key, value]) => row(key, typeof value === "object" ? JSON.stringify(value) : str(value))) : [];
}

function newVariable(key: string, value: string, secret: boolean): ApiVariable {
  return { id: crypto.randomUUID(), key, initialValue: value, currentValue: value, secret, enabled: true, description: "" };
}

interface ImportContext {
  /** The collection's variables, by name: every test in the file shares them. */
  variables: Map<string, ApiVariable>;
  warnings: string[];
}

/** One test's names: a config variable another test already defined differently takes a new one. */
interface TestScope {
  name: string;
  renames: Map<string, string>;
  ctx: ImportContext;
}

/** `{{ NAME }}` → `{{NAME}}`, Datadog's built-ins to ours, and its filters said out loud. */
function text(value: unknown, scope: TestScope): string {
  return str(value).replace(/\{\{\s*([^{}]*?)\s*\}\}/g, (token, inner: string) => {
    if (/^uuid$/i.test(inner)) return "{{$guid}}";
    if (/^timestamp\(\s*0\s*,\s*s\s*\)$/i.test(inner)) return "{{$timestamp}}";
    const filtered = /^([^|]+?)\s*\|\s*(\w+)$/.exec(inner);
    const name = filtered ? filtered[1] : inner;
    if (filtered) scope.ctx.warnings.push(translate("api.interop.dd.filter", { name: scope.name, filter: filtered[2] }));
    if (/\(/.test(name)) {
      scope.ctx.warnings.push(translate("api.interop.dd.function", { name: scope.name, fn: name }));
      return token;
    }
    return `{{${scope.renames.get(name) ?? name}}}`;
  });
}

function configVariables(config: Json, scope: TestScope): void {
  const { variables, warnings } = scope.ctx;
  for (const entry of objs(config.configVariables)) {
    const name = str(entry.name);
    if (!name) continue;
    const secret = entry.secure === true;
    let value = "";
    if (str(entry.type) === "text") value = text(entry.pattern ?? entry.example, scope);
    // Only its name and id travel in a test; the value lives in Datadog.
    else warnings.push(translate("api.interop.dd.globalVariable", { variable: name }));
    const existing = variables.get(name);
    if (!existing) variables.set(name, newVariable(name, value, secret));
    else if (existing.initialValue !== value && value !== "") {
      if (existing.initialValue === "" && !existing.secret) existing.initialValue = existing.currentValue = value;
      else {
        let n = 2;
        while (variables.has(`${name}_${n}`) && variables.get(`${name}_${n}`)?.initialValue !== value) n += 1;
        scope.renames.set(name, `${name}_${n}`);
        variables.set(`${name}_${n}`, newVariable(`${name}_${n}`, value, secret));
      }
    }
  }
}

function importAuth(v: unknown, scope: TestScope): AuthConfig {
  if (!isObj(v)) return defaultAuth("none");
  const t = (key: string) => text(v[key], scope);
  switch (str(v.type) || "web") {
    case "web": {
      const auth = defaultAuth("basic");
      auth.basic = { username: t("username"), password: t("password") };
      return auth;
    }
    case "digest": {
      const auth = defaultAuth("digest");
      auth.digest = { username: t("username"), password: t("password") };
      return auth;
    }
    case "sigv4": {
      const auth = defaultAuth("awsv4");
      auth.awsv4 = {
        accessKey: t("accessKey"),
        secretKey: t("secretKey"),
        sessionToken: t("sessionToken"),
        region: t("region"),
        service: t("serviceName"),
      };
      return auth;
    }
    case "oauth-client":
    case "oauth-rop": {
      const auth = defaultAuth("oauth2");
      auth.oauth2 = {
        ...auth.oauth2,
        grantType: v.type === "oauth-rop" ? "password" : "client_credentials",
        accessTokenUrl: t("accessTokenUrl"),
        clientId: t("clientId"),
        clientSecret: t("clientSecret"),
        username: t("username"),
        password: t("password"),
        scope: t("scope"),
        audience: t("audience"),
        resource: t("resource"),
        clientAuth: v.tokenApiAuthentication === "body" ? "body" : "header",
      };
      return auth;
    }
    case "jwt": {
      const auth = defaultAuth("jwt");
      auth.jwt = {
        ...auth.jwt,
        algorithm: (str(v.algorithm) || "HS256") as JwtAlgorithm,
        secret: t("secret"),
        headerJson: t("header") || "{}",
        payloadJson: t("payload") || "{}",
        headerPrefix: v.tokenPrefix === undefined ? auth.jwt.headerPrefix : t("tokenPrefix"),
      };
      const claims = isObj(v.addClaims) ? v.addClaims : {};
      if (claims.exp === true || claims.iat === true) {
        scope.ctx.warnings.push(translate("api.interop.dd.jwtClaims", { name: scope.name }));
      }
      return auth;
    }
    default:
      scope.ctx.warnings.push(translate("api.interop.auth", { name: scope.name, auth: str(v.type) }));
      return defaultAuth("none");
  }
}

const RAW_OF: Record<string, RawLanguage> = {
  "text/plain": "text",
  "application/json": "json",
  "text/xml": "xml",
  "text/html": "html",
};

function importBody(request: Json, spec: ApiRequestSpec, scope: TestScope): void {
  const type = str(request.bodyType);
  const body = text(request.body, scope);
  if (objs(request.files).some((file) => Object.keys(file).length > 0)) {
    scope.ctx.warnings.push(translate("api.interop.files", { name: scope.name }));
  }
  if (type === "multipart/form-data") {
    spec.body.mode = "formdata";
    spec.body.formdata = rowsOf(request.form).map((r) => ({ ...r, key: text(r.key, scope), value: text(r.value, scope) }));
    return;
  }
  if (type === "application/octet-stream") {
    spec.body.mode = "binary";
    return;
  }
  if (body === "") return;
  if (type === "application/x-www-form-urlencoded") {
    spec.body.mode = "urlencoded";
    spec.body.urlencoded = splitUrl(`?${body}`).inlineParams.map(({ key, value }) => row(decode(key), decode(value)));
    return;
  }
  if (type === "graphql") {
    const parsed = parseJson(body);
    const doc = isObj(parsed) ? parsed : { query: body };
    spec.protocol = "graphql";
    spec.body.mode = "graphql";
    spec.body.graphql = {
      query: str(doc.query),
      variables: typeof doc.variables === "string" ? doc.variables : JSON.stringify(doc.variables ?? {}, null, 2),
      operationName: str(doc.operationName),
    };
    return;
  }
  spec.body.mode = "raw";
  spec.body.raw = body;
  spec.body.rawLanguage = RAW_OF[type] ?? (parseJson(body) === undefined ? "text" : "json");
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, " "));
  } catch {
    return value;
  }
}

const OPERATOR_IN: Record<string, AssertionOperator> = {
  is: "eq",
  isNot: "neq",
  lessThan: "lt",
  lessThanOrEqual: "lte",
  moreThan: "gt",
  moreThanOrEqual: "gte",
  contains: "contains",
  doesNotContain: "notContains",
  matches: "matches",
  doesNotMatch: "matches",
  doesNotExist: "notExists",
  isUndefined: "notExists",
};

const ANYTHING = "[\\s\\S]*";
const NEGATED = /^\^\(\?!\[\\s\\S\]\*\(\?:([\s\S]*)\)\)$/;

function importAssertions(v: unknown, scope: TestScope): ApiAssertion[] {
  const out: ApiAssertion[] = [];
  let skipped = 0;
  for (const entry of objs(v)) {
    const type = str(entry.type);
    const path = str(entry.operator) === "validatesJSONPath" && isObj(entry.target) ? entry.target : null;
    const source = path
      ? "jsonpath"
      : ({ statusCode: "status", responseTime: "time", header: "header", body: "body" } as const)[type];
    const operatorName = path ? str(path.operator) : str(entry.operator);
    const operator = OPERATOR_IN[operatorName];
    if (!source || !operator || (path && !["", "firstElementMatches"].includes(str(path.elementsOperator)))) {
      skipped += 1;
      continue;
    }
    const target = path ? path.targetValue : entry.target;
    let expected = operator === "notExists" ? "" : text(target, scope);
    if (operatorName === "doesNotMatch") expected = `^(?![\\s\\S]*(?:${expected}))`;
    // Our `==` reads JSON: a string that looks like a number stays a string only when quoted.
    else if (path && (operator === "eq" || operator === "neq") && typeof target === "string") {
      const parsed = parseJson(expected);
      if (parsed !== undefined && typeof parsed !== "string") expected = JSON.stringify(expected);
    }
    const anything = operator === "matches" && expected === ANYTHING;
    out.push({
      id: crypto.randomUUID(),
      enabled: true,
      source,
      property: path ? jsonPathOf(text(path.jsonPath, scope)) : source === "header" ? text(entry.property, scope) : "",
      operator: anything ? "exists" : operator,
      expected: anything ? "" : expected,
    });
  }
  if (skipped > 0) scope.ctx.warnings.push(translate("api.interop.asserts", { name: scope.name, n: skipped }));
  return out;
}

const jsonPathOf = (path: string): string => (path.startsWith("$") ? path : path.startsWith("[") ? `$${path}` : `$.${path}`);

/** `$.data[0]['first name']` → its keys; `null` for a wildcard, a filter or a deep search. */
function plainPath(path: string): (string | number)[] | null {
  let rest = jsonPathOf(path.trim()).slice(1);
  const out: (string | number)[] = [];
  while (rest !== "") {
    const match = /^(?:\.([A-Za-z_$][\w$-]*)|\[(\d+)\]|\['((?:[^'\\]|\\.)*)'\]|\["((?:[^"\\]|\\.)*)"\])/.exec(rest);
    if (!match) return null;
    if (match[2] !== undefined) out.push(Number(match[2]));
    else out.push(match[1] ?? (match[3] ?? match[4]).replace(/\\(.)/g, "$1"));
    rest = rest.slice(match[0].length);
  }
  return out;
}

const EXTRACT_MARK = "// datadog-extract ";

/** An extracted value as the script that keeps it, with its definition on top so it exports back. */
function extractionScript(entry: Json, scope: TestScope): string | null {
  const parser = isObj(entry.parser) ? entry.parser : { type: "raw" };
  const name = str(entry.name);
  let source: string | null = null;
  switch (str(entry.type)) {
    case "http_status_code":
      source = "String(pm.response.code)";
      break;
    case "http_header":
      source = `pm.response.headers.get(${JSON.stringify(str(entry.field))})`;
      break;
    case "http_body":
      source = "pm.response.text()";
      break;
  }
  if (!name || source === null) return null;
  if (str(parser.type) === "json_path") {
    const path = plainPath(str(parser.value));
    if (path === null) return null;
    const base = str(entry.type) === "http_body" ? "pm.response.json()" : `JSON.parse(${source})`;
    source = `${base}${pathToAccessor(path)}`;
  } else if (str(parser.type) === "regex") {
    source = `((m) => (m ? m[1] ?? m[0] : undefined))(String(${source}).match(new RegExp(${JSON.stringify(str(parser.value))})))`;
  } else if (str(parser.type) !== "raw") return null;
  const mark = { name, type: str(entry.type), ...(entry.field ? { field: str(entry.field) } : {}), parser, ...(entry.secure ? { secure: true } : {}) };
  const variable = scope.renames.get(name) ?? name;
  if (!scope.ctx.variables.has(variable)) scope.ctx.variables.set(variable, newVariable(variable, "", entry.secure === true));
  return [
    `${EXTRACT_MARK}${JSON.stringify(mark)}`,
    "{",
    `  const value = ${source};`,
    `  if (value !== undefined) pm.collectionVariables.set(${JSON.stringify(variable)}, typeof value === "string" ? value : JSON.stringify(value));`,
    "}",
  ].join("\n");
}

const SUPPORTED_SUBTYPES = ["http", "websocket", "grpc"];

function importRequest(name: string, subtype: string, step: Json, options: Json, scope: TestScope): ImportedItem | null {
  const request = isObj(step.request) ? step.request : {};
  const { warnings } = scope.ctx;
  if (!SUPPORTED_SUBTYPES.includes(subtype)) {
    warnings.push(translate("api.interop.dd.subtype", { name, type: subtype || "?" }));
    return null;
  }
  const spec = defaultRequestSpec(subtype === "websocket" ? "websocket" : subtype === "grpc" ? "grpc" : "http");
  const split = splitUrl(text(request.url, scope));
  spec.url = split.base + split.fragment;
  spec.params = split.inlineParams.map(({ key, value }) => row(key, value));
  // The free-form `query` is written beside a URL that already may hold one.
  for (const param of rowsOf(request.query)) {
    if (!spec.params.some((p) => p.key === param.key)) spec.params.push({ ...param, value: text(param.value, scope) });
  }
  spec.method = str(request.method).toUpperCase() || "GET";
  spec.headers = rowsOf(request.headers).map((r) => ({ ...r, key: text(r.key, scope), value: text(r.value, scope) }));
  spec.auth = importAuth(request.basicAuth, scope);
  spec.assertions = importAssertions(step.assertions, scope);
  const flag = (key: string) => (typeof request[key] === "boolean" ? request[key] : options[key]);
  if (typeof flag("follow_redirects") === "boolean") spec.settings.followRedirects = flag("follow_redirects") as boolean;
  if (flag("allow_insecure") === true || flag("ignore_certificate_validation") === true) spec.settings.verifySsl = false;
  if (typeof request.timeout === "number" && request.timeout > 0) spec.settings.timeoutMs = Math.round(request.timeout * 1000);

  if (subtype === "websocket") {
    spec.websocket.draftMessage = request.isMessageBase64Encoded === true ? "" : text(request.message, scope);
    if (request.isMessageBase64Encoded === true) warnings.push(translate("api.interop.files", { name }));
  } else if (subtype === "grpc") {
    const port = str(request.port);
    spec.method = "";
    spec.url = `${text(request.host, scope)}${port ? `:${port}` : ""}`;
    spec.grpc = {
      ...spec.grpc,
      source: "reflection",
      service: str(request.service),
      method: str(request.callType) === "healthcheck" ? "Check" : str(request.method),
      messageJson: text(request.message, scope) || "{}",
      metadata: rowsOf(request.metadata).map((r) => ({ ...r, value: text(r.value, scope) })),
      useTls: port === "443",
    };
    if (str(request.callType) === "healthcheck") {
      spec.grpc.messageJson = JSON.stringify({ service: str(request.service) });
      spec.grpc.service = "grpc.health.v1.Health";
    }
  } else {
    importBody(request, spec, scope);
  }

  const lost = [
    isObj(request.certificate) && JSON.stringify(request.certificate) !== '{"cert":{},"key":{}}' && translate("api.interop.dd.certificate"),
    isObj(request.proxy) && translate("api.interop.dd.proxy"),
    str(step.extractedValuesFromScript) !== "" && translate("api.interop.dd.script"),
  ].filter(Boolean);
  if (lost.length > 0) warnings.push(translate("api.interop.dd.lost", { name, what: lost.join(", ") }));

  const scripts: string[] = [];
  for (const entry of objs(step.extractedValues)) {
    const script = extractionScript(entry, scope);
    if (script) scripts.push(script);
    else warnings.push(translate("api.interop.dd.extract", { name, variable: str(entry.name) }));
  }
  spec.postScript = scripts.join("\n\n");
  return { kind: "request", name: name || `${spec.method} ${spec.url}`.trim(), spec };
}

function importTest(test: Json, ctx: ImportContext): { items: ImportedItem[]; multi: boolean } {
  const config = isObj(test.config) ? test.config : {};
  const options = isObj(test.options) ? test.options : {};
  const name = str(test.name) || "Datadog test";
  const scope: TestScope = { name, renames: new Map(), ctx };
  configVariables(config, scope);
  if (str(config.variablesFromScript).trim() !== "") {
    ctx.warnings.push(translate("api.interop.dd.lost", { name, what: translate("api.interop.dd.script") }));
  }
  if (Array.isArray(config.steps)) {
    const items = objs(config.steps).flatMap((step) => {
      const item = importRequest(str(step.name), str(step.subtype), step, options, { ...scope, name: `${name} › ${str(step.name)}` });
      return item ? [item] : [];
    });
    return { items, multi: true };
  }
  const item = importRequest(name, str(test.subtype) || "http", config, options, scope);
  if (item?.kind === "request") item.spec.description = str(test.message);
  return { items: item ? [item] : [], multi: false };
}

export function importDatadog(doc: unknown, warnings: string[]): ImportResult {
  if (isObj(doc) && isVariableList(doc)) {
    const variables = objs(doc.variables).map((v) => {
      const value = isObj(v.value) ? v.value : {};
      return { ...newVariable(str(v.name), str(value.value), value.secure === true), description: str(v.description) };
    });
    if (variables.some((v) => v.secret && v.initialValue === "")) warnings.push(translate("api.interop.dd.secureGlobals"));
    return { format: "datadog", collections: [], environments: [{ name: "Datadog", variables }], warnings };
  }
  const all = Array.isArray(doc) ? doc : isObj(doc) && Array.isArray(doc.tests) ? doc.tests : [doc];
  const tests = objs(all.filter(isTest)).filter((test) => str(test.type) === "api");
  const others = all.length - tests.length;
  if (others > 0) warnings.push(translate("api.interop.dd.otherTests", { n: others }));
  if (tests.length === 0) return { format: "datadog", collections: [], environments: [], warnings };

  const ctx: ImportContext = { variables: new Map(), warnings };
  const collection: ImportedCollection = {
    name: tests.length === 1 ? str(tests[0].name) || "Datadog" : "Datadog",
    description: "",
    auth: null,
    variables: [],
    preScript: "",
    postScript: "",
    items: [],
  };
  for (const test of tests) {
    const { items, multi } = importTest(test, ctx);
    if (multi && tests.length > 1) {
      const name = str(test.name) || "Datadog test";
      collection.items.push({ kind: "folder", name, description: str(test.message), auth: null, preScript: "", postScript: "", items });
    } else {
      if (multi) collection.description = str(test.message);
      collection.items.push(...items);
    }
  }
  collection.variables = [...ctx.variables.values()];
  warnings.push(translate("api.interop.dd.schedule"));
  return { format: "datadog", collections: [collection], environments: [], warnings };
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

export interface InteropOptions {
  includeSecrets: boolean;
  /** The environment whose values go with the file, when one is active. */
  environment?: { name: string; variables: ApiVariable[] } | null;
}

export interface DatadogOptions extends InteropOptions {
  /** One test per request, or a single multistep test that runs them in order. */
  mode: "tests" | "multistep";
}

export interface InteropExport {
  text: string;
  warnings: string[];
  /** Requests that made it into the file. */
  exported: number;
}

/**
 * A credential typed straight into a request — not a `{{variable}}` — is a secret nobody flagged.
 * It leaves only with «incluir valores secretos», like the flagged ones.
 */
export function credential(value: string, opts: InteropOptions, name: string, warnings: string[]): string {
  if (opts.includeSecrets || value === "" || value.includes("{{")) return value;
  warnings.push(translate("api.interop.credential", { name }));
  return "";
}

/** The auth a request really sends: its own, or the nearest one above it. */
export function inheritedAuth(view: ExportView, request: ApiRequestRow, collection: ApiCollection, folders: ApiFolder[]): AuthConfig | null {
  if (view.auth && view.auth.type !== "inherit") return view.auth;
  const seen = new Set<string>();
  let current = request.folder_id;
  while (current && !seen.has(current)) {
    seen.add(current);
    const folder = folders.find((f) => f.id === current);
    if (!folder) break;
    const auth = readAuthJson(folder.auth);
    if (auth && auth.type !== "inherit") return auth;
    current = folder.parent_id;
  }
  const auth = readAuthJson(collection.auth);
  return auth && auth.type !== "inherit" ? auth : null;
}

const DYNAMIC: Record<string, { name: string; pattern: string }> = {
  $guid: { name: "RANDOM_UUID", pattern: "{{ uuid }}" },
  $uuid: { name: "RANDOM_UUID", pattern: "{{ uuid }}" },
  $randomUUID: { name: "RANDOM_UUID", pattern: "{{ uuid }}" },
  $timestamp: { name: "TIMESTAMP_NOW", pattern: "{{ timestamp(0, s) }}" },
  $randomInt: { name: "RANDOM_INT", pattern: "{{ numeric(3) }}" },
  $randomAlphaNumeric: { name: "RANDOM_CHAR", pattern: "{{ alphanumeric(1) }}" },
};

/** Datadog's names: capitals, digits and underscores, three characters at least. */
class VariableNames {
  private byName = new Map<string, string>();
  private taken = new Set<string>();

  get(name: string): string {
    const known = this.byName.get(name);
    if (known) return known;
    let base = name
      .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
      .replace(/[^A-Za-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .toUpperCase();
    if (base.length < 3) base = `VAR_${base}`;
    let candidate = base;
    for (let n = 2; this.taken.has(candidate); n += 1) candidate = `${base}_${n}`;
    this.taken.add(candidate);
    this.byName.set(name, candidate);
    return candidate;
  }
}

interface ExportContext {
  opts: DatadogOptions;
  names: VariableNames;
  values: Map<string, ApiVariable>;
  warnings: string[];
}

/** The config variables one test ends up needing, collected while its fields are written. */
type Used = Map<string, Json>;

function refs(value: string, used: Used, ctx: ExportContext, extracted: Set<string>): string {
  return value.replace(/\{\{\s*([^{}]*?)\s*\}\}/g, (token, name: string) => {
    if (name === "") return token;
    const dynamic = DYNAMIC[name];
    if (dynamic) {
      used.set(dynamic.name, { type: "text", name: dynamic.name, pattern: dynamic.pattern, example: "" });
      return `{{ ${dynamic.name} }}`;
    }
    const wire = ctx.names.get(name.replace(/^\$/, ""));
    if (!extracted.has(name) && !used.has(wire)) {
      const variable = ctx.values.get(name);
      const secret = variable?.secret === true;
      const plain = variable ? expand(name, ctx, 0) : "";
      if (!variable) ctx.warnings.push(translate("api.interop.dd.noValue", { variable: name }));
      used.set(wire, { type: "text", name: wire, pattern: plain, example: secret ? "" : plain, ...(secret ? { secure: true } : {}) });
    }
    return `{{ ${wire} }}`;
  });
}

/** A variable's value with the ones it quotes already in it: a Datadog variable can't quote another. */
function expand(name: string, ctx: ExportContext, depth: number): string {
  const variable = ctx.values.get(name);
  if (!variable) return `{{${name}}}`;
  if (variable.secret && !ctx.opts.includeSecrets) return "";
  if (depth > 9) return variable.initialValue;
  return variable.initialValue.replace(/\{\{\s*([^{}]*?)\s*\}\}/g, (token, inner: string) =>
    DYNAMIC[inner] ? DYNAMIC[inner].pattern : ctx.values.has(inner) ? expand(inner, ctx, depth + 1) : token,
  );
}

function encodeKeepingVars(value: string): string {
  return value
    .split(/(\{\{[^}]*\}\})/g)
    .map((part) => (part.startsWith("{{") ? part : encodeURIComponent(decode(part))))
    .join("");
}

export function finalUrl(view: ExportView): string {
  const split = splitUrl(view.url);
  const schemeEnd = split.base.indexOf("://");
  const at = schemeEnd < 0 ? 0 : schemeEnd + 3;
  const base =
    split.base.slice(0, at) +
    split.base.slice(at).replace(/:([A-Za-z_][\w-]*)/g, (token, name: string) => {
      const found = view.pathVars.find((v) => v.enabled && v.key === name);
      return found ? encodeKeepingVars(found.value) : token;
    });
  const pairs = view.params.length > 0 ? view.params.filter((p) => p.enabled && p.key !== "") : split.inlineParams;
  const query = pairs.map((p) => `${encodeKeepingVars(p.key)}=${encodeKeepingVars(p.value)}`).join("&");
  return `${base}${query ? `?${query}` : ""}${split.fragment}`;
}

const OPERATOR_OUT: Partial<Record<AssertionOperator, string>> = {
  eq: "is",
  neq: "isNot",
  lt: "lessThan",
  lte: "lessThanOrEqual",
  gt: "moreThan",
  gte: "moreThanOrEqual",
  contains: "contains",
  notContains: "doesNotContain",
  matches: "matches",
  exists: "matches",
};

const ALLOWED_OUT: Record<string, AssertionOperator[]> = {
  status: ["eq", "neq", "lt", "lte", "gt", "gte", "matches"],
  time: ["lt", "lte"],
  header: ["eq", "neq", "contains", "notContains", "matches", "exists", "notExists"],
  body: ["eq", "neq", "contains", "notContains", "matches"],
  jsonpath: ["eq", "neq", "lt", "lte", "gt", "gte", "contains", "notContains", "matches", "exists", "notExists"],
};

function exportAssertion(assertion: ApiAssertion, expand: (value: string) => string): Json | null {
  const { source, operator } = assertion;
  if (!ALLOWED_OUT[source]?.includes(operator)) return null;
  let name = operator === "notExists" ? (source === "header" ? "doesNotExist" : "isUndefined") : OPERATOR_OUT[operator]!;
  let target: string | number = operator === "exists" ? ANYTHING : assertion.expected;
  const negated = operator === "matches" ? NEGATED.exec(assertion.expected) : null;
  if (negated) {
    name = "doesNotMatch";
    target = negated[1];
  }
  if (operator !== "matches" && operator !== "exists") {
    const parsed = parseJson(String(target).trim());
    if (typeof parsed === "number") target = parsed;
    else if (typeof parsed === "string") target = parsed;
  }
  if (typeof target === "string") target = expand(target);
  if (source === "jsonpath") {
    return {
      type: "body",
      operator: "validatesJSONPath",
      target: { jsonPath: expand(jsonPathOf(assertion.property)), operator: name, ...(operator === "notExists" ? {} : { targetValue: target }) },
    };
  }
  const type = { status: "statusCode", time: "responseTime", header: "header", body: "body" }[source as "status"];
  return {
    type,
    operator: name,
    ...(source === "header" ? { property: expand(assertion.property) } : {}),
    // `doesNotExist` takes no value, but the field itself is required.
    target: operator === "notExists" ? "" : target,
  };
}

function exportAuth(auth: AuthConfig | null, name: string, ctx: ExportContext): { basicAuth?: Json; header?: [string, string]; query?: [string, string] } {
  if (!auth || auth.type === "none" || auth.type === "inherit") return {};
  const secret = (value: string) => credential(value, ctx.opts, name, ctx.warnings);
  switch (auth.type) {
    case "basic":
      return { basicAuth: { type: "web", username: auth.basic.username, password: secret(auth.basic.password) } };
    case "digest":
      return { basicAuth: { type: "digest", username: auth.digest.username, password: secret(auth.digest.password) } };
    case "bearer":
      return { header: ["Authorization", `Bearer ${secret(auth.bearer.token)}`] };
    case "apikey": {
      const pair: [string, string] = [auth.apikey.key, secret(auth.apikey.value)];
      return auth.apikey.addTo === "query" ? { query: pair } : { header: pair };
    }
    case "awsv4": {
      const a = auth.awsv4;
      return {
        basicAuth: {
          type: "sigv4",
          accessKey: secret(a.accessKey),
          secretKey: secret(a.secretKey),
          ...(a.region ? { region: a.region } : {}),
          ...(a.service ? { serviceName: a.service } : {}),
          ...(a.sessionToken ? { sessionToken: secret(a.sessionToken) } : {}),
        },
      };
    }
    case "jwt": {
      const j = auth.jwt;
      if (!["HS256", "RS256", "ES256"].includes(j.algorithm) || j.secretBase64 || j.addTo === "query") break;
      return {
        basicAuth: {
          type: "jwt",
          algorithm: j.algorithm,
          secret: secret(j.secret),
          header: j.headerJson,
          payload: j.payloadJson,
          tokenPrefix: j.headerPrefix,
          addClaims: { exp: false, iat: false },
        },
      };
    }
    case "oauth2": {
      const o = auth.oauth2;
      const password = o.grantType === "password";
      if (!password && o.grantType !== "client_credentials") break;
      return {
        basicAuth: {
          type: password ? "oauth-rop" : "oauth-client",
          accessTokenUrl: o.accessTokenUrl,
          clientId: o.clientId,
          clientSecret: secret(o.clientSecret),
          tokenApiAuthentication: o.clientAuth,
          ...(password ? { username: o.username, password: secret(o.password) } : {}),
          ...(o.scope ? { scope: o.scope } : {}),
          ...(o.audience ? { audience: o.audience } : {}),
          ...(o.resource ? { resource: o.resource } : {}),
        },
      };
    }
  }
  ctx.warnings.push(translate("api.interop.auth", { name, auth: auth.type }));
  return {};
}

/** Rewrites every string inside a written request, so no field can forget its variables. */
function mapDeep(value: unknown, fn: (text: string) => string): unknown {
  if (typeof value === "string") return fn(value);
  if (Array.isArray(value)) return value.map((item) => mapDeep(item, fn));
  if (isObj(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [fn(k), mapDeep(v, fn)]));
  return value;
}

const BODY_TYPE: Record<RawLanguage, string> = {
  json: "application/json",
  xml: "text/xml",
  html: "text/html",
  text: "text/plain",
  javascript: "text/plain",
};

function exportRequest(request: ApiRequestRow, view: ExportView, auth: AuthConfig | null, ctx: ExportContext): Json {
  const written = exportAuth(auth, request.name, ctx);
  const withQuery = written.query
    ? { ...view, params: [...(view.params.length ? view.params : splitUrl(view.url).inlineParams.map((p) => row(p.key, p.value))), row(...written.query)] }
    : view;
  const headers: Record<string, string> = {};
  for (const h of view.headers) {
    if (h.enabled && h.key) headers[h.key] = headers[h.key] === undefined ? h.value : `${headers[h.key]}, ${h.value}`;
  }
  if (written.header && !Object.keys(headers).some((k) => k.toLowerCase() === written.header![0].toLowerCase())) {
    headers[written.header[0]] = written.header[1];
  }
  const out: Json = { method: view.method.toUpperCase(), url: finalUrl(withQuery) };
  const body = view.body;
  const files = () => ctx.warnings.push(translate("api.interop.files", { name: request.name }));
  if (body.mode === "graphql" || view.protocol === "graphql") {
    const variables = parseJson(body.graphql.variables);
    out.method = "POST";
    out.bodyType = "graphql";
    out.body = JSON.stringify({
      query: body.graphql.query,
      variables: variables ?? body.graphql.variables,
      ...(body.graphql.operationName ? { operationName: body.graphql.operationName } : {}),
    });
  } else if (body.mode === "raw") {
    out.bodyType = BODY_TYPE[body.rawLanguage];
    out.body = body.raw;
  } else if (body.mode === "urlencoded") {
    out.bodyType = "application/x-www-form-urlencoded";
    out.body = body.urlencoded
      .filter((r) => r.enabled && r.key)
      .map((r) => `${encodeKeepingVars(r.key)}=${encodeKeepingVars(r.value)}`)
      .join("&");
  } else if (body.mode === "formdata") {
    const rows = body.formdata.filter((r) => r.enabled && r.key);
    out.bodyType = "multipart/form-data";
    out.form = Object.fromEntries(rows.filter((r) => r.type !== "file").map((r) => [r.key, r.value]));
    if (rows.some((r) => r.type === "file")) files();
  } else if (body.mode === "binary") {
    out.bodyType = "application/octet-stream";
    files();
  }
  if (Object.keys(headers).length > 0) out.headers = headers;
  if (written.basicAuth) out.basicAuth = written.basicAuth;
  const { timeoutMs, followRedirects, verifySsl } = view.settings;
  if (timeoutMs) out.timeout = Math.max(1, Math.round(timeoutMs / 1000));
  if (followRedirects !== null) out.follow_redirects = followRedirects;
  if (verifySsl === false) out.allow_insecure = true;
  return out;
}

/** The values a post-response script keeps for later requests, when they are plain enough to read. */
function extractionsOf(script: string): { found: { variable: string; value: Json }[]; rest: boolean } {
  const found: { variable: string; value: Json }[] = [];
  let left = script;
  left = left.replace(/^\/\/ datadog-extract (\{.*\})\n\{\n[\s\S]*?\.set\("([^"]+)"[\s\S]*?\n\}$/gm, (block, json: string, variable: string) => {
    const mark = parseJson(json);
    if (!isObj(mark)) return block;
    found.push({ variable, value: mark });
    return "";
  });
  const aliases = [...left.matchAll(/(?:const|let|var)\s+(\w+)\s*=\s*pm\.response\.json\(\)\s*;?/g)].map((m) => m[1]);
  const body = `(?:pm\\.response\\.json\\(\\)${aliases.map((a) => `|${a}`).join("")})`;
  const setter = new RegExp(
    `pm\\.(?:environment|collectionVariables|globals|variables)\\.set\\(\\s*["'\`]([\\w.-]+)["'\`]\\s*,\\s*${body}((?:\\??\\.[A-Za-z_$][\\w$]*|\\[\\d+\\])+)\\s*\\)\\s*;?`,
    "g",
  );
  left = left.replace(setter, (_, variable: string, path: string) => {
    found.push({ variable, value: { type: "http_body", parser: { type: "json_path", value: `$${path.replace(/\?/g, "")}` } } });
    return "";
  });
  for (const alias of aliases) left = left.replace(new RegExp(`(?:const|let|var)\\s+${alias}\\s*=\\s*pm\\.response\\.json\\(\\)\\s*;?`), "");
  return { found, rest: left.replace(/\/\/.*$/gm, "").trim() !== "" };
}

/** Every request of the collection in the order the tree shows them, with the folders above each. */
export function requestsInOrder(
  collection: ApiCollection,
  folders: ApiFolder[],
  requests: ApiRequestRow[],
): { request: ApiRequestRow; path: ApiFolder[] }[] {
  const out: { request: ApiRequestRow; path: ApiFolder[] }[] = [];
  const walk = (parentId: string | null, path: ApiFolder[]) => {
    if (path.length > 32) return;
    for (const node of childrenOf(collection.id, parentId, folders, requests)) {
      if (node.kind === "request") out.push({ request: node.request, path });
      else walk(node.folder.id, [...path, node.folder]);
    }
  };
  walk(null, []);
  return out;
}

export function exportDatadog(
  collection: ApiCollection,
  folders: ApiFolder[],
  requests: ApiRequestRow[],
  opts: DatadogOptions,
): InteropExport {
  const warnings: string[] = [];
  const values = new Map<string, ApiVariable>();
  for (const variable of [...(readVariables(collection.variables) ?? []), ...(opts.environment?.variables ?? [])]) {
    if (variable.enabled && variable.key) values.set(variable.key, variable);
  }
  const ctx: ExportContext = { opts, names: new VariableNames(), values, warnings };
  const multistep = opts.mode === "multistep";
  const tests: Json[] = [];
  const steps: Json[] = [];
  const shared: Used = new Map();
  const extracted = new Set<string>();
  const scripted: string[] = [];

  for (const { request, path } of requestsInOrder(collection, folders, requests)) {
    const view = readSpec(request);
    if (view.protocol !== "http" && view.protocol !== "graphql") {
      warnings.push(translate("api.interop.protocol", { name: request.name, protocol: view.protocol }));
      continue;
    }
    const used: Used = multistep ? shared : new Map();
    const expandRefs = (value: string) => refs(value, used, ctx, extracted);
    const wire = mapDeep(exportRequest(request, view, inheritedAuth(view, request, collection, folders), ctx), expandRefs) as Json;
    const wanted = view.assertions.filter((a) => a.enabled);
    const assertions = wanted.flatMap((a) => exportAssertion(a, expandRefs) ?? []);
    if (assertions.length < wanted.length) {
      warnings.push(translate("api.interop.asserts", { name: request.name, n: wanted.length - assertions.length }));
    }
    // A test with nothing to check isn't accepted; «answers without an error» is the least it can say.
    if (assertions.length === 0) assertions.push({ type: "statusCode", operator: "lessThan", target: 400 });

    const { found, rest } = extractionsOf(view.postScript);
    if (rest || view.preScript.trim() !== "" || (!multistep && found.length > 0)) scripted.push(request.name);

    if (multistep) {
      steps.push({
        name: request.name,
        subtype: "http",
        request: wire,
        assertions,
        extractedValues: found.map(({ variable, value }) => ({
          ...value,
          name: ctx.names.get(variable),
          ...(values.get(variable)?.secret ? { secure: true } : {}),
        })),
        allowFailure: false,
        isCritical: true,
      });
      for (const { variable } of found) extracted.add(variable);
    } else {
      tests.push({
        ...testShell(request.name, view.description, "http"),
        tags: path.map((folder) => `folder:${folder.name.toLowerCase().replace(/[^\p{L}\p{N}_./-]+/gu, "_")}`),
        config: { request: wire, assertions, configVariables: [...used.values()] },
      });
    }
  }

  if (multistep && steps.length > 0) {
    if (steps.length > 10) warnings.push(translate("api.interop.dd.tenSteps", { n: steps.length }));
    tests.push({ ...testShell(collection.name, collection.description, "multi"), tags: [], config: { steps, configVariables: [...shared.values()] } });
  }
  const above = [collection.pre_script, collection.post_script, ...folders.filter((f) => f.collection_id === collection.id).flatMap((f) => [f.pre_script, f.post_script])];
  if (above.some((script) => script.trim() !== "")) scripted.push(collection.name);
  if (scripted.length > 0) warnings.push(translate("api.interop.scripts", { names: listed(scripted) }));

  return {
    text: JSON.stringify(tests.length === 1 ? tests[0] : { tests }, null, 2),
    warnings: [...new Set(warnings)],
    exported: multistep ? steps.length : tests.length,
  };
}

export function listed(names: string[]): string {
  const unique = [...new Set(names)];
  return unique.length > 4 ? `${unique.slice(0, 4).join(", ")} +${unique.length - 4}` : unique.join(", ");
}

/** Paused, so creating it neither runs nor bills anything until someone turns it on in Datadog. */
function testShell(name: string, message: string, subtype: string): Json {
  return {
    name,
    type: "api",
    subtype,
    status: "paused",
    message,
    locations: ["aws:us-east-1"],
    options: { tick_every: 3600, retry: { count: 0, interval: 300 } },
  };
}
