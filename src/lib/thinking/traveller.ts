import { broadcast, onWindowMessage } from "../windowBus";
import { WINDOW } from "../windowIdentity";
import type { HeadName } from "../visi/core/parts/heads.ts";
import type { Head } from "./head";
import { loadHead, loadedHead } from "./headLoader";
import type { HeadState, Look } from "./headMotion";
import {
  RANK, STAY_MS, chooseSeat, chooseWindow, jumpAt, pastEdge,
  type Point, type SeatFacts, type SeatRank, type Spot, type Whereabouts, type WindowSummary,
} from "./headTravel";
import { prefersReducedMotion } from "./ticker";

/**
 * The head that goes with the user (`headTravel.ts` decides where, `head.ts` draws it).
 *
 * Every running mark in the app is a *seat*: a place it can sit in, a dot while it is somewhere else. There is one head for
 * all of them, over every window. It sits inside the seat's own element, so scrolling, a dialog or a panel sliding away carry
 * it along; to go somewhere else it is lifted over the page and jumps. The rail keeps a head of its own, which is where this
 * one comes out of and goes back to.
 *
 * A run that hands work out divides it: each sub-agent's row is a `mate` seat, whose small head comes out of this one and
 * goes back to it when the row is done.
 *
 * Nothing here goes through React: a jump would redraw whatever is around it.
 */
export type SeatRole = SeatRank | "mate" | "ask";

export interface HeadLook {
  head: HeadName;
  color: string;
}
export interface SeatNow {
  state: HeadState;
  /** Tells one waking from the next. */
  at?: number;
}
export interface SeatHandle {
  update: (now: SeatNow) => void;
  leave: () => void;
}

interface Seat extends SeatNow {
  el: HTMLElement;
  px: number;
  role: SeatRole;
  born: number;
  askAt: number;
  inView: boolean;
  /** Already over when it came: it is only for the head that was there, to finish on. */
  ending: boolean;
  /** Its own small head. */
  mate: Flyer | null;
}

const TICK_MS = 500;
/** What a screen says is given this long to settle before the head answers it. */
const SETTLE_MS = 60;
/** Left without a place, it waits this long for the one that takes over: a finished run's mark comes a moment after its card goes. */
const ORPHAN_MS = 350;
/** Closer than this it is the same place, redrawn. */
const SAME_PX = 14;
const MATES = 6;
const MATE_FROM = 6;
/** Another window is told at least this often, and forgotten after three times as long. */
const BEAT_MS = 5_000;
const HIDDEN_FORGOTTEN_MS = 120_000;
/** From one window to the next: out of the first before it shows in the second. */
const CROSS_MS = 420;

const isOver = (state: HeadState) => state === "done" || state === "failed";

const seats = new Set<Seat>();
const peers = new Map<string, WindowSummary & { heard: number }>();
const listeners = new Set<() => void>();
let look: HeadLook = { head: "big", color: "var(--cf-accent)" };
let home: { el: HTMLElement; px: number } | null = null;

/** The path from what was last touched up to the page. */
let touched: Node[] = [];
let touchedAt = 0;
let usedAt = 0;
let seenAt = 0;

let traveller: Flyer | null = null;
let seated: Seat | null = null;
let movedAt = 0;
let orphanAt = 0;
let where: Whereabouts = { label: null, turn: null };
/** The window it is coming from, and when it can show here. */
let arriving: { from: string | null; at: number } | null = null;

let timer: ReturnType<typeof setTimeout> | undefined;
let ticking: ReturnType<typeof setInterval> | undefined;
let sent = "";
let sentAt = 0;
let started = false;
let eye: IntersectionObserver | null = null;

/* ── One head on the move ──────────────────────────────────────────────────────────────────────── */

const flying = new Set<Flyer>();
let raf = 0;
function frame(now: number) {
  for (const flyer of [...flying]) flyer.step(now);
  raf = flying.size ? requestAnimationFrame(frame) : 0;
}

class Flyer {
  private readonly box = document.createElement("span");
  private readonly skin = document.createElement("span");
  private readonly canvas = document.createElement("canvas");
  private head: Head | null = null;
  private flight: { from: Spot; to: () => Spot | null; last: Spot; through: "in" | "out" | null; t0: number; land: () => void } | null = null;
  private at: Spot;
  private now: SeatNow = { state: "idle" };
  /** The size it is drawn at; on the way to another it is scaled. */
  private drawn: number;
  seat: HTMLElement | null = null;

  constructor(at: Spot) {
    this.at = at;
    this.drawn = at.px;
    this.box.className = "cf-head-box";
    this.skin.className = "cf-head-skin";
    this.canvas.className = "cf-head-canvas";
    this.box.setAttribute("aria-hidden", "true");
    // Set from the start: the app's entrance animation leaves alone what places itself.
    this.box.style.opacity = "1";
    this.skin.append(this.canvas);
    this.box.append(this.skin);
    this.resize(at.px);
    this.lift();
    this.draw();
  }

  /** Made again when the shape or the colour change. */
  draw() {
    this.head?.destroy();
    this.head = null;
    try {
      this.head = loadedHead()?.createHead(this.canvas, { ...look, px: this.drawn }) ?? null;
      this.head?.set(this.now.state, this.now.at);
    } catch (error) {
      console.error(error);
    }
  }

  get moving() {
    return this.flight !== null;
  }

  /** Where it is, on the page. */
  spot(): Spot {
    return (!this.flight && this.seat && spotOf(this.seat, this.at.px)) || this.at;
  }

  private lift() {
    if (this.seat) this.seat.removeAttribute("data-headed");
    this.seat = null;
    this.box.classList.add("cf-head-loose");
    document.body.append(this.box);
    this.place(this.at, 1);
  }

  private resize(px: number) {
    this.drawn = px;
    const size = loadedHead()?.headPx(px) ?? px;
    this.box.style.width = this.box.style.height = `${size}px`;
    this.box.style.margin = `${-size / 2}px`;
    this.head?.size(px);
  }

  private place(at: Spot, tall: number) {
    this.at = at;
    this.box.style.transform = `translate(${at.x.toFixed(1)}px,${at.y.toFixed(1)}px) scale(${(at.px / this.drawn).toFixed(3)})`;
    this.skin.style.transform = tall === 1 ? "" : `scale(${(1 / Math.sqrt(tall)).toFixed(3)},${tall.toFixed(3)})`;
  }

  /** Off its seat, before the seat goes: it stays where it was, over the page. */
  uproot() {
    if (!this.seat) return;
    this.at = spotOf(this.seat, this.at.px) ?? this.at;
    this.lift();
  }

  sit(el: HTMLElement, px: number) {
    this.flight = null;
    flying.delete(this);
    if (this.seat && this.seat !== el) this.seat.removeAttribute("data-headed");
    this.seat = el;
    this.at = { ...this.at, px };
    this.resize(px);
    this.box.classList.remove("cf-head-loose");
    this.box.style.transform = "translate(0,0)";
    this.skin.style.transform = "";
    if (this.box.parentElement !== el) el.append(this.box);
    el.setAttribute("data-headed", "");
    this.head?.look(null);
  }

  show(now: SeatNow) {
    this.now = now;
    this.head?.set(now.state, now.at);
  }

  jump(to: () => Spot | null, land: () => void, through: "in" | "out" | null = null) {
    const from = this.spot();
    const goal = to();
    this.uproot();
    if (!goal || prefersReducedMotion() || document.hidden) {
      flying.delete(this);
      this.flight = null;
      if (goal) this.place(goal, 1);
      land();
      return;
    }
    this.resize(Math.max(from.px, goal.px));
    this.place(from, 1);
    this.flight = { from, to, last: goal, through, t0: performance.now(), land };
    // In the air it is only going somewhere, and it looks there.
    this.head?.set("idle");
    this.head?.look(towards(from, goal));
    flying.add(this);
    raf ||= requestAnimationFrame(frame);
  }

  step(now: number) {
    const flight = this.flight;
    if (!flight) return void flying.delete(this);
    // The place moves while it is on its way: a chat scrolls, a panel opens.
    flight.last = flight.to() ?? flight.last;
    const { tall, over, ...at } = jumpAt(Math.max(0, now - flight.t0), flight.from, flight.last, flight.through);
    this.place(at, tall);
    if (!over) return;
    this.flight = null;
    flying.delete(this);
    this.head?.look(null);
    this.show(this.now);
    flight.land();
  }

  /** Takes in one of its own coming back. */
  gulp() {
    if (prefersReducedMotion()) return;
    this.skin.animate?.([{ transform: "scale(1)" }, { transform: "scale(1.16,0.9)" }, { transform: "scale(1)" }], { duration: 260, easing: "ease-out" });
  }

  destroy() {
    this.flight = null;
    flying.delete(this);
    this.seat?.removeAttribute("data-headed");
    this.head?.destroy();
    this.head = null;
    this.box.remove();
  }

  /** With nowhere to go to: it shrinks away. */
  vanish() {
    this.uproot();
    this.flight = null;
    flying.delete(this);
    const gone = prefersReducedMotion() ? undefined : this.skin.animate?.([{ transform: "scale(1)", opacity: 1 }, { transform: "scale(0.2)", opacity: 0 }], { duration: 180, easing: "ease-in", fill: "forwards" });
    if (gone) gone.onfinish = gone.oncancel = () => this.destroy();
    else this.destroy();
  }

  /** Out of nowhere: it grows in its place. */
  grow() {
    if (prefersReducedMotion()) return;
    this.skin.animate?.([{ transform: "scale(0.2)", opacity: 0 }, { transform: "scale(1)", opacity: 1 }], { duration: 220, easing: "ease-out" });
  }
}

function towards(a: Point, b: Point): Look {
  const far = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  return { x: (0.42 * (b.x - a.x)) / far, y: (-0.42 * (b.y - a.y)) / far };
}

function spotOf(el: Element, px: number): Spot | null {
  const box = el.getBoundingClientRect();
  return el.isConnected && box.width && box.height ? { x: box.left + box.width / 2, y: box.top + box.height / 2, px } : null;
}

/* ── What this window has ──────────────────────────────────────────────────────────────────────── */

/** Whether it can be seen: inside its scrolling panel, and with nothing on top. */
function inSight(seat: Seat): boolean {
  const spot = seat.inView ? spotOf(seat.el, seat.px) : null;
  if (!spot || spot.x < 0 || spot.y < 0 || spot.x > innerWidth || spot.y > innerHeight) return false;
  if (seat.el.checkVisibility?.({ checkVisibilityCSS: true, checkOpacity: true }) === false) return false;
  const top = document.elementFromPoint(spot.x, spot.y);
  return !top || top.contains(seat.el) || seat.el.contains(top);
}

interface Candidate extends SeatFacts {
  seat: Seat;
}

function candidates(now: number): Candidate[] {
  const found: Candidate[] = [];
  for (const seat of seats) {
    if (seat.role === "mate" || seat.ending) continue;
    const asks = seat.state === "ask" ? seat.askAt : 0;
    // A question is only for calling it over.
    if (seat.role === "ask" && now - asks > 20_000) continue;
    if (isOver(seat.state) && seat !== seated) continue;
    if (!inSight(seat)) continue;
    const at = touched.findIndex((node) => node.isConnected && node.contains(seat.el));
    found.push({
      seat, askAt: asks, born: seat.born, current: seat === seated,
      rank: seat.role === "ask" ? RANK.work : RANK[seat.role], distance: at < 0 ? Infinity : at,
    });
  }
  return found;
}

const jobsOf = (list: Candidate[]) => list.filter((c) => c.rank === RANK.work);

function summary(list: Candidate[]): WindowSummary {
  return {
    label: WINDOW.label,
    shown: !document.hidden,
    rank: Math.max(0, ...list.map((c) => c.rank)),
    askAt: Math.max(0, ...list.map((c) => c.askAt)),
    usedAt, seenAt,
    jobs: jobsOf(list).length,
    busy: [...seats].filter((s) => s.role === "work" && !isOver(s.state)).length,
    box: { x: screenX, y: screenY, w: innerWidth, h: innerHeight },
  };
}

function tell(mine: WindowSummary, now: number) {
  // The pointer alone is not news: it is told every few seconds.
  const news = JSON.stringify({ ...mine, seenAt: 0 });
  const awaited = now - sentAt > BEAT_MS && (mine.busy > 0 || mine.rank > 0 || peers.size > 0);
  if (news === sent && !awaited) return;
  sent = news;
  sentAt = now;
  broadcast({ kind: "head", summary: mine });
}

/* ── Where it goes ─────────────────────────────────────────────────────────────────────────────── */

const schedule = (ms = SETTLE_MS) => {
  if (timer !== undefined) return;
  timer = setTimeout(() => {
    timer = undefined;
    decide();
  }, ms);
};

/** A point of another window as seen from this one. */
function centreOf(label: string | null): Point {
  const to = peers.get(label ?? "main")?.box;
  return to ? { x: to.x - screenX + to.w / 2, y: to.y - screenY + to.h / 2 } : { x: innerWidth + 400, y: innerHeight / 2 };
}

function homeSpot(): Spot | null {
  return home && home.el.checkVisibility?.() !== false ? spotOf(home.el, home.px) : null;
}

function leave(to: string | null) {
  const gone = traveller;
  if (!gone) return;
  traveller = null;
  seated = null;
  orphanAt = 0;
  if (to === null && homeSpot()) return gone.jump(homeSpot, () => gone.destroy());
  // Another window's, or a home that is in another window: over this one's edge.
  if ((to !== null && to !== WINDOW.label) || (to === null && !WINDOW.main)) {
    const from = gone.spot();
    const out = { ...pastEdge(from, centreOf(to), innerWidth, innerHeight), px: from.px };
    return gone.jump(() => out, () => gone.destroy(), "out");
  }
  gone.vanish();
}

function goTo(seat: Seat, from: string | null) {
  const target = () => spotOf(seat.el, seat.px);
  const goal = target();
  if (!goal) return;
  let through: "in" | null = null;
  let fresh = false;
  if (!traveller) {
    const crossing = from !== null || !WINDOW.main;
    const start = crossing ? { ...pastEdge(goal, centreOf(from), innerWidth, innerHeight), px: goal.px } : homeSpot();
    if (crossing) through = "in";
    fresh = !start;
    traveller = new Flyer(start ?? goal);
  }
  const flyer = traveller;
  seated = seat;
  movedAt = Date.now();
  orphanAt = 0;
  flyer.show({ state: seat.state, at: seat.at });
  const at = flyer.spot();
  if (fresh || Math.hypot(at.x - goal.x, at.y - goal.y) < SAME_PX) {
    flyer.sit(seat.el, seat.px);
    if (fresh) flyer.grow();
    return;
  }
  flyer.jump(target, () => {
    if (traveller === flyer && seated === seat && seats.has(seat)) flyer.sit(seat.el, seat.px);
  }, through);
}

function decide() {
  if (!loadedHead()) return;
  const now = Date.now();
  for (const [label, peer] of peers) if (now - peer.heard > (peer.shown ? BEAT_MS * 3 : HIDDEN_FORGOTTEN_MS)) forget(label);
  const list = candidates(now);
  const mine = summary(list);
  tell(mine, now);
  const before = where;
  where = chooseWindow([mine, ...peers.values()], now);
  if (where.label !== before.label) arriving = where.label === WINDOW.label ? { from: before.label, at: before.label === null || traveller ? now : now + CROSS_MS } : null;
  if (document.hidden) return;

  if (where.label !== WINDOW.label) {
    if (!traveller) return;
    if (where.label === null && orphanAt && now - orphanAt < ORPHAN_MS) return schedule(ORPHAN_MS);
    if (where.label === null && traveller.moving && seated) return schedule();
    leave(where.label);
  } else {
    if (arriving && now < arriving.at) return schedule(arriving.at - now);
    const next = where.turn === null ? chooseSeat(list, now)?.seat : inOrder(jobsOf(list))[where.turn]?.seat;
    const settled = seated && list.some((c) => c.seat === seated);
    if (!next || next === seated) return;
    const calls = next.state === "ask" && next.askAt > movedAt;
    if (settled && !calls && where.turn === null && touchedAt < movedAt && now - movedAt < STAY_MS) return schedule(STAY_MS - (now - movedAt));
    // One jump at a time: what changed on the way is answered on landing.
    if (traveller?.moving && settled) return schedule(120);
    goTo(next, arriving?.from ?? null);
    arriving = null;
  }
}

const inOrder = (list: Candidate[]) =>
  [...list].sort((a, b) => (a.seat.el.compareDocumentPosition(b.seat.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));

/* ── Its small ones ────────────────────────────────────────────────────────────────────────────── */

function sendMate(seat: Seat) {
  if (!loadedHead() || !seats.has(seat) || seat.mate || [...seats].filter((s) => s.mate).length >= MATES) return;
  const goal = spotOf(seat.el, seat.px);
  if (!goal) return;
  const from = traveller?.spot();
  const mate = new Flyer(from ? { ...from, px: MATE_FROM } : goal);
  seat.mate = mate;
  mate.show({ state: seat.state, at: seat.at });
  if (!from || !inSight(seat)) {
    mate.sit(seat.el, seat.px);
    return mate.grow();
  }
  mate.jump(() => spotOf(seat.el, seat.px), () => {
    if (seat.mate === mate && seats.has(seat)) mate.sit(seat.el, seat.px);
  });
}

function callBack(seat: Seat) {
  const mate = seat.mate;
  if (!mate) return;
  seat.mate = null;
  const to = traveller;
  if (!to || !inSight(seat)) return mate.vanish();
  mate.jump(() => ({ ...to.spot(), px: MATE_FROM }), () => {
    mate.destroy();
    if (traveller === to) to.gulp();
  });
}

/* ── The outside ───────────────────────────────────────────────────────────────────────────────── */

function forget(label: string) {
  if (peers.delete(label)) listeners.forEach((f) => f());
}

function use(event: Event) {
  const now = Date.now();
  seenAt = now;
  // By the second: it only has to tell one window from another.
  if (document.hasFocus() && now - usedAt > 1000) usedAt = now;
  if (event.type === "keydown" && event.target === touched[0]) return;
  const target = event.target instanceof Node ? event.target : null;
  if (target && target !== document && target !== document.body) {
    touched = [];
    for (let node: Node | null = target; node; node = node.parentNode) touched.push(node);
    touchedAt = now;
  }
  if (seats.size || traveller) schedule();
}

function start() {
  if (started) return;
  started = true;
  usedAt = document.hasFocus() ? Date.now() : 0;
  seenAt = Date.now();
  const quiet = { capture: true, passive: true } as const;
  for (const name of ["pointerdown", "keydown", "focusin"]) document.addEventListener(name, use, quiet);
  window.addEventListener("focus", use);
  for (const name of ["pointermove", "wheel"])
    document.addEventListener(name, () => {
      const now = Date.now();
      if (now - seenAt < 1000) return;
      // Back after a while away: the others hear it now, not at the next beat.
      if (now - seenAt > BEAT_MS) sent = "";
      seenAt = now;
      if (!sent) schedule();
    }, quiet);
  document.addEventListener("visibilitychange", () => {
    sent = "";
    decide();
  });
  window.addEventListener("pagehide", () => broadcast({ kind: "head", summary: null }));
  void onWindowMessage((message, origin) => {
    if (message.kind !== "head") return;
    if (!message.summary) return forget(origin);
    const known = peers.get(origin);
    peers.set(origin, { ...message.summary, heard: Date.now() });
    if (known?.busy !== message.summary.busy || known.shown !== message.summary.shown) listeners.forEach((f) => f());
    // Somebody new has not heard of this one yet.
    if (!known) sent = "";
    schedule();
  });
  ticking ??= setInterval(() => {
    if (seats.size || traveller || peers.size) decide();
  }, TICK_MS);
  void loadHead().then(() => {
    for (const seat of seats) if (seat.role === "mate") sendMate(seat);
    schedule();
  });
}

/** Offers `el` as a place for the head for as long as it is on the page. */
export function takeSeat(el: HTMLElement, px: number, role: SeatRole, now: SeatNow): SeatHandle {
  start();
  const orphaned = orphanAt > 0 && traveller !== null;
  const seat: Seat = { ...now, el, px, role, born: Date.now(), askAt: now.state === "ask" ? Date.now() : 0, inView: true, ending: isOver(now.state) && !orphaned, mate: null };
  seats.add(seat);
  if (seat.role !== "mate" && isOver(now.state) && orphaned) {
    // The one that was working here, finishing.
    goTo(seat, null);
  }
  eye ??= typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver((records) => {
    for (const record of records) for (const s of seats) if (s.el === record.target) s.inView = record.isIntersecting;
    schedule();
  });
  eye?.observe(el);
  if (role === "mate") setTimeout(() => sendMate(seat), SETTLE_MS * 2);
  schedule();
  return {
    update(next) {
      if (next.state === "ask" && seat.state !== "ask") seat.askAt = Date.now();
      if (!isOver(next.state)) seat.ending = false;
      seat.state = next.state;
      seat.at = next.at;
      seat.mate?.show(next);
      if (seat === seated) traveller?.show(next);
      schedule();
    },
    leave() {
      callBack(seat);
      seats.delete(seat);
      eye?.unobserve(el);
      if (seat === seated) {
        traveller?.uproot();
        seated = null;
        orphanAt = Date.now();
      }
      schedule();
    },
  };
}

/** Where it comes out of and goes back to: the rail's own head. */
export function setHome(el: HTMLElement, px: number): () => void {
  const mine = { el, px };
  home = mine;
  return () => {
    if (home === mine) home = null;
  };
}

/** How every head but a pinned one looks. */
export function setHeadLook(next: HeadLook) {
  if (next.head === look.head && next.color === look.color) return;
  look = next;
  traveller?.draw();
  for (const seat of seats) seat.mate?.draw();
}

/** The jobs of a window that is out of sight, for whatever stands for it here. */
export function hiddenJobs(label: string): number {
  const peer = peers.get(label);
  return peer && !peer.shown ? peer.busy : 0;
}
export function watchPeers(changed: () => void): () => void {
  listeners.add(changed);
  return () => void listeners.delete(changed);
}
