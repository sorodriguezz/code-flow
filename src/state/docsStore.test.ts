import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DocPage } from "../types/domain";

/**
 * Publishing a document only over the wiki version it was read from: when the page changed since,
 * nothing is written and the user picks what happens — and each answer does exactly that.
 */

type Handler = (args: Record<string, unknown>) => unknown;
let handlers: Record<string, Handler> = {};
let calls: { name: string; args: Record<string, unknown> }[] = [];

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (name: string, args: Record<string, unknown> = {}) => {
    calls.push({ name, args });
    const handler = handlers[name];
    return handler ? handler(args) : null;
  },
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {}, emit: async () => {} }));
vi.mock("./notificationStore", () => ({ notify: () => {} }));

const { DOC_SAVE_MS, docSaveState, useDocsStore } = await import("./docsStore");
const { useToastStore } = await import("./toastStore");
const { useWorkspaceStore } = await import("./workspaceStore");
const { useConfirmStore } = await import("./confirmStore");

const page = {
  id: "d1",
  workspace_id: "w1",
  project_id: null,
  scope: "workspace",
  title: "Arquitectura",
  content: "# Mío",
  ado_org: "acme",
  ado_project: "Plataforma",
  wiki_id: "wiki-1",
  wiki_name: "Wiki",
  page_path: "/Arquitectura",
  wiki_state: "current",
  published_at: "",
  published_url: "",
  engine: "",
  model: "",
  version: "",
  status: "ready",
  last_error: "",
  created_at: "",
  updated_at: "",
} as unknown as DocPage;

async function asked() {
  for (let i = 0; i < 100; i++) {
    const request = useConfirmStore.getState().request;
    if (request) return request;
    await Promise.resolve();
  }
  throw new Error("nothing was asked");
}

const publishes = () => calls.filter((call) => call.name === "publish_doc_page").map((call) => call.args.overwrite);

beforeEach(() => {
  calls = [];
  useConfirmStore.setState({ request: null });
  useDocsStore.setState({ pages: [page], selectedId: "d1", draft: null, publishing: false, workspaceId: "w1", saving: false, saveError: false, pendingTitles: {}, previousByDoc: {}, runByDoc: {}, paramsByDoc: {}, loadError: "", loading: false });
  useToastStore.setState({ toasts: [] });
  let first = true;
  handlers = {
    publish_doc_page: (args) => {
      if (first && !args.overwrite) {
        first = false;
        throw "WIKI_CONFLICT::412 Precondition Failed";
      }
      return { path: "/Arquitectura", url: "https://example.invalid/wiki", updated: true, etag: '"v2"' };
    },
    reload_doc_page_from_wiki: () => ({ ...page, content: "# Suyo" }),
  };
});

describe("publishing over a page that changed", () => {
  it("asks, with keeping the work as the default and overwriting as the danger", async () => {
    const run = useDocsStore.getState().publish();
    const request = await asked();
    expect(request.choices?.map((choice) => choice.id)).toEqual(["keep", "reload", "overwrite"]);
    expect(request.choices?.[0].variant).toBe("primary");
    expect(request.choices?.[2].variant).toBe("danger");
    useConfirmStore.getState().pick("keep");
    await run;
    expect(publishes()).toEqual([false]);
    expect(useDocsStore.getState().pages[0].content).toBe("# Mío");
  });

  it("overwrites only when told to", async () => {
    const run = useDocsStore.getState().publish();
    await asked();
    useConfirmStore.getState().pick("overwrite");
    await run;
    expect(publishes()).toEqual([false, true]);
    expect(useDocsStore.getState().pages[0].published_url).toBe("https://example.invalid/wiki");
  });

  it("reloads the wiki's version over the local one", async () => {
    const run = useDocsStore.getState().publish();
    await asked();
    useConfirmStore.getState().pick("reload");
    await run;
    expect(calls.some((call) => call.name === "reload_doc_page_from_wiki")).toBe(true);
    expect(useDocsStore.getState().pages[0].content).toBe("# Suyo");
    expect(publishes()).toEqual([false]);
  });
});

const store = useDocsStore.getState;
const named = (name: string) => calls.filter((call) => call.name === name);
const other = { ...page, id: "d2", title: "Otra", content: "Dos" };

describe("saving as it is typed", () => {
  it("writes once the typing stops, and says so", async () => {
    vi.useFakeTimers();
    try {
      store().editDraft("# M");
      store().editDraft("# Mi");
      expect(docSaveState(store())).toBe("saving");
      await vi.advanceTimersByTimeAsync(DOC_SAVE_MS);
    } finally {
      vi.useRealTimers();
    }
    expect(named("set_doc_page_content").map((call) => call.args.content)).toEqual(["# Mi"]);
    expect(docSaveState(store())).toBe("saved");
    expect(store().pages[0]).toMatchObject({ content: "# Mi", wiki_state: "behind" });
  });

  it("waits for a write in flight instead of refusing to leave the document", async () => {
    let land = () => {};
    handlers.set_doc_page_content = () => new Promise<void>((resolve) => (land = resolve));
    useDocsStore.setState({ pages: [page, other] });
    store().editDraft("# Uno");
    const first = store().save();
    store().editDraft("# Uno y medio");
    const moved = store().select("d2");
    handlers.set_doc_page_content = () => null;
    land();
    expect(await first).toBe(true);
    await moved;
    expect(store().selectedId).toBe("d2");
    expect(store().pages[0].content).toBe("# Uno y medio");
  });

  it("keeps the text and stays when the write is refused", async () => {
    handlers.set_doc_page_content = () => {
      throw "disco lleno";
    };
    useDocsStore.setState({ pages: [page, other] });
    store().editDraft("# Nuevo");
    await store().select("d2");
    expect(store()).toMatchObject({ selectedId: "d1", draft: "# Nuevo" });
    expect(docSaveState(store())).toBe("error");
    handlers.set_doc_page_content = () => null;
    expect(await store().save()).toBe(true);
    expect(docSaveState(store())).toBe("saved");
  });

  it("writes a title once, and never a blank one", async () => {
    store().rename("d1", "A");
    store().rename("d1", "Ar");
    store().rename("d1", "  ");
    await store().save();
    expect(named("set_doc_page_title").map((call) => call.args.title)).toEqual(["Ar"]);
    expect(store().pages[0].title).toBe("Ar");
  });
});

describe("having it written", () => {
  beforeEach(() => {
    useWorkspaceStore.setState({ activeWorkspaceId: "w1", projectsByWorkspace: {} });
    useDocsStore.setState({ paramsByDoc: { d1: { projectIds: ["p1"], instructions: "", useContext: false } } });
  });

  it("keeps what was typed when the run is stopped", async () => {
    const rows = { d1: { ...page } };
    handlers.set_doc_page_content = (args) => {
      rows.d1.content = String(args.content);
    };
    handlers.get_doc_page = () => ({ ...rows.d1 });
    handlers.generate_doc_page = () => {
      throw "CANCELLED::";
    };
    store().editDraft("# Mío, y más");
    await store().generate("d1");
    expect(store().draft ?? store().pages[0].content).toBe("# Mío, y más");
    expect(store().previousByDoc).toEqual({});
  });

  it("goes back to the person's text, and forward again", async () => {
    handlers.generate_doc_page = () => ({ content: "# De la IA", engine: "e", model: "m", version: "1", elapsed_ms: 1, repos_read: 1 });
    store().editDraft("# Mío, y más");
    await store().generate("d1");
    expect(store().pages[0].content).toBe("# De la IA");
    await store().restorePrevious("d1");
    expect(store().pages[0].content).toBe("# Mío, y más");
    expect(store().previousByDoc).toEqual({});
    useToastStore.getState().toasts.slice(-1)[0]?.action?.run();
    await vi.waitFor(() => expect(store().pages[0].content).toBe("# De la IA"));
  });
});

describe("removing and loading", () => {
  it("leaves the document in the list when it could not be deleted", async () => {
    handlers.spec_snapshot = () => "{}";
    handlers.delete_doc_page = () => {
      throw "ocupado";
    };
    await store().remove("d1");
    expect(store()).toMatchObject({ selectedId: "d1", pages: [{ id: "d1" }] });
  });

  it("offers a deleted document back, and opens it again", async () => {
    handlers.spec_snapshot = () => "copia";
    handlers.list_doc_pages = () => [page];
    await store().remove("d1");
    expect(store()).toMatchObject({ selectedId: null, pages: [] });
    useToastStore.getState().toasts.slice(-1)[0]?.action?.run();
    await vi.waitFor(() => expect(store().selectedId).toBe("d1"));
    expect(named("spec_restore")[0].args).toEqual({ snapshot: "copia" });
  });

  it("tells a list that failed from an empty one, and tries again", async () => {
    handlers.list_doc_pages = () => {
      throw "sin base";
    };
    await store().setWorkspace("w2");
    expect(store()).toMatchObject({ pages: [], loadError: "sin base", loading: false });
    handlers.list_doc_pages = () => [other];
    await store().reload();
    expect(store()).toMatchObject({ pages: [{ id: "d2" }], loadError: "" });
  });

  it("opens a page that was written after the list was read", async () => {
    handlers.list_doc_pages = () => [other, page];
    await store().select("d2");
    expect(store()).toMatchObject({ selectedId: "d2" });
    expect(store().pages).toHaveLength(2);
  });

  it("only moves the destination once it is stored", async () => {
    const input = { id: "d1", org: "acme", project: "Plataforma", wikiId: "wiki-1", wikiName: "Wiki", pagePath: "/Otra" };
    handlers.set_doc_page_target = () => {
      throw "ocupado";
    };
    expect(await store().setTarget(input)).toBe(false);
    expect(store().pages[0].page_path).toBe("/Arquitectura");
    handlers.set_doc_page_target = () => ({ ...page, page_path: "/Otra", wiki_state: "" });
    expect(await store().setTarget(input)).toBe(true);
    expect(store().pages[0]).toMatchObject({ page_path: "/Otra", wiki_state: "" });
  });
});
