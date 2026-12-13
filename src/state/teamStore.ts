import { create } from "zustand";
import { listen } from "@tauri-apps/api/event";
import { isMainWindow } from "../lib/windowIdentity";
import { useAiRunStore } from "./aiRunStore";
import { useAgentsStore } from "./agentsStore";
import { useChainStore } from "./chainStore";
import { pushErrorToast } from "./toastStore";
import { useLanguageStore } from "./languageStore";
import { TEAM_DESIGNED_EVENT, TEAM_PROPOSED_EVENT, openDesignedTeam, openTeamProposal, teamShape, type TeamDesigned, type TeamProposed } from "../lib/agents/teamDesigned";
import {
  notify,
  reconcileNotifications,
  registerNotificationAction,
  resolveNotification,
  useNotificationStore,
  type AppNotification,
  type NotificationAction,
} from "./notificationStore";
import { humanizeRaw } from "../lib/rawErrors";
import { startAgentCli } from "../lib/agents/startCli";
import { invoke } from "@tauri-apps/api/core";
import {
  teamAnswer,
  teamControl,
  teamDecide,
  teamDelete,
  teamDeleteRun,
  teamItemTerminal,
  teamList,
  teamNote,
  teamProposals,
  teamRunMeta,
  teamRunState,
  teamRuns,
  teamSave,
  teamSettle,
  teamStart,
  type TeamProposal,
  type TeamRepoPick,
} from "../lib/tauri/teamCommands";
import type { Team, TeamDispatch, TeamPolicy, TeamRun, TeamRunState } from "../types/team";

/**
 * «Equipo»: the workspace's teams and their runs.
 *
 * The backend decides and now also drives (`src-tauri/src/runner`): every change to a run kicks the
 * runner, which claims what is ready and runs headless turns itself — so a run moves the same with
 * the Agents view in the main window, in an island, or with the window in the tray. Every window
 * only watches (`team:changed`, `runner:turn`) and sends orders. The one thing left to a window is
 * a member that runs in a terminal: the bench lives in the main window, which opens its CLI when
 * the runner hands it over (`team:terminal-dispatch`).
 */
interface TeamState {
  workspaceId: string | null;
  teams: Team[];
  runs: TeamRun[];
  states: Record<string, TeamRunState>;
  selectedRunId: string | null;
  loading: boolean;
  /** Runs whose last look failed, with why: the view keeps what it had and says it is out of date. */
  stale: Record<string, string>;
  /** The team dialog open in the Agents view, if any — see `TeamDialogs`. */
  dialog: { kind: "run"; projectId?: string } | { kind: "teams" } | null;
  /** Teams a chat designed in a turn that could not create them: they wait for a yes. */
  proposals: TeamProposal[];

  /** Reads the proposals waiting in `workspaceId`, when it is the one this store shows. */
  loadProposals: (workspaceId: string) => Promise<void>;
  load: (workspaceId: string | null) => Promise<void>;
  refresh: (runId: string) => Promise<void>;
  select: (runId: string | null) => Promise<void>;
  saveTeam: (team: Team) => Promise<Team | null>;
  deleteTeam: (id: string) => Promise<void>;
  start: (input: { teamId: string; goal: string; title?: string; repos: TeamRepoPick[]; policy?: TeamPolicy | null; agentProjectId?: string }) => Promise<string | null>;
  pump: (runId: string) => Promise<void>;
  /** Carries a finished run on: a new run of the same team on the same repositories, told what the
   *  last one did and what you ask now. */
  followUp: (runId: string, message: string) => Promise<string | null>;
  answer: (runId: string, messageId: string, answer: string) => Promise<void>;
  note: (runId: string, toId: string, body: string) => Promise<void>;
  decide: (runId: string, approve: boolean, comment?: string, expectedGate?: string) => Promise<void>;
  control: (runId: string, action: string) => Promise<void>;
  /** A terminal member says it is done — the same as `cf done` from its shell. */
  finishTerminalItem: (runId: string, itemId: string, text: string) => Promise<void>;
  rename: (runId: string, title: string) => Promise<void>;
  setPinned: (runId: string, pinned: boolean) => Promise<void>;
  setGroup: (runId: string, agentProjectId: string) => Promise<void>;
  removeRun: (runId: string) => Promise<void>;
}


/** What `team_run_state` answers for a run that no longer exists (`team_cmd::RUN_GONE`). */
const RUN_GONE = "team.run-gone";
/** Per run: the last look started, and the last one whose answer was painted. */
const asked = new Map<string, number>();
const applied = new Map<string, number>();

export const useTeamStore = create<TeamState>((set, get) => ({
  workspaceId: null,
  teams: [],
  runs: [],
  states: {},
  selectedRunId: null,
  loading: false,
  stale: {},
  dialog: null,
  proposals: [],

  loadProposals: async (workspaceId) => {
    const proposals = await teamProposals(workspaceId).catch(() => null);
    if (!proposals) return;
    if (isMainWindow()) settleProposalRows(workspaceId, proposals);
    // A store that shows no workspace yet takes this one's: the notice can arrive before the view.
    if (get().workspaceId === workspaceId || get().workspaceId === null) set({ proposals });
  },

  load: async (workspaceId) => {
    sweepStaleProposals();
    if (get().workspaceId !== workspaceId) set({ workspaceId, teams: [], runs: [], states: {}, stale: {}, selectedRunId: null, proposals: [] });
    if (!workspaceId) return;
    set({ loading: true });
    void get().loadProposals(workspaceId);
    const [teams, listed] = await Promise.all([teamList(workspaceId).catch(() => [] as Team[]), teamRuns(workspaceId).catch(() => null)]);
    const runs = listed ?? [];
    if (get().workspaceId !== workspaceId) return;
    set({ teams, runs, loading: false });
    // Runs that already waited before this window looked are not news; fetched lazily per run. What
    // they wait on is still filed — once, if nothing ever was — and what no longer waits leaves.
    if (isMainWindow()) {
      // Only from a list that was actually read: a failed query is not "every run is gone".
      if (listed) settleGoneRuns(workspaceId, new Set(listed.map((run) => run.id)));
      for (const run of runs) if (!seen.has(run.id)) void teamRunState(run.id).then((st) => prime([st])).catch(() => undefined);
    }
    // A run that is moving carries on: whatever it was waiting for when the window closed, the
    // backend will say so on the claim.
    for (const run of runs) if (run.status === "running") void get().pump(run.id);
  },

  refresh: async (runId) => {
    // Answers can cross: a look that started earlier must not paint over a later one's.
    const turn = (asked.get(runId) ?? 0) + 1;
    asked.set(runId, turn);
    let state: TeamRunState;
    try {
      state = await teamRunState(runId);
    } catch (e) {
      if ((applied.get(runId) ?? 0) > turn) return;
      if (String(e).includes(RUN_GONE)) {
        // It really is gone — deleted here or from another window.
        set((s) => ({ runs: s.runs.filter((r) => r.id !== runId), states: omit(s.states, runId), stale: omit(s.stale, runId), selectedRunId: s.selectedRunId === runId ? null : s.selectedRunId }));
        return;
      }
      // The look failed, the run did not: it stays on screen as it was, marked out of date. Taking
      // it off the list made a run that was still working vanish over one failed query.
      set((s) => ({ stale: { ...s.stale, [runId]: String(e) } }));
      return;
    }
    if ((applied.get(runId) ?? 0) > turn) return;
    applied.set(runId, turn);
    if (state.run.workspace_id !== get().workspaceId) return;
    set((s) => ({
      states: { ...s.states, [runId]: state },
      runs: upsertRun(s.runs, state.run),
      stale: s.stale[runId] ? omit(s.stale, runId) : s.stale,
    }));
  },

  select: async (runId) => {
    set({ selectedRunId: runId });
    if (!runId) return;
    // One thing in the middle column.
    useAgentsStore.setState({ selectedId: null });
    useChainStore.setState({ selectedId: null, selectedTemplateId: null });
    await get().refresh(runId);
  },

  saveTeam: async (team) => {
    try {
      const saved = await teamSave(team);
      set((s) => ({ teams: [...s.teams.filter((t) => t.id !== saved.id), saved].sort((a, b) => a.name.localeCompare(b.name)) }));
      return saved;
    } catch (e) {
      pushErrorToast(String(e));
      return null;
    }
  },

  deleteTeam: async (id) => {
    await teamDelete(id).catch((e: unknown) => pushErrorToast(String(e)));
    set((s) => ({ teams: s.teams.filter((t) => t.id !== id) }));
  },

  followUp: async (runId, message) => {
    const state = get().states[runId] ?? (await teamRunState(runId).catch(() => null));
    if (!state || !message.trim()) return null;
    const { run } = state;
    const done = state.items.filter((i) => i.status === "done" && i.output_text && !["plan", "advise"].includes(i.kind));
    const recap = done.map((i) => `- ${i.member_name || "Líder"} · ${i.title}: ${firstLines(i.output_text, 4)}`).join("\n");
    const goal = [
      message.trim(),
      "",
      `## Seguimiento de «${run.title || firstLines(run.goal, 1)}»`,
      `El pedido anterior fue: ${run.goal.trim()}`,
      recap ? `Lo que se hizo e integró:\n${recap}` : "",
      "Ese trabajo ya está en la rama destino: parte desde ahí.",
    ].filter(Boolean).join("\n");
    const next = await get().start({
      teamId: run.team_id,
      goal,
      title: firstLines(message, 1).slice(0, 60),
      repos: state.repos.map((r) => ({ projectId: r.project_id, targetBranch: r.target_branch })),
      policy: run.policy,
      agentProjectId: run.agent_project_id || undefined,
    });
    if (next) await get().select(next);
    return next;
  },

  start: async (input) => {
    const workspaceId = get().workspaceId;
    if (!workspaceId) return null;
    try {
      const state = await teamStart({ workspaceId, ...input });
      set((s) => ({ states: { ...s.states, [state.run.id]: state }, runs: upsertRun(s.runs, state.run) }));
      void get().pump(state.run.id);
      return state.run.id;
    } catch (e) {
      pushErrorToast(String(e));
      return null;
    }
  },

  pump: async (runId) => {
    await invoke("team_pump", { runId }).catch(() => undefined);
  },

  answer: async (runId, messageId, answer) => {
    await teamAnswer(messageId, answer).catch((e: unknown) => pushErrorToast(String(e)));
    await get().refresh(runId);
    void get().pump(runId);
  },

  note: async (runId, toId, body) => {
    await teamNote(runId, toId, body).catch((e: unknown) => pushErrorToast(String(e)));
    await get().refresh(runId);
  },

  decide: async (runId, approve, comment, expectedGate) => {
    await teamDecide(runId, approve, comment, expectedGate).catch((e: unknown) => pushErrorToast(String(e)));
    await get().refresh(runId);
    void get().pump(runId);
  },

  control: async (runId, action) => {
    const running = await teamControl(runId, action).catch((e: unknown) => {
      pushErrorToast(String(e));
      return [] as string[];
    });
    // The runner stops the turns it has in flight; a task started from this window by hand is
    // stopped here too.
    if (action === "abort") for (const taskId of running) void useAgentsStore.getState().stop(taskId);
    await get().refresh(runId);
    if (action !== "abort" && action !== "pause") void get().pump(runId);
  },

  finishTerminalItem: async (runId, itemId, text) => {
    await teamSettle(itemId, "ok", text).catch((e: unknown) => pushErrorToast(String(e)));
    await get().refresh(runId);
    void get().pump(runId);
  },

  rename: async (runId, title) => {
    await teamRunMeta(runId, { title }).catch(() => undefined);
    await get().refresh(runId);
  },
  setPinned: async (runId, pinned) => {
    await teamRunMeta(runId, { pinned }).catch(() => undefined);
    await get().refresh(runId);
  },
  setGroup: async (runId, agentProjectId) => {
    await teamRunMeta(runId, { agentProjectId }).catch(() => undefined);
    await get().refresh(runId);
  },

  removeRun: async (runId) => {
    const state = get().states[runId];
    for (const item of state?.items ?? []) if (item.status === "running" && item.task_id) void useAgentsStore.getState().stop(item.task_id);
    await teamDeleteRun(runId).catch((e: unknown) => pushErrorToast(String(e)));
    const taskIds = new Set((state?.items ?? []).map((i) => i.task_id).filter(Boolean));
    useAgentsStore.setState((s) => ({ tasks: s.tasks.filter((t) => !taskIds.has(t.id)) }));
    set((s) => ({ runs: s.runs.filter((r) => r.id !== runId), states: omit(s.states, runId), selectedRunId: s.selectedRunId === runId ? null : s.selectedRunId }));
  },
}));

/** Opens a terminal member's CLI in the bench — the one part of a run a window has to do. */
async function runInTerminal(runId: string, dispatch: TeamDispatch, get: () => TeamState) {
  const { item } = dispatch;
  const settle = async (error: string) => {
    await teamSettle(item.id, "error", undefined, error).catch((e: unknown) => pushErrorToast(String(e)));
    await get().refresh(runId);
  };
  const workspaceId = get().workspaceId ?? dispatch.task?.workspace_id ?? null;
  if (!workspaceId) {
    await settle("no hay un workspace abierto para su terminal");
    return;
  }
  try {
    const started = await startAgentCli({
      workspaceId,
      path: dispatch.cwd,
      provider: dispatch.provider,
      title: dispatch.title,
      prompt: dispatch.message,
      model: dispatch.model,
      effort: dispatch.effort,
    });
    if (started) await teamItemTerminal(item.id, started.sessionId).catch(() => undefined);
    else await settle("no se pudo abrir su terminal");
    await get().refresh(runId);
  } catch (e) {
    await settle(String(e));
  }
}

const TEAM_IMPORTED_EVENT = "crew:team-imported";

void listen<Team>(TEAM_IMPORTED_EVENT, (event) => {
  const team = event.payload;
  useTeamStore.setState((state) => {
    if (state.workspaceId !== team.workspace_id) return state;
    const remaining = state.teams.filter((existing) => existing.id !== team.id);
    return { teams: [...remaining, team] };
  });
});

// A chat made (or replaced) a team with `team_create`: said once, with the way to it — the team
// itself already arrived through the event above.
void listen<TeamDesigned>(TEAM_DESIGNED_EVENT, (event) => {
  if (!isMainWindow()) return;
  registerTeamActions();
  const { team, updated, newAgents } = event.payload;
  const spanish = useLanguageStore.getState().language === "es";
  notify({
    source: "agents",
    workspaceId: team.workspace_id,
    titleKey: updated ? "notifications.needs.teamUpdated" : "notifications.needs.teamCreated",
    params: { name: team.name },
    detail: teamShape(team.members.length, newAgents, spanish, true),
    status: "success",
    target: { view: "agents" },
    actions: [{ id: "teamOpenDesigned", labelKey: "notifications.needs.openTeam", primary: true, data: { teamId: team.id, workspaceId: team.workspace_id } }],
  });
});

// The list of proposals changed (one made, accepted or thrown away). The main window reads it even
// for a workspace it is not showing: that read is what takes a settled proposal out of the bell.
void listen<{ workspaceId: string }>("crew:team-proposals", (event) => {
  const { workspaceId } = event.payload;
  if (useTeamStore.getState().workspaceId === workspaceId) void useTeamStore.getState().loadProposals(workspaceId);
  else if (isMainWindow()) void teamProposals(workspaceId).then((list) => settleProposalRows(workspaceId, list)).catch(() => undefined);
});

// A chat that could not create a team left one to be accepted: it waits on the user's yes.
void listen<TeamProposed>(TEAM_PROPOSED_EVENT, (event) => {
  if (!isMainWindow()) return;
  registerTeamActions();
  const { id, workspaceId, name, seats, newAgents, updating } = event.payload;
  const spanish = useLanguageStore.getState().language === "es";
  notify({
    source: "agents",
    workspaceId,
    titleKey: updating ? "notifications.needs.teamProposedChange" : "notifications.needs.teamProposed",
    params: { name },
    detail: teamShape(seats, newAgents, spanish, false),
    status: "action",
    key: `${PROPOSAL_PREFIX}${id}`,
    target: { view: "agents" },
    actions: [{ id: "teamReviewProposal", labelKey: "notifications.needs.review", primary: true, data: { id, workspaceId } }],
  });
});

const PROPOSAL_PREFIX = "teamProposal:";
const GATE_PREFIX = "teamGate:";
const QUESTION_PREFIX = "teamQuestion:";
const PARKED_PREFIX = "teamParked:";

/** Pending rows of this kind, for when the owner knows the full list of one scope (a workspace, a
 *  run) — `reconcileNotifications` is global by prefix, and these lists are not. */
function pendingRows(prefix: string, belongs: (item: AppNotification) => boolean): AppNotification[] {
  return useNotificationStore
    .getState()
    .items.filter((item) => item.status === "action" && item.resolvedAt === undefined && !!item.key?.startsWith(prefix) && belongs(item));
}

function hasRow(key: string): boolean {
  return useNotificationStore.getState().items.some((item) => item.key === key);
}

function settleProposalRows(workspaceId: string, proposals: TeamProposal[]): void {
  const live = new Set(proposals.map((proposal) => `${PROPOSAL_PREFIX}${proposal.id}`));
  for (const item of pendingRows(PROPOSAL_PREFIX, (row) => row.workspaceId === workspaceId)) {
    if (!live.has(item.key!)) resolveNotification(item.key!);
  }
}

/** The run a row is about (`teamRun` target). */
const runOf = (item: AppNotification) => (item.target?.select?.kind === "teamRun" ? item.target.select.id : null);

/** Runs of a workspace that are gone (deleted here or elsewhere) stop waiting on anyone. */
function settleGoneRuns(workspaceId: string, runIds: Set<string>): void {
  for (const prefix of [GATE_PREFIX, QUESTION_PREFIX, PARKED_PREFIX]) {
    for (const item of pendingRows(prefix, (row) => row.workspaceId === workspaceId)) {
      const runId = runOf(item);
      if (runId && !runIds.has(runId)) resolveNotification(item.key!);
    }
  }
}

let teamActionsRegistered = false;

function registerTeamActions(): void {
  if (teamActionsRegistered) return;
  teamActionsRegistered = true;
  registerNotificationAction("teamGateApprove", async (_item, action) => {
    const { runId, gate } = action.data ?? {};
    if (runId) await useTeamStore.getState().decide(runId, true, undefined, gate || undefined);
  });
  registerNotificationAction("teamGateReject", async (_item, action) => {
    const { runId, gate } = action.data ?? {};
    if (runId) await useTeamStore.getState().decide(runId, false, undefined, gate || undefined);
  });
  registerNotificationAction("teamReviewProposal", async (_item, action) => {
    const { id, workspaceId } = action.data ?? {};
    if (id && workspaceId) await openTeamProposal(workspaceId, id);
  });
  registerNotificationAction("teamOpenDesigned", async (_item, action) => {
    const { teamId, workspaceId } = action.data ?? {};
    if (teamId && workspaceId) await openDesignedTeam({ id: teamId, workspace_id: workspaceId });
  });
}

/** Proposals live in the backend's memory: one still "waiting" from a previous run of the app waits
 *  on nothing. Swept once, at the first load — before any chat of this run can have made one. */
let staleProposalsSwept = false;
function sweepStaleProposals(): void {
  if (staleProposalsSwept || !isMainWindow()) return;
  staleProposalsSwept = true;
  reconcileNotifications(PROPOSAL_PREFIX, []);
}

function upsertRun(runs: TeamRun[], run: TeamRun): TeamRun[] {
  const others = runs.filter((r) => r.id !== run.id);
  return [run, ...others].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
}

function firstLines(text: string, n: number): string {
  return text.trim().split("\n").filter((line) => line.trim()).slice(0, n).join(" ").slice(0, 400);
}

function omit<T>(record: Record<string, T>, key: string): Record<string, T> {
  const { [key]: _gone, ...rest } = record;
  return rest;
}

// The backend says when a run moved — the runner, a terminal member's `cf done`, another window.
// A run this window has not listed yet (started from an island) is fetched rather than ignored.
void listen<{ runId: string }>("team:changed", (event) => {
  const { runId } = event.payload;
  const store = useTeamStore.getState();
  if (isMainWindow()) void watchForNews(runId);
  if (!store.workspaceId) return;
  void store.refresh(runId);
});

/** What a run last looked like to the notifier: a change is only news against what came before. */
interface Seen {
  status: string;
  gate: string;
  questions: Set<string>;
  /** Members parked on their engine, by row key. */
  parked: Set<string>;
}
const seen = new Map<string, Seen>();

/** Engines a member can be parked on that need the person: a spent quota, a sign-in, a missing CLI.
 *  A busy or overloaded provider is retried by itself within a minute and says nothing. */
type ParkKind = "quota" | "auth_required" | "cli_missing";
const PARK_KINDS: readonly string[] = ["quota", "auth_required", "cli_missing"];

interface Parked {
  key: string;
  kind: ParkKind;
  provider: string;
  members: string[];
}

/** One row per engine a run is blocked on, however many of its members wait behind it. */
function parkedOf(state: TeamRunState): Parked[] {
  const byKey = new Map<string, Parked>();
  for (const item of state.items) {
    const recovery = item.intelligence?.recovery;
    if (item.status !== "waiting" || !recovery || !PARK_KINDS.includes(recovery.kind)) continue;
    const key = `${PARKED_PREFIX}${state.run.id}:${recovery.provider}:${recovery.kind}`;
    const entry = byKey.get(key) ?? { key, kind: recovery.kind as ParkKind, provider: recovery.provider, members: [] };
    const who = item.member_name || item.title;
    if (who && !entry.members.includes(who)) entry.members.push(who);
    byKey.set(key, entry);
  }
  return [...byKey.values()];
}

function lookOf(state: TeamRunState): Seen {
  return {
    status: state.run.status,
    gate: state.run.gate,
    questions: new Set(state.messages.filter((m) => m.kind === "question" && m.to_id === "user" && !m.answered_at).map((m) => m.id)),
    parked: new Set(parkedOf(state).map((entry) => entry.key)),
  };
}

/** Prime the notifier with the runs a workspace already has, so opening it is not news. */
function prime(states: TeamRunState[]): void {
  for (const state of states) {
    if (seen.has(state.run.id)) continue;
    syncRun(state, undefined);
  }
}

/** A failure said in a line: the engine's reason can be a page of output. */
function shortReason(raw: string): string {
  const line = raw.trim().split("\n").find((part) => part.trim()) ?? "";
  const said = humanizeRaw(line.trim(), useLanguageStore.getState().language === "es");
  return said.length > 160 ? `${said.slice(0, 159)}…` : said;
}

/**
 * Files what a run waits on and resolves what it no longer does. `before` is how the notifier last
 * saw it; without one (the window just opened, the run was started elsewhere) a wait is filed only
 * when nothing was ever filed for it — it may well have been answered, or announced, in a previous
 * session.
 */
function syncRun(state: TeamRunState, before: Seen | undefined): Seen {
  registerTeamActions();
  const now = lookOf(state);
  seen.set(state.run.id, now);
  const { run } = state;
  const title = run.title || run.goal.split("\n")[0] || run.team_name;
  const target = { view: "agents" as const, select: { kind: "teamRun" as const, id: run.id } };
  const base = { source: "agents" as const, workspaceId: run.workspace_id, target };
  const fresh = (key: string, wasLive: boolean) => (before ? !wasLive : !hasRow(key));
  const ofRun = (item: AppNotification) => runOf(item) === run.id;

  const gateKey = now.status === "gated" && now.gate ? `${GATE_PREFIX}${run.id}:${now.gate}` : null;
  if (gateKey && fresh(gateKey, before?.status === "gated" && before.gate === now.gate)) {
    const gate = now.gate;
    const actions: NotificationAction[] = [
      { id: "teamGateApprove", labelKey: "notifications.needs.approve", primary: true, data: { runId: run.id, gate }, phone: { kind: "teamGate", id: run.id, gate, approve: true } },
      { id: "teamGateReject", labelKey: "notifications.needs.reject", data: { runId: run.id, gate }, phone: { kind: "teamGate", id: run.id, gate, approve: false } },
      { id: "follow", labelKey: "notifications.needs.review" },
    ];
    notify({
      ...base,
      titleKey: "notifications.teamWaiting",
      params: { team: run.team_name },
      detail: run.gate_note ? `${title} — ${run.gate_note.split("\n")[0]}` : title,
      status: "action",
      key: gateKey,
      actions,
    });
  }
  for (const item of pendingRows(`${GATE_PREFIX}${run.id}:`, () => true)) if (item.key !== gateKey) resolveNotification(item.key!);

  for (const id of now.questions) {
    const key = `${QUESTION_PREFIX}${id}`;
    if (!fresh(key, before?.questions.has(id) ?? false)) continue;
    const question = state.messages.find((m) => m.id === id);
    notify({
      ...base,
      titleKey: "notifications.teamQuestion",
      params: { who: question?.from_name || run.team_name },
      detail: question?.body.split("\n")[0] || title,
      status: "action",
      key,
      // An answer is written: only the run's page can take it.
      actions: [{ id: "follow", labelKey: "notifications.needs.answer", primary: true }],
    });
  }
  for (const item of pendingRows(QUESTION_PREFIX, ofRun)) if (!now.questions.has(item.key!.slice(QUESTION_PREFIX.length))) resolveNotification(item.key!);

  for (const parked of parkedOf(state)) {
    if (!fresh(parked.key, before?.parked.has(parked.key) ?? false)) continue;
    const signIn = parked.kind === "auth_required";
    notify({
      ...base,
      titleKey: signIn ? "notifications.needs.teamParkedSignIn" : parked.kind === "quota" ? "notifications.needs.teamParkedQuota" : "notifications.needs.teamParkedCli",
      params: { provider: parked.provider, team: run.team_name },
      detail: `${title} — ${parked.members.join(", ")}`,
      // A sign-in waits on the person; a quota comes back by itself, and an install is theirs to do
      // but blocks nothing else of the run.
      status: signIn ? "action" : "warning",
      key: parked.key,
      actions: signIn ? [{ id: "follow", labelKey: "notifications.needs.review", primary: true }] : undefined,
    });
  }
  for (const item of pendingRows(`${PARKED_PREFIX}${run.id}:`, () => true)) if (!now.parked.has(item.key!)) resolveNotification(item.key!);

  if (before && before.status !== now.status) {
    if (now.status === "done") notify({ ...base, titleKey: "notifications.teamDone", params: { team: run.team_name }, detail: title, status: "success" });
    else if (now.status === "failed") {
      const why = run.last_reason ? shortReason(run.last_reason) : "";
      notify({ ...base, titleKey: "notifications.teamFailed", params: { team: run.team_name }, detail: why ? `${title} — ${why}` : title, status: "error" });
    }
  }
  return now;
}

/**
 * A run that needs you or ended tells you so, wherever you are — the runner moves runs with the
 * view closed, so this listens to every run, not only the ones of the workspace on screen. Only the
 * main window notifies; every window hears the same event.
 */
async function watchForNews(runId: string): Promise<void> {
  const state = await teamRunState(runId).catch((e: unknown) => (String(e).includes(RUN_GONE) ? ("gone" as const) : null));
  if (state === "gone") {
    // Deleted: nothing of it waits on anyone any more.
    seen.delete(runId);
    for (const prefix of [GATE_PREFIX, QUESTION_PREFIX, PARKED_PREFIX]) {
      for (const item of pendingRows(prefix, (row) => runOf(row) === runId)) resolveNotification(item.key!);
    }
    return;
  }
  if (!state) return;
  syncRun(state, seen.get(runId));
}

// The runner hands a terminal member to the window that holds the bench.
if (isMainWindow()) {
  void listen<{ runId: string; dispatch: TeamDispatch }>("team:terminal-dispatch", (event) => {
    void runInTerminal(event.payload.runId, event.payload.dispatch, useTeamStore.getState);
  });
}

/** A headless turn the runner started or finished, so the status bar and the task's transcript
 * show it live in every window — what `agentsStore.runTurn` did when the window ran it. */
export interface RunnerTurnEvent {
  phase: "start" | "end";
  runId: string;
  teamRunId: string;
  itemId: string;
  taskId: string;
  workspaceId: string;
  projectId: string;
  title: string;
  ok: boolean;
  error: string;
}

void listen<RunnerTurnEvent>("runner:turn", (event) => {
  const turn = event.payload;
  const runs = useAiRunStore.getState();
  if (turn.phase === "start") {
    runs.register(turn.runId, {
      kindKey: "team.liveKind",
      detail: turn.title,
      workspaceId: turn.workspaceId,
      target: { view: "agents", projectId: turn.projectId },
    });
    useAgentsStore.getState().markRunnerTurn(turn.taskId, turn.runId);
  } else {
    runs.finish(turn.runId);
    useAgentsStore.getState().markRunnerTurn(turn.taskId, null);
  }
});

// A task or a chain taking the middle column puts the run away.
useAgentsStore.subscribe((s, prev) => {
  if (s.selectedId && s.selectedId !== prev.selectedId && useTeamStore.getState().selectedRunId) useTeamStore.setState({ selectedRunId: null });
});
useChainStore.subscribe((s, prev) => {
  if ((s.selectedId && s.selectedId !== prev.selectedId) || (s.selectedTemplateId && s.selectedTemplateId !== prev.selectedTemplateId)) {
    if (useTeamStore.getState().selectedRunId) useTeamStore.setState({ selectedRunId: null });
  }
});
