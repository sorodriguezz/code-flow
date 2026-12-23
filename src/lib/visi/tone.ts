/**
 * What a call's faces show for what is being said: read from the words themselves, in the app's two
 * languages, so it costs no model and works the same with every provider. It is a guess, and made to
 * fail towards «warm»: only words that say one thing count, and a problem denied or solved is no problem.
 * visi's `angry` and `disdainful` are never shown: an agent does not scowl at whoever it works for.
 */
import type { FeelingName } from "./core/feelings.ts";

/** Lower case, without accents, with one space between words and at both ends. */
const plain = (text: string) => ` ${text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/’/g, "'").replace(/[^a-z0-9'?!]+/g, " ").trim()} `;

const ALARM = / (graves?|gravisim[oa]s?|urgentes?|peligros[oa]s?|alarmantes?|vulnerabilidad(es)?|(error|errores|fallo|fallos|falla|fallas|bug|bugs|problema|problemas|riesgo|riesgos|incidente|incidentes) criticos?|se (cayo|perdio|perdieron|borro|borraron)|perdida de datos|fuga de datos|severe|urgent|dangerous|alarming|vulnerabilit(y|ies)|(serious|critical) (error|errors|bug|bugs|failure|failures|problem|problems|issue|issues|risk|risks)|data loss|data leak|(is|went) down) /g;
const SETBACK = / (fallo|fallaron|fallan|falla|fracaso|lamentablemente|por desgracia|desafortunadamente|failed|fails|failing|unfortunately|sadly) /g;
/** These carry their own «no», so nothing before them takes them back. */
const SORRY = / (lo siento|lo lamento|perdon|disculpa|disculpen|me equivoque|fue mi error|no pude|no pudimos|no logre|no logramos|no funciona|no funciono|i'm sorry|sorry|my mistake|i was wrong|i couldn't|we couldn't|could not|doesn't work|didn't work|does not work|did not work) /;
const DOUBT = / (no estoy (muy |tan |del todo )?segur[oa]|no se si|no lo se|no me queda claro|no tengo claro|quizas?|tal vez|a lo mejor|puede que|tengo (mis |una |algunas )?dudas?|me preocupa|habria que ver|i'm not (so |quite |entirely )?sure|not sure|i don't know|maybe|perhaps|i doubt|i have (my )?doubts|i'm worried|it worries me) /;
const AGREED = / (de acuerdo|tienes razon|tiene razon|entendido|como digas|como prefieras|cuenta conmigo|me encargo|lo hare|you're right|you are right|agreed|i agree|understood|got it|as you wish|as you prefer|count on me|i'll take care|will do) /;
const GLAD = / (excelente|genial|perfecto|buenisim[oa]|estupendo|fantastic[oa]|me encanta|buenas? noticias?|excellent|perfect|fantastic|awesome|great news|good news|i love) /;

const SOLVED = / (resuelt[oa]s?|resolvi|resolvimos|corregid[oa]s?|corregi|corregimos|arreglad[oa]s?|arregle|arreglamos|solucionad[oa]s?|solucione|solucionamos|solved|resolved|fixed) /;
const DENIED = /(^| )(no|ni|sin|nunca|ningun|ninguna|nada|tampoco|not|no|without|never|none|isn't|aren't|wasn't|didn't|doesn't|don't) $/;

/** Whether `sentence` says one of `words` and means it: not «no es grave», nor «ya corregí el error crítico». */
function meant(sentence: string, words: RegExp): boolean {
  if (SOLVED.test(sentence) && !/ (no|sin|not|isn't|aren't) (\S+ ){0,2}(resuelt|corregid|arreglad|solucionad|solved|resolved|fixed)/.test(sentence)) return false;
  for (const found of sentence.matchAll(words)) {
    // A «no» up to three words before takes it back.
    const before = sentence.slice(0, found.index + 1).trimEnd().split(" ").slice(-4);
    if (!before.some((word) => DENIED.test(` ${word} `))) return true;
  }
  return false;
}

/** The look one sentence is said with. */
export function feelingOf(sentence: string): FeelingName {
  const end = sentence.trimEnd().replace(/["»”'’)\]]+$/, "").slice(-1);
  // A question asks, whatever it asks about.
  if (end === "?") return "curious";
  const text = plain(sentence.replace(/[?!]/g, " "));
  if (meant(text, ALARM)) return "startled";
  if (SORRY.test(text) || meant(text, SETBACK)) return "deflated";
  if (DOUBT.test(text)) return "unsure";
  if (end === "!" || GLAD.test(text)) return "delighted";
  if (AGREED.test(text)) return "docile";
  return "warm";
}

/** How somebody listening takes it — quieter than whoever says it; `null` is simply listening. */
export function reactionTo(said: FeelingName): FeelingName | null {
  if (said === "startled" || said === "deflated") return "unsure";
  if (said === "unsure" || said === "curious") return "curious";
  return said === "delighted" ? "warm" : null;
}

/** Letters a voice says in a second at its normal pace. */
const PACE = 15;

/**
 * The sentence of `text` a voice is on after `seconds`. The text is on screen before it is heard, and
 * nobody says where in it the voice is: it is worked out from how long it has been speaking.
 */
export function sentenceAt(text: string, seconds: number, rate = 1): string {
  // A full stop ends a sentence only before a space, as where the call cuts them (`team::call::line`).
  const sentences = text.match(/\S[^\n]*?(?:[.!?…]["»”'’)\]]*(?=\s|$)|(?=\n|$))/g) ?? [];
  let left = Math.max(0, seconds) * PACE * (rate > 0 ? rate : 1);
  for (const sentence of sentences) {
    if (left < sentence.length) return sentence;
    left -= sentence.length + 1;
  }
  return sentences[sentences.length - 1] ?? "";
}
