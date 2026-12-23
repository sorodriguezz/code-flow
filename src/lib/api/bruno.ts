/**
 * Bruno's «Export collection» JSON — the file its own «Import collection» reads. The reader for it
 * lives in `importers.ts` (`importBrunoJson`); keep the two in step.
 */

import { translate } from "../../state/languageStore";
import type {
  ApiAssertion,
  ApiCollection,
  ApiFolder,
  ApiRequestRow,
  AssertionOperator,
  AuthConfig,
  KeyValue,
  ApiVariable,
} from "../../types/api";
import { childrenOf, readAuthJson, readSpec, readVariables, redact, splitUrl, type ExportView } from "./exporters";
import { credential, listed, type InteropExport, type InteropOptions } from "./datadog";
import { normalizePath } from "./jsonPath";

type Json = Record<string, unknown>;

/** Bruno's own ids: 21 characters of the nanoid alphabet, which its reader checks for. */
function uid(): string {
  return crypto.randomUUID().replace(/-/g, "").slice(0, 21);
}

function pairs(rows: KeyValue[]): Json[] {
  return rows.map((row) => ({ uid: uid(), name: row.key, value: row.value, description: row.description, enabled: row.enabled }));
}

function bruVariables(vars: ApiVariable[], environment: boolean): Json[] {
  return vars.map((v) => ({
    uid: uid(),
    name: v.key,
    value: v.initialValue,
    enabled: v.enabled,
    ...(environment ? { type: "text", secret: v.secret } : { local: false }),
  }));
}

function bruAuth(auth: AuthConfig | null, opts: InteropOptions, name: string, warnings: string[]): Json {
  const secret = (value: string) => credential(value, opts, name, warnings);
  switch (auth?.type) {
    case undefined:
    case "inherit":
      return { mode: "inherit" };
    case "none":
      return { mode: "none" };
    case "basic":
      return { mode: "basic", basic: { username: auth.basic.username, password: secret(auth.basic.password) } };
    case "digest":
      return { mode: "digest", digest: { username: auth.digest.username, password: secret(auth.digest.password) } };
    case "bearer":
      return { mode: "bearer", bearer: { token: secret(auth.bearer.token) } };
    case "apikey":
      return {
        mode: "apikey",
        apikey: { key: auth.apikey.key, value: secret(auth.apikey.value), placement: auth.apikey.addTo === "query" ? "queryparams" : "header" },
      };
    case "awsv4":
      return {
        mode: "awsv4",
        awsv4: {
          accessKeyId: secret(auth.awsv4.accessKey),
          secretAccessKey: secret(auth.awsv4.secretKey),
          sessionToken: secret(auth.awsv4.sessionToken),
          service: auth.awsv4.service,
          region: auth.awsv4.region,
          profileName: "",
        },
      };
    case "oauth2": {
      const o = auth.oauth2;
      const code = o.grantType.startsWith("authorization_code");
      return {
        mode: "oauth2",
        oauth2: {
          grantType: code ? "authorization_code" : o.grantType,
          accessTokenUrl: o.accessTokenUrl,
          authorizationUrl: o.authUrl,
          callbackUrl: o.redirectUri,
          username: o.username,
          password: secret(o.password),
          clientId: o.clientId,
          clientSecret: secret(o.clientSecret),
          scope: o.scope,
          state: o.state,
          pkce: o.grantType === "authorization_code_pkce",
          credentialsPlacement: o.clientAuth === "body" ? "body" : "basic_auth_header",
          credentialsId: "credentials",
          tokenPlacement: o.addTo === "query" ? "url" : "header",
          tokenHeaderPrefix: o.headerPrefix,
          tokenQueryKey: "access_token",
          autoFetchToken: true,
          autoRefreshToken: false,
        },
      };
    }
    default:
      warnings.push(translate("api.interop.auth", { name, auth: auth!.type }));
      return { mode: "none" };
  }
}

function bruBody(view: ExportView): Json {
  const { body } = view;
  if (view.protocol === "graphql" || body.mode === "graphql") {
    return { mode: "graphql", graphql: { query: body.graphql.query, variables: body.graphql.variables } };
  }
  switch (body.mode) {
    case "raw": {
      const mode = body.rawLanguage === "json" ? "json" : body.rawLanguage === "xml" ? "xml" : "text";
      return { mode, [mode]: body.raw };
    }
    case "urlencoded":
      return { mode: "formUrlEncoded", formUrlEncoded: pairs(body.urlencoded) };
    case "formdata":
      return {
        mode: "multipartForm",
        multipartForm: body.formdata.map((row) => ({
          uid: uid(),
          type: row.type,
          name: row.key,
          value: row.type === "file" ? [row.src ?? ""] : row.value,
          description: row.description,
          contentType: "",
          enabled: row.enabled,
        })),
      };
    case "binary":
      return { mode: "file", file: [{ uid: uid(), filePath: body.binaryPath, contentType: "", selected: true }] };
    default:
      return { mode: "none" };
  }
}

const OPERATOR_OUT: Partial<Record<AssertionOperator, string>> = {
  eq: "eq",
  neq: "neq",
  lt: "lt",
  lte: "lte",
  gt: "gt",
  gte: "gte",
  contains: "contains",
  notContains: "notContains",
  matches: "matches",
  exists: "isDefined",
  notExists: "isUndefined",
};
const TYPE_OUT: Record<string, string> = { string: "isString", number: "isNumber", boolean: "isBoolean", array: "isArray", null: "isNull" };

function bruAssertion(a: ApiAssertion): Json | null {
  let name: string;
  if (a.source === "status") name = "res.status";
  else if (a.source === "time") name = "res.responseTime";
  else if (a.source === "body") name = "res.body";
  else if (a.source === "header") name = `res.headers['${a.property.toLowerCase()}']`;
  else if (a.source === "jsonpath") {
    const path = normalizePath(a.property).slice(1);
    if (/\*|\?|\.\./.test(path)) return null;
    name = `res.body${path}`;
  } else return null;
  const operator = a.operator === "isType" ? TYPE_OUT[a.expected.trim().toLowerCase()] : OPERATOR_OUT[a.operator];
  if (!operator) return null;
  return { uid: uid(), name, value: operator.startsWith("is") ? operator : `${operator} ${a.expected}`, enabled: a.enabled };
}

/** The other way: `res.body.id` + `eq 7` → a row. `null` when it isn't one of ours. */
export function bruToAssertion(name: string, value: string, enabled: boolean): ApiAssertion | null {
  const match = /^(\w+)(?:\s+([\s\S]*))?$/.exec(value.trim());
  if (!match) return null;
  const row = { id: crypto.randomUUID(), enabled, property: "", expected: match[2] ?? "" };
  const typed = Object.entries(TYPE_OUT).find(([, op]) => op === match[1]);
  const known = Object.entries(OPERATOR_OUT).find(([, op]) => op === match[1]);
  if (!typed && !known) return null;
  const rest = { ...row, operator: (typed ? "isType" : known![0]) as AssertionOperator, ...(typed ? { expected: typed[0] } : {}) };
  const subject = name.trim();
  if (subject === "res.status") return { ...rest, source: "status" };
  if (subject === "res.responseTime") return { ...rest, source: "time" };
  if (subject === "res.body") return { ...rest, source: "body" };
  const header = /^res\.headers(?:\[['"]([^'"]+)['"]\]|\.([\w-]+))$/.exec(subject);
  if (header) return { ...rest, source: "header", property: header[1] ?? header[2] };
  if (/^res\.body[.[]/.test(subject)) return { ...rest, source: "jsonpath", property: `$${subject.slice("res.body".length)}` };
  return null;
}

export function exportBruno(
  collection: ApiCollection,
  folders: ApiFolder[],
  requests: ApiRequestRow[],
  opts: InteropOptions,
): InteropExport {
  const warnings: string[] = [];
  const scripted: string[] = [];
  const withExamples: string[] = [];
  const withSettings: string[] = [];
  let exported = 0;

  const root = (docs: string, auth: Json, pre: string, post: string, vars: Json[], name: string, seq?: number): Json => {
    if (pre.trim() || post.trim()) scripted.push(name);
    return {
      request: { headers: [], auth, script: { req: pre, res: post }, vars: { req: vars, res: [] }, tests: "" },
      docs,
      ...(seq === undefined ? {} : { meta: { name, seq } }),
    };
  };

  const items = (parentId: string | null, depth: number): Json[] => {
    if (depth > 32) return [];
    return childrenOf(collection.id, parentId, folders, requests).flatMap((node, index): Json[] => {
      const seq = index + 1;
      if (node.kind === "folder") {
        const f = node.folder;
        const auth = bruAuth(readAuthJson(f.auth), opts, f.name, warnings);
        return [
          { uid: uid(), type: "folder", name: f.name, seq, root: root(f.description, auth, f.pre_script, f.post_script, [], f.name, seq), items: items(f.id, depth + 1) },
        ];
      }
      const row = node.request;
      const view = readSpec(row);
      if (view.protocol !== "http" && view.protocol !== "graphql") {
        warnings.push(translate("api.interop.protocol", { name: row.name, protocol: view.protocol }));
        return [];
      }
      if (view.preScript.trim() || view.postScript.trim()) scripted.push(row.name);
      if (view.examples.length > 0) withExamples.push(row.name);
      if (Object.values(view.settings).some((value) => value !== null && value !== undefined)) withSettings.push(row.name);
      const split = splitUrl(view.url);
      const query: KeyValue[] =
        view.params.length > 0
          ? view.params
          : split.inlineParams.map((p) => ({ id: "", key: p.key, value: p.value, description: "", enabled: true, type: "text" }));
      const live = query.filter((p) => p.enabled && p.key !== "").map((p) => `${p.key}=${p.value}`);
      const assertions = view.assertions.map(bruAssertion);
      const lost = assertions.filter((a) => a === null).length;
      if (lost > 0) warnings.push(translate("api.interop.asserts", { name: row.name, n: lost }));
      exported += 1;
      return [
        {
          uid: uid(),
          type: view.protocol === "graphql" ? "graphql-request" : "http-request",
          name: row.name,
          seq,
          request: {
            // Bruno shows the query in the URL and in its table at once, and wants both.
            url: `${split.base}${live.length > 0 ? `?${live.join("&")}` : ""}${split.fragment}`,
            method: (view.protocol === "graphql" ? "POST" : view.method).toUpperCase(),
            headers: pairs(view.headers),
            params: [
              ...pairs(query).map((p) => ({ ...p, type: "query" })),
              ...pairs(view.pathVars).map((p) => ({ ...p, type: "path" })),
            ],
            body: bruBody(view),
            auth: bruAuth(view.auth, opts, row.name, warnings),
            script: { req: view.preScript, res: view.postScript },
            vars: { req: [], res: [] },
            assertions: assertions.filter((a) => a !== null),
            tests: "",
            docs: view.description,
          },
        },
      ];
    });
  };

  const vars = redact(readVariables(collection.variables) ?? [], opts.includeSecrets);
  const collectionAuth = readAuthJson(collection.auth);
  const doc: Json = {
    name: collection.name,
    version: "1",
    items: items(null, 0),
    environments: opts.environment
      ? [{ uid: uid(), name: opts.environment.name, variables: bruVariables(redact(opts.environment.variables, opts.includeSecrets), true) }]
      : [],
    root: root(
      collection.description,
      // Nothing above a collection to inherit from.
      collectionAuth && collectionAuth.type !== "inherit" ? bruAuth(collectionAuth, opts, collection.name, warnings) : { mode: "none" },
      collection.pre_script,
      collection.post_script,
      bruVariables(vars, false),
      collection.name,
    ),
    brunoConfig: { version: "1", name: collection.name, type: "collection", ignore: ["node_modules", ".git"] },
  };
  if (scripted.length > 0) warnings.push(translate("api.interop.brunoScripts", { names: listed(scripted) }));
  if (withExamples.length > 0) warnings.push(translate("api.interop.examples", { names: listed(withExamples) }));
  if (withSettings.length > 0) warnings.push(translate("api.interop.settings", { names: listed(withSettings) }));
  return { text: JSON.stringify(doc, null, 2), warnings: [...new Set(warnings)], exported };
}
