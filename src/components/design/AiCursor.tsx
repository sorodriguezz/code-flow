/**
 * The AI as a collaborator on the canvas: a named cursor, the way a teammate shows up in a shared
 * file (user, 2026-12-04: «que salga lo típico de alguien arrastrando cosas mientras va creándolo»).
 *
 * Every AI working on a request from the «IA» side (`aiAgents` in the store, several at once) has
 * its own cursor, in its own colour, with its name. While it has nothing written yet it wanders over
 * the screen sketching boxes; as its answer streams in (`liveRuns`), each node it adds is hidden and
 * then dropped in place by its cursor, pulled from where the cursor was. A proposal that did not
 * stream (an engine that answers all at once) is built the same way when it first opens, and the
 * nodes it changes get a touch as the cursor passes. At most ~6 s per proposal (deep trees arrive by
 * their upper levels), and none of it with motion off.
 *
 * Nothing here touches the document: it is the preview, drawn in stages. Accepting or rejecting is
 * still the proposal card's.
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { DesignDoc, DesignNode, DesignOp } from "../../types/design";
import { useDesignStore } from "../../state/designStore";
import { ownerOf, zoneOf } from "./liveRuns";
import { useT } from "../../state/languageStore";
import { useMotionLevel } from "../../lib/motion";

/** Proposals already built once on this canvas: showing one again shows it whole. */
const played = new Set<string>();
/** The most nodes dropped one by one; past it, deeper nodes arrive with their ancestors. */
const MAX_STEPS = 48;
/** How long a whole build may take, and the bounds of one step. */
const BUILD_MS = 6000;
const STEP_MIN = 90;
const STEP_MAX = 420;

interface Target {
  id: string;
  /** A screen the proposal adds: hidden by its artboard, not by a node. */
  screen?: boolean;
  /** An existing node the proposal changes: touched, never hidden. */
  touch?: boolean;
}

type Phase = "off" | "think" | "build" | "done";

function walk(node: DesignNode, depth: number, out: Array<{ id: string; depth: number }>) {
  out.push({ id: node.id, depth });
  for (const child of node.children ?? []) walk(child, depth + 1, out);
}

function screensOf(doc: DesignDoc) {
  return doc.pages.flatMap((p) => p.screens);
}

function nodeIds(doc: DesignDoc): Set<string> {
  const out: Array<{ id: string; depth: number }> = [];
  for (const s of screensOf(doc)) walk(s.root, 0, out);
  return new Set(out.map((x) => x.id));
}

/**
 * What to build, in the order a person would: each new screen, then its new nodes top-down, then the
 * touches on existing nodes. Only the nodes whose new ancestors are all shallower than the cut are
 * dropped individually — a node below the cut shows with the ancestor that holds it.
 */
export function buildPlan(before: DesignDoc, after: DesignDoc, ops: DesignOp[]): Target[] {
  const had = nodeIds(before);
  const hadScreens = new Set(screensOf(before).map((s) => s.id));
  const fresh: Array<{ id: string; depth: number; screen?: string }> = [];
  for (const s of screensOf(after)) {
    const nodes: Array<{ id: string; depth: number }> = [];
    walk(s.root, 0, nodes);
    const newScreen = !hadScreens.has(s.id);
    // Depth counted from the first new ancestor, so a button added deep in an old screen is depth 0.
    let base: number | null = null;
    for (const n of nodes) {
      if (had.has(n.id)) {
        base = null;
        continue;
      }
      if (base === null || n.depth <= base) base = n.depth;
      fresh.push({ id: n.id, depth: n.depth - base, screen: newScreen ? s.id : undefined });
    }
  }
  let cut = 0;
  for (let d = 1; d < 12; d++) {
    if (fresh.filter((n) => n.depth <= d).length > MAX_STEPS) break;
    cut = d;
  }
  const plan: Target[] = [];
  const shownScreens = new Set<string>();
  for (const n of fresh) {
    if (n.depth > cut) continue;
    if (n.screen && !shownScreens.has(n.screen)) {
      shownScreens.add(n.screen);
      plan.push({ id: n.screen, screen: true });
    }
    if (plan.length >= MAX_STEPS) break;
    plan.push({ id: n.id });
  }
  const touched = new Set<string>();
  for (const op of ops) {
    const id = op.op === "update_node" || op.op === "move_node" || op.op === "set_interactions" ? op.id : null;
    if (id && had.has(id) && !touched.has(id) && touched.size < 12) {
      touched.add(id);
      plan.push({ id, touch: true });
    }
  }
  return plan;
}

/** Marks a proposal as already built on the canvas — it streamed in live — so it opens whole. */
export function markBuilt(proposalId: string) {
  played.add(proposalId);
}

/** How long one placement takes while the answer streams in: quicker as the queue grows. */
const liveStep = (queued: number) => Math.max(STEP_MIN, Math.min(320, 2400 / Math.max(queued, 1)));

interface Cursor {
  label: string;
  color: string;
  x: number;
  y: number;
  travel: number;
  grab: boolean;
  phase: Exclude<Phase, "off">;
  /** Placing something now, rather than waiting for the answer. */
  placing: boolean;
  sketch: { key: number; x: number; y: number; w: number; h: number } | null;
}

export function AiCursor({ surface }: { surface: RefObject<HTMLDivElement | null> }) {
  const t = useT();
  const agents = useDesignStore((s) => s.aiAgents);
  const preview = useDesignStore((s) => s.preview);
  const liveDoc = useDesignStore((s) => s.liveDoc);
  const activeScreen = useDesignStore((s) => s.activeScreen);
  const zoom = useDesignStore((s) => s.zoom);
  const motion = useMotionLevel();
  const [cursors, setCursors] = useState<Record<string, Cursor>>({});
  /** What is waiting to be placed (hidden until then), and what has landed (with where it came from). */
  const [hidden, setHidden] = useState<Target[]>([]);
  const [landed, setLanded] = useState<Array<{ target: Target; dx: number; dy: number }>>([]);
  const timers = useRef<number[]>([]);
  const queues = useRef<Record<string, { targets: Target[]; step: number | null; running: boolean }>>({});
  const prevLive = useRef<DesignDoc | null>(null);
  const cursorsRef = useRef(cursors);
  cursorsRef.current = cursors;
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  const later = (ms: number, fn: () => void) => timers.current.push(window.setTimeout(fn, ms));
  const clearTimers = () => {
    timers.current.forEach((id) => window.clearTimeout(id));
    timers.current = [];
  };
  const patch = (key: string, p: Partial<Cursor>) =>
    setCursors((all) => (all[key] ? { ...all, [key]: { ...all[key], ...p } } : all));
  const frameRect = () => surface.current?.getBoundingClientRect() ?? null;

  /** A rectangle of the canvas relative to the surface, or null when it is not on screen. */
  const rectOf = (selector: string) => {
    const host = surface.current;
    const el = host?.querySelector(selector) as HTMLElement | null;
    const frame = frameRect();
    if (!host || !el || !frame) return null;
    const box = el.getBoundingClientRect();
    const r = { x: box.left - frame.left, y: box.top - frame.top, w: box.width, h: box.height };
    if (r.x + r.w < 0 || r.y + r.h < 0 || r.x > frame.width || r.y > frame.height) return null;
    return r;
  };

  /** A cursor for `key`, standing somewhere over the canvas, if it has none yet. */
  const ensure = (key: string, agent: { label: string; color: string }) =>
    setCursors((all) => {
      if (all[key]) return all;
      const frame = frameRect();
      const n = Object.keys(all).length;
      const x = (frame?.width ?? 800) * (0.55 + 0.12 * (n % 3));
      const y = (frame?.height ?? 600) * (0.35 + 0.1 * (n % 3));
      return { ...all, [key]: { label: agent.label, color: agent.color, x, y, travel: 0, grab: false, phase: "think", placing: false, sketch: null } };
    });

  const reset = () => {
    clearTimers();
    queues.current = {};
    setHidden([]);
    setLanded([]);
    setCursors((all) => {
      const kept: Record<string, Cursor> = {};
      for (const [k, c] of Object.entries(all)) if (useDesignStore.getState().aiAgents[k]) kept[k] = { ...c, grab: false, placing: false, sketch: null };
      return kept;
    });
  };

  /** Places `key`'s next queued target: its cursor travels there, grabs, and the node lands. */
  const next = (key: string) => {
    const q = queues.current[key];
    const target = q?.targets.shift();
    if (!q || !target) {
      if (q) q.running = false;
      const working = !!useDesignStore.getState().aiAgents[key];
      patch(key, { placing: false, grab: false, phase: working ? "think" : "done" });
      if (!working)
        later(1400, () =>
          setCursors((all) => {
            if (!all[key] || all[key].phase !== "done") return all;
            const { [key]: _gone, ...rest } = all;
            return rest;
          }),
        );
      return;
    }
    const step = q.step ?? liveStep(q.targets.length + 1);
    const r = rectOf(target.screen ? `[data-screen-id="${CSS.escape(target.id)}"]` : `[data-node-id="${CSS.escape(target.id)}"]`);
    const from = cursorsRef.current[key] ?? { x: 0, y: 0 };
    if (r) patch(key, { travel: step * 0.6, x: r.x + Math.min(r.w * 0.5, 28), y: r.y + Math.min(r.h * 0.5, 14), placing: true, sketch: null });
    later(r ? step * 0.6 : 0, () => {
      patch(key, { grab: true });
      // Where it came from, in the node's own (zoomed) pixels, kept to a short drag.
      const z = Math.max(zoomRef.current, 0.1);
      const clamp = (v: number) => Math.max(-90, Math.min(90, v));
      const dx = r && !target.touch ? clamp((from.x - r.x) / z) * 0.5 : 0;
      const dy = r && !target.touch ? clamp((from.y - r.y) / z) * 0.5 : 0;
      setHidden((h) => h.filter((x) => x.id !== target.id));
      // The last sixty are enough: an older landing has finished, and its rule only held it there.
      setLanded((l) => [...l.slice(-59), { target, dx, dy }]);
      later(step * 0.3, () => patch(key, { grab: false }));
      later(r ? step * 0.4 : 0, () => next(key));
    });
  };

  const enqueue = (key: string, agent: { label: string; color: string }, targets: Target[], step: number | null) => {
    if (!targets.length) return;
    ensure(key, agent);
    const q = (queues.current[key] ??= { targets: [], step: null, running: false });
    q.targets.push(...targets);
    q.step = step;
    setHidden((h) => [...h, ...targets.filter((x) => !x.touch)]);
    patch(key, { phase: step === null ? "think" : "build" });
    if (!q.running) {
      q.running = true;
      later(60, () => next(key));
    }
  };

  // A cursor for each AI that starts; one whose AI ended and has nothing left to place says done.
  useEffect(() => {
    if (motion === "off") return;
    for (const [key, agent] of Object.entries(agents)) if (agent.kind !== "critique") ensure(key, agent);
    setCursors((all) => {
      let changed = false;
      const out = { ...all };
      for (const [key, c] of Object.entries(all)) {
        if (agents[key] || key.startsWith("proposal:") || queues.current[key]?.running || c.phase === "done") continue;
        out[key] = { ...c, phase: "done", sketch: null };
        changed = true;
        later(1400, () =>
          setCursors((now) => {
            if (!now[key] || now[key].phase !== "done") return now;
            const { [key]: _gone, ...rest } = now;
            return rest;
          }),
        );
      }
      return changed ? out : all;
    });
  }, [agents, motion]);

  // Waiting for something to write: each idle cursor wanders over the screen and sketches.
  useEffect(() => {
    if (motion === "off" || !Object.keys(agents).length) return;
    let n = 0;
    const wander = () => {
      const frame = frameRect();
      if (!frame) return;
      const area = (activeScreen && rectOf(`[data-screen-id="${CSS.escape(activeScreen)}"]`)) || { x: frame.width * 0.2, y: frame.height * 0.2, w: frame.width * 0.6, h: frame.height * 0.6 };
      n += 1;
      for (const key of Object.keys(useDesignStore.getState().aiAgents)) {
        const c = cursorsRef.current[key];
        if (!c || c.placing || queues.current[key]?.running) continue;
        const x = Math.max(8, Math.min(frame.width - 40, area.x + Math.random() * area.w * 0.85));
        const y = Math.max(8, Math.min(frame.height - 40, area.y + Math.random() * Math.min(area.h, frame.height) * 0.85));
        patch(key, { travel: 900, x, y });
        if ((n + key.length) % 2 === 0) {
          const w = Math.min(area.w * 0.6, 60 + Math.random() * 140) * Math.max(zoomRef.current, 0.4);
          const h = (20 + Math.random() * 70) * Math.max(zoomRef.current, 0.4);
          later(950, () => {
            if (!queues.current[key]?.running) patch(key, { sketch: { key: n, x, y, w, h } });
          });
        }
      }
    };
    wander();
    const id = window.setInterval(wander, 1300);
    return () => window.clearInterval(id);
  }, [agents, motion, activeScreen]);

  // Live: the answers streaming in. Whatever each redraw adds is queued for the cursor of the AI
  // that wrote it. Before paint, so a new node never flashes first.
  useLayoutEffect(() => {
    if (!liveDoc) {
      // The streams ended. Into a proposal, the effect below has taken over; failed or stopped,
      // what was still waiting is let go with it.
      if (prevLive.current && !useDesignStore.getState().preview) reset();
      prevLive.current = null;
      return;
    }
    const base = prevLive.current ?? useDesignStore.getState().current?.doc;
    prevLive.current = liveDoc;
    if (!base || motion === "off") return;
    const queued = new Set(Object.values(queues.current).flatMap((q) => q.targets.map((x) => x.id)));
    const live = useDesignStore.getState().aiAgents;
    const byOwner = new Map<string, Target[]>();
    for (const target of buildPlan(base, liveDoc, [])) {
      if (queued.has(target.id)) continue;
      const owner = ownerOf(target.id) ?? Object.keys(live)[0];
      if (!owner) continue;
      byOwner.set(owner, [...(byOwner.get(owner) ?? []), target]);
    }
    for (const [owner, targets] of byOwner) {
      const agent = live[owner] ?? cursorsRef.current[owner];
      if (agent) enqueue(owner, agent, targets, null);
    }
  }, [liveDoc, motion]);

  // A proposal opened for the first time is dropped in piece by piece — unless it was built live.
  useLayoutEffect(() => {
    if (!preview) return;
    reset();
    if (played.has(preview.proposalId) || motion === "off") return;
    played.add(preview.proposalId);
    const state = useDesignStore.getState();
    const proposal = state.proposals.find((p) => p.id === preview.proposalId);
    if (!state.current || !proposal) return;
    const plan = buildPlan(state.current.doc, preview.doc, proposal.ops);
    const agent = state.proposalAuthors[proposal.id] ?? { label: t("design.ai"), color: "var(--cf-accent)" };
    enqueue(`proposal:${proposal.id}`, agent, plan, Math.max(STEP_MIN, Math.min(STEP_MAX, BUILD_MS / Math.max(plan.length, 1))));
  }, [preview?.proposalId, motion]);

  useEffect(() => () => clearTimers(), []);

  const scope = '[data-testid="design-canvas"]';
  // Each AI's zone — what it was sent with, or what its answer touches so far — outlined in its
  // colour, so a person (and the next request) sees what is taken. Recomputed with every live frame.
  const zones = Object.entries(agents)
    .filter(([, a]) => a.kind !== "critique")
    .flatMap(([runId, a]) => (a.zone.length ? a.zone : zoneOf(runId)).map((id) => ({ id, color: a.color })));
  const css = [
    ...zones.map(
      (z) => `${scope} [data-node-id="${CSS.escape(z.id)}"]{outline:2px dashed ${z.color} !important;outline-offset:3px}`,
    ),
    ...hidden.map((x) => (x.screen ? `${scope} [data-screen-id="${CSS.escape(x.id)}"]` : `${scope} [data-node-id="${CSS.escape(x.id)}"]`) + "{opacity:0 !important}"),
    ...landed.map(({ target, dx, dy }) =>
      target.touch
        ? `${scope} [data-node-id="${CSS.escape(target.id)}"]{animation:cf-ai-touch .9s ease-out both}`
        : (target.screen ? `${scope} [data-screen-id="${CSS.escape(target.id)}"]` : `${scope} [data-node-id="${CSS.escape(target.id)}"]`) +
          `{--cf-ai-dx:${dx.toFixed(1)}px;--cf-ai-dy:${dy.toFixed(1)}px;animation:cf-ai-drop .42s cubic-bezier(.22,1,.36,1) both}`,
    ),
  ].join("\n");
  const shown = Object.entries(cursors);
  if (!shown.length && !css) return null;

  return (
    <>
      {css && <style>{css}</style>}
      {shown.length > 0 && (
        <div className="pointer-events-none absolute inset-0 z-20 overflow-hidden" aria-hidden>
          {shown.map(([key, c]) => {
            const status = c.phase === "done" ? t("design.aiCursorDone") : c.placing || c.phase === "build" ? t("design.aiCursorBuilding") : t("design.aiCursorThinking");
            return (
              <div key={key}>
                {c.sketch && !c.placing && c.phase === "think" && (
                  <div
                    key={c.sketch.key}
                    className="cf-ai-sketch absolute rounded-[4px] border-[1.5px] border-dashed"
                    style={{ left: c.sketch.x, top: c.sketch.y, width: c.sketch.w, height: c.sketch.h, borderColor: c.color, background: `color-mix(in srgb, ${c.color} 8%, transparent)` }}
                  />
                )}
                <div
                  className="absolute left-0 top-0"
                  style={{ transform: `translate(${c.x}px, ${c.y}px)`, transition: `transform ${c.travel}ms cubic-bezier(.45,.05,.25,1), opacity .4s`, opacity: c.phase === "done" ? 0.85 : 1 }}
                >
                  <svg width="22" height="22" viewBox="0 0 24 24" style={{ transform: c.grab ? "scale(.82) rotate(-8deg)" : "none", transition: "transform .15s", filter: "drop-shadow(0 2px 3px rgba(0,0,0,.25))" }}>
                    <path d="M4 2.5 19.5 10l-6.6 1.9L10 18.6z" fill={c.color} stroke="#fff" strokeWidth="1.6" strokeLinejoin="round" />
                  </svg>
                  <span
                    className="absolute left-[18px] top-[18px] flex items-center gap-1 whitespace-nowrap rounded-full rounded-tl-[3px] py-[2px] pl-2 pr-2.5 text-[11px] font-medium text-white shadow-[0_2px_8px_rgba(0,0,0,0.18)]"
                    style={{ background: c.color }}
                  >
                    {c.label}
                    <span className="font-normal opacity-80">· {status}</span>
                    {c.phase === "think" && !c.placing && <span className="cf-ai-dots" />}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
