import { describe, expect, it } from "vitest";
import cases from "../../../src-tauri/src/links/ref_cases.json";
import { LINK_KINDS } from "../../types/links";
import { deepLink, formatRef, parseRef, splitId } from "./refs";

// The same cases Rust reads (`links::refs`): a reference written here is read the same there.
describe("references", () => {
  it("reads every valid case and writes it back", () => {
    for (const c of cases.valid) {
      const ref = parseRef(c.text);
      expect(ref, c.text).toEqual({ kind: c.kind, id: c.id });
      expect(formatRef(ref!)).toBe(c.text);
    }
  });

  it("refuses what is not a reference", () => {
    for (const text of cases.invalid) expect(parseRef(text), JSON.stringify(text)).toBeNull();
  });

  it("has a case for every kind", () => {
    const seen = new Set(cases.valid.map((c) => c.kind));
    for (const kind of LINK_KINDS) expect(seen.has(kind), kind).toBe(true);
  });

  it("splits a compound id at its first colon", () => {
    expect(splitId("p1:feature/ABC-5:x")).toEqual(["p1", "feature/ABC-5:x"]);
    expect(splitId("plain")).toEqual(["plain", ""]);
  });

  it("survives a trip through an address", () => {
    const ref = "ticket:jira:https://acme.atlassian.net:ABC-5";
    expect(new URL(deepLink(ref)).searchParams.get("ref")).toBe(ref);
  });
});
