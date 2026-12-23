import { describe, expect, it } from "vitest";
import { emptyCriterion, readCriterion, readNarrative, writeCriterion, writeNarrative } from "./criterionFields";

describe("criterion boxes", () => {
  it("come back out as the text that went in", () => {
    const text = "Escenario: Sala ocupada\nDado que la sala está tomada\nY soy quien reservó\nCuando intento reservarla\nEntonces veo a quién pertenece";
    const fields = readCriterion(text, "es");
    expect(fields).toMatchObject({ head: "Escenario: Sala ocupada", given: "la sala está tomada\nY soy quien reservó", when: "intento reservarla" });
    expect(writeCriterion(fields!)).toBe(text);
  });
  it("keep the words it was written with", () => {
    expect(writeCriterion({ ...readCriterion("Given a\nWhen b\nThen c", "es")!, when: "z" })).toBe("Given a\nWhen z\nThen c");
  });
  it.each([
    "Un texto suelto",
    "Dado a\nCuando b\nCuando c\nEntonces d",
    "Esquema del escenario: x\nDado a\nCuando b\nEntonces c",
    "Dado a\n Cuando b\nEntonces c",
    "Dado a\nEntonces c",
  ])("leave what they cannot hold as text: %s", (text) => {
    expect(readCriterion(text, "es")).toBeNull();
  });
  it("write nothing while nothing is written", () => {
    expect(writeCriterion(emptyCriterion("es"))).toBe("");
    const half = writeCriterion({ ...emptyCriterion("es"), when: "pago" });
    expect(half).toBe("Dado que\nCuando pago\nEntonces");
    expect(readCriterion(half, "es")).toMatchObject({ given: "", when: "pago", then: "" });
  });
});

describe("narrative boxes", () => {
  it.each(["Como persona, quiero reservar, para no llegar tarde.", "Como persona", "Como, quiero reservar", "As a user, I want to book, so that I sit"])(
    "come back out: %s",
    (text) => {
      const fields = readNarrative(text, "es");
      expect(fields).not.toBeNull();
      expect(writeNarrative(fields!)).toBe(text);
    },
  );
  it("leave another sentence as it is", () => expect(readNarrative("El sistema reserva salas", "es")).toBeNull());
});
