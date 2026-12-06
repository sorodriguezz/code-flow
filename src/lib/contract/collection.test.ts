import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

import { requestsOf, toSent, unbuilt } from "./collection";
import { resolveRequest } from "../api/send";
import { defaultApiSettings, defaultRequestSpec, type ApiFolder, type ApiRequestRow, type ApiRequestSpec, type ApiVariable } from "../../types/api";
import type { VariableContext } from "../api/variables";

const variable = (key: string, value: string): ApiVariable => ({ id: key, key, initialValue: "", currentValue: value, secret: false, enabled: true, description: "" });
const ctx: VariableContext = { local: {}, data: {}, environment: [variable("base", "https://shop.example.com/v1"), variable("token", "tok-123")], collection: [variable("tenant", "acme")], global: [] };
const row = (id: string, folder: string | null, order: number, collection = "c1"): ApiRequestRow => ({ id, collection_id: collection, folder_id: folder, name: id, protocol: "http", method: "GET", url: "", spec: "{}", sort_order: order, created_at: "", updated_at: "" });
const folder = (id: string, parent: string | null, order: number): ApiFolder => ({ id, collection_id: "c1", parent_id: parent, name: id, description: "", auth: "", pre_script: "", post_script: "", sort_order: order, created_at: "", updated_at: "" });
const kv = (key: string, value: string) => ({ id: key, key, value, description: "", enabled: true });

async function sent(spec: ApiRequestSpec) {
  return toSent({ id: "r1", name: "Create order" }, spec, await resolveRequest(spec, ctx, [spec.auth], defaultApiSettings()), ctx);
}

describe("a collection's requests, for the contract check", () => {
  it("lists them in the tree's order: a node's requests before its subfolders", () => {
    const tree = {
      folders: [folder("f2", null, 2), folder("f1", null, 1), folder("f1a", "f1", 1)],
      requests: [row("deep", "f1a", 1), row("root-b", null, 2), row("root-a", null, 1), row("in-f2", "f2", 1), row("in-f1", "f1", 1), row("other", null, 1, "c2")],
    };
    expect(requestsOf(tree, "c1").map((r) => r.id)).toEqual(["root-a", "root-b", "in-f1", "deep", "in-f2"]);
  });

  it("is what the client would send: variables resolved, the query built, auth applied", async () => {
    const spec: ApiRequestSpec = {
      ...defaultRequestSpec("http"),
      method: "post",
      url: "{{base}}/orders/:id/lines",
      pathVars: [kv("id", "42")],
      params: [kv("status", "{{status}}"), kv("tenant", "{{tenant}}")],
      headers: [kv("X-Tenant", "{{tenant}}")],
      body: { ...defaultRequestSpec("http").body, mode: "raw", rawLanguage: "json", raw: '{"sku": "a-1", "qty": {{qty}}}' },
      auth: { ...defaultRequestSpec("http").auth, type: "bearer", bearer: { token: "{{token}}" } },
    };
    const request = await sent(spec);
    expect(request.method).toBe("POST");
    // What nobody defines stays as typed: the check reads it as a value known only when sending.
    expect(request.url).toBe("https://shop.example.com/v1/orders/42/lines?status=%7B%7Bstatus%7D%7D&tenant=acme");
    expect(request.body).toEqual({ kind: "text", text: '{"sku": "a-1", "qty": {{qty}}}', contentType: "application/json", fields: [] });
    // Headers cross by name; only the content type keeps its value, and a credential never does.
    expect(request.headers).toEqual([
      ["X-Tenant", ""],
      ["Content-Type", "application/json"],
      ["Authorization", ""],
    ]);
    expect(JSON.stringify(request)).not.toContain("tok-123");
    expect(request.graphql).toBeNull();
    expect(request.grpc).toBeNull();
  });

  it("carries a form's fields, a GraphQL document and a gRPC call", async () => {
    const base = defaultRequestSpec("http");
    const form = await sent({ ...base, method: "POST", url: "{{base}}/customers", body: { ...base.body, mode: "urlencoded", urlencoded: [kv("name", "{{tenant}}"), { ...kv("skip", "x"), enabled: false }] } });
    expect(form.body).toEqual({ kind: "urlencoded", text: "", contentType: "", fields: [["name", "acme"]] });

    const gql = defaultRequestSpec("graphql");
    const graphql = await sent({ ...gql, url: "{{base}}/graphql", body: { ...gql.body, mode: "graphql", graphql: { query: "query Orders { orders { id } }", variables: "{}", operationName: " Orders " } } });
    expect(graphql.graphql).toEqual({ query: "query Orders { orders { id } }", operationName: "Orders" });

    const rpc = defaultRequestSpec("grpc");
    const grpc = await sent({ ...rpc, url: "localhost:50051", grpc: { ...rpc.grpc, service: "shop.v1.Orders", method: "Get", messageJson: '{"tenant": "{{tenant}}"}' } });
    expect(grpc.grpc).toEqual({ service: "shop.v1.Orders", method: "Get", message: '{"tenant": "acme"}' });
  });

  it("says why a request could not be built instead of dropping it", () => {
    const request = unbuilt({ id: "r9", name: "Broken" }, defaultRequestSpec("graphql"), new Error("GraphQL variables are not valid JSON"));
    expect(request).toMatchObject({ id: "r9", name: "Broken", protocol: "graphql", error: "GraphQL variables are not valid JSON", url: "" });
  });
});
