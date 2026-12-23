/**
 * Questions a model asks the user in a chat, written as a fenced block at the end of its answer:
 *
 * ```pregunta
 * {"pregunta": "¿Qué base de datos usamos?", "opciones": ["PostgreSQL", "SQLite"], "multiple": false}
 * ```
 *
 * Headless CLIs have no question tool (Claude's `AskUserQuestion` does not exist under `-p`, Codex's
 * `request_user_input` is refused outside Plan mode), so a model that needs an answer used to end its
 * turn with the question buried in prose. The backend tells every turn this format
 * (`ai::QUESTION_RULES`); the bubble draws the blocks as a card with the options and a free answer,
 * and what is picked goes back as the next message.
 *
 * Tolerant on the way in — English keys, a bare array of questions, options as objects with a
 * `label`, a ```json fence, or the JSON with no fence at all at the end of the answer — because a
 * model asked for one shape writes a near one: gpt-oss 20B ended a turn with
 * `…del workspace.{"pregunta":"¿A qué proyecto te refieres?","opciones":[],"multiple":false}`
 * (user report, 2026-11-16). A block that is not JSON at all stays in the text as the code block
 * it is, and so does any JSON that is not a question.
 */

export interface ChatQuestion {
  question: string;
  options: string[];
  multiple: boolean;
}

const FENCE = /```(pregunta|question|preguntas|questions|json)[^\S\n]*\n([\s\S]*?)```/gi;

/** Where a question's JSON may start without a fence: `{"pregunta":`, or `[` before it. */
const BARE_START = /(?:\[\s*)?\{\s*"(?:pregunta|question|preguntas|questions)"\s*:/gi;

/**
 * One question, or `null`. `strict` (a ```json fence, or bare JSON) takes only an object that says
 * it is a question — a `pregunta` / `question` key. A loose `text` / `texto` is read only inside a
 * fence named for questions: in a ```json block it is far more often a payload the answer is showing
 * (`{"text": "hi", "id": 1}`), which must stay the code block it is.
 */
function readOne(raw: unknown, strict: boolean): ChatQuestion | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const question = value.pregunta ?? value.question ?? (strict ? undefined : (value.texto ?? value.text));
  if (typeof question !== "string" || !question.trim()) return null;
  const listed = value.opciones ?? value.options ?? [];
  const options = (Array.isArray(listed) ? listed : [])
    .map((option) => (typeof option === "string" ? option : option && typeof option === "object" ? ((option as Record<string, unknown>).label ?? (option as Record<string, unknown>).texto) : null))
    .filter((option): option is string => typeof option === "string" && option.trim() !== "")
    .map((option) => option.trim())
    .slice(0, 8);
  return { question: question.trim(), options, multiple: value.multiple === true || value.multiple === "true" };
}

/**
 * Several questions wrapped in an object — `{"preguntas": [{…}, {…}]}` — read as the array inside.
 * Asked for one block per question, a model with three to ask wrote them this way and the block
 * stayed on screen as raw JSON (user report, 2026-12-07).
 */
function unwrap(parsed: unknown): unknown {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return parsed;
  const value = parsed as Record<string, unknown>;
  const listed = value.preguntas ?? value.questions;
  return Array.isArray(listed) ? listed : parsed;
}

function readAll(parsed: unknown, strict: boolean): ChatQuestion[] {
  const value = unwrap(parsed);
  return (Array.isArray(value) ? value : [value]).map((raw) => readOne(raw, strict)).filter((q): q is ChatQuestion => q !== null);
}

/**
 * The questions a model wrote as bare JSON at the very end of its answer, and the text before them.
 * Only the end: JSON in the middle of prose is something the model is showing, not asking. The
 * earliest start that parses through to the end wins, so an array of several is read whole.
 */
function trailingQuestions(text: string): { text: string; questions: ChatQuestion[] } | null {
  const trimmed = text.trimEnd();
  if (!trimmed.endsWith("}") && !trimmed.endsWith("]")) return null;
  for (const match of trimmed.matchAll(BARE_START)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed.slice(match.index));
    } catch {
      continue;
    }
    const questions = readAll(parsed, true);
    if (questions.length === 0) return null;
    return { text: trimmed.slice(0, match.index).replace(/\n{3,}/g, "\n\n").trimEnd(), questions };
  }
  return null;
}

/** `text` without its question blocks, and the questions they held. */
export function splitQuestions(text: string): { text: string; questions: ChatQuestion[] } {
  const questions: ChatQuestion[] = [];
  const rest = text.replace(FENCE, (block, tag: string, body: string) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(body.trim());
    } catch {
      return block;
    }
    const found = readAll(parsed, tag.toLowerCase() === "json");
    if (found.length === 0) return block;
    questions.push(...found);
    return "";
  });
  if (questions.length === 0) return trailingQuestions(text) ?? { text, questions };
  return { text: rest.replace(/\n{3,}/g, "\n\n").trimEnd(), questions };
}

/** The message an answer is sent as: each question with what was chosen, so the model reads it alone. */
export function answerMessage(questions: ChatQuestion[], answers: string[][]): string {
  if (questions.length === 1) return answers[0]?.join(", ") ?? "";
  return questions
    .map((q, i) => `${q.question}\n→ ${(answers[i] ?? []).join(", ") || "—"}`)
    .join("\n\n");
}

/** What answering was a decision about, one line per question answered: «question → answer». */
export function answersAsDecisions(questions: ChatQuestion[], answers: string[][]): string[] {
  return questions.flatMap((q, i) => {
    const chosen = (answers[i] ?? []).join(", ").trim();
    return chosen ? [`${q.question} → ${chosen}`] : [];
  });
}

/**
 * What `reply` — the message that followed the questions — chose, read back the way `answerMessage`
 * writes it: per question, the options it names, `[]` for one it does not answer.
 *
 * Options only, never free text: a reply typed in the user's own words ("sigo sin entender…") is
 * not an answer to show under the question, and guessing which part of it was would put words in
 * their mouth. An earlier question card draws this as «✓ what you chose».
 */
export function answersIn(questions: ChatQuestion[], reply: string): string[][] {
  const text = reply.trim();
  if (questions.length === 1) return [optionsIn(questions[0], text)];
  return questions.map((q) => {
    const marker = `${q.question}\n→ `;
    const at = text.indexOf(marker);
    if (at < 0) return [];
    return optionsIn(q, text.slice(at + marker.length).split("\n")[0].trim());
  });
}

/** The options `line` names: the whole line when it is one (an option may hold a comma), else each
 *  comma-separated part that is one. */
function optionsIn(question: ChatQuestion, line: string): string[] {
  if (!line) return [];
  if (question.options.includes(line)) return [line];
  return line.split(", ").filter((part) => question.options.includes(part));
}

/** A `/compact` sent as a turn — by hand or by the chat itself past the user's threshold. */
export function isCompactCommand(content: string): boolean {
  return /^\/compact(\s|$)/.test(content.trim());
}

/**
 * The answer whose questions can still be answered: the last one, looking past `/compact` turns.
 * A compaction asks nothing and answers nothing; it only shrinks what the engine carries. Taking
 * it as "the conversation moved on" greyed out the card of the answer right before it — which
 * the chat compacts by itself when that answer crossed the threshold, so the question it ended
 * with could never be answered (user report, 2026-12-01). `-1` when there is none.
 */
export function answerableIndex(messages: readonly { role: string; content: string }[]): number {
  for (let at = messages.length - 1; at >= 0; at--) {
    const message = messages[at];
    if (message.role === "user") {
      if (isCompactCommand(message.content)) continue;
      return -1;
    }
    const asked = messages[at - 1];
    if (asked?.role === "user" && isCompactCommand(asked.content)) continue;
    return at;
  }
  return -1;
}

/** The message that answered `index`'s questions: the next one the user wrote, `/compact` aside. */
export function replyAfter(messages: readonly { role: string; content: string }[], index: number): string | undefined {
  for (let at = index + 1; at < messages.length; at++) {
    const message = messages[at];
    if (message.role !== "user") continue;
    if (isCompactCommand(message.content)) continue;
    return message.content;
  }
  return undefined;
}
