import { describe, expect, it } from "vitest";
import { detectFormat, importAny } from "./importers";
import { exportDatadog } from "./datadog";
import { exportBruno } from "./bruno";
import { buildImportPayload } from "./importPayload";
import {
  defaultAuth,
  defaultRequestSpec,
  type ApiCollection,
  type ApiFolder,
  type ApiRequestRow,
  type ApiRequestSpec,
  type ApiVariable,
  type ImportedItem,
} from "../../types/api";

const kv = (key: string, value: string, enabled = true) => ({ id: key, key, value, description: "", enabled, type: "text" as const });
const variable = (key: string, value: string, secret = false): ApiVariable => ({
  id: key, key, initialValue: value, currentValue: "", secret, enabled: true, description: "",
});

/** The published example of Datadog's own client, trimmed to what an HTTP test carries. */
const HTTP_TEST = {
  config: {
    assertions: [
      { operator: "is", property: "{{ PROPERTY }}", target: "text/html", type: "header" },
      { operator: "lessThan", target: 2000, type: "responseTime", timingsScope: "withoutDNS" },
      { operator: "validatesJSONPath", target: { jsonPath: "topKey", operator: "isNot", targetValue: "0" }, type: "body" },
      { operator: "validatesJSONSchema", target: { metaSchema: "draft-07", jsonSchema: "{}" }, type: "body" },
      { operator: "md5", target: "a", type: "bodyHash" },
      { code: "const hello = 'world';", type: "javascript" },
    ],
    configVariables: [{ example: "content-type", name: "PROPERTY", pattern: "content-type", type: "text" }],
    variablesFromScript: 'dd.variable.set("FOO", "foo")',
    request: {
      headers: { unique: "abc" },
      method: "GET",
      timeout: 10,
      url: "https://example.com/a?x=1",
      proxy: { url: "https://example.com", headers: {} },
      basicAuth: {
        accessTokenUrl: "https://token.example.com", audience: "audience", clientId: "client-id", clientSecret: "client-secret",
        resource: "resource", scope: "yoyo", tokenApiAuthentication: "header", type: "oauth-client",
      },
      persistCookies: true,
    },
  },
  locations: ["aws:us-east-2"], message: "Notify", name: "Home", subtype: "http", tags: ["testing:api"], type: "api",
  options: { allow_insecure: true, follow_redirects: true, tick_every: 60 },
};

const MULTI_TEST = {
  type: "api", subtype: "multi", name: "Login flow", message: "", locations: ["aws:us-east-2"], options: { tick_every: 60 },
  config: {
    steps: [
      {
        name: "Login", subtype: "http",
        request: { method: "POST", url: "https://example.com/login", bodyType: "application/json", body: '{"user":"x"}' },
        assertions: [{ operator: "is", type: "statusCode", target: 200 }],
        extractedValues: [
          { name: "AUTH_TOKEN", type: "http_body", secure: true, parser: { type: "json_path", value: "$.data.token" } },
          { name: "SERVER", type: "http_header", field: "server", parser: { type: "raw" } },
          { name: "DEEP", type: "http_body", parser: { type: "json_path", value: "$..id" } },
        ],
      },
      { name: "Wait", subtype: "wait", value: 1 },
      { name: "SSL", subtype: "ssl", request: { host: "example.org", port: 443 }, assertions: [] },
      { name: "gRPC", subtype: "grpc", request: { host: "grpc.example.com", port: 443, service: "a.B", method: "Index", message: "{}", callType: "unary" }, assertions: [] },
      { name: "Socket", subtype: "websocket", request: { url: "ws://example.com/ws", message: "hi" }, assertions: [] },
      { name: "Me", subtype: "http", request: { method: "GET", url: "https://example.com/me", headers: { Authorization: "Bearer {{ AUTH_TOKEN }}" } }, assertions: [] },
    ],
  },
};

const spec = (item: ImportedItem | undefined): ApiRequestSpec => {
  if (item?.kind !== "request") throw new Error("not a request");
  return item.spec;
};

describe("Datadog import", () => {
  it("reads an HTTP test: request, sign-in, checks and variables", async () => {
    const text = JSON.stringify(HTTP_TEST);
    expect(detectFormat(text)).toBe("datadog");
    const result = await importAny(text);
    const request = spec(result.collections[0].items[0]);
    expect(request.url).toBe("https://example.com/a");
    expect(request.params.map((p) => [p.key, p.value])).toEqual([["x", "1"]]);
    expect(request.settings).toMatchObject({ timeoutMs: 10_000, followRedirects: true, verifySsl: false });
    expect(request.auth.oauth2).toMatchObject({ grantType: "client_credentials", clientId: "client-id", scope: "yoyo", clientAuth: "header" });
    expect(request.assertions?.map((a) => [a.source, a.property, a.operator, a.expected])).toEqual([
      ["header", "{{PROPERTY}}", "eq", "text/html"],
      ["time", "", "lt", "2000"],
      ["jsonpath", "$.topKey", "neq", '"0"'],
    ]);
    expect(result.collections[0].variables[0]).toMatchObject({ key: "PROPERTY", initialValue: "content-type" });
    // Three checks, the proxy, the script and the schedule have no place here, and each says so.
    expect(result.warnings.length).toBeGreaterThanOrEqual(4);
  });

  it("reads a multistep test: order, handed-over values, and what is not a request", async () => {
    const result = await importAny(JSON.stringify({ tests: [MULTI_TEST, HTTP_TEST, { ...HTTP_TEST, type: "browser" }] }));
    const [folder, single] = result.collections[0].items;
    if (folder.kind !== "folder") throw new Error("not a folder");
    expect(folder.items.map((i) => i.name)).toEqual(["Login", "gRPC", "Socket", "Me"]);
    expect(single.name).toBe("Home");
    const login = spec(folder.items[0]);
    expect(login.postScript).toContain('pm.collectionVariables.set("AUTH_TOKEN"');
    expect(login.postScript).toContain("pm.response.json().data.token");
    expect(login.postScript).toContain('headers.get("server")');
    expect(login.postScript).not.toContain("DEEP");
    expect(spec(folder.items[1])).toMatchObject({ url: "grpc.example.com:443", grpc: { service: "a.B", method: "Index", useTls: true } });
    expect(spec(folder.items[2]).websocket.draftMessage).toBe("hi");
    expect(spec(folder.items[3]).headers[0].value).toBe("Bearer {{AUTH_TOKEN}}");
    expect(result.collections[0].variables.find((v) => v.key === "AUTH_TOKEN")?.secret).toBe(true);
    for (const what of ["Wait", "SSL", "DEEP"]) expect(result.warnings.some((w) => w.includes(what))).toBe(true);
  });

  it("keeps apart two tests that define the same variable differently", async () => {
    const make = (name: string, value: string) => ({
      ...HTTP_TEST, name,
      config: { request: { method: "GET", url: "{{ HOST }}/x" }, assertions: [], configVariables: [{ name: "HOST", type: "text", pattern: value }] },
    });
    const result = await importAny(JSON.stringify([make("a", "https://a"), make("b", "https://b")]));
    expect(result.collections[0].items.map((i) => spec(i).url)).toEqual(["{{HOST}}/x", "{{HOST_2}}/x"]);
    expect(result.collections[0].variables.map((v) => v.initialValue)).toEqual(["https://a", "https://b"]);
  });

  it("reads the global variables as an environment", async () => {
    const result = await importAny(
      JSON.stringify({ variables: [{ name: "TOKEN", description: "d", tags: [], value: { secure: true } }, { name: "HOST", tags: [], value: { value: "h" } }] }),
    );
    expect(result.format).toBe("datadog");
    expect(result.environments[0].variables.map((v) => [v.key, v.initialValue, v.secret])).toEqual([["TOKEN", "", true], ["HOST", "h", false]]);
  });

  it("takes a script name or a path as text, never as code", async () => {
    const evil = 'a"); alert(1); ("';
    const test = structuredClone(MULTI_TEST);
    test.config.steps[0].extractedValues = [{ name: evil, type: "http_header", field: evil, parser: { type: "raw" } }];
    const login = spec((await importAny(JSON.stringify(test))).collections[0].items[0]);
    expect(login.postScript).toContain(JSON.stringify(evil));
    expect(() => new Function("pm", login.postScript)).not.toThrow();
  });
});

// ---------------------------------------------------------------------------

function sample(): { collection: ApiCollection; folders: ApiFolder[]; requests: ApiRequestRow[] } {
  const stamp = { created_at: "", updated_at: "" };
  const bearer = defaultAuth("bearer");
  bearer.bearer.token = "{{token}}";
  const collection = {
    ...stamp, id: "c", workspace_id: "w", name: "Orders", description: "docs", auth: JSON.stringify(bearer), pre_script: "", post_script: "",
    variables: JSON.stringify([variable("baseUrl", "https://{{host}}"), variable("host", "api.example.com"), variable("token", "s3cr3t", true)]),
    sort_order: 0, pinned: false,
  } as unknown as ApiCollection;
  const folders = [
    { ...stamp, id: "f", collection_id: "c", parent_id: null, name: "Version 1", description: "", auth: "", pre_script: "", post_script: "", sort_order: 0 },
  ] as unknown as ApiFolder[];
  const row = (id: string, folder: string | null, order: number, name: string, patch: Partial<ApiRequestSpec>): ApiRequestRow => {
    const full = { ...defaultRequestSpec(patch.protocol ?? "http"), ...patch };
    return { ...stamp, id, collection_id: "c", folder_id: folder, name, protocol: full.protocol, method: full.method, url: full.url, spec: JSON.stringify(full), sort_order: order } as unknown as ApiRequestRow;
  };
  const body = (patch: object) => ({ ...defaultRequestSpec().body, ...patch });
  const basic = defaultAuth("basic");
  basic.basic = { username: "ana", password: "typed-password" };
  const check = (source: "status" | "jsonpath" | "size" | "header", property: string, operator: "eq" | "exists" | "lt", expected: string) => ({ id: property + source, enabled: true, source, property, operator, expected });
  return {
    collection,
    folders,
    requests: [
      row("1", "f", 0, "Create", {
        method: "POST", url: "{{baseUrl}}/orders/:id", pathVars: [kv("id", "42")], params: [kv("q", "a b"), kv("off", "1", false)],
        headers: [kv("X-A", "1"), kv("X-Off", "1", false)],
        body: body({ mode: "raw", raw: '{"id":"{{$guid}}"}', rawLanguage: "json" }),
        assertions: [check("status", "", "eq", "201"), check("jsonpath", "$.id", "exists", ""), check("size", "", "lt", "10")],
        postScript: 'const data = pm.response.json();\npm.environment.set("orderId", data.items[0].id);',
      }),
      row("2", "f", 1, "Read", { url: "{{baseUrl}}/orders/{{orderId}}", auth: basic, assertions: [check("header", "content-type", "eq", "application/json")] }),
      row("3", null, 1, "Socket", { protocol: "websocket", url: "wss://x" }),
      row("4", null, 2, "Search", {
        protocol: "graphql", method: "POST", url: "{{baseUrl}}/graphql",
        body: body({ mode: "graphql", graphql: { query: "{ a }", variables: '{"n":1}', operationName: "" } }),
      }),
    ],
  };
}

describe("Datadog export", () => {
  it("writes one paused test per request, with inherited sign-in and only the variables it uses", () => {
    const s = sample();
    const out = exportDatadog(s.collection, s.folders, s.requests, { includeSecrets: false, mode: "tests" });
    const doc = JSON.parse(out.text);
    expect(doc.tests).toHaveLength(3);
    const [create, read] = doc.tests;
    expect(create).toMatchObject({ type: "api", subtype: "http", status: "paused", name: "Create", tags: ["folder:version_1"] });
    expect(create.locations.length).toBeGreaterThan(0);
    expect(create.config.request).toMatchObject({
      method: "POST", url: "{{ BASE_URL }}/orders/42?q=a%20b", bodyType: "application/json", body: '{"id":"{{ RANDOM_UUID }}"}',
      headers: { "X-A": "1", Authorization: "Bearer {{ TOKEN }}" },
    });
    expect(create.config.configVariables).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "BASE_URL", pattern: "https://api.example.com" }),
        expect.objectContaining({ name: "TOKEN", pattern: "", secure: true }),
        expect.objectContaining({ name: "RANDOM_UUID", pattern: "{{ uuid }}" }),
      ]),
    );
    expect(create.config.assertions).toHaveLength(2);
    expect(read.config.request.basicAuth).toEqual({ type: "web", username: "ana", password: "" });
    expect(out.text).not.toContain("s3cr3t");
    expect(out.text).not.toContain("typed-password");
    for (const what of ["Socket", "Create", "Read", "orderId"]) expect(out.warnings.some((w) => w.includes(what))).toBe(true);
  });

  it("includes the secrets only when asked", () => {
    const s = sample();
    const out = exportDatadog(s.collection, s.folders, s.requests, { includeSecrets: true, mode: "tests" });
    expect(out.text).toContain("s3cr3t");
    expect(out.text).toContain("typed-password");
  });

  it("writes a multistep test that hands a value to the next step, and reads it back", async () => {
    const s = sample();
    const out = exportDatadog(s.collection, s.folders, s.requests, { includeSecrets: false, mode: "multistep" });
    const doc = JSON.parse(out.text);
    expect(doc.subtype).toBe("multi");
    expect(doc.config.steps.map((step: { name: string }) => step.name)).toEqual(["Create", "Read", "Search"]);
    expect(doc.config.steps[0].extractedValues).toEqual([{ type: "http_body", name: "ORDER_ID", parser: { type: "json_path", value: "$.items[0].id" } }]);
    expect(doc.config.steps[1].request.url).toBe("{{ BASE_URL }}/orders/{{ ORDER_ID }}");
    // Filled in by the step before it, so it isn't asked for.
    expect(doc.config.configVariables.map((v: { name: string }) => v.name)).not.toContain("ORDER_ID");
    const back = await importAny(out.text);
    expect(back.format).toBe("datadog");
    const create = spec(back.collections[0].items[0]);
    expect(create.postScript).toContain("pm.response.json().items[0].id");
    expect(create.assertions?.map((a) => [a.source, a.operator])).toEqual([["status", "eq"], ["jsonpath", "exists"]]);
    expect(spec(back.collections[0].items[2]).body.graphql.query).toBe("{ a }");
  });

  it("carries an extraction through a round trip", async () => {
    const first = await importAny(JSON.stringify(MULTI_TEST));
    const payload = buildImportPayload("datadog", first.collections, []);
    const stored = payload.collections[0];
    const requests = stored.items.map((item, i) => ({ id: String(i), collection_id: "c", folder_id: null, sort_order: i, ...item, method: "", url: "" })) as unknown as ApiRequestRow[];
    const collection = { ...sample().collection, ...stored, id: "c" } as unknown as ApiCollection;
    const again = JSON.parse(exportDatadog(collection, [], requests, { includeSecrets: false, mode: "multistep" }).text);
    expect(again.config.steps[0].extractedValues).toEqual([
      { name: "AUTH_TOKEN", type: "http_body", secure: true, parser: { type: "json_path", value: "$.data.token" } },
      { name: "SERVER", type: "http_header", field: "server", parser: { type: "raw" } },
    ]);
  });
});

describe("Bruno export", () => {
  it("round-trips through the reader", async () => {
    const s = sample();
    const out = exportBruno(s.collection, s.folders, s.requests, {
      includeSecrets: false,
      environment: { name: "Local", variables: [variable("host", "localhost"), variable("key", "hidden", true)] },
    });
    expect(detectFormat(out.text)).toBe("bruno");
    expect(out.text).not.toContain("s3cr3t");
    expect(out.text).not.toContain("typed-password");
    expect(out.text).not.toContain("hidden");
    const back = await importAny(out.text);
    const collection = back.collections[0];
    expect(collection.auth?.bearer.token).toBe("{{token}}");
    expect(collection.variables.map((v) => v.key)).toEqual(["baseUrl", "host", "token"]);
    expect(back.environments[0].variables.map((v) => [v.key, v.secret])).toEqual([["host", false], ["key", true]]);
    const folder = collection.items[0];
    if (folder.kind !== "folder") throw new Error("not a folder");
    const create = spec(folder.items[0]);
    expect(create.url).toBe("{{baseUrl}}/orders/:id");
    expect(create.params.map((p) => [p.key, p.enabled])).toEqual([["q", true], ["off", false]]);
    expect(create.pathVars[0]).toMatchObject({ key: "id", value: "42" });
    expect(create.auth.type).toBe("inherit");
    expect(create.assertions?.map((a) => [a.source, a.property, a.operator, a.expected])).toEqual([
      ["status", "", "eq", "201"],
      ["jsonpath", "$.id", "exists", ""],
    ]);
    expect(spec(collection.items[1]).body.graphql.query).toBe("{ a }");
  });
});
