import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => null }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {}, emit: async () => {} }));

const { SubagentsPicker } = await import("./SubagentsPicker");

const ACCENT = "text-[var(--cf-accent)]";

describe("SubagentsPicker", () => {
  it("names Settings and stays muted when the conversation chose nothing", () => {
    const html = renderToStaticMarkup(<SubagentsPicker provider="claude" value={undefined} onPick={() => {}} />);
    expect(html).not.toContain(ACCENT);
  });

  it("shows what the conversation chose, in the accent colour", () => {
    const html = renderToStaticMarkup(<SubagentsPicker provider="claude" value={{ model: "haiku", max: 2 }} onPick={() => {}} />);
    expect(html).toContain("Haiku · 2");
    expect(html).toContain(ACCENT);
  });

  it("leaves a model of another provider behind, and draws nothing where there is nothing to choose", () => {
    const html = renderToStaticMarkup(<SubagentsPicker provider="opencode" value={{ model: "haiku", max: 2 }} onPick={() => {}} />);
    expect(html).not.toContain("Haiku");
    expect(html).not.toContain(ACCENT);
    expect(renderToStaticMarkup(<SubagentsPicker provider="gemini" value={{ off: true }} onPick={() => {}} />)).toBe("");
  });

  it("says when they are off", () => {
    const html = renderToStaticMarkup(<SubagentsPicker provider="codex" value={{ off: true }} onPick={() => {}} />);
    expect(html).toContain("Off");
  });
});
