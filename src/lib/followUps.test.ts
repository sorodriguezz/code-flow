import { describe, expect, it } from "vitest";
import { hasFollowUps, laterMessages, plainReply, splitFollowUps, splitWriting, stoppedNames } from "./followUps";

const REPLY = "lanzado\n\n<!-- cf:user -->\n\n\n\n4\n\n<!-- cf:task failed 30 pnpm test -- --run -->\n\n\n\nfalló la **suite**";

describe("followUps", () => {
  it("tells a reply's pieces apart, in order", () => {
    expect(splitFollowUps(REPLY)).toEqual({
      answer: "lanzado",
      parts: [
        { kind: "user" },
        { kind: "answer", text: "4" },
        { kind: "task", status: "failed", seconds: 30, label: "pnpm test -- --run" },
        { kind: "answer", text: "falló la **suite**" },
      ],
    });
    expect(laterMessages(REPLY)).toBe(1);
    expect(plainReply(REPLY)).toBe("lanzado\n\n4\n\nfalló la **suite**");
  });

  it("leaves an ordinary reply, and somebody's own comment, alone", () => {
    for (const text of ["hola", "usa `<!-- cf:otro -->` así", "<!-- cf:steer -->"]) {
      expect(hasFollowUps(text)).toBe(false);
      expect(splitFollowUps(text)).toEqual({ answer: text, parts: [] });
    }
  });

  it("reads how a wait was cut short", () => {
    const note = "Se detuvo porque no dio novedades en 1 h:\n- `pnpm test` — última línea: `suite ok`";
    expect(splitFollowUps(`listo\n\n<!-- cf:limit -->\n\n${note}`).parts).toEqual([{ kind: "limit", text: note }]);
    expect(stoppedNames(note)).toEqual(["pnpm test"]);
    expect(splitFollowUps("a\n\n<!-- cf:task ok 3 x -->\n\n\n\n<!-- cf:next -->\n\nb").parts).toEqual([
      { kind: "task", status: "ok", seconds: 3, label: "x" },
      { kind: "answer", text: "b" },
    ]);
  });

  it("separates what is being written from what was said", () => {
    expect(splitWriting("a\n\n<!-- cf:user -->\n\nescrib")).toEqual({ said: "a\n\n<!-- cf:user -->", writing: "escrib" });
    expect(splitWriting("solo")).toEqual({ said: "", writing: "solo" });
  });
});
