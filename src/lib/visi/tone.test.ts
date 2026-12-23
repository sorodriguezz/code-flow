import { describe, expect, it } from "vitest";
import type { FeelingName } from "./core/feelings.ts";
import { feelingOf, reactionTo, sentenceAt } from "./tone";

const SAID: Partial<Record<FeelingName, string[]>> = {
  curious: ["¿Lo revisamos?", "«¿Es grave?»", "Is it a critical bug?"],
  startled: ["Encontré un error crítico en los pagos.", "Esto es grave.", "¡Se perdieron pedidos!", "There is a serious bug in the login.", "No está resuelto y es urgente."],
  deflated: ["Lo siento, me equivoqué.", "La prueba falló otra vez.", "No pude abrir el archivo.", "Unfortunately the build fails.", "I couldn't reproduce it."],
  unsure: ["No estoy seguro de que convenga.", "Quizás haya que separar la tabla.", "I'm not sure about that."],
  delighted: ["«¡Listo!»", "Excelente, seguimos.", "Good news, it is faster."],
  docile: ["Tienes razón, lo cambio.", "De acuerdo, me encargo.", "Understood, will do."],
  warm: ["", "No hay errores. ", "Propongo empezar por la tabla de pedidos.", "No es grave.", "No veo ningún error crítico.", "Ya corregí el error crítico.", "The critical bug is fixed.", "La prueba no falló.", "Sin vulnerabilidades por ahora."],
};

describe("feelingOf", () => {
  for (const [feeling, sentences] of Object.entries(SAID)) {
    it.each(sentences)(`${feeling}: %s`, (sentence) => expect(feelingOf(sentence)).toBe(feeling));
  }
});

describe("reactionTo", () => {
  it("is quieter than what was said", () => {
    expect(reactionTo("startled")).toBe("unsure");
    expect(reactionTo("delighted")).toBe("warm");
    expect(reactionTo("warm")).toBeNull();
  });
});

describe("sentenceAt", () => {
  const text = "Revisé la versión 2.9.11 completa. Hay un error grave. ¿Lo corrijo?";
  it("follows the voice through the text", () => {
    expect(sentenceAt(text, 0)).toBe("Revisé la versión 2.9.11 completa.");
    expect(sentenceAt(text, 3)).toBe("Hay un error grave.");
    expect(sentenceAt(text, 60)).toBe("¿Lo corrijo?");
    expect(sentenceAt(text, 2, 2)).toBe("¿Lo corrijo?");
    expect(sentenceAt("", 1)).toBe("");
  });
});
