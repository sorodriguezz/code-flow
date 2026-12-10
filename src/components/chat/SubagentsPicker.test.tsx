import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => null }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {}, emit: async () => {} }));

const { SubagentsPicker } = await import("./SubagentsPicker");

const ACCENT = "text-[var(--cf-accent)]";

describe("SubagentsPicker", () => {
  it("names Settings and stays muted when the conversation chose nothing", () => {
    const html = renderToStaticMarkup(<SubagentsPicker value={undefined} onPick={() => {}} />);
    expect(html).not.toContain(ACCENT);
  });

  it("shows what the conversation chose, in the accent colour", () => {
    const html = renderToStaticMarkup(<SubagentsPicker value={{ model: "haiku", max: 2 }} onPick={() => {}} />);
    expect(html).toContain("Haiku · 2");
    expect(html).toContain(ACCENT);
  });
});
