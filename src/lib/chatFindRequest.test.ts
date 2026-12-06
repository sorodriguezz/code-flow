import { describe, expect, it } from "vitest";
import { requestChatFind, takeChatFind } from "./chatFindRequest";

describe("chat find requests", () => {
  it("hands the query to its chat once", () => {
    requestChatFind("conv-1", "  orders  ");
    expect(takeChatFind("conv-2")).toBeNull();
    expect(takeChatFind("conv-1")).toBe("orders");
    expect(takeChatFind("conv-1")).toBeNull();
  });

  it("asks nothing for a blank query", () => {
    requestChatFind("conv-1", "   ");
    expect(takeChatFind("conv-1")).toBeNull();
  });

  it("keeps only the newest request for a chat", () => {
    requestChatFind("conv-1", "first");
    requestChatFind("conv-1", "second");
    expect(takeChatFind("conv-1")).toBe("second");
  });
});
