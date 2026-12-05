/**
 * The AIs designing right now, drawn together on one canvas while their answers stream in.
 *
 * Each request from the «IA» side is a run with its own engine, name and colour; several may run
 * at once (user, 2026-12-04: varias IA trabajando en paralelo, cada una con su cursor). Every run's
 * answer is read as it is written (`readOps`), its operations — the half-written one too — are
 * joined with the others', and the design with all of them tried on a copy (`design_preview_ops`)
 * is what the canvas shows (`liveDoc`). Who added which node is kept, so each cursor places its own.
 *
 * A finished run stays on the canvas until the last one ends; then the canvas goes back to the
 * design and its proposals take over. One redraw in flight at a time, at most one every ~120 ms.
 */
import { designPreviewOps } from "../../lib/tauri/designCommands";
import { onAiChatDelta } from "../../lib/tauri/events";
import { idsOfOp, readOps, touchedIds, withStableIds } from "../../lib/design/streamOps";
import type { DesignNode } from "../../types/design";
import { useDesignStore } from "../../state/designStore";

interface LiveRun {
  tag: string;
  text: string;
  /** The operations last drawn for it — what a frame falls back to when its half-written one fails. */
  good: unknown[];
  drew: boolean;
  /** The nodes of the design it is working on so far (`touchedIds`) — its zone on the canvas. */
  zone: string[];
}

/** The most nodes one run's zone names: past it, the first ones stand for the area. */
const ZONE_MAX = 8;

/** The colours of the AIs on the canvas, in the order they start: the accent first. */
export const AGENT_COLORS = ["var(--cf-accent)", "#0ea5e9", "#f97316", "#10b981", "#ec4899"];

const runs = new Map<string, LiveRun>();
const owners = new Map<string, string>();
let designId: string | null = null;
let unlisten: Promise<() => void> | null = null;
let busy = false;
let last = 0;
let timer: number | null = null;
let sent = "";
let counter = 0;

/** Which run added (or last touched) a node or screen on the live canvas. */
export function ownerOf(id: string): string | undefined {
  return owners.get(id);
}

/** The nodes of the design a run is working on, as far as its answer shows yet. */
export function zoneOf(runId: string): string[] {
  return runs.get(runId)?.zone ?? [];
}

/** Whether a run had anything drawn while it streamed. */
export function drewLive(runId: string): boolean {
  return runs.get(runId)?.drew ?? false;
}

function listen() {
  if (unlisten) return;
  unlisten = onAiChatDelta((event) => {
    if (event.kind !== "text" || event.conversationId !== `design:${designId}`) return;
    const run = runs.get(event.runId);
    if (!run) return;
    run.text += event.text;
    void redraw();
  });
}

/** Starts following a run's answer on design `id`. */
export function startLive(id: string, runId: string) {
  if (designId !== id) {
    runs.clear();
    owners.clear();
    sent = "";
  }
  designId = id;
  counter += 1;
  runs.set(runId, { tag: String(counter), text: "", good: [], drew: false, zone: [] });
  listen();
}

/**
 * A run ended. Its drawing stays while others still run; with the last one the canvas is cleared
 * and listening stops. Returns whether that was the last.
 */
export function finishLive(runId: string, stillRunning: number): boolean {
  if (!runs.has(runId)) return stillRunning === 0;
  if (stillRunning > 0) return false;
  runs.clear();
  owners.clear();
  sent = "";
  if (timer !== null) window.clearTimeout(timer);
  timer = null;
  void unlisten?.then((off) => off());
  unlisten = null;
  useDesignStore.getState().setLiveDoc(null);
  return true;
}

/** One run's operations as of now: the whole ones, and the one being written if it reads. */
function opsOf(run: LiveRun) {
  const { complete, partial } = readOps(run.text);
  const ops = withStableIds(partial ? [...complete, partial] : complete, run.tag);
  return { ops, partial: !!partial };
}

async function redraw(): Promise<void> {
  if (busy || !designId) return;
  const wait = 120 - (performance.now() - last);
  if (wait > 0) {
    if (timer === null)
      timer = window.setTimeout(() => {
        timer = null;
        void redraw();
      }, wait);
    return;
  }
  const entries = [...runs.entries()].map(([id, run]) => ({ id, run, ...opsOf(run) }));
  const key = JSON.stringify(entries.map((e) => e.ops));
  if (key === sent || entries.every((e) => !e.ops.length)) return;
  busy = true;
  sent = key;
  last = performance.now();
  const id = designId;
  try {
    let plan = entries.map((e) => ({ ...e, use: e.ops }));
    let result = await designPreviewOps(id, plan.flatMap((p) => p.use));
    // A run whose half-written operation does not apply yet is drawn as it was last time, so what
    // it had already shown does not vanish for a frame.
    let at = 0;
    const failed = new Set<string>();
    for (const p of plan) {
      at += p.use.length;
      if (p.partial && p.use.length && result.outcomes[at - 1] && !result.outcomes[at - 1].ok) failed.add(p.id);
    }
    if (failed.size) {
      plan = plan.map((p) => (failed.has(p.id) ? { ...p, use: p.run.good } : p));
      result = await designPreviewOps(id, plan.flatMap((p) => p.use));
    }
    if (designId !== id || !runs.size) return;
    owners.clear();
    // A screen's root is not a zone: adding to a screen does not take the whole screen.
    const existing = new Set<string>();
    const roots = new Set<string>();
    const walk = (n: DesignNode) => {
      existing.add(n.id);
      (n.children ?? []).forEach(walk);
    };
    for (const page of useDesignStore.getState().current?.doc.pages ?? []) for (const s of page.screens) {
      walk(s.root);
      roots.add(s.root.id);
    }
    for (const p of plan) {
      p.run.zone = [...new Set(p.use.flatMap(touchedIds))].filter((x) => existing.has(x) && !roots.has(x)).slice(0, ZONE_MAX);
      if (!failed.has(p.id)) p.run.good = p.use;
      if (p.use.length) p.run.drew = true;
      for (const op of p.use) for (const nodeId of idsOfOp(op)) owners.set(nodeId, p.id);
    }
    useDesignStore.getState().setLiveDoc(result.doc);
  } catch {
    /* a frame missed; the next chunk redraws */
  } finally {
    busy = false;
  }
  void redraw();
}
