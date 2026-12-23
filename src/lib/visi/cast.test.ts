import { describe, expect, it } from "vitest";
import { feelingsWith } from "./core/colours.ts";
import { SHAPES, castFaces, faceColours, faceKey, faceOfKey, feelingOf } from "./cast";

const team = (n: number) => Array.from({ length: n }, (_, i) => ({ memberId: `m${i}`, agentId: `agent-${i}` }));

describe("castFaces", () => {
  it("gives seven agents seven heads, and sixteen no repeated face", () => {
    expect(new Set([...castFaces(team(7)).values()].map((f) => f.head)).size).toBe(7);
    expect(new Set([...castFaces(team(16)).values()].map((f) => `${f.head}/${f.body}`)).size).toBe(16);
  });

  it("answers for a team larger than the faces there are", () => {
    expect(castFaces(team(80)).size).toBe(80);
  });

  it("keeps an agent's face from one call to the next", () => {
    expect(castFaces(team(5))).toEqual(castFaces(team(5)));
  });

  it("gives the chosen face to whoever chose it, and never to somebody left on automatic", () => {
    const first = faceKey(castFaces(team(7)).get("m0")!);
    const cast = castFaces(team(7).map((agent, i) => (i === 6 ? { ...agent, face: first } : agent)));
    expect(faceKey(cast.get("m6")!)).toBe(first);
    expect(new Set([...cast.values()].map(faceKey)).size).toBe(7);
  });

  it("lets two have the same chosen face, and takes an unknown one as automatic", () => {
    const face = faceKey(SHAPES[3]);
    const [a, b] = [...castFaces(team(2).map((agent) => ({ ...agent, face }))).values()];
    expect([faceKey(a), faceKey(b)]).toEqual([face, face]);
    expect(castFaces(team(3).map((agent) => ({ ...agent, face: "gone/away" })))).toEqual(castFaces(team(3)));
    expect(faceOfKey("")).toBeNull();
  });
});

describe("feelingOf", () => {
  it("goes by how the sentence ends", () => {
    expect(feelingOf("¿Lo revisamos?")).toBe("curious");
    expect(feelingOf("«¡Listo!»")).toBe("delighted");
    expect(feelingOf("No hay errores. ")).toBe("warm");
    expect(feelingOf("")).toBe("warm");
  });
});

describe("faceColours", () => {
  it("makes colours the face can be drawn with, near the agent's", () => {
    for (const hex of ["#4f46e5", "#15803d", "#475569", "#ffffff", "#000000"]) expect(() => feelingsWith(faceColours(hex))).not.toThrow();
    expect(faceColours("#808080")?.feelings?.calm?.[1]).toBe("#808080");
    expect(faceColours(undefined)).toBeUndefined();
  });
});
