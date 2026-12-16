import { describe, expect, it } from "vitest";
import { argChoiceSource, choiceSource } from "./paramChoices";

describe("paramChoices", () => {
  it("lists a repository's branches only once the repository is picked", () => {
    expect(choiceSource("branches", {}, "ws", "es")?.blocked).toBe("flows.choices.needsProject");
    expect(choiceSource("dbSchemas", {}, "ws", "es")?.blocked).toBe("flows.choices.needsConnection");
    expect(choiceSource("timezones", {}, "ws", "es")?.blocked).toBeNull();
  });

  it("answers null for a source it does not know", () => {
    expect(choiceSource("nope", {}, "ws", "es")).toBeNull();
  });

  it("reads an app command's argument by its name", () => {
    expect(argChoiceSource("projectId", {}, "ws", "es")).not.toBeNull();
    expect(argChoiceSource("connection_id", {}, "ws", "es")).not.toBeNull();
    expect(argChoiceSource("targetBranch", {}, "ws", "es")?.blocked).toBe("flows.choices.needsProject");
    expect(argChoiceSource("message", {}, "ws", "es")).toBeNull();
  });

  it("offers the static lists right away", async () => {
    const zones = await choiceSource("timezones", {}, "ws", "es")!.load();
    expect(zones.some((zone) => zone.value === "America/Santiago")).toBe(true);
    const countries = await choiceSource("holidayCountries", {}, "ws", "es")!.load();
    expect(countries.find((c) => c.value === "CL")?.label).toContain("CL");
  });
});
