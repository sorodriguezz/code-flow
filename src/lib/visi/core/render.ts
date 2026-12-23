// The render loop: reads a visi's state every frame, eases the figure and its
// feeling towards it, lays the accents and the voice on top, and draws one
// frame with the shader. No React.
//
// Changed from upstream: draws through the shared `../stage.ts`. See ../README.md.
import { accentBlink, accentFeel, accentLayers, accentPause, accentSway, accentTurn, accented, accenting, askAccent, calmAccents, dueAccents, newAccents, newLayers, pickAccent, restAccents, voicing, type AccentAsk, type Waiting } from "./accents.ts";
import { ACTIVITY_VALUES, layered } from "./activities.ts";
import { BALL, BODY_PATCHES, BODY_SWAY, CHIN_DRAWN, DEFAULTS, DRIFT, FUR_HEIGHT, GAZE_REACH, HEAD_REACH, LEAN_ZOOM, MORPH_TIME, PACE, PALING_FULL, PATCH_BODY, POP, POP_FULL, POP_REACH, SPROUTS_FULL, type Params } from "./data.ts";
import { EASED, FEELINGS, copyFeeling, drifting, easeNumbers, feelEased, settleFeeling, settleNumbers, type Feeling } from "./feelings.ts";
import { drawnFlow, drawnFront, flowing, rippleOn, waveShape, type Flowed } from "./follow-through.ts";
import { faceFrame, shouldersFrame } from "./framing.ts";
import { melting, newMelt } from "./melt.ts";
import { feelingAt, feelingsFor } from "./pad.ts";
import { HEAD_LIFT, eyeRoom, figureFor, mixFigures, tableFor, type Figure } from "./parts/figure.ts";
import { HEADS, SAMPLES } from "./parts/heads.ts";
import { blinkNow, blinking, newBlinker, newMind, seenFrom, think, towards, unitPx } from "./attention.ts";
import { PATCH_COUNT, RAMP_STOPS } from "./shader/colour-glsl.ts";
import { BLOBS, newSprouts, sprouting, sproutsOut } from "./sprouts.ts";
import { madeOf, type VisiState } from "./state.ts";
import { CAT } from "./temperaments.ts";
import type { Pad, Size, Vec } from "./types.ts";
import type { Program } from "./gl.ts";
import { drawOn, onFrame, sharedStage } from "../stage.ts";

export type MountOptions = {
  /** A fixed turn (−1 to 1, positive right and up) or a ref to an element to look at. Overrides the pointer. */
  target?: Vec | { readonly current: Element | null } | null;
  /** How far it turns to look at a `target` element, 0 to 1. All the way when left out. */
  reach?: number;
  /** Show the full bust by default, or frame the face alone for a small avatar. `auto` is always the bust, closer up in a short window. */
  framing?: "bust" | "face" | "auto";
  /** Draws each state arrived and unmoving: no blink, no following, no easing. For reduced motion and for pictures. */
  still?: boolean;
  /** The most frames a second it draws. Every repaint when left out. */
  fps?: number;
  /** Called before each frame, with the time in seconds: where the voice's loudness and gestures are given. */
  beat?: (now: number) => void;
  /** Settings of the look, over the defaults. */
  params?: Partial<Params>;
};

export type Mounted = {
  /** Replaces the options. */
  update: (options: MountOptions) => void;
  /** Stops drawing and lets go of the pointer. */
  destroy: () => void;
};

const samePoint = (a: Pad, b: Pad) => a.pleasure === b.pleasure && a.arousal === b.arousal && a.dominance === b.dominance;
/** The least height, in CSS pixels, `auto` leaves the bust its usual room at. */
const BUST_LEAST = 150;
const smooth = (t: number) => t * t * (3 - 2 * t);
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

// Read both boxes in the same viewport. CSS transforms, scrolling and remounts can move either one.
function elementTarget(element: Element | null, canvas: HTMLCanvasElement, size: Size, lift: number) {
  if (!element?.isConnected || element.checkVisibility?.({ checkVisibilityCSS: true, checkOpacity: true }) === false) return null;
  const box = element.getBoundingClientRect();
  const view = canvas.getBoundingClientRect();
  if (!box.width || !box.height || !view.width || !view.height) return null;
  return towards({
    x: (box.left + box.width / 2 - view.left) * size.width / view.width,
    y: (box.top + box.height / 2 - view.top) * size.height / view.height,
  }, size, lift);
}

// Lower the spring destinations. A new feeling then starts at the amplitude on screen.
function motionAt(wanted: Feeling, settleAt?: number | null) {
  if (settleAt == null) return wanted;
  const elapsed = Date.now() - settleAt;
  if (elapsed <= 0) return wanted;
  const amount = 1 - 0.92 * smooth(clamp01(elapsed / 2000));
  return { ...wanted, bounce: wanted.bounce * amount, tremble: wanted.tremble * amount, dart: wanted.dart * amount };
}

/**
 * Draws a visi on a canvas until `destroy` is called. `visi` is anything with
 * a readable `state`. Throws when WebGL is missing or the shader fails.
 */
export function mount(canvas: HTMLCanvasElement, visi: { readonly state: VisiState }, options: MountOptions = {}): Mounted {
  sharedStage();
  const out = canvas.getContext("2d");
  if (!out) throw new Error("visi: no 2D canvas");
  const made = madeOf(visi);
  const follows = made?.followPointer ?? true;
  // The feelings this visi shows: the designed ones, or those with its colours option applied.
  const shown = made?.feelings ?? FEELINGS;
  if (shown.calm.ramp.length !== RAMP_STOPS * 3 || shown.calm.body.length !== PATCH_COUNT * 3) throw new Error("visi: a feeling's colours do not match the shader");

  let live = options;

  let pointer: Vec | null = null;
  const onMove = (event: PointerEvent) => {
    const box = canvas.getBoundingClientRect();
    pointer = { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  const onLeave = () => {
    pointer = null;
  };
  // A lifted finger leaves no pointer behind.
  const onUp = (event: PointerEvent) => {
    if (event.pointerType !== "mouse") pointer = null;
  };
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerdown", onMove);
  window.addEventListener("pointerup", onUp);
  document.documentElement.addEventListener("pointerleave", onLeave);
  window.addEventListener("blur", onLeave);

  // The store tells every canvas about a gesture. Each canvas has its own clock.
  const accents = newAccents();
  const asked: AccentAsk[] = [];
  const waiting: Waiting = [];
  let lastTurn = made?.live.turn;
  // A new gesture can arrive before the first frame after an interruption.
  const syncAccents = () => {
    if (lastTurn === made?.live.turn) return;
    lastTurn = made?.live.turn;
    asked.length = 0;
    waiting.length = 0;
    calmAccents(accents);
  };
  const onAsked = (ask: AccentAsk) => {
    syncAccents();
    asked.push(ask);
  };
  made?.live.asked.add(onAsked);

  // The figure. A change of head or body eases from the figure as drawn to the new one.
  let pair = { head: visi.state.head, body: visi.state.body };
  let feelings = feelingsFor(shown, HEADS[pair.head].feelings);
  let figure: Figure = figureFor(pair);
  let from = figure;
  let to = figure;
  let morph = 1;
  const bytes = new Uint8Array(SAMPLES * 3 * 4);
  let ranges = tableFor(figure, bytes);

  // What it feels just now, part of the way between feelings while it changes.
  let point: Pad = visi.state.feeling ?? visi.state.restingMood;
  const wanted = feelingAt(point, copyFeeling(FEELINGS.calm), feelings);
  const base = copyFeeling(motionAt(wanted, made?.live.settleAt));
  const activity = { ...ACTIVITY_VALUES[visi.state.activity] };
  const feel = copyFeeling(wanted);
  // The eased feeling with the accent offsets on top.
  const drawn = copyFeeling(feel);
  // The squash and stretch it gets on arriving at a feeling.
  let pop = 0;
  let popSpeed = 0;
  const ramp: number[] = [];
  const body: number[] = [];
  const patches: number[] = new Array(PATCH_COUNT * 4).fill(0);
  // How far the colours have travelled, counted up frame by frame so a new feeling changes their speed and never jumps them.
  const flowed: Flowed = { x: 0, y: 0, swirl: 0 };
  // The follow-through an accent leaves on the loose parts, and the colours' travel with it on top.
  const layers = newLayers();
  const flowDrawn: Flowed = { x: 0, y: 0, swirl: 0 };
  // What grows out of the head, and where each stroke of it is on screen.
  const sprouts = newSprouts();
  const blobEnds: number[] = new Array(BLOBS * 4).fill(0);
  const blobFat: number[] = new Array(BLOBS * 2).fill(0);
  let mind = newMind();
  const melt = newMelt();
  const blinker = newBlinker(0, CAT.blinkGap);

  let last = 0;
  let clock = 0;

  /** Moves the figure on by `dt` seconds, sets everything the shader reads and draws the frame. */
  const step = (program: Program, size: Size, width: number, height: number, dpr: number, dt: number) => {
    // The outline belongs to this face, and the texture to whichever was drawn last.
    program.table("uOutline", 0, ranges.width, ranges.height, ranges.bytes);
    const state = visi.state;
    const still = live.still ?? false;
    const target = live.target;
    const face = live.framing === "face";
    const close = live.framing === "auto" && size.height < BUST_LEAST ? shouldersFrame(size, figure) : null;
    const p = { ...DEFAULTS, ...live.params };

    syncAccents();
    const speaking = state.activity === "speaking";
    const whole = state.form === "figure" && melt.amount < 0.02;
    if (still) {
      restAccents(accents);
      waiting.length = 0;
    } else {
      if (!whole) {
        calmAccents(accents);
        waiting.length = 0;
      } else if (speaking || state.activity === "listening") {
        dueAccents(accents, waiting, point, dt);
        for (const call of asked) {
          const kind = call.which === "any" ? pickAccent(accents) : call.which;
          // With no lead its preparation is left out and the head's stroke starts as the call is made. With a lead the stroke starts that many seconds on.
          askAccent(accents, waiting, kind, point, call.lead, call.options);
        }
      }
      // The voice moves the figure on every word, while it is speaking and whole. With no loudness passed in the figure makes its own.
      const talking = speaking && whole;
      voicing(accents, talking ? (made ? made.live.voice : null) : 0, accentFeel(point).size);
      accenting(accents, dt);
    }
    asked.length = 0;
    // A gap or a hold stops a share of the figure's own motion: its clock, its waves and its colours. The look at the pointer and the feeling's springs keep real time.
    const paused = accentPause(accents);
    const moving = dt * (1 - paused);
    if (!still) clock += moving;

    // The head and body. A new pair starts from whatever is drawn at this moment.
    if (state.head !== pair.head || state.body !== pair.body) {
      pair = { head: state.head, body: state.body };
      from = figure;
      to = figureFor(pair);
      morph = 0;
      feelings = feelingsFor(shown, HEADS[pair.head].feelings);
      feelingAt(point, wanted, feelings);
    }
    if (morph < 1) {
      morph = still ? 1 : Math.min(1, morph + dt / MORPH_TIME);
      figure = morph >= 1 ? to : mixFigures(from, to, smooth(morph));
      ranges = tableFor(figure, bytes);
      program.table("uOutline", 0, ranges.width, ranges.height, ranges.bytes);
    }

    const temperament = CAT;
    const ref = target && "current" in target;
    const lift = face ? 0 : (close?.lift ?? HEAD_LIFT);
    const seen = ref ? elementTarget(target.current, canvas, size, lift) : target;
    const reach = live.reach ?? 1;
    const look = ref && seen ? { x: seen.x * reach, y: seen.y * reach } : seen;
    if (still || (look && !ref)) {
      mind = newMind();
      if (look && Number.isFinite(look.x) && Number.isFinite(look.y)) {
        const x = Math.min(1, Math.max(-1, look.x));
        const y = Math.min(1, Math.max(-1, look.y));
        mind.focus = { x, y };
        mind.head = { x, y };
        mind.body = { x: x * temperament.body.gain, y: y * temperament.body.gain };
      }
    } else {
      // A blink follows the settle of a larger accent some of the time.
      if (accentBlink(accents)) blinkNow(blinker, clock, temperament.blinkGap);
      const shut = blinking(blinker, clock, temperament.blinkGap);
      const lids = shut ? ([0, 0] as const) : ([1, 1] as const);
      // With following off it sees no pointer.
      think(mind, follows ? seenFrom(pointer, size, lift) : null, temperament, lids, PACE, dt, look);
    }
    const range = (figure.turn * Math.PI) / 180;
    // An accent's turn is added to the look at the pointer. The two together stay under the furthest the head turns.
    const headX = accentTurn(accents, mind.head.x);
    const yaw = headX * range;

    // The feeling. Every number eases to the wanted one's with the activity's layer on top, and arriving at a feeling gives it a push that rings down.
    const over = made?.live.over ?? EASED.over;
    const next: Pad = state.feeling ?? state.restingMood;
    const moved = !samePoint(next, point);
    if (moved) {
      const far = Math.hypot(next.pleasure - point.pleasure, next.arousal - point.arousal, next.dominance - point.dominance);
      point = next;
      feelingAt(point, wanted, feelings);
      // A short move in the space gets a share of the push, and a slower change a smaller one.
      if (!still) popSpeed += POP.kick * wanted.pop * Math.min(1, far / POP_REACH) * Math.min(1, POP_FULL / over);
    }
    // A new activity can start while the feeling is still changing.
    const layer = ACTIVITY_VALUES[state.activity];
    const goal = motionAt(wanted, made?.live.settleAt);
    if (still) {
      settleFeeling(base, goal);
      settleNumbers(activity, layer);
      pop = 0;
      popSpeed = 0;
    } else {
      // Every number eases in and out, the eyes first and the colours last.
      feelEased(base, goal, dt, over);
      easeNumbers(activity, layer, dt, EASED.over);
      // In small equal steps, so a slow frame cannot throw the spring.
      const w = 2 * Math.PI * POP.hz;
      const steps = Math.max(1, Math.ceil(dt * 120));
      for (let i = 0; i < steps; i++) {
        popSpeed += (-w * w * pop - 2 * POP.damping * w * popSpeed) * (dt / steps);
        pop += popSpeed * (dt / steps);
      }
    }
    layered(base, activity, feel);
    // An activity sets the colours' pace and an accent gives it a short push. Both are counted into the distance travelled.
    if (!still) flowing(flowed, feel, p.flow, accents, moving);
    // An accent is added to the eased feeling and never changes it.
    accented(feel, accents, drawn);
    // The loose parts trail the accent. The colour field slides late with the head and comes back.
    accentLayers(accents, layers);
    drawnFlow(flowed, layers, flowDrawn);
    // Movement that keeps going while the feeling lasts.
    const bounce = feel.bounce * Math.abs(Math.sin(clock * 5.2));
    const tremble = feel.tremble * Math.sin(clock * 41) * (0.6 + 0.4 * Math.sin(clock * 7.3));
    // The eyes hold one place, then dart to another.
    const dart = feel.dart * Math.tanh(5 * Math.sin(clock * 2.3)) * (0.75 + 0.25 * Math.sin(clock * 0.9));
    const stretch = Math.exp(0.16 * pop + 0.05 * bounce);

    program.set("uRes", width, height);
    program.set("uRange", ranges.headRange, ranges.bodyRange);
    program.set("uHead", figure.wide, figure.half, figure.pivot, figure.depth);
    program.set("uDrift", figure.drift * figure.wide);
    program.set("uBody", figure.top, figure.base, figure.neck, figure.widest);
    // The head tips sideways when curious. A turn alone does not lean it: the
    // chin swings towards the look and the skull stays over the neck.
    const turn = [yaw, mind.head.y * range * 0.6 - drawn.nod, mind.tilt + drawn.roll] as const;
    program.set("uTurn", ...turn);
    program.set("uOpen", mind.openLeft, mind.openRight);
    const gazeX = (mind.gaze.x + drawn.gazeX + dart) * GAZE_REACH.x * figure.wide;
    const gazeY = (mind.gaze.y + drawn.gazeY + 0.3 * dart) * GAZE_REACH.y * figure.half;
    program.set("uGaze", gazeX, gazeY);
    program.set("uSway", mind.body.x * BODY_SWAY + accentSway(accents));
    program.set("uReach", headX * HEAD_REACH.x + 0.0035 * tremble, mind.head.y * HEAD_REACH.y + drawn.lift + 0.016 * bounce + 0.02 * pop);
    program.set("uZoom", 1 + LEAN_ZOOM * temperament.leanIn * mind.interest + drawn.lean);
    // The eyes. A feeling can only grow them as far as the face has room.
    const eyes = figure.eyes;
    const widest = drawn.eyeSize * drawn.eyeWide * (1 + Math.max(drawn.uneven, 0));
    program.set("uEye", eyes.x, eyes.y, eyes.halfWide, eyes.halfTall);
    program.set("uPill", eyes.pill);
    program.set("uEyeSize", drawn.eyeSize * Math.min(1, eyeRoom(figure, Math.abs(gazeX)) / Math.max(widest, 1e-3)));
    // A head says how far its eyes' outer corners are lowered. A feeling says how far it raises them, and the shader takes the angle raised.
    program.set("uEyeForm", drawn.eyeWide, drawn.eyeTall, ((eyes.swing * drawn.eyeTilt - eyes.tilt) * Math.PI) / 180, drawn.uneven);
    program.set("uLids", drawn.lidTop, drawn.lidTopLean, drawn.lidBottom, drawn.lidBottomLean);
    // The spikes. One setting scales how tall everything spike-like stands on the figure and on the ball.
    // They stand a little taller while an accent has the head away from rest, and on each syllable of the voice.
    const spikiness = clamp01(state.spikiness);
    const paling = Math.min(1, spikiness / PALING_FULL);
    program.set("uFur", FUR_HEIGHT * p.fur * feel.fur * spikiness * layers.fur);
    program.set("uShow", paling, paling);
    program.set("uRag", feel.furRag);
    const headWide = feel.headWide / Math.sqrt(stretch);
    const headTall = feel.headTall * stretch;
    program.set("uWide", headWide, feel.shoulders);
    // The jaw is the head's own at CHIN_DRAWN and fills out from there.
    program.set("uChin", clamp01((p.chin + feel.chin - CHIN_DRAWN) / (1 - CHIN_DRAWN)));
    program.set("uTall", headTall);
    program.set("uSag", drawn.sag - 0.012 * bounce);
    program.set("uFlowed", flowDrawn.x, flowDrawn.y, flowDrawn.swirl);
    const flowSize = Math.hypot(feel.flowX, feel.flowY) || 1;
    program.set("uFlow", feel.flowX / flowSize, feel.flowY / flowSize, feel.swirl);
    // The colours never sit still, whether or not the feeling is changing. An activity turns them all round the wheel.
    program.setList("uRamp", 3, drifting(feel.ramp, clock, DRIFT.swing, ramp, feel.hue));
    program.setList("uPatchColor", 3, drifting(feel.body, clock + 40, DRIFT.swing, body, feel.hue));
    // The body's patches sit on this body, and travel the way the colours flow, each round its own place.
    const patchSize = Math.sqrt(Math.min(1.2, figure.widest / PATCH_BODY));
    for (let i = 0; i < BODY_PATCHES.length; i++) {
      const patch = BODY_PATCHES[i];
      patches[i * 4] = patch.x * figure.widest + DRIFT.wander * Math.sin(flowDrawn.x * 1.3 + flowDrawn.swirl * 0.8 + i * 2.1);
      patches[i * 4 + 1] = figure.top - patch.depth + DRIFT.wander * Math.sin(flowDrawn.y * 1.3 + flowDrawn.swirl * 0.8 + i * 1.7 + 1.57);
      patches[i * 4 + 2] = patch.radius * patchSize;
    }
    program.setList("uPatch", 4, patches);
    program.set("uSlide", DRIFT.slide);
    program.set("uGlow", p.glow * feel.glow);
    program.set("uSoft", p.soft);
    program.set("uBreath", Math.sin(clock * 1.3));
    // The ball keeps the figure's feelings: more interest sends waves across it faster and stands its spikes taller.
    const stir = Math.hypot(mind.headSpeed.x, mind.headSpeed.y);
    // The waves have the feeling's own manner, on the figure and on the ball alike.
    const shape = waveShape(feel, p.waveLength, p.spikeSize);
    const waveLength = shape.length;
    // A settled ball turns back through one turn as it opens.
    melting(melt, state.form === "ball", null, still, mind.interest, stir, feel.furPace * (1 - paused), waveLength, feel.furUp, feel.furOften, dt, p.spins > 0 ? 1 / p.spins : 0, shape.rag, shape.gap);
    // On an accent's beat a wave of its own sets off from the side the head moved from.
    if (!still) rippleOn(accents, melt, feel, shape, dt);
    const radius = BALL.radius * p.ballSize;
    const [wave, leaving] = melt.waves;
    program.set("uBall", melt.amount);
    // What grows out of the head runs to the wanted feeling's shapes, and draws back in before the head gathers into the ball.
    sprouting(sprouts, wanted, clock, figure, headWide, headTall, Math.min(1, spikiness / SPROUTS_FULL), still, dt);
    const drawnIn = Math.min(1, Math.max(0, melt.amount / 0.3));
    const running = sproutsOut(sprouts, figure, turn, headWide, headTall, 1 - drawnIn * drawnIn * (3 - 2 * drawnIn), blobEnds, blobFat);
    const framing = face ? faceFrame(size, figure, { amount: melt.amount, radius, feel, spikiness }) : close;
    program.set("uFace", face ? 1 : 0);
    program.set("uUnit", (framing?.unit ?? unitPx(size)) * dpr);
    program.set("uLift", framing?.lift ?? HEAD_LIFT);
    program.setList("uBlob", 4, blobEnds);
    program.setList("uBlobFat", 2, blobFat);
    // Strokes that are running go soft and run together.
    program.set("uBlobs", running < 0 ? 0 : 1, 0.003 + 0.02 * Math.max(running, 0));
    program.set("uSpin", melt.turned * p.spins * 2 * Math.PI);
    program.set("uBallR", radius);
    // The eyes shrink to fit the ball's face, and low or high eyes move in towards its middle.
    const ballEye = Math.min(1, (BALL.eyeReach * radius) / (eyes.x + eyes.halfWide), (BALL.eyeReach * radius) / (BALL.eyeRise * radius + eyes.halfTall));
    const ballEyeY = Math.min(BALL.eyeRise * radius, Math.max(-BALL.eyeRise * radius, eyes.y * ballEye));
    program.set("uBallEye", ballEye, ballEyeY / ballEye);
    program.set("uWobble", melt.wobble);
    program.set("uClock", clock);
    // The spikes a wave has raised slide late with the head, as the colours do.
    program.set("uWaveA", wave.x, wave.y, wave.z, drawnFront(wave, layers));
    program.set("uWaveB", leaving.x, leaving.y, leaving.z, drawnFront(leaving, layers));
    program.set("uSpike", BALL.spikeGap * p.spikeSize * feel.furFine, radius * BALL.spikeHeight * spikiness * (0.8 + 0.2 * mind.interest) * (0.6 + 0.4 * Math.min(feel.fur, 1.5)), waveLength);

  };

  const frame = (now: number) => {
    // Half a repaint of slack, so 30 a second is every other frame of 60 and not every third.
    if (live.fps && last && now - last < 1000 / live.fps - 8) return;
    const size = { width: canvas.clientWidth, height: canvas.clientHeight };
    if (!size.width || !size.height) return;
    // Capped, so a late first frame or a backgrounded tab cannot skip the easing.
    const dt = Math.min((now - (last || now)) / 1000, 0.1);
    last = now;
    live.beat?.(now / 1000);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.round(size.width * dpr);
    const height = Math.round(size.height * dpr);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    drawOn(out, width, height, (program) => step(program, size, width, height, dpr, dt));
  };
  const stop = onFrame(frame);

  return {
    update(next) {
      live = next;
    },
    destroy() {
      stop();
      made?.live.asked.delete(onAsked);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerdown", onMove);
      window.removeEventListener("pointerup", onUp);
      document.documentElement.removeEventListener("pointerleave", onLeave);
      window.removeEventListener("blur", onLeave);
    },
  };
}
