import { describe, expect, it } from "vitest";
import { askedQuestions, stepHistory } from "./composerHistory";

const turns = (...questions: string[]) =>
  questions.flatMap((content) => [
    { role: "user", content },
    { role: "assistant", content: "ok" },
  ]);

describe("askedQuestions", () => {
  it("keeps questions in order, without commands, blanks or immediate repeats", () => {
    expect(askedQuestions(turns("first", "/clear", "  ", "second", "second", "first"))).toEqual(["first", "second", "first"]);
  });

  it("ignores answers", () => {
    expect(askedQuestions([{ role: "assistant", content: "hello" }])).toEqual([]);
  });
});

describe("stepHistory", () => {
  const history = ["a", "b", "c"];

  it("starts at the newest question from an empty box", () => {
    expect(stepHistory(history, null, "", "up")).toEqual({ at: 2, text: "c" });
  });

  it("walks back and stops at the oldest", () => {
    expect(stepHistory(history, 2, "c", "up")).toEqual({ at: 1, text: "b" });
    expect(stepHistory(history, 0, "a", "up")).toBeNull();
  });

  it("walks forward and empties the box past the newest", () => {
    expect(stepHistory(history, 1, "b", "down")).toEqual({ at: 2, text: "c" });
    expect(stepHistory(history, 2, "c", "down")).toEqual({ at: null, text: "" });
  });

  it("leaves the arrows alone once the recalled text was edited", () => {
    expect(stepHistory(history, 2, "c and more", "up")).toBeNull();
    expect(stepHistory(history, 2, "c and more", "down")).toBeNull();
  });

  it("does nothing on a typed draft, a down with no walk, or an empty history", () => {
    expect(stepHistory(history, null, "typing", "up")).toBeNull();
    expect(stepHistory(history, null, "", "down")).toBeNull();
    expect(stepHistory([], null, "", "up")).toBeNull();
  });
});
