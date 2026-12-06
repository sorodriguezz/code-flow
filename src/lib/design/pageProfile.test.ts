import { describe, expect, it } from "vitest";
import { pageProfile } from "./pageProfile";
import { withScheme } from "../../components/design/CompareDialog";

describe("the page profile script", () => {
  it("is self-contained: its source runs where nothing of this module exists", () => {
    // It is sent to a headless browser as text (`design_compare_built`), so it may lean on
    // nothing outside its own body — an import or a helper beside it would be undefined there.
    const source = pageProfile.toString();
    const fakeDocument = { documentElement: { scrollHeight: 900, scrollWidth: 1280 }, defaultView: { innerWidth: 1280 } };
    const run = new Function("document", "window", `return (${source})(null);`) as (d: unknown, w: unknown) => ReturnType<typeof pageProfile>;
    const profile = run(fakeDocument, fakeDocument.defaultView);
    expect(profile).toMatchObject({ width: 1280, height: 900, scrollWidth: 1280, texts: [], controls: [] });
    // The keys `design::compare::Profile` reads.
    expect(Object.keys(profile).sort()).toEqual(["background", "colors", "controls", "fills", "fonts", "height", "radii", "scrollWidth", "sizes", "texts", "width"]);
  });
});

describe("the address somebody typed", () => {
  it("gets a scheme when it has none", () => {
    expect(withScheme(" localhost:5173/orders ")).toBe("http://localhost:5173/orders");
    expect(withScheme("https://example.test/x")).toBe("https://example.test/x");
    expect(withScheme("")).toBe("");
  });
});
