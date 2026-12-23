import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A collection run apart from its window: it goes on and says so when it ends, repeating what failed
 * sends only that — with the variables the first run left — and a protected environment asks once.
 */

const sent: { method: string; url: string }[] = [];
let answer: (url: string) => number = () => 200;

vi.mock("@tauri-apps/api/core", () => ({ invoke: () => Promise.resolve(null) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => {}), emit: () => Promise.resolve() }));
vi.mock("../../lib/api/scriptTrust", async (load) => ({
  ...(await load<typeof import("../../lib/api/scriptTrust")>()),
  gateScripts: () => Promise.resolve({ allows: () => true, skipped: [] }),
}));
vi.mock("../../lib/api/scriptChain", async (load) => ({
  ...(await load<typeof import("../../lib/api/scriptChain")>()),
  // A script here only does one thing: leave a token behind, the way a login's would.
  runScriptChain: (scripts: { code: string }[], ctx: { scopes: { environment: unknown[] } }) =>
    Promise.resolve({
      scopes: scripts.some((script) => script.code.includes("token"))
        ? { ...ctx.scopes, environment: [{ id: "t", key: "token", initialValue: "", currentValue: "abc", secret: false, enabled: true, description: "" }] }
        : ctx.scopes,
      console: [],
      tests: [],
      errors: [],
      nextRequest: null,
      visualizer: null,
    }),
}));
vi.mock("../../lib/api/send", async (load) => ({
  ...(await load<typeof import("../../lib/api/send")>()),
  sendResolved: (request: { method: string; url: string }) => {
    sent.push({ method: request.method, url: request.url });
    const status = answer(request.url);
    if (status === 0) return Promise.reject("nothing is accepting connections on localhost");
    return Promise.resolve({ status, status_text: "", http_version: "", headers: [], body_text: "{}", body_base64: null, size_bytes: 2, duration_ms: 1, timings: {}, redirects: [], set_cookies: [], sent: {} });
  },
}));

const { useApiStore } = await import("../../state/apiStore");
const { useApiRuntimeStore } = await import("../../state/apiRuntimeStore");
const { useApiModalStore } = await import("../../state/apiModalStore");
const { useToastStore } = await import("../../state/toastStore");
const { useConfirmStore } = await import("../../state/confirmStore");
const { defaultRequestSpec } = await import("../../types/api");
const { clearCollectionRun, failedRounds, startCollectionRun, useCollectionRunStore } = await import("./collectionRun");

const row = (id: string, method: string, url: string, postScript = "") => ({
  id,
  collection_id: "c",
  folder_id: null,
  name: id,
  protocol: "http",
  method,
  url,
  spec: JSON.stringify({ ...defaultRequestSpec("http"), method, url, postScript }),
  sort_order: 0,
});
const base = { collectionId: "c", folderId: null, iterations: 1, delayMs: 0, data: [], persistVariables: false, stopOnError: false };

beforeEach(() => {
  sent.length = 0;
  answer = () => 200;
  useApiStore.setState({ workspaceId: null } as never);
  useApiStore.setState({
    workspaceId: "w",
    collections: [{ id: "c", workspace_id: "w", name: "Tienda", variables: "[]", auth: null, pre_script: "", post_script: "" }],
    folders: [],
    requests: [row("login", "GET", "http://a/login", "token"), row("orders", "GET", "http://a/orders?t={{token}}"), row("create", "POST", "http://a/orders")],
    environments: [{ id: "e", workspace_id: "w", name: "Producción", is_global: false, variables: "[]", protected: false }],
    activeEnvironmentId: "e",
  } as never);
  useApiModalStore.setState({ modal: null });
  useToastStore.setState({ toasts: [] });
});

describe("a collection run", () => {
  it("repeats only what failed, with the variables the run left", async () => {
    answer = (url) => (url.includes("orders") ? 0 : 200);
    await startCollectionRun({ ...base, requestIds: ["login", "orders"] });
    const report = useCollectionRunStore.getState().report!;
    expect(failedRounds(report)).toEqual([{ iteration: 0, requestIds: ["orders"] }]);

    sent.length = 0;
    answer = () => 200;
    await startCollectionRun({ ...base, requestIds: ["login", "orders"], only: failedRounds(report) });
    expect(sent).toEqual([{ method: "GET", url: "http://a/orders?t=abc" }]);
    expect(useCollectionRunStore.getState().onlyFailed).toBe(true);
  });

  it("says how it went only when its window is closed", async () => {
    useApiModalStore.setState({ modal: { kind: "runner", collectionId: "c", folderId: null } });
    await startCollectionRun({ ...base, requestIds: ["login"] });
    expect(useToastStore.getState().toasts).toHaveLength(0);

    useApiModalStore.setState({ modal: null });
    await startCollectionRun({ ...base, requestIds: ["login"] });
    expect(useToastStore.getState().toasts).toHaveLength(1);
    expect(useApiRuntimeStore.getState().runnerRunning).toBe(false);
  });

  it("asks before writing in a protected environment, and not for reading", async () => {
    useApiStore.setState((s) => ({ environments: s.environments.map((e) => ({ ...e, protected: true })) }));
    await startCollectionRun({ ...base, requestIds: ["login"] });
    expect(sent).toHaveLength(1);

    const run = startCollectionRun({ ...base, requestIds: ["login", "create"] });
    await vi.waitFor(() => expect(useConfirmStore.getState().request).not.toBeNull());
    useConfirmStore.getState().request!.settle(null);
    expect(await run).toBe(false);
    expect(sent).toHaveLength(1);
  });

  it("ends, and is forgotten, when the workspace changes under it", async () => {
    answer = () => {
      useApiStore.setState({ workspaceId: "other" });
      return 200;
    };
    await startCollectionRun({ ...base, requestIds: ["login", "orders"], persistVariables: true });
    expect(sent).toHaveLength(1);
    expect(useCollectionRunStore.getState().report).toBeNull();
    expect(useApiRuntimeStore.getState().runnerRunning).toBe(false);
    clearCollectionRun();
  });
});
