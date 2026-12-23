/**
 * Two to five ways of doing something, compared — a fenced block at the end of an answer, drawn as
 * cards the user picks from:
 *
 * ```alternativas
 * {"pregunta": "¿Dónde guardamos la sesión?", "alternativas": [{"titulo": "Cookie", "resumen": "…",
 *  "ventajas": ["…"], "desventajas": ["…"], "esfuerzo": "bajo", "riesgo": "medio", "recomendada": true}]}
 * ```
 *
 * The same text channel as the questions and the plan (`lib/chatQuestions`, `lib/chatPlan`), so any
 * engine can write it; anything that is not at least two titled options stays as the code it is.
 */
export type Level = "low" | "medium" | "high";

export interface ChatAlternative {
  title: string;
  summary: string;
  pros: string[];
  cons: string[];
  effort: Level | null;
  risk: Level | null;
  recommended: boolean;
}

export interface ChatAlternatives {
  question: string;
  options: ChatAlternative[];
}

const FENCE = /```(alternativas|alternatives|json)[^\S\n]*\n([\s\S]*?)```/gi;
const MAX_OPTIONS = 5;

const words = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const list = (value: unknown): string[] => (Array.isArray(value) ? value : value ? [value] : []).map(words).filter(Boolean).slice(0, 6);

function level(value: unknown): Level | null {
  const word = words(value).toLowerCase();
  if (/^(baj|low|peque|small)/.test(word)) return "low";
  if (/^(medi|moder)/.test(word)) return "medium";
  if (/^(alt|high|grand|large)/.test(word)) return "high";
  return null;
}

function readOption(raw: unknown): ChatAlternative | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const title = words(value.titulo ?? value.title ?? value.nombre ?? value.name);
  if (!title) return null;
  const recommended = value.recomendada ?? value.recomendado ?? value.recommended;
  return {
    title,
    summary: words(value.resumen ?? value.summary ?? value.descripcion ?? value.description),
    pros: list(value.ventajas ?? value.pros),
    cons: list(value.desventajas ?? value.cons),
    effort: level(value.esfuerzo ?? value.effort),
    risk: level(value.riesgo ?? value.risk),
    recommended: recommended === true || recommended === "true",
  };
}

function read(parsed: unknown, strict: boolean): ChatAlternatives | null {
  const value = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  const listed = value ? (value.alternativas ?? value.alternatives ?? (strict ? undefined : value.opciones ?? value.options)) : strict ? undefined : parsed;
  if (!Array.isArray(listed)) return null;
  const options = listed.map(readOption).filter((o): o is ChatAlternative => o !== null).slice(0, MAX_OPTIONS);
  if (options.length < 2) return null;
  // One recommendation, or none: a model that recommends two recommended neither.
  if (options.filter((o) => o.recommended).length > 1) for (const option of options) option.recommended = false;
  return { question: words(value?.pregunta ?? value?.question), options };
}

/** `text` without its alternatives block, and what it held — the last block that is one. */
export function splitAlternatives(text: string): { text: string; alternatives: ChatAlternatives | null } {
  if (!text.includes("```")) return { text, alternatives: null };
  let found: { at: number; length: number; alternatives: ChatAlternatives } | null = null;
  for (const match of text.matchAll(FENCE)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(match[2].trim());
    } catch {
      continue;
    }
    const alternatives = read(parsed, match[1].toLowerCase() === "json");
    if (alternatives) found = { at: match.index, length: match[0].length, alternatives };
  }
  if (!found) return { text, alternatives: null };
  const rest = text.slice(0, found.at) + text.slice(found.at + found.length);
  return { text: rest.replace(/\n{3,}/g, "\n\n").trim(), alternatives: found.alternatives };
}

/** Which option `reply` — the message after the cards — chose: the one it names, longest title
 *  first so «Cookie firmada» is not read as «Cookie». */
export function chosenAlternative(alternatives: ChatAlternatives, reply: string | undefined): number {
  if (!reply) return -1;
  const byLength = alternatives.options.map((option, i) => ({ title: option.title, i })).sort((a, b) => b.title.length - a.title.length);
  return byLength.find(({ title }) => reply.includes(`«${title}»`))?.i ?? -1;
}

/** What a trial of one alternative is asked to do, in its own copy of the repository. */
export function trialGoal(alternatives: ChatAlternatives, option: ChatAlternative, asked: string, say: { build: string; context: string }): string {
  return [
    `${say.build} «${option.title}»${option.summary ? `: ${option.summary}` : ""}`,
    alternatives.question,
    asked.trim() ? `${say.context}\n${asked.trim().slice(0, 4000)}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** The options as text, for whatever cannot draw the cards. */
export function alternativesText(alternatives: ChatAlternatives): string {
  const options = alternatives.options.map((option, i) => {
    const lines = [`${i + 1}. ${option.title}${option.recommended ? " ★" : ""}${option.summary ? ` — ${option.summary}` : ""}`];
    for (const pro of option.pros) lines.push(`   - + ${pro}`);
    for (const con of option.cons) lines.push(`   - − ${con}`);
    return lines.join("\n");
  });
  return [alternatives.question, options.join("\n")].filter(Boolean).join("\n\n");
}
