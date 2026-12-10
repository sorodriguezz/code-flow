import { describe, expect, it, vi } from "vitest";
import type { SatelliteInfo } from "../lib/tauri/windows";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => undefined)) }));

const { holdsSame } = await import("./windowStore");

const ISLAND_LABEL = "sat-chat-1";
const FIRST_CHAT: SatelliteInfo = { label: ISLAND_LABEL, kind: "chat", ref_id: "ws:w1:a" };
const TURNED_CHAT: SatelliteInfo = { label: ISLAND_LABEL, kind: "chat", ref_id: "ws:w1:b" };

describe("holdsSame", () => {
  it("is the same window only while it holds the same conversation", () => {
    expect(holdsSame([FIRST_CHAT], FIRST_CHAT)).toBe(true);
    expect(holdsSame([TURNED_CHAT], FIRST_CHAT)).toBe(false);
    expect(holdsSame([], FIRST_CHAT)).toBe(false);
  });
});
