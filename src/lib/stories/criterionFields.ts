/**
 * A criterion and a story's sentence as the boxes of a form, and back.
 *
 * Both are stored as the text the board, the `.feature` file and the model read, so the boxes are
 * only a way to write that text: whatever does not come back out exactly as it went in is not
 * offered as boxes at all, and is edited as the text it is.
 */

export interface CriterionFields {
  /** The `Escenario:` line, whole; empty when the criterion has none. */
  head: string;
  given: string;
  when: string;
  then: string;
  words: readonly [string, string, string];
}

const WORDS: Record<string, readonly [string, string, string]> = {
  es: ["Dado que", "Cuando", "Entonces"],
  en: ["Given", "When", "Then"],
};

const HEAD = /^(escenario|scenario)\s*:/i;
const STEPS: readonly RegExp[] = [
  /^(dado que|dada que|dados que|dadas que|dado|dada|dados|dadas|given that|given)(?=\s|$)/i,
  /^(cuando|when)(?=\s|$)/i,
  /^(entonces|then)(?=\s|$)/i,
];

export function emptyCriterion(language: string): CriterionFields {
  return { head: "", given: "", when: "", then: "", words: WORDS[language] ?? WORDS.es };
}

export function writeCriterion(fields: CriterionFields): string {
  const steps = [fields.given, fields.when, fields.then].map((text, i) => (text ? `${fields.words[i]} ${text}` : fields.words[i]));
  // Nothing written yet is an empty criterion, not three bare words the board would take as one.
  if (!fields.head && !fields.given && !fields.when && !fields.then) return "";
  return [fields.head, ...steps].filter(Boolean).join("\n");
}

/** `null` when the text is not a plain Dado / Cuando / Entonces: an outline with examples, two
 * «Cuando», a loose sentence. */
export function readCriterion(text: string, language: string): CriterionFields | null {
  if (!text.trim()) return emptyCriterion(language);
  const lines = text.split("\n");
  let head = "";
  if (HEAD.test(lines[0])) head = lines.shift() ?? "";
  const parts: string[][] = [[], [], []];
  const words = ["", "", ""];
  let at = -1;
  for (const line of lines) {
    const next = STEPS.findIndex((step) => step.test(line));
    if (next !== -1) {
      if (next !== at + 1) return null;
      at = next;
      const word = STEPS[at].exec(line)?.[1] ?? "";
      words[at] = word;
      parts[at].push(line.slice(word.length).replace(/^ /, ""));
    } else {
      if (at === -1) return null;
      parts[at].push(line);
    }
  }
  if (at !== 2) return null;
  const fields: CriterionFields = {
    head,
    given: parts[0].join("\n"),
    when: parts[1].join("\n"),
    then: parts[2].join("\n"),
    words: words as unknown as [string, string, string],
  };
  return writeCriterion(fields) === text ? fields : null;
}

export interface NarrativeFields {
  who: string;
  what: string;
  why: string;
  words: readonly [string, string, string];
}

const SENTENCE: Record<string, readonly [string, string, string]> = {
  es: ["Como", "quiero", "para"],
  en: ["As", "I want", "so that"],
};
const NARRATIVE =
  /^(como|as)(?:\s+(.*?))?(?:,\s*(quiero|i want|necesito|i need)(?:\s+(.*?))?)?(?:,\s*(para|so that|so)(?:\s+(.*))?)?$/is;

export function writeNarrative(fields: NarrativeFields): string {
  const said = [fields.who, fields.what, fields.why];
  if (said.every((text) => !text)) return "";
  // «Como» stays even while who is still blank: it is what makes the line readable as this sentence.
  return said.map((text, i) => (text ? `${fields.words[i]} ${text}` : i === 0 ? fields.words[i] : "")).filter(Boolean).join(", ");
}

/** `null` for a sentence written some other way. */
export function readNarrative(text: string, language: string): NarrativeFields | null {
  const words = SENTENCE[language] ?? SENTENCE.es;
  if (!text) return { who: "", what: "", why: "", words };
  const match = NARRATIVE.exec(text);
  if (!match) return null;
  const fields: NarrativeFields = {
    who: match[2] ?? "",
    what: match[4] ?? "",
    why: match[6] ?? "",
    words: [match[1], match[3] ?? words[1], match[5] ?? words[2]],
  };
  // The full stop a model likes to end it with is part of the last box, so it comes back too.
  return writeNarrative(fields) === text ? fields : null;
}
