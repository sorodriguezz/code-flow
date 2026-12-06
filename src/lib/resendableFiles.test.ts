import { describe, expect, it } from "vitest";
import { resendableFiles } from "./resendableFiles";

describe("resendableFiles", () => {
  it("keeps the files that name their staged copy, live or reloaded", () => {
    const live = { id: "a-1.png", name: "shot.png", path: "/tmp/a-1.png", isImage: true, bytes: 120 };
    const reloaded = { id: "b-2.csv", name: "orders.csv", path: "/tmp/b-2.csv", isImage: false, bytes: 0 };
    expect(resendableFiles([live, reloaded])).toEqual([live, reloaded]);
  });

  it("leaves out a chip with no id to resolve", () => {
    expect(resendableFiles([{ name: "old.txt" }, { name: "x", id: "" } as { name: string }])).toEqual([]);
    expect(resendableFiles(undefined)).toEqual([]);
  });
});
