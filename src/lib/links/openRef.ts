import type { LinkCard, LinkKind } from "../../types/links";
import type { NotificationTarget } from "../../state/notificationStore";
import { splitId } from "./refs";

/**
 * Opening a thing by its reference: where «Hilo» sends a click, and what a `codeflow://open` link
 * does. The going itself is `followTarget` — the navigator the notifications already use, which
 * crosses workspaces and brings the right repository forward — so this only says, per kind, which
 * of its destinations a card is, and what is left to do once the view is up.
 */

/** What is left once the view is showing — the things `followTarget` has no branch for. */
export type OpenStep =
  | { kind: "design"; id: string }
  | { kind: "architecture"; id: string }
  | { kind: "boardCard"; id: string }
  | { kind: "boardTicket"; uid: string }
  | { kind: "sandbox"; runtime: string; id: string }
  | { kind: "artifact"; workspaceId: string; name: string; projectId: string | null }
  | { kind: "story"; batchId: string; storyId: string }
  | { kind: "commit"; sha: string }
  | { kind: "apiRequest"; id: string }
  | { kind: "apiCollection" }
  | { kind: "dbConnection"; id: string }
  | { kind: "flow"; id: string }
  | { kind: "commitStatus"; source: string };

export interface OpenPlan {
  target: NotificationTarget;
  step?: OpenStep;
  /** For what lives outside the app, when it cannot be shown inside: a browser opens it. */
  url?: string;
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

const PLAN: Record<LinkKind, (card: LinkCard, id: string) => OpenPlan> = {
  note: (_card, id) => ({ target: { view: "notes", select: { kind: "note", id } } }),
  // A meeting is read in its note; one with no note left still opens Notas.
  meeting: (card) => {
    const noteId = text(card.nav.noteId);
    return { target: noteId ? { view: "notes", select: { kind: "note", id: noteId } } : { view: "notes" } };
  },
  story: (card, id) => {
    const batchId = text(card.nav.batchId);
    return {
      target: { view: "stories", storiesMode: "batches", projectId: card.projectId ?? undefined, select: batchId ? { kind: "batch", id: batchId } : undefined },
      step: batchId ? { kind: "story", batchId, storyId: id } : undefined,
    };
  },
  ticket: (card, id) => ({ target: { view: "agents" }, step: { kind: "boardTicket", uid: id }, url: card.url || undefined }),
  backlog: (_card, id) => ({ target: { view: "agents" }, step: { kind: "boardCard", id } }),
  design: (_card, id) => ({ target: { view: "design" }, step: { kind: "design", id } }),
  // Arquitectura keeps its documents in the diagrams' table, and opens them in its own app.
  diagram: (card, id) =>
    text(card.nav.format) === "arch"
      ? { target: { view: "architecture" }, step: { kind: "architecture", id } }
      : { target: { view: "diagrams", select: { kind: "diagram", id } } },
  doc: (card, id) => ({ target: { view: "stories", storiesMode: "wiki", projectId: card.projectId ?? undefined, select: { kind: "docPage", id } } }),
  task: (card, id) => ({ target: { view: "agents", projectId: card.projectId ?? undefined, select: { kind: "agentTask", id } } }),
  chain: (card, id) => ({ target: { view: "agents", projectId: card.projectId ?? undefined, select: { kind: "chain", id } } }),
  team_run: (_card, id) => ({ target: { view: "agents", select: { kind: "teamRun", id } } }),
  sandbox: (card, id) => ({ target: { view: "containers" }, step: { kind: "sandbox", runtime: text(card.nav.runtime) || "docker", id } }),
  chat: (card) => {
    const conversationId = text(card.nav.conversationId);
    const projectId = text(card.nav.projectId) || card.projectId || "";
    const surface = text(card.nav.surface);
    if (surface === "panel") return { target: { openAiPanel: true, projectId, select: { kind: "chatConversation", id: conversationId } } };
    if (surface === "ws") return { target: { openAiPanel: true, select: { kind: "workspaceChat", id: `${card.workspaceId ?? ""}::${conversationId}` } } };
    return { target: { view: "chat", select: { kind: "chatAppConversation", id: conversationId } } };
  },
  artifact: (card, id) => {
    const [workspaceId, name] = splitId(id);
    return { target: {}, step: { kind: "artifact", workspaceId: text(card.nav.workspaceId) || workspaceId, name: text(card.nav.name) || name, projectId: card.projectId } };
  },
  // A review is read on its pull request.
  review: (card) => pullRequest(text(card.nav.projectId) || card.projectId || "", Number(card.nav.prId)),
  branch: (card, id) => ({ target: { view: "graph", projectId: text(card.nav.projectId) || splitId(id)[0] } }),
  pr: (card, id) => {
    const [projectId, number] = splitId(id);
    return { ...pullRequest(projectId, Number(number)), url: card.url || undefined };
  },
  // A run of a check is read in its repository's Revisor, on «Estado del commit» and on the
  // check's own row; one that belongs to no repository (a design's review) has nowhere of its
  // own, and opens nothing.
  check: (card) => {
    const projectId = text(card.nav.projectId) || card.projectId || "";
    return projectId ? { target: { view: "reviewer", projectId }, step: { kind: "commitStatus", source: text(card.nav.source) } } : { target: {} };
  },
  repo: (_card, id) => ({ target: { view: "graph", projectId: id } }),
  commit: (card, id) => {
    const [projectId, sha] = splitId(id);
    return { target: { view: "graph", projectId }, step: { kind: "commit", sha }, url: card.url || undefined };
  },
  // The id is the key the pipelines view opens a run by: `<project>:<provider>:<run>`.
  pipeline_run: (card, id) => ({ target: { view: "pipelines", projectId: splitId(id)[0], select: { kind: "pipelineRun", id } }, url: card.url || undefined }),
  api_collection: () => ({ target: { view: "api" }, step: { kind: "apiCollection" } }),
  api_request: (_card, id) => ({ target: { view: "api" }, step: { kind: "apiRequest", id } }),
  db_connection: (_card, id) => ({ target: { view: "api" }, step: { kind: "dbConnection", id } }),
  flow: (_card, id) => ({ target: { view: "flows" }, step: { kind: "flow", id } }),
};

function pullRequest(projectId: string, prId: number): OpenPlan {
  return { target: { projectId, select: { kind: "pullRequest", id: `${projectId}::${prId}` } } };
}

/** Where a card goes. Pure: the same card always gives the same plan. */
export function planOf(card: LinkCard): OpenPlan {
  const at = card.ref.indexOf(":");
  return PLAN[card.kind](card, card.ref.slice(at + 1));
}

/** The artifact a click asked to see — drawn by whichever host is mounted (`ArtifactViewer`). */
export interface ArtifactAsk {
  workspaceId: string;
  name: string;
  projectId: string | null;
}
type ArtifactListener = (ask: ArtifactAsk) => void;
const artifactListeners = new Set<ArtifactListener>();
export function onArtifactAsked(listener: ArtifactListener): () => void {
  artifactListeners.add(listener);
  return () => artifactListeners.delete(listener);
}

async function finish(step: OpenStep): Promise<void> {
  if (step.kind === "design") {
    const { useDesignStore } = await import("../../state/designStore");
    await useDesignStore.getState().open(step.id);
  } else if (step.kind === "architecture") {
    const { useArchitectureStore } = await import("../../state/architectureStore");
    await useArchitectureStore.getState().open(step.id);
  } else if (step.kind === "boardCard") {
    const { useCrewStore } = await import("../../components/crew/crewStore");
    useCrewStore.getState().setSpace("tablero");
    useCrewStore.getState().open({ kind: "card", id: step.id });
  } else if (step.kind === "boardTicket") {
    const { useCrewStore } = await import("../../components/crew/crewStore");
    useCrewStore.getState().setSpace("tablero");
    useCrewStore.getState().open({ kind: "ticket", uid: step.uid });
  } else if (step.kind === "commit") {
    // The graph is already opening on the commit's repository; a hash it does not hold selects nothing.
    const { useRepoStore } = await import("../../state/repoStore");
    await useRepoStore.getState().selectCommit(step.sha).catch(() => undefined);
  } else if (step.kind === "apiRequest" || step.kind === "apiCollection") {
    const [{ useUiStore }, { useApiStore }] = await Promise.all([import("../../state/uiStore"), import("../../state/apiStore")]);
    useUiStore.getState().setApiWorkspace("requests");
    if (step.kind === "apiRequest") useApiStore.getState().openRequest(step.id);
  } else if (step.kind === "dbConnection") {
    const [{ useUiStore }, { useDbStore }] = await Promise.all([import("../../state/uiStore"), import("../../state/dbStore")]);
    useUiStore.getState().setApiWorkspace("database");
    useDbStore.getState().selectConnection(step.id);
  } else if (step.kind === "flow") {
    const { useFlowsStore } = await import("../../state/flowsStore");
    await useFlowsStore.getState().openFlow(step.id);
  } else if (step.kind === "sandbox") {
    const { showSandbox } = await import("../../components/containers/sandboxFocus");
    showSandbox(step.runtime, step.id);
  } else if (step.kind === "commitStatus") {
    // The Revisor is opening on the check's repository; this puts it on «Estado del commit», on
    // the check's row — or, while the tab is switched off, opens the setting that switches it on.
    const [{ openCommitStatus }, { QUALITY_SOURCES }] = await Promise.all([import("../../state/reviewerViewStore"), import("../../types/quality")]);
    openCommitStatus(QUALITY_SOURCES.find((source) => source === step.source) ?? null);
  } else if (step.kind === "artifact") {
    artifactListeners.forEach((listener) => listener({ workspaceId: step.workspaceId, name: step.name, projectId: step.projectId }));
  }
  // `story`: the batch is open (`followTarget`); the story's own card brings itself into view
  // (`takeStoryFocus`).
}

/** The story a click asked for, taken once by its own card, which scrolls itself into view. */
let storyFocus: { batchId: string; storyId: string } | null = null;
export function takeStoryFocus(batchId: string, storyId: string): boolean {
  if (!storyFocus || storyFocus.batchId !== batchId || storyFocus.storyId !== storyId) return false;
  storyFocus = null;
  return true;
}

/** Opens what `card` is. A ticket the board is not holding opens at its address instead. */
export async function openCard(card: LinkCard): Promise<void> {
  const plan = planOf(card);
  if (plan.step?.kind === "boardTicket") {
    const [{ useTicketStore }, { ticketUid }] = await Promise.all([import("../../state/ticketStore"), import("../tickets/ticketKeys")]);
    const uid = plan.step.uid;
    const held = useTicketStore.getState().tickets.some((ticket) => ticketUid(ticket) === uid);
    if (!held && plan.url) {
      const { openExternalUrl } = await import("../tauri/commands");
      await openExternalUrl(plan.url);
      return;
    }
  }
  if (plan.step?.kind === "story") storyFocus = { batchId: plan.step.batchId, storyId: plan.step.storyId };
  const { followTarget } = await import("../../state/notificationStore");
  await followTarget(card.workspaceId, plan.target);
  if (plan.step) await finish(plan.step);
}

/**
 * Opens the thing `ref` names: as the person in `workspaceId` sees it, or — with no workspace, for
 * a link opened from outside — wherever it is among their workspaces. `false` when it is not there.
 */
export async function openRef(ref: string, workspaceId: string | null): Promise<boolean> {
  const { linksDescribe, linksLocate } = await import("../tauri/linksCommands");
  const card = workspaceId ? (await linksDescribe([ref], workspaceId).catch(() => []))[0] : await linksLocate(ref).catch(() => null);
  if (!card) return false;
  await openCard(card);
  return true;
}
