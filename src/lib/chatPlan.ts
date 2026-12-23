import { splitSteers } from "./chatSteer";

/**
 * A plan a model hands over in plan mode, written as a fenced block at the end of its answer:
 *
 * ```plan
 * {"pasos": [{"titulo": "Crear la tabla", "detalle": "…", "archivos": ["db/schema.sql"]}]}
 * ```
 *
 * The same channel as the questions (`lib/chatQuestions`), and for the same reason: it is text, so
 * every engine can write it. Tolerant on the way in — English keys, a bare array, steps as plain
 * strings, a ```json fence — and a block that is not a plan stays in the answer as the code it is,
 * with the plain «Ejecutar el plan» under it.
 *
 * What the user does to the plan (edits, comments, pauses, what was already sent) is a
 * {@link PlanState} kept apart, keyed by the plan's own content: going back to before a revision
 * finds the earlier plan exactly as it was left.
 */
export interface ChatPlanStep {
  title: string;
  detail: string;
  files: string[];
}

export interface ChatPlan {
  /** Identifies the plan by what it says — see `planKey`. */
  key: string;
  steps: ChatPlanStep[];
}

export interface PlanStepState extends ChatPlanStep {
  id: string;
  comment: string;
  /** «Revisar aquí»: the run stops after this step and waits for the user. */
  pauseAfter: boolean;
}

/** One stretch of the plan handed to the engine: a turn of its own, with its own restore point. */
export interface PlanSegment {
  ids: string[];
  /** The message it went as — what ties it to its turn in the transcript. */
  text: string;
  /** «Darlo por hecho»: it did not finish, and the user says it is done anyway. */
  settled?: boolean;
}

export interface PlanState {
  steps: PlanStepState[];
  sent: PlanSegment[];
}

const FENCE = /```(plan|json)[^\S\n]*\n([\s\S]*?)```/gi;
const MAX_STEPS = 40;

const words = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** `strict` (a ```json fence): a list of bare strings is somebody's configuration, not a plan. */
function readStep(raw: unknown, strict: boolean): ChatPlanStep | null {
  if (typeof raw === "string") return !strict && raw.trim() ? { title: raw.trim(), detail: "", files: [] } : null;
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const detail = words(value.detalle ?? value.detail ?? value.descripcion ?? value.description);
  const title = words(value.titulo ?? value.title ?? value.paso ?? value.step) || detail;
  if (!title) return null;
  const listed = value.archivos ?? value.files;
  const files = (Array.isArray(listed) ? listed : typeof listed === "string" ? [listed] : []).map(words).filter(Boolean);
  return { title, detail: detail === title ? "" : detail, files: [...new Set(files)] };
}

function readPlan(parsed: unknown, strict: boolean): ChatPlanStep[] | null {
  let listed: unknown = parsed;
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const value = parsed as Record<string, unknown>;
    listed = value.pasos ?? value.steps ?? (strict ? undefined : value.plan);
  } else if (strict) return null;
  if (!Array.isArray(listed)) return null;
  const steps = listed.map((raw) => readStep(raw, strict)).filter((step): step is ChatPlanStep => step !== null).slice(0, MAX_STEPS);
  return steps.length > 0 ? steps : null;
}

/** A short, stable name for a plan's content (FNV-1a), the same after a restart or on a branch. */
export function planKey(steps: readonly ChatPlanStep[]): string {
  let hash = 0x811c9dc5;
  for (const char of JSON.stringify(steps.map((s) => [s.title, s.detail, s.files]))) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193);
  }
  return `${steps.length}-${(hash >>> 0).toString(36)}`;
}

/** `text` without its plan block, and the plan it held. The last block wins, and only it leaves the
 *  text: a model that wrote two was showing one of them. */
export function splitPlan(text: string): { text: string; plan: ChatPlan | null } {
  if (!text.includes("```")) return { text, plan: null };
  let found: { at: number; length: number; steps: ChatPlanStep[] } | null = null;
  for (const match of text.matchAll(FENCE)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(match[2].trim());
    } catch {
      continue;
    }
    const steps = readPlan(parsed, match[1].toLowerCase() === "json");
    if (steps) found = { at: match.index, length: match[0].length, steps };
  }
  if (!found) return { text, plan: null };
  const rest = text.slice(0, found.at) + text.slice(found.at + found.length);
  return { text: rest.replace(/\n{3,}/g, "\n\n").trim(), plan: { key: planKey(found.steps), steps: found.steps } };
}

export function freshPlanState(plan: ChatPlan): PlanState {
  return { steps: plan.steps.map((step, i) => ({ ...step, id: `s${i + 1}`, comment: "", pauseAfter: false })), sent: [] };
}

/** A stored state read back; anything malformed is the plan as the model wrote it. */
export function readPlanState(raw: unknown, plan: ChatPlan): PlanState {
  const value = raw as Partial<PlanState> | null;
  if (!value || !Array.isArray(value.steps) || !Array.isArray(value.sent)) return freshPlanState(plan);
  const steps = value.steps
    .filter((s): s is PlanStepState => !!s && typeof s.id === "string" && typeof s.title === "string")
    .map((s) => ({
      id: s.id,
      title: s.title,
      detail: words(s.detail),
      files: Array.isArray(s.files) ? s.files.map(words).filter(Boolean) : [],
      comment: typeof s.comment === "string" ? s.comment : "",
      pauseAfter: s.pauseAfter === true,
    }));
  const sent = value.sent.filter((s): s is PlanSegment => !!s && Array.isArray(s.ids) && typeof s.text === "string");
  return steps.length > 0 ? { steps, sent } : freshPlanState(plan);
}

type Said = { role: string; content: string; isError?: boolean; isCancelled?: boolean };

export type SegmentStatus = "missing" | "running" | "done" | "failed" | "stopped";

/**
 * How a stretch that was sent went, read off the transcript: its message, and the answer after it.
 *
 * Derived rather than recorded, so a restart, a turn stopped from the phone or going back to an
 * earlier message all say the truth without anything to keep in step — a stretch whose message is
 * no longer in the transcript was undone, and is `missing`.
 */
export function segmentStatus(messages: readonly Said[], segment: PlanSegment): SegmentStatus {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role !== "user" || splitSteers(message.content).question.trim() !== segment.text.trim()) continue;
    const answer = messages[i + 1];
    if (!answer || answer.role !== "assistant") return "running";
    return answer.isCancelled ? "stopped" : answer.isError ? "failed" : "done";
  }
  return "missing";
}

export interface PlanProgress {
  /** `review`: nothing ran yet · `running` · `paused`: waiting for «Continuar» · `failed`: the last
   *  stretch did not finish · `done`. */
  phase: "review" | "running" | "paused" | "failed" | "done";
  doneIds: Set<string>;
  /** The stretch being worked on, or the one that did not finish. */
  currentIds: Set<string>;
  /** Steps no stretch that still stands covers, in order. */
  pending: PlanStepState[];
  /** The stretch that did not finish, to be sent again. */
  retry: PlanSegment | null;
}

export function planProgress(state: PlanState, messages: readonly Said[], sending: boolean): PlanProgress {
  const standing = state.sent.map((segment) => {
    const status = segmentStatus(messages, segment);
    return { segment, status: segment.settled && (status === "failed" || status === "stopped") ? ("done" as const) : status };
  }).filter((s) => s.status !== "missing");
  // A stretch asked again after a failure stands twice; what counts for it is the last time.
  const last = standing[standing.length - 1];
  const doneIds = new Set(standing.filter((s) => s.status === "done").flatMap((s) => s.segment.ids));
  const running = last?.status === "running" && sending;
  const broken = last && !running && last.status !== "done" ? last.segment : null;
  const currentIds = new Set(running || broken ? last.segment.ids : []);
  const pending = state.steps.filter((step) => !doneIds.has(step.id) && !currentIds.has(step.id));
  const phase = !last ? "review" : running ? "running" : broken ? "failed" : pending.length > 0 ? "paused" : "done";
  return { phase, doneIds, currentIds, pending, retry: broken };
}

/** The steps left, cut after each «Revisar aquí». A pause after the last one cuts nothing. */
export function segmentsOf(steps: readonly PlanStepState[], ignorePauses = false): PlanStepState[][] {
  const out: PlanStepState[][] = [];
  let current: PlanStepState[] = [];
  for (const step of steps) {
    current.push(step);
    if (step.pauseAfter && !ignorePauses) {
      out.push(current);
      current = [];
    }
  }
  if (current.length > 0) out.push(current);
  return out;
}

const stepLine = (step: ChatPlanStep, n: number): string => {
  const files = step.files.length > 0 ? ` (${step.files.join(", ")})` : "";
  return `${n}. ${step.title}${files}${step.detail ? `\n   ${step.detail.replace(/\n/g, "\n   ")}` : ""}`;
};

/** The words a stretch goes with; the interface gives them, since the user reads the message too. */
export interface PlanWords {
  /** Before the steps, when they are all that is left. */
  runAll: string;
  /** Before the steps of one stretch of several. */
  runSome: string;
  /** After them: stop here. */
  stopAfter: string;
  comment: string;
}

/** The message that carries one stretch out: the steps as the user left them, numbered as in the
 *  card, and — when more come after — where to stop. */
export function segmentMessage(state: PlanState, segment: readonly PlanStepState[], hasMore: boolean, say: PlanWords): string {
  const partial = hasMore || segment.length < state.steps.length;
  const lines = segment.map((step) => {
    const line = stepLine(step, state.steps.findIndex((s) => s.id === step.id) + 1);
    return step.comment.trim() ? `${line}\n   ${say.comment}: ${step.comment.trim()}` : line;
  });
  return [partial ? say.runSome : say.runAll, lines.join("\n"), hasMore ? say.stopAfter : ""].filter(Boolean).join("\n\n");
}

/** «Pedir ajustes»: the plan as it stands with the user's comments, for the model to write it again. */
export function adjustMessage(state: PlanState, intro: string, comment: string): string {
  const lines = state.steps.map((step, i) => {
    const line = stepLine(step, i + 1);
    return step.comment.trim() ? `${line}\n   ${comment}: ${step.comment.trim()}` : line;
  });
  return `${intro}\n\n${lines.join("\n")}`;
}

export function commentCount(state: PlanState): number {
  return state.steps.filter((step) => step.comment.trim()).length;
}

/** The last plan in the transcript and where it is — the one the card lets the user act on. */
export function activePlan(messages: readonly Said[]): { plan: ChatPlan; index: number } | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role !== "assistant" || message.isError || message.isCancelled) continue;
    const { plan } = splitPlan(message.content);
    if (plan) return { plan, index: i };
  }
  return null;
}

/** The plan as text, for whatever cannot draw the card: the export, the phone, the voice, a copy. */
export function planText(plan: ChatPlan): string {
  return plan.steps.map((step, i) => stepLine(step, i + 1)).join("\n");
}
