import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/**
 * «Tu espacio»: the rail's apps are ordered by dragging a row by its grip. The grip is the only
 * handle on a row — the rest is the checkbox's label — and it is a button with a name, so the
 * keyboard has a way to the same move.
 */

vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => null }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {}, emit: async () => {} }));
vi.mock("../../state/languageStore", () => ({
  useT: () => (key: string, params?: Record<string, string>) => (params?.name ? `${key}:${params.name}` : key),
  translate: (key: string) => key,
  useLanguageStore: (select: (s: { language: string }) => unknown) => select({ language: "en" }),
}));

// A stand-in for the store, read the way the pane reads it. The real one is rendered on a server
// here, where a store answers with the state it started with whatever was set since.
const rail = vi.hoisted(() => ({ railOrder: [] as string[], railHidden: [] as string[] }));
vi.mock("../../state/layoutStore", () => ({
  useLayoutStore: (select: (s: Record<string, unknown>) => unknown) =>
    select({ ...rail, setRailOrder: () => {}, setRailAppHidden: () => {}, applyWorkProfile: () => {} }),
}));

const { APPS, appKey } = await import("../../lib/railApps");
const { RailSettings } = await import("./RailSettings");

const grips = (html: string) => html.match(/aria-label="rail\.drag:[^"]*"/g) ?? [];

describe("RailSettings", () => {
  it("gives every shown app a grip of its own, and no arrows", () => {
    rail.railHidden = [];
    const html = renderToStaticMarkup(<RailSettings />);
    expect(grips(html)).toHaveLength(APPS.length);
    expect(html).not.toContain("rail.moveUp");
    expect(html).toContain("profiles.title");
    expect(html).toContain("rail.appsTitle");
  });

  it("lists an app put away after the shown ones, with nothing to drag it by", () => {
    const away = appKey(APPS[0]);
    rail.railHidden = [away];
    const html = renderToStaticMarkup(<RailSettings />);
    expect(grips(html)).toHaveLength(APPS.length - 1);
    expect(html).not.toContain(`rail.drag:${APPS[0].labelKey}`);
    // Still listed, so it can be brought back.
    expect(html.lastIndexOf(APPS[0].labelKey)).toBeGreaterThan(html.lastIndexOf("rail.drag:"));
  });
});
