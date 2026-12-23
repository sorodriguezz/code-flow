import { describe, expect, it } from "vitest";
import { boardName, storyGap } from "./storyState";

const whole = {
  title: "Reservar una sala",
  narrative: "Como persona quiero reservar para no esperar",
  description: "",
  acceptance_criteria: JSON.stringify(["Dado que hay salas\nCuando reservo\nEntonces queda a mi nombre"]),
};

describe("storyGap", () => {
  it("names the first thing missing, or nothing", () => {
    expect(storyGap(whole)).toBeNull();
    expect(storyGap({ ...whole, title: " " })).toBe("stories.gapTitle");
    expect(storyGap({ ...whole, acceptance_criteria: "[]" })).toBe("stories.gapCriteria");
    expect(storyGap({ ...whole, acceptance_criteria: JSON.stringify([""]) })).toBe("stories.gapHalfCriterion");
    expect(storyGap({ ...whole, narrative: "" })).toBe("stories.gapDescription");
  });

  it("does not hold a criterion in plain words to be half written", () => {
    expect(storyGap({ ...whole, acceptance_criteria: JSON.stringify(["La lista carga en un segundo"]) })).toBeNull();
  });
});

it("boardName is what the board calls it", () => {
  expect(boardName({ work_item_id: 7, work_item_key: "" })).toBe("#7");
  expect(boardName({ work_item_id: 7, work_item_key: "WEB-7" })).toBe("WEB-7");
});
