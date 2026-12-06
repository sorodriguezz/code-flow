import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LINK_KINDS, LINK_STAGES } from "../../types/links";
import { KIND_ICON, KIND_LABEL, STAGE_LABEL, VIA_LABEL, howKey } from "./labels";

describe("what «Hilo» calls things", () => {
  it("names and draws every kind and every stage", () => {
    for (const kind of LINK_KINDS) expect(KIND_LABEL[kind] && KIND_ICON[kind], kind).toBeTruthy();
    for (const stage of LINK_STAGES) expect(STAGE_LABEL[stage], stage).toBeTruthy();
  });

  it("has a sentence for every record Rust reads as a link", () => {
    // The adapters name what they read as the last argument of `edge(…)` (`links/derived.rs`).
    const source = readFileSync("src-tauri/src/links/derived.rs", "utf8");
    const lines = source.split("\n").filter((line) => /\bedge\(|let via\b/.test(line));
    const vias = new Set(lines.flatMap((line) => [...line.matchAll(/"([a-z]+_[a-z]+)"/g)].map((m) => m[1])));
    expect(vias.size).toBeGreaterThan(10);
    for (const via of vias) expect(Object.keys(VIA_LABEL), via).toContain(via);
  });

  it("says how each link came to be", () => {
    expect(howKey({ rel: "derived", via: "story_ticket", origin: "derived", outgoing: true })).toBe("links.how.story_ticket");
    expect(howKey({ rel: "derived", via: "something_new", origin: "derived", outgoing: true })).toBe("links.how.other");
    expect(howKey({ rel: "mentions", via: "", origin: "auto", outgoing: false })).toBe("links.how.mentionsIn");
    expect(howKey({ rel: "produced", via: "", origin: "auto", outgoing: true })).toBe("links.how.producedOut");
    expect(howKey({ rel: "related", via: "", origin: "manual", outgoing: true })).toBe("links.how.manual");
    expect(howKey({ rel: "related", via: "", origin: "ai", outgoing: false })).toBe("links.how.ai");
  });
});
