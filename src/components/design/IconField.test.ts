import { describe, expect, it } from "vitest";
import { icons } from "lucide-react";
import { iconName } from "../../lib/design/tree";
import { lucideSlug, searchLucide } from "./IconField";

describe("IconField", () => {
  it("stores a name the renderer turns back into the same icon, for every lucide icon", () => {
    const broken = Object.keys(icons).filter((key) => iconName(lucideSlug(key)) !== key);
    expect(broken).toEqual([]);
  });

  it("writes the names designs already use", () => {
    expect(lucideSlug("ChevronRight")).toBe("chevron-right");
    expect(lucideSlug("Search")).toBe("search");
  });

  it("ranks names that start with the query first, ignoring dashes", () => {
    const hits = searchLucide("chevron-r");
    expect(hits[0]).toBe("ChevronRight");
    expect(searchLucide("zzzznothing")).toEqual([]);
  });
});
