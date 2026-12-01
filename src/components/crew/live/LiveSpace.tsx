/**
 * «En vivo»: the team runs as they happen. Pick a run from the list to see its work three ways
 * (the graph that grows, the hierarchy with messages travelling it, the members' lanes) and the
 * side keeps the channel and the run's numbers. Everything here only watches and sends orders —
 * the runs move in the backend, so this page is the same in the main window and in an island.
 */
import { useEffect, useMemo, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Activity, ArrowLeft, BarChart3, CloudOff, GitBranch, GitFork, GitPullRequest, Hand, Hourglass, Kanban, MessagesSquare, Network, Pause, Pin, PinOff, Play, RefreshCw, Search, ShieldCheck, Square, Trash2, Users, WandSparkles } from "lucide-react";
import { useTeamStore } from "../../../state/teamStore";
import { useBacklogStore } from "../../../state/backlogStore";
import { useT } from "../../../state/languageStore";
import { confirmAction } from "../../../state/confirmStore";
import { pushErrorToast } from "../../../state/toastStore";
import { recoveryNeedsUser, runIsLive, type TeamRun, type TeamRunState } from "../../../types/team";
import { useAgentsStore } from "../../../state/agentsStore";
import { AvatarStack, TeamAvatar } from "../kit/Avatar";
import { BAR, Btn, Chip, Empty, Seg, field } from "../kit/ui";
import { ago } from "../kit/time";
import { money, useCrewStore, useL } from "../state";
import { RUN_STATUS, isWorking } from "./look";
import { WorkGraph } from "./WorkGraph";
import { TeamFlow } from "./TeamFlow";
import { Lanes } from "./Lanes";
import { Channel } from "./Channel";
import { Insights } from "./Insights";
import { GateCard, ItemPanel } from "./RunParts";
import { GuestRunPage, RunShareControls, SharedWithYou } from "./SharedRun";
import { useSharedRunStore } from "../../../state/sharedRunStore";

function useWide(query = "(min-width: 1180px)") {
  const [wide, setWide] = useState(() => (typeof window === "undefined" ? true : window.matchMedia(query).matches));
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setWide(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return wide;
}

function waitingQuestions(state: TeamRunState | undefined): number {
  return state?.messages.filter((m) => m.kind === "question" && m.to_id === "user" && !m.answered_at).length ?? 0;
}

/** The work of a run that counts as progress: not the plan, the wrap-up nor the side answers. */
function progressOf(state: TeamRunState | undefined): { done: number; total: number } | null {
  if (!state) return null;
  const work = state.items.filter((i) => !["plan", "final", "answer", "advise", "amend"].includes(i.kind));
  if (work.length === 0) return null;
  return { done: work.filter((i) => i.status === "done" || i.status === "skipped").length, total: work.length };
}

function RunCard({ run, state, pending }: { run: TeamRun; state: TeamRunState | undefined; pending: number }) {
  const l = useL();
  const roster = useAgentsStore((s) => s.roster);
  const [es, en, tone] = RUN_STATUS[run.status];
  const live = runIsLive(run);
  const working = state?.items.some(isWorking);
  const progress = live ? progressOf(state) : null;
  const members = run.members.map((m) => {
    const agent = roster.find((a) => a.id === m.agent_id);
    return { id: m.agent_id || m.id, icon: agent?.icon, color: agent?.color };
  });
  return (
    <button
      type="button"
      onClick={() => void useTeamStore.getState().select(run.id)}
      title={l("Abre la corrida: sus tareas, el canal del equipo y sus números", "Opens the run: its tasks, the team's channel and its numbers")}
      className={`flex min-w-0 flex-col gap-2.5 rounded-[14px] border bg-[var(--cf-surface-raised)] p-3.5 text-left transition-colors hover:border-[var(--cf-accent-line)] ${pending > 0 ? "border-[color-mix(in_oklab,var(--cf-warning)_45%,var(--cf-border))]" : "border-[var(--cf-border)]"}`}>
      <span className="flex w-full items-center gap-2.5">
        <TeamAvatar size={36} state={working ? "thinking" : "idle"} />
        <span className="min-w-0 flex-1">
          <b className={`block truncate text-[13.5px] ${live ? "" : "font-medium"}`}>{run.title || run.goal}</b>
          <span className="flex items-center gap-2 text-[11.5px] text-[var(--cf-text-muted)]">
            <span className="min-w-0 flex-1 truncate">
              {run.team_name} · <span title={new Date(run.updated_at).toLocaleString()}>{ago(run.updated_at, l)}</span>
            </span>
            <span className="shrink-0" title={run.members.map((m) => m.name).join(", ")}><AvatarStack agents={members} size={16} max={4} /></span>
          </span>
        </span>
        {run.pinned && <Pin aria-label={l("Fijada", "Pinned")} className="h-3.5 w-3.5 shrink-0 text-[var(--cf-text-muted)]" />}
      </span>
      {progress && (
        <span className="flex w-full items-center gap-2" title={l("Tareas terminadas de las planificadas", "Tasks finished of those planned")}>
          <span className="h-[5px] min-w-0 flex-1 overflow-hidden rounded-full bg-[var(--cf-border)]">
            <span className="block h-full rounded-full bg-[var(--cf-accent)]" style={{ width: `${Math.max(4, Math.round((progress.done / progress.total) * 100))}%` }} />
          </span>
          <span className="shrink-0 text-[11px] tabular-nums text-[var(--cf-text-muted)]">{progress.done}/{progress.total}</span>
        </span>
      )}
      <span className="flex w-full flex-wrap items-center gap-1.5">
        <Chip tone={tone}>{l(es, en)}</Chip>
        {pending > 0 && (
          <Chip tone="warn" icon={Hand} title={l("Preguntas o aprobaciones que esperan por ti", "Questions or approvals waiting for you")}>
            {pending === 1 ? l("1 aviso pendiente", "1 pending notice") : l(`${pending} avisos pendientes`, `${pending} pending notices`)}
          </Chip>
        )}
        <span className="flex-1" />
        <span className="whitespace-nowrap text-[11px] tabular-nums text-[var(--cf-text-faint)]" title={l("Turnos usados de los permitidos", "Turns used of those allowed")}>{l(`${run.dispatches}/${run.policy.max_dispatches} turnos`, `${run.dispatches}/${run.policy.max_dispatches} turns`)}</span>
      </span>
    </button>
  );
}

/**
 * Every run of the workspace, in the order you would look for it: what waits on you, what is
 * moving, and then what is over. One flat grid mixed a run from last week with the one asking a
 * question right now, told apart only by the colour of a chip.
 */
function RunList({ runs, states }: { runs: TeamRun[]; states: Record<string, TeamRunState> }) {
  const l = useL();
  const [query, setQuery] = useState("");
  const entries = useMemo(() => runs
    .map((run) => ({
      run,
      pending: waitingQuestions(states[run.id]) + Number(run.status === "gated")
        + Number(runIsLive(run) && recoveryNeedsUser(states[run.id]).length > 0),
    }))
    .sort((a, b) => Number(b.run.pinned) - Number(a.run.pinned) || b.run.updated_at.localeCompare(a.run.updated_at)), [runs, states]);
  const q = query.trim().toLowerCase();
  const shown = entries.filter(({ run }) => `${run.title} ${run.goal} ${run.team_name}`.toLowerCase().includes(q));
  const groups = [
    { key: "you", label: l("Te esperan", "Waiting on you"), hint: l("Corridas con una pregunta o una aprobación pendiente", "Runs with a question or an approval pending"), entries: shown.filter((e) => e.pending > 0) },
    { key: "live", label: l("En marcha", "In progress"), hint: l("Corridas trabajando o en pausa", "Runs working or paused"), entries: shown.filter((e) => e.pending === 0 && runIsLive(e.run)) },
    { key: "over", label: l("Terminadas", "Finished"), hint: l("Corridas hechas, fallidas o canceladas", "Runs done, failed or cancelled"), entries: shown.filter((e) => e.pending === 0 && !runIsLive(e.run)) },
  ].filter((group) => group.entries.length > 0);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className={BAR}>
        <label className="relative w-[240px]">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--cf-text-faint)]" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} aria-label={l("Buscar corrida o equipo", "Search run or team")} placeholder={l("Buscar corrida o equipo", "Search run or team")} className={`${field} h-[30px] pl-8`} />
        </label>
        <span className="text-[11.5px] text-[var(--cf-text-faint)]">
          {runs.length === 1 ? l("1 corrida", "1 run") : l(`${runs.length} corridas`, `${runs.length} runs`)}
        </span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-3.5">
        {groups.map((group) => (
          <section key={group.key} className="flex flex-col gap-2">
            <h3 className="m-0 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--cf-text-muted)]" title={group.hint}>
              {group.key === "you" && <Hand className="h-3 w-3 text-[var(--cf-warning)]" />}
              {group.label}
              <span className="font-normal tabular-nums text-[var(--cf-text-faint)]">{group.entries.length}</span>
            </h3>
            <div className="grid auto-rows-min grid-cols-[repeat(auto-fill,minmax(min(300px,100%),1fr))] gap-3">
              {group.entries.map(({ run, pending }) => <RunCard key={run.id} run={run} state={states[run.id]} pending={pending} />)}
            </div>
          </section>
        ))}
        {shown.length === 0 && <p className="m-0 p-6 text-center text-[12.5px] text-[var(--cf-text-muted)]">{l("Ninguna corrida coincide.", "No run matches.")}</p>}
      </div>
    </div>
  );
}

/** The way back to the list, as the header's first control: a bar of its own for one button put
 *  four stacked bars over a run before any of its work. */
function BackToRuns() {
  const l = useL();
  return (
    <button type="button" title={l("Vuelve a la lista de corridas", "Back to the run list")} aria-label={l("Corridas", "Runs")} onClick={() => void useTeamStore.getState().select(null)} className="grid h-[28px] w-[28px] shrink-0 place-items-center rounded-[8px] text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]">
      <ArrowLeft className="h-4 w-4" />
    </button>
  );
}

function RunHeader({ state }: { state: TeamRunState }) {
  const l = useL();
  const t = useT();
  const crew = useCrewStore();
  const { run } = state;
  const store = useTeamStore.getState();
  const card = useBacklogStore((s) => s.items.find((i) => i.links.some((lnk) => lnk.kind === "team_run" && lnk.ref_id === run.id)));
  const [es, en, tone] = RUN_STATUS[run.status];
  const queued = state.items.filter((i) => i.status === "running" && i.intelligence?.phase === "queued").length;
  const verifying = state.items.filter((i) => i.status === "running" && i.intelligence?.phase === "verifying").length;
  const remove = async () => {
    if (await confirmAction(l("¿Borrar esta corrida, con su canal y sus worktrees? Lo integrado queda en tus ramas.", "Delete this run, with its channel and worktrees? What was merged stays on your branches."))) await store.removeRun(run.id);
  };
  return (
    <div className="flex shrink-0 flex-col gap-1.5 border-b border-[var(--cf-border)] px-3.5 py-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <BackToRuns />
        <TeamAvatar size={30} state={state.items.some(isWorking) ? "thinking" : "idle"} />
        <div className="min-w-[200px] flex-1">
          <b className="block truncate text-[14px]">{run.title || run.goal}</b>
          <span className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-[var(--cf-text-muted)]">
            <Users className="h-3 w-3" />
            {run.team_name}
            <Chip tone={tone} title={l("Estado de la corrida", "Run status")}>{l(es, en)}</Chip>
            {queued > 0 && <Chip tone="neutral" icon={Hourglass} title={l("Turnos reclamados que esperan un cupo del límite de turnos a la vez; aún no gastan nada", "Claimed turns waiting for a slot under the limit of turns at once; they spend nothing yet")}>{queued === 1 ? l("1 en cola", "1 queued") : l(`${queued} en cola`, `${queued} queued`)}</Chip>}
            {verifying > 0 && <Chip tone="info" icon={ShieldCheck} title={l("Tareas cuyo agente terminó y cuyas pruebas corre CodeFlow ahora", "Tasks whose agent finished and whose tests CodeFlow is running now")}>{verifying === 1 ? l("1 verificando", "1 verifying") : l(`${verifying} verificando`, `${verifying} verifying`)}</Chip>}
            <span title={l("Turnos usados de los permitidos", "Turns used of those allowed")}>{l(`${run.dispatches}/${run.policy.max_dispatches} turnos`, `${run.dispatches}/${run.policy.max_dispatches} turns`)}</span>
            {run.policy.budget_usd > 0 && <span>· {l("tope", "cap")} {money(run.policy.budget_usd)}</span>}
          </span>
        </div>
        {card && (
          <Btn small icon={Kanban} onClick={() => crew.open({ kind: "card", id: card.id })} title={l("La tarjeta del tablero", "The board card")}>
            <span className="max-w-[140px] truncate">{card.title}</span>
          </Btn>
        )}
        <RunShareControls state={state} />
        <Btn small kind="ghost" icon={GitFork} title={l("Empieza otra corrida desde lo que esta lleva integrado, con otro objetivo o con otro equipo. Esta no se toca.", "Starts another run from what this one has integrated, with another goal or another team. This one is not touched.")} onClick={() => crew.open({ kind: "fork", runId: run.id })}>{l("Bifurcar", "Fork")}</Btn>
        {/* What looks at the run, then — set apart — what changes its course. */}
        {runIsLive(run) && <span className="mx-0.5 h-5 w-px shrink-0 bg-[var(--cf-border)]" />}
        {run.status === "running" && <Btn small icon={Pause} title={l("Detiene a todos los miembros sin perder el trabajo", "Stops every member without losing work")} onClick={() => void store.control(run.id, "pause")}>{l("Pausar", "Pause")}</Btn>}
        {run.status === "paused" && <Btn small kind="primary" icon={Play} title={l("Reanuda la corrida donde quedó", "Resumes the run where it stopped")} onClick={() => void store.control(run.id, "resume")}>{l("Seguir", "Resume")}</Btn>}
        {runIsLive(run) && (
          <Btn small kind="danger" icon={Square} title={l("Detiene la corrida por completo, sin reanudar", "Stops the run for good, no resuming")} onClick={() => void confirmAction(l("¿Cancelar la corrida? Lo que está en curso se detiene.", "Abort the run? What is in flight stops.")).then((ok) => { if (ok) void store.control(run.id, "abort"); })}>
            {l("Cancelar", "Abort")}
          </Btn>
        )}
        <button type="button" title={run.pinned ? l("Desfijar", "Unpin") : l("Fijar", "Pin")} onClick={() => void store.setPinned(run.id, !run.pinned)} className="grid h-[26px] w-[26px] place-items-center rounded-[7px] text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)]">
          {run.pinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
        </button>
        {!runIsLive(run) && (
          <button type="button" title={l("Borrar corrida", "Delete run")} onClick={() => void remove()} className="grid h-[26px] w-[26px] place-items-center rounded-[7px] text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-danger)]">
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      {state.repos.length > 0 && (
        // Under the title, not under the way back: it is the run's own line.
        <div className="flex flex-wrap gap-x-4 gap-y-0.5 pl-[74px] text-[11px] text-[var(--cf-text-muted)]">
          {state.repos.map((r) => (
            // The repository and where the work lands; the run's own branch and folder are in the tooltip.
            <span key={r.project_id} className="inline-flex items-center gap-1" title={`${r.integration_branch} → ${r.target_branch}\n${r.integration_path}`}>
              <GitBranch className="h-3 w-3" />
              <b className="font-medium text-[var(--cf-text)]">{r.name}</b>
              <span>→ <span className="font-mono">{r.target_branch}</span></span>
              {r.status === "merged" && <span className="text-[var(--cf-success)]">· {l("integrado", "merged")}</span>}
              {r.status === "landing" && <span className="text-[var(--cf-accent)]">· {l("integrando…", "merging…")}</span>}
              {r.status === "failed" && <span className="text-[var(--cf-danger)]" title={r.last_error}>· {l("falló", "failed")}</span>}
              {r.status === "left" && <span>· {l("en su rama", "on its branch")}</span>}
              {r.status === "pr" && r.pr_url && (
                <button type="button" title={r.pr_url} onClick={() => void openUrl(r.pr_url).catch((e) => pushErrorToast(String(e)))}
                  className="inline-flex items-center gap-0.5 text-[var(--cf-accent)] hover:underline">
                  · <GitPullRequest className="h-3 w-3" /> {l("PR abierto", "PR opened")}
                </button>
              )}
            </span>
          ))}
        </div>
      )}
      {run.status === "paused" && run.last_reason && <span className="pl-[74px] text-[11.5px] text-[var(--cf-warning)]">{t(run.last_reason as never)}</span>}
    </div>
  );
}

function RunPage({ state }: { state: TeamRunState }) {
  const l = useL();
  const crew = useCrewStore();
  const tab = useCrewStore((s) => s.liveTab);
  const wide = useWide();
  const [selected, setSelected] = useState<string | null>(null);
  const [rail, setRail] = useState<"canal" | "panel">("canal");
  const item = state.items.find((i) => i.id === selected) ?? null;
  const asks = waitingQuestions(state);
  const stale = useTeamStore((s) => s.stale[state.run.id]);
  const view = !wide && (tab === "canal" || tab === "panel") ? tab : tab === "canal" || tab === "panel" ? "tareas" : tab;

  useEffect(() => setSelected(null), [state.run.id]);

  const tabs = [
    { value: "tareas" as const, label: l("Tareas", "Tasks"), icon: Activity },
    { value: "equipo" as const, label: l("Equipo", "Team"), icon: Network },
    { value: "miembros" as const, label: l("Miembros", "Members"), icon: Users },
    ...(wide
      ? []
      : [
          { value: "canal" as const, label: l("Canal", "Channel"), icon: MessagesSquare, badge: asks ? <span className="grid h-4 min-w-4 place-items-center rounded-full bg-[var(--cf-warning)] px-1 text-[10px] text-white">{asks}</span> : undefined },
          { value: "panel" as const, label: l("Números", "Numbers"), icon: BarChart3 },
        ]),
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <RunHeader state={state} />
      {stale && (
        <div role="status" className="flex shrink-0 items-center gap-2 border-b border-[var(--cf-border)] bg-[color-mix(in_oklab,var(--cf-warning)_7%,var(--cf-surface))] px-3 py-1.5 text-[12px]">
          <CloudOff className="h-3.5 w-3.5 shrink-0 text-[var(--cf-warning)]" />
          <span className="min-w-0 flex-1 truncate" title={stale}>
            <b className="font-medium">{l("No se pudo actualizar la corrida.", "The run could not be refreshed.")}</b>{" "}
            <span className="text-[var(--cf-text-muted)]">{l("Ves su último estado conocido; sigue trabajando en segundo plano.", "You are seeing its last known state; it keeps working in the background.")}</span>
          </span>
          <Btn small icon={RefreshCw} title={l("Vuelve a pedir el estado de la corrida", "Asks for the run's state again")} onClick={() => void useTeamStore.getState().refresh(state.run.id)}>{l("Reintentar", "Retry")}</Btn>
        </div>
      )}
      {state.run.status === "gated" && <GateCard state={state} />}
      <div className="flex min-h-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex shrink-0 items-center gap-2 px-3 pt-2.5">
            <Seg size="sm" value={view} onChange={(v) => crew.set({ liveTab: v })} options={tabs} />
          </div>
          <div className="relative mt-2 flex min-h-0 flex-1 flex-col border-t border-[var(--cf-border)]">
            {view === "tareas" && <WorkGraph state={state} selected={selected} onSelect={setSelected} />}
            {view === "equipo" && <TeamFlow state={state} />}
            {view === "miembros" && <Lanes state={state} onOpenItem={(id) => { setSelected(id); crew.set({ liveTab: "tareas" }); }} />}
            {view === "canal" && <Channel state={state} />}
            {view === "panel" && <div className="min-h-0 flex-1 overflow-auto"><Insights state={state} onOpenItem={setSelected} /></div>}
            {item && <ItemPanel state={state} item={item} onClose={() => setSelected(null)} />}
          </div>
        </div>
        {wide && (
          <aside style={{ width: state.items.filter((i) => !["advise", "answer"].includes(i.kind)).length <= 3 ? 520 : 380 }} className="flex shrink-0 flex-col border-l border-[var(--cf-border)] bg-[color-mix(in_oklab,var(--cf-sunken)_45%,var(--cf-surface))]">
            <div className="shrink-0 px-2.5 pt-2.5">
              <Seg
                size="sm"
                value={rail}
                onChange={setRail}
                options={[
                  { value: "canal", label: l("Canal", "Channel"), icon: MessagesSquare, title: l("Planes, entregas, preguntas y decisiones del equipo, en orden; aquí respondes lo que te preguntan", "The team's plans, deliveries, questions and decisions, in order; answer what you're asked here"), badge: asks ? <span className="grid h-4 min-w-4 place-items-center rounded-full bg-[var(--cf-warning)] px-1 text-[10px] text-white">{asks}</span> : undefined },
                  { value: "panel", label: l("Recursos y decisiones", "Resources and decisions"), icon: BarChart3, title: l("Costo y recursos de la corrida, alertas (bucles, atascos, presupuesto), quién habla con quién y las dudas que se decidieron sin preguntarte", "The run's cost and resources, alerts (loops, stuck work, budget), who talks to whom and the doubts settled without asking you") },
                ]}
              />
            </div>
            <div className="mt-2 flex min-h-0 flex-1 flex-col border-t border-[var(--cf-border)]">
              {rail === "canal" ? <Channel state={state} compact /> : <div className="min-h-0 flex-1 overflow-auto"><Insights state={state} onOpenItem={setSelected} /></div>}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}

export function LiveSpace() {
  const l = useL();
  const crew = useCrewStore();
  const runs = useTeamStore((s) => s.runs);
  const states = useTeamStore((s) => s.states);
  const selectedRunId = useTeamStore((s) => s.selectedRunId);
  const loading = useTeamStore((s) => s.loading);
  const failed = useTeamStore((s) => (s.selectedRunId ? s.stale[s.selectedRunId] : undefined));
  const openGuest = useSharedRunStore((s) => s.openGuest);

  if (openGuest) {
    return <GuestRunPage key={openGuest} sessionId={openGuest} />;
  }

  if (selectedRunId) {
    const state = states[selectedRunId];
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {!state && (
          <div className={BAR}>
            <BackToRuns />
            <span className="text-[12px] text-[var(--cf-text-muted)]">{l("Corridas", "Runs")}</span>
          </div>
        )}
        {state ? <RunPage key={selectedRunId} state={state} /> : failed ? (
          <Empty icon={CloudOff} title={l("No se pudo abrir la corrida", "The run could not be opened")} hint={l("La corrida sigue existiendo y, si estaba trabajando, sigue en segundo plano. Falló la consulta de su estado.", "The run still exists and, if it was working, it keeps going in the background. The query for its state failed.")}>
            <Btn kind="primary" icon={RefreshCw} onClick={() => void useTeamStore.getState().refresh(selectedRunId)}>{l("Reintentar", "Retry")}</Btn>
          </Empty>
        ) : <div className="grid flex-1 place-items-center text-[12px] text-[var(--cf-text-muted)]">{l("Cargando corrida…", "Loading run…")}</div>}
      </div>
    );
  }

  if (loading && runs.length === 0) {
    return <div className="grid flex-1 place-items-center text-[12px] text-[var(--cf-text-muted)]">{l("Cargando corridas…", "Loading runs…")}</div>;
  }

  if (runs.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
      <SharedWithYou />
      <Empty icon={Activity} title={l("Nada en marcha", "Nothing running")} hint={l("Cuando un equipo trabaje, aquí lo verás crecer: el plan, quién hace qué en paralelo, lo que se dicen y lo que cuesta.", "When a team works, you will see it grow here: the plan, who does what in parallel, what they tell each other and what it costs.")}>
        <Btn kind="primary" icon={WandSparkles} title={l("Abre el lanzador para asignar una tarea a un equipo", "Opens the launcher to assign a task to a team")} onClick={() => crew.open({ kind: "launch" })}>{l("Dale una tarea a un equipo", "Hand a team a task")}</Btn>
      </Empty>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SharedWithYou />
      <RunList runs={runs} states={states} />
    </div>
  );
}
