import { describe, expect, it } from "vitest";
import { chatModeFlags, chatModeOf, nextChatMode } from "./chatMode";

describe("chatMode", () => {
  it("a click walks Editar → Plan → Guía → Editar", () => {
    expect(nextChatMode("edit")).toBe("plan");
    expect(nextChatMode("plan")).toBe("guide");
    expect(nextChatMode("guide")).toBe("edit");
  });

  it("guide is a read-only turn: its flags keep plan on", () => {
    expect(chatModeFlags("guide")).toEqual({ plan: true, guide: true });
    expect(chatModeFlags("plan")).toEqual({ plan: true, guide: false });
    expect(chatModeFlags("edit")).toEqual({ plan: false, guide: false });
  });

  it("guide without plan reads as Editar", () => {
    expect(chatModeOf(false, true)).toBe("edit");
    expect(chatModeOf(true, true)).toBe("guide");
    expect(chatModeOf(true, undefined)).toBe("plan");
    expect(chatModeOf(undefined, undefined)).toBe("edit");
  });
});
