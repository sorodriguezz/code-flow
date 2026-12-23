import { faceColours } from "../visi/cast";
import type { BodyName } from "../visi/core/parts/bodies.ts";
import type { HeadName } from "../visi/core/parts/heads.ts";
import { mount, type MountOptions, type Mounted } from "../visi/core/render.ts";
import { createVisi, type VisiStore } from "../visi/core/state.ts";
import { HEAD_ACTS, WAITS_FOR_WAKE, type HeadState, type Look } from "./headMotion";
import { listenLevel } from "./listen";
import { watchPointer } from "./pointer";
import { prefersReducedMotion } from "./ticker";
import { voiceLevel } from "./voice";

/** A body each head can sit on. Only its neck shows. */
const BODY_OF: Record<HeadName, BodyName> = {
  small: "mountain", capsule: "slight", big: "slight", block: "square", pebble: "column", drop: "taper", dome: "square", loaf: "shrug",
};
/** Drawn this much larger than its place: the portrait leaves room for leaning and hopping. */
const OVERSIZE = 1.35;
/** From this size on it has room enough as it is: Codi's window. */
const BIG_PX = 80;
/** How far from the head the pointer is for it to turn all the way. */
const FAR_PX = 260;
/** Past this it would lose an eye over the edge. */
const TURN = 0.42;

export const headPx = (px: number): number => (px >= BIG_PX ? px : Math.round(px * OVERSIZE));

export interface HeadOptions {
  head: HeadName;
  /** Any CSS colour. */
  color: string;
  px: number;
  /** Looks at the pointer whatever it is doing: the rail's. */
  follow?: boolean;
}

export interface Head {
  /** `at` tells one waking from the next. */
  set: (state: HeadState, at?: number) => void;
  /** Looks there instead of where its state looks; `null` gives it back. */
  look: (at: Look | null) => void;
  size: (px: number) => void;
  destroy: () => void;
}

/** What a CSS colour comes to in this theme, as `#rrggbb`. */
function hexOf(color: string): string | undefined {
  const probe = document.createElement("span");
  probe.style.cssText = `display:none;color:${color}`;
  document.body.append(probe);
  const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (ctx) {
    ctx.fillStyle = getComputedStyle(probe).color;
    ctx.fillRect(0, 0, 1, 1);
  }
  probe.remove();
  return ctx ? `#${[...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)].map((n) => n.toString(16).padStart(2, "0")).join("")}` : undefined;
}

/** The theme, the accent and the motion level all live on the root element. */
const watchers = new Set<() => void>();
let root: MutationObserver | null = null;
function watchRoot(changed: () => void): () => void {
  watchers.add(changed);
  if (!root) {
    root = new MutationObserver(() => [...watchers].forEach((f) => f()));
    root.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-motion", "style", "class"] });
  }
  return () => {
    watchers.delete(changed);
    if (watchers.size) return;
    root?.disconnect();
    root = null;
  };
}

/** A living head on `canvas`. Throws where there is no WebGL. */
export function createHead(canvas: HTMLCanvasElement, options: HeadOptions): Head {
  let px = options.px;
  let wanted: HeadState = "idle";
  let wakeAt: number | undefined;
  let playing: HeadState | null = null;
  let began = 0;
  let stage = -1;
  let given: Look | null = null;
  let pointer: { x: number; y: number } | null = null;
  let seen = true;
  // Each on its own time, so that two of them do not move as one.
  let clock = Math.random() * 3;
  let last = 0;
  let loud = 0;
  let gestureAt = 0;
  let visi: VisiStore | null = null;
  let mounted: Mounted | null = null;
  let hex: string | undefined;
  let failed = false;

  const toPointer = (): Look | null => {
    if (!pointer) return null;
    const box = canvas.getBoundingClientRect();
    const x = pointer.x - box.left - box.width / 2;
    const y = box.top + box.height / 2 - pointer.y;
    const far = Math.hypot(x, y) || 1;
    const turn = TURN * Math.min(1, far / FAR_PX);
    return { x: (x / far) * turn, y: (y / far) * turn };
  };

  const still = () => prefersReducedMotion();
  const mountOptions = (target: Look | null): MountOptions => ({
    framing: "face",
    still: still(),
    fps: !seen ? 1 : still() ? 4 : px < 100 ? 30 : undefined,
    target,
    beat,
  });

  function beat(time: number) {
    const face = visi;
    if (!face) return;
    const waking = playing === "wake" && time - began < (HEAD_ACTS.wake.once ?? 0) && WAITS_FOR_WAKE.includes(wanted);
    const state = waking ? "wake" : wanted;
    const act = HEAD_ACTS[state];
    if (state !== playing) {
      playing = state;
      began = time;
      stage = -1;
      gestureAt = time + 1;
      if (state === "speak") face.speak();
      else if (state === "listen") face.listen();
      else face.idle();
      if (!act.stages) face.feel(act.feel, { over: 0.6 });
    }
    clock += Math.min(0.1, time - (last || time));
    last = time;
    const t = act.once === undefined ? clock : Math.min(act.once, time - began);
    if (still()) {
      if (canvas.style.transform) canvas.style.transform = "";
      mounted?.update(mountOptions(null));
    } else {
      const own = act.at?.(t) ?? null;
      const follows = options.follow || act.toYou || (state === "wake" && t > 1.6);
      mounted?.update(mountOptions(given ?? (follows ? toPointer() : null) ?? own));
      const { x = 0, y = 0, sx = 1, sy = 1, r = 0 } = act.body?.(t) ?? {};
      canvas.style.transform = `translate(${(x * 100).toFixed(2)}%,${(y * 100).toFixed(2)}%) scale(${sx.toFixed(3)},${sy.toFixed(3)}) rotate(${r.toFixed(2)}deg)`;
    }
    if (act.stages) {
      const now = act.stages.filter(([from]) => from <= t).length - 1;
      if (now !== stage) {
        stage = now;
        face.feel(act.stages[now][1], { over: act.stages[now][2] });
      }
    }
    if (state === "speak") {
      const level = voiceLevel();
      face.voice(level);
      if (level > 0.65 && loud <= 0.65 && time > gestureAt) {
        face.accent();
        gestureAt = time + 1.4 + Math.random();
      }
      loud = level;
    } else if (state === "listen" && time > gestureAt && listenLevel() > 0.2) {
      // To what it hears, never to a silent room.
      face.accent("soft-nod");
      gestureAt = time + 2 + Math.random() * 1.5;
    }
  }

  const build = () => {
    mounted?.destroy();
    const colours = faceColours(hex);
    // Its own looks, in its own colour: never visi's grey, nor its red, which here means a failure.
    if (colours?.feelings) {
      const { docile, warm } = colours.feelings;
      colours.feelings = { ...colours.feelings, disdainful: docile, curious: warm, startled: warm };
    }
    visi = createVisi({ head: options.head, body: BODY_OF[options.head], followPointer: false, ballWhileWorking: false, restingMood: "calm", colours });
    playing = playing === "wake" ? "wake" : null;
    mounted = mount(canvas, visi, mountOptions(null));
  };
  const paint = () => hexOf(failed ? "var(--cf-danger)" : options.color);
  const repaint = () => {
    const next = paint();
    if (next === hex) return;
    hex = next;
    build();
  };

  hex = paint();
  build();
  const offRoot = watchRoot(repaint);
  const offPointer = watchPointer((at) => {
    pointer = at;
  });
  const eye = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver((records) => (seen = records[records.length - 1].isIntersecting));
  eye?.observe(canvas);

  return {
    set(state, at) {
      if (state === "wake" && at !== wakeAt) {
        wakeAt = at;
        playing = null;
      }
      wanted = state;
      if (failed === (state === "failed")) return;
      failed = !failed;
      repaint();
    },
    look: (at) => {
      given = at;
    },
    size: (next) => {
      px = next;
    },
    destroy() {
      offRoot();
      offPointer();
      eye?.disconnect();
      mounted?.destroy();
      mounted = null;
      visi = null;
    },
  };
}
