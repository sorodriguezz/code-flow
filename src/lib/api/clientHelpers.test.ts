import { describe, expect, it } from "vitest";
import { defaultAuth, defaultRequestSpec, type ApiCollection, type ApiEnvironment, type ApiFolder, type ApiRequestRow } from "../../types/api";
import { unresolvedFor, valueElsewhere, writes } from "./preflight";
import { opensAsDocument, responseFileName } from "./responseFile";
import { readFailure, withPort } from "./connectionError";
import { countChanges } from "./responseChange";
import { headerValues, jsonPathsOf, responseHeaderNames } from "./suggestions";
import { searchCollections } from "./collectionSearch";

const row = (key: string, value: string, enabled = true) => ({ id: key, key, value, description: "", enabled, type: "text" as const });
const variable = (key: string, currentValue: string) => ({ id: key, key, initialValue: "", currentValue, secret: false, enabled: true, description: "" });
const noAuth = { ...defaultAuth(), type: "none" as const };

describe("what a send is checked for", () => {
  const ctx = { local: {}, data: {}, environment: [variable("host", "a.test")], collection: [], global: [] };

  it("names the variables with no value, only from what would be sent", () => {
    const spec = defaultRequestSpec("http");
    spec.url = "https://{{host}}/{{tenant}}";
    spec.headers = [row("X-Off", "{{ignored}}", false), row("X-On", "{{token}}")];
    spec.body = { ...spec.body, mode: "none", raw: "{{notSent}}" };
    expect(unresolvedFor(spec, noAuth, ctx, [])).toEqual(["tenant", "token"]);
  });

  it("leaves out one a pre-request script names, and dynamic ones", () => {
    const spec = defaultRequestSpec("http");
    spec.url = "https://{{host}}/{{$guid}}?n={{nonce}}";
    expect(unresolvedFor(spec, noAuth, ctx, ['pm.variables.set("nonce", 1)'])).toEqual([]);
  });

  it("knows which sends write", () => {
    const http = defaultRequestSpec("http");
    expect(["GET", "head", "OPTIONS"].map((m) => writes(http, m))).toEqual([false, false, false]);
    expect(["POST", "PUT", "PATCH", "DELETE", "PURGE"].every((m) => writes(http, m))).toBe(true);
    const gql = defaultRequestSpec("graphql");
    gql.body = { ...gql.body, mode: "graphql", graphql: { query: "# mutation\nquery Q { mutations }", variables: "", operationName: "" } };
    expect(writes(gql, "POST")).toBe(false);
    gql.body.graphql.query = "mutation M { save }";
    expect(writes(gql, "POST")).toBe(true);
  });

  it("offers the value another environment has", () => {
    const env = (id: string, name: string, value: string): ApiEnvironment =>
      ({ id, name, is_global: false, variables: JSON.stringify([variable("tenant", value)]) }) as ApiEnvironment;
    expect(valueElsewhere("tenant", [env("1", "Dev", "x"), env("2", "QA", ""), env("3", "Prod", "p")], "1")).toEqual({
      environment: "Prod",
      value: "p",
      secret: false,
    });
  });
});

describe("the file a response is saved as", () => {
  const of = (headers: [string, string][], url: string, binary = true) =>
    responseFileName({ headers, body_base64: binary ? "AAAA" : null, sent: { method: "GET", url, headers: [], body_preview: "" } });

  it("takes the server's name, encoded or not, and never a path", () => {
    expect(of([["Content-Disposition", `attachment; filename="x.pdf"; filename*=UTF-8''informe%20a%C3%B1o.pdf`]], "https://a/b")).toBe("informe año.pdf");
    expect(of([["content-disposition", 'attachment; filename="../../etc/passwd"'], ["content-type", "text/plain"]], "https://a/b")).toBe("passwd.txt");
  });

  it("otherwise uses the address and the type", () => {
    expect(of([["Content-Type", "application/pdf; q=1"]], "https://a/invoices/42?x=1")).toBe("42.pdf");
    expect(of([["Content-Type", "image/png"]], "https://a/logo.png")).toBe("logo.png");
    expect(of([], "https://a/")).toBe("response.bin");
    expect(of([["Content-Type", "application/problem+json"]], "https://a/v1.2", false)).toBe("v1.2.json");
  });

  it("only offers to open what is shown, not run", () => {
    expect([opensAsDocument("a.PDF"), opensAsDocument("a.exe"), opensAsDocument("a.html"), opensAsDocument("a")]).toEqual([true, false, false, false]);
  });
});

describe("why there was no response", () => {
  it("reads the transport's sentences", () => {
    const url = "http://localhost:3000/x";
    const kind = (message: string) => readFailure(message, url).kind;
    expect(readFailure("GET x — nothing is accepting connections on localhost:3000. Is the server running, and on that port?", url)).toEqual({ kind: "refused", host: "localhost", port: "3000" });
    expect(kind('GET x — couldn\'t resolve "a". Check')).toBe("dns");
    expect(kind("GET x timed out after 30000 ms with no response")).toBe("timeout");
    expect(kind("Request cancelled")).toBe("cancelled");
    expect(kind("something new")).toBe("other");
  });

  it("changes the port and nothing else", () => {
    expect(withPort("http://localhost:3000/a?b=1", "8080")).toBe("http://localhost:8080/a?b=1");
    expect(withPort("localhost/{{id}}", "8080")).toBe("localhost:8080/{{id}}");
    expect(withPort("{{baseUrl}}/a", "8080")).toBeNull();
  });
});

it("counts what changed between two responses", () => {
  const res = (status: number, body_text: string) => ({ status, body_text, body_base64: null });
  expect(countChanges(res(200, '{"a":1,"b":[1,2]}'), res(200, '{ "b":[1,2], "a":1 }'))).toBe(0);
  expect(countChanges(res(200, '{"a":1,"b":[1,2]}'), res(404, '{"a":2,"b":[1]}'))).toBe(3);
  expect(countChanges(res(200, "a\nb"), res(200, "a\nc\nd"))).toBe(2);
});

it("suggests headers, their values and the paths of a body", () => {
  expect(headerValues("content-type")).toContain("application/json");
  expect(responseHeaderNames([["content-type", "x"]]).filter((n) => n.toLowerCase() === "content-type")).toHaveLength(1);
  expect(jsonPathsOf('{"items":[{"id":1},{"id":2}],"n":0}')).toEqual(["$.items", "$.n", "$.items[0]", "$.items[0].id"]);
  expect(jsonPathsOf("no")).toEqual([]);
});

describe("the explorer's search", () => {
  const request = (id: string, name: string, extra: Partial<ApiRequestRow> & { body?: string } = {}): ApiRequestRow => {
    const spec = defaultRequestSpec("http");
    if (extra.body) spec.body = { ...spec.body, mode: "raw", raw: extra.body };
    return { id, name, method: "GET", url: "https://a", collection_id: "c1", folder_id: null, protocol: "http", spec: JSON.stringify(spec), ...extra } as ApiRequestRow;
  };
  const collections = [{ id: "c1", name: "A" }] as ApiCollection[];
  const folders = [{ id: "f1", name: "Pagos", collection_id: "c1", parent_id: null, description: "" }] as ApiFolder[];

  it("finds text in the body and says so, names first", () => {
    const found = searchCollections("rut", collections, folders, [request("1", "Crear", { body: '{"RUT":1}' }), request("2", "Buscar rut")], 100);
    expect(found.hits.map((h) => (h.kind === "request" ? [h.request.id, h.place] : []))).toEqual([["2", "name"], ["1", "body"]]);
  });

  it("finds folders and what is in them, and says how many there were past the limit", () => {
    const found = searchCollections("pagos", collections, folders, [request("1", "Uno", { folder_id: "f1" }), request("2", "Otra")], 1);
    expect(found).toMatchObject({ total: 2, hits: [{ kind: "folder" }] });
  });
});
