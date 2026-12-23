import type {
  BoardProvider,
  BoardWorkItem,
  ProposedCriterion,
  ProposedTask,
  WorkItemReviewRow,
} from "../types/domain";

/**
 * What a review decides, apart from the store that holds it: which proposals are going to the
 * board, what the criteria field ends up saying, and which item a saved session is about.
 */

/** `""` while nobody has decided. A discarded proposal stays where it is, so it can be taken back. */
export type Decision = "" | "accepted" | "discarded";

interface Decided {
  decision?: Decision;
  /** Written by a person rather than proposed by a run. */
  hand?: boolean;
}

/**
 * One proposed criterion. `id` rather than an index because these are edited and removed while more
 * of them arrive. `pick` answers a `format` of `ambos`: the two texts are one requirement written
 * two ways, and exactly one of them is published.
 */
export interface CriterionProposal extends ProposedCriterion, Decided {
  id: string;
  pick: "gherkin" | "checklist";
}

export interface TaskProposal extends ProposedTask, Decided {
  id: string;
}

export interface DescriptionProposal extends Decided {
  description: string;
  rationale: string;
  evidence: string[];
  /** The proposal a newer run replaced, when a person had already accepted or changed it. */
  previous?: DescriptionProposal | null;
}

export const PUBLISH_PARTS = ["description", "criteria", "tasks"] as const;
export type PublishPart = (typeof PUBLISH_PARTS)[number];

/** What is waiting to go to the board. */
export interface Staged {
  description: string | null;
  criteria: CriterionProposal[];
  /** 0-based positions, in the item's own list, of the criteria to take out. */
  removed: number[];
  tasks: TaskProposal[];
}

export interface Reviewed {
  criteria: string[];
  proposedDescription: DescriptionProposal | null;
  proposedCriteria: CriterionProposal[];
  proposedTasks: TaskProposal[];
  removedCriteria: number[];
}

export function stagedOf(r: Reviewed): Staged {
  const accepted = (p: Decided) => p.decision === "accepted";
  const tasks = r.proposedTasks.filter((task) => accepted(task) && task.title.trim());
  return {
    description:
      r.proposedDescription && accepted(r.proposedDescription) && r.proposedDescription.description.trim()
        ? r.proposedDescription.description.trim()
        : null,
    criteria: r.proposedCriteria.filter((c) => accepted(c) && criterionText(c).trim()),
    removed: r.removedCriteria.filter((at) => at < r.criteria.length),
    // The work before its verification, whatever order the runs came back in.
    tasks: [...tasks.filter((task) => task.kind !== "qa"), ...tasks.filter((task) => task.kind === "qa")],
  };
}

export function hasPart(staged: Staged, part: PublishPart): boolean {
  if (part === "description") return staged.description !== null;
  if (part === "criteria") return staged.criteria.length + staged.removed.length > 0;
  return staged.tasks.length > 0;
}

/** How many decisions wait to be published, which is what the list counts. */
export function stagedCount(staged: Staged): number {
  return (staged.description === null ? 0 : 1) + staged.criteria.length + staged.removed.length + staged.tasks.length;
}

/**
 * What a criterion becomes on the board: its heading lines, then its text.
 *
 * The heading lives inside the one string because the board has a single field for the whole list,
 * and anything stored beside it would be lost the first time the story was read back. Slice and
 * risk join the title in the spelling the teams that write them by hand already use.
 */
export function criterionText(criterion: CriterionProposal): string {
  const body = criterionBody(criterion);
  const title = (criterion.title ?? "").trim();
  const slice = (criterion.slice ?? "").trim();
  const risk = (criterion.risk ?? "").trim();
  const head = [title && `**${title}**`, slice && `**Slice:** ${slice}`, risk && `**Riesgo:** ${risk}`].filter(Boolean);
  return head.length > 0 ? `${head.join("\n")}\n${body.trim()}` : body;
}

/** Which of the two texts is the one that counts. */
export function shownFormat(criterion: CriterionProposal): "gherkin" | "checklist" {
  return criterion.format === "ambos" ? criterion.pick : criterion.format;
}

export function criterionBody(criterion: CriterionProposal): string {
  return shownFormat(criterion) === "checklist" ? criterion.checklist : criterion.gherkin;
}

/** Whether a proposal rewrites one of the item's own criteria rather than adding one. */
export function isRewrite(criterion: Pick<CriterionProposal, "replaces">, count: number): boolean {
  return criterion.replaces > 0 && criterion.replaces <= count;
}

/**
 * The whole criteria field as it will be published.
 *
 * Whole because that is what the write replaces: sending only the new ones would delete the ones
 * the story already had. A proposal that names the criterion it rewrites lands on it, keeping the
 * order; one that names nothing, or something out of range, is added at the end.
 */
export function mergedCriteria(criteria: string[], accepted: CriterionProposal[], removed: number[]): string[] {
  return merge(criteria, accepted, removed).texts;
}

function merge(criteria: string[], accepted: CriterionProposal[], removed: number[]) {
  const rewritten = new Map<number, string>();
  const added: string[] = [];
  for (const proposal of accepted) {
    const text = criterionText(proposal).trim();
    if (!text) continue;
    if (isRewrite(proposal, criteria.length)) rewritten.set(proposal.replaces - 1, text);
    else added.push(text);
  }
  const texts: string[] = [];
  /** Where each of the old ones ended up; absent for the ones that are gone. */
  const moved = new Map<number, number>();
  criteria.forEach((held, at) => {
    if (removed.includes(at) && !rewritten.has(at)) return;
    moved.set(at, texts.length);
    texts.push(rewritten.get(at) ?? held);
  });
  return { texts: [...texts, ...added], moved };
}

/** What is left to decide once the accepted criteria are on the board, pointing at the new list. */
export function afterCriteriaPublished(
  r: Reviewed,
  accepted: CriterionProposal[],
  removed: number[],
): { criteria: string[]; proposedCriteria: CriterionProposal[]; removedCriteria: number[] } {
  const { texts, moved } = merge(r.criteria, accepted, removed);
  const sent = new Set(accepted.map((c) => c.id));
  return {
    criteria: texts,
    proposedCriteria: r.proposedCriteria
      .filter((c) => !sent.has(c.id))
      .map((c) => ({ ...c, replaces: isRewrite(c, r.criteria.length) ? (moved.get(c.replaces - 1) ?? -1) + 1 : 0 })),
    removedCriteria: [],
  };
}

/** The same decisions over the list the board has now: each one follows its criterion by its text,
 * and one whose criterion is gone becomes an addition. */
export function followCriteria(r: Reviewed, next: string[]): Pick<Reviewed, "proposedCriteria" | "removedCriteria"> {
  const at = (old: number) => next.findIndex((text) => text.trim() === (r.criteria[old] ?? "\0").trim());
  return {
    proposedCriteria: r.proposedCriteria.map((c) =>
      isRewrite(c, r.criteria.length) ? { ...c, replaces: at(c.replaces - 1) + 1 } : c,
    ),
    removedCriteria: r.removedCriteria.map(at).filter((found) => found >= 0),
  };
}

/** Which parts the board changed since `seen` was read. */
export function changedParts(seen: BoardWorkItem, now: BoardWorkItem): PublishPart[] {
  const parts: PublishPart[] = [];
  if (seen.description_html !== now.description_html || seen.repro_steps_html !== now.repro_steps_html) {
    parts.push("description");
  }
  if (seen.acceptance_criteria_html !== now.acceptance_criteria_html) parts.push("criteria");
  const known = new Set(seen.children.map((child) => child.id));
  if (now.children.some((child) => !known.has(child.id))) parts.push("tasks");
  return parts;
}

// ---------- sessions written by earlier builds ----------

/** The staging area sessions had until 3.0.26, when accepting moved a proposal into it. */
export interface LegacyDraft {
  description?: string | null;
  criteria?: string[] | null;
  tasks?: { title?: string; detail?: string; kind?: string; priority?: number; estimateHours?: number }[] | null;
}

function handCriterion(text: string, replaces: number): CriterionProposal {
  return {
    id: crypto.randomUUID(),
    format: "gherkin",
    pick: "gherkin",
    gherkin: text,
    checklist: "",
    rationale: "",
    replaces,
    evidence: [],
    repo: "",
    title: "",
    slice: "",
    risk: "",
    decision: "accepted",
    hand: true,
  };
}

export function newCriterion(text = "", replaces = 0): CriterionProposal {
  return handCriterion(text, replaces);
}

export function newTask(kind: "dev" | "qa", title: string, detail: string): TaskProposal {
  return {
    id: crypto.randomUUID(),
    kind,
    title,
    detail,
    what: "",
    how: "",
    why: "",
    evidence: [],
    repo: "",
    estimate_hours: 0,
    priority: 0,
    decision: "accepted",
    hand: true,
  };
}

/** A draft as the decisions that would produce it: what was staged there is still going out. */
export function withLegacyDraft(r: Reviewed, draft: LegacyDraft | null | undefined): Reviewed {
  if (!draft) return r;
  const out = { ...r };
  if (typeof draft.description === "string") {
    out.proposedDescription = {
      description: draft.description,
      rationale: "",
      evidence: [],
      decision: "accepted",
      previous: r.proposedDescription,
    };
  }
  if (draft.criteria) {
    // The draft held the whole final list, so what was decided is how it differs from the item's.
    const staged = draft.criteria;
    const gone = new Set(r.criteria.map((_, at) => at).filter((at) => !staged.includes(r.criteria[at])));
    const decided = staged.flatMap((text, at) => {
      if (r.criteria.includes(text) || !text.trim()) return [];
      const rewrites = gone.delete(at);
      return [handCriterion(text, rewrites ? at + 1 : 0)];
    });
    out.proposedCriteria = [...decided, ...r.proposedCriteria];
    out.removedCriteria = [...gone];
  }
  if (draft.tasks?.length) {
    const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0);
    out.proposedTasks = [
      ...draft.tasks.map((task) => ({
        ...newTask(task.kind === "qa" ? "qa" : "dev", task.title ?? "", task.detail ?? ""),
        priority: number(task.priority),
        estimate_hours: number(task.estimateHours),
      })),
      ...r.proposedTasks,
    ];
  }
  return out;
}

/** The board a link belongs to, for sessions saved before they recorded it. */
function providerOfUrl(url: string): BoardProvider | null {
  let host = "";
  try {
    host = new URL(url).hostname;
  } catch {
    return null;
  }
  if (/(^|\.)monday\.com$/.test(host)) return "monday";
  if (/(^|\.)linear\.app$/.test(host)) return "linear";
  if (/(^|\.)(dev\.azure\.com|visualstudio\.com)$/.test(host) || /\/_workitems\//i.test(url)) return "azure";
  if (/\/browse\/[A-Z][A-Z0-9_]*-\d+/i.test(url)) return "jira";
  if (/\/-\/(issues|work_items)\//.test(url)) return "gitlab";
  if (/\/issues\/\d+/.test(url)) return "github";
  return null;
}

const PROVIDERS: BoardProvider[] = ["azure", "jira", "monday", "github", "gitlab", "linear"];

/**
 * Which item a saved session is about, in full.
 *
 * The board and the key come from the session itself. One saved before they were recorded says it in
 * its link, and failing that in the key its item carries — never in what the screen last showed,
 * which is how a review ended up published on another board's item.
 */
export function addressOf(
  row: Pick<WorkItemReviewRow, "work_item_url">,
  payload: { provider?: unknown; itemKey?: unknown; item?: { key?: unknown; url?: unknown } | null },
): { provider: BoardProvider; itemKey: string } {
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  const url = row.work_item_url || text(payload.item?.url);
  const inUrl = /\/browse\/([A-Z][A-Z0-9_]*-\d+)/i.exec(url)?.[1] ?? "";
  const itemKey = text(payload.item?.key) || text(payload.itemKey) || inUrl;
  const saved = PROVIDERS.find((provider) => provider === payload.provider);
  return { provider: saved ?? providerOfUrl(url) ?? (itemKey ? "jira" : "azure"), itemKey };
}
