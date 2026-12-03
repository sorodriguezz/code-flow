import { describe, expect, it } from "vitest";
import { formatSize, isApi, isFailed, splitAddress } from "./DevPanel";
import type { DevRequest } from "../../lib/tauri/browserCommands";

const request = (over: Partial<DevRequest>): DevRequest => ({ key: "d:1", kind: "fetch", method: "GET", url: "https://a.dev/api/rules?id=3", status: 200, state: "done", ...over });

describe("«Red y consola»", () => {
  it("names a row by the last part of its address, the rest beside it", () => {
    expect(splitAddress("https://a.dev/api/rules?id=3")).toEqual({ name: "rules?id=3", rest: "a.dev/api/rules" });
    expect(splitAddress("https://a.dev/")).toEqual({ name: "a.dev", rest: "a.dev/" });
    expect(splitAddress("not a url")).toEqual({ name: "not a url", rest: "" });
  });

  it("calls a request failed when it never answered or answered 400 and up", () => {
    expect(isFailed(request({}))).toBe(false);
    expect(isFailed(request({ status: 404 }))).toBe(true);
    expect(isFailed(request({ state: "failed", status: 0 }))).toBe(true);
    expect(isFailed(request({ status: 302 }))).toBe(false);
  });

  it("tells the page's own calls from what it loaded", () => {
    expect(isApi(request({ kind: "xhr" }))).toBe(true);
    expect(isApi(request({ kind: "script" }))).toBe(false);
  });

  it("writes sizes the way a Network panel does", () => {
    expect(formatSize(0)).toBe("—");
    expect(formatSize(512)).toBe("512 B");
    expect(formatSize(2048)).toBe("2.0 KB");
    expect(formatSize(3 * 1024 * 1024)).toBe("3.0 MB");
  });
});
