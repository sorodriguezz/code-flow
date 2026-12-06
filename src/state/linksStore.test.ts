import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LinkNeighbor } from "../types/links";

const calls = { list: vi.fn(), add: vi.fn(), dismiss: vi.fn(), remove: vi.fn() };
vi.mock("../lib/tauri/linksCommands", () => ({
  linksList: (...args: unknown[]) => calls.list(...args),
  linksAdd: (...args: unknown[]) => calls.add(...args),
  linksDismiss: (...args: unknown[]) => calls.dismiss(...args),
  linksRemove: (...args: unknown[]) => calls.remove(...args),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

import { useLinksStore } from "./linksStore";

const neighbor = (ref: string, over: Partial<LinkNeighbor> = {}): LinkNeighbor => ({
  card: { ref, kind: "design", stage: "design", title: ref, subtitle: "", state: "", workspaceId: "w1", projectId: null, url: "", nav: {} },
  linkId: "l1",
  rel: "related",
  via: "",
  origin: "manual",
  note: "",
  outgoing: true,
  ...over,
});

beforeEach(() => {
  Object.values(calls).forEach((fn) => fn.mockReset());
  useLinksStore.setState({ byRef: {} });
});

describe("what a thing is tied to", () => {
  it("loads once per reference and keeps the workspace it was asked from", async () => {
    calls.list.mockResolvedValue([neighbor("design:d1")]);
    await useLinksStore.getState().load("note:n1", "w1");
    expect(calls.list).toHaveBeenCalledWith("note:n1", "w1");
    expect(useLinksStore.getState().byRef["note:n1"]).toMatchObject({ workspaceId: "w1", loaded: true, loading: false });
    expect(useLinksStore.getState().byRef["note:n1"].items).toHaveLength(1);
  });

  it("reads again only the things a change names, and only the ones being shown", async () => {
    calls.list.mockResolvedValue([]);
    await useLinksStore.getState().load("note:n1", "w1");
    await useLinksStore.getState().load("story:s1", "w1");
    calls.list.mockClear();
    useLinksStore.getState().refresh(["note:n1", "design:nobody-is-looking"]);
    expect(calls.list).toHaveBeenCalledTimes(1);
    expect(calls.list).toHaveBeenCalledWith("note:n1", "w1");
  });

  it("shows nothing rather than an error for a thing that cannot be read", async () => {
    calls.list.mockRejectedValue(new Error("not a reference"));
    await useLinksStore.getState().load("note:gone", "w1");
    expect(useLinksStore.getState().byRef["note:gone"]).toMatchObject({ items: [], loaded: true, loading: false });
  });

  it("drops an answer that arrives after a newer question", async () => {
    let first: (items: LinkNeighbor[]) => void = () => {};
    calls.list.mockImplementationOnce(() => new Promise<LinkNeighbor[]>((resolve) => (first = resolve)));
    calls.list.mockResolvedValueOnce([neighbor("design:new")]);
    const slow = useLinksStore.getState().load("note:n1", "w1");
    await useLinksStore.getState().load("note:n1", "w1");
    first([neighbor("design:old")]);
    await slow;
    expect(useLinksStore.getState().byRef["note:n1"].items.map((n) => n.card.ref)).toEqual(["design:new"]);
  });

  it("removes a link someone made and dismisses one the app wrote down", async () => {
    await useLinksStore.getState().unlink(neighbor("design:d1", { origin: "manual", linkId: "a" }));
    await useLinksStore.getState().unlink(neighbor("chat:ws:c1", { origin: "auto", rel: "mentions", linkId: "b" }));
    await useLinksStore.getState().unlink(neighbor("ticket:x:y:1", { origin: "derived", rel: "derived", linkId: null }));
    expect(calls.remove).toHaveBeenCalledWith("a");
    expect(calls.dismiss).toHaveBeenCalledWith("b");
    expect(calls.remove).toHaveBeenCalledTimes(1);
    expect(calls.dismiss).toHaveBeenCalledTimes(1);
  });

  it("stops following a thing nobody shows", async () => {
    calls.list.mockResolvedValue([]);
    await useLinksStore.getState().load("note:n1", "w1");
    useLinksStore.getState().drop("note:n1");
    expect(useLinksStore.getState().byRef["note:n1"]).toBeUndefined();
  });
});
