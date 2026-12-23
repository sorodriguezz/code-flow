import { useEffect, useRef, useSyncExternalStore } from "react";
import type { CallSeat } from "../../../lib/tauri/teamCallCommands";
import { faceColours, type FaceShape } from "../../../lib/visi/cast";
import type { FeelingName } from "../../../lib/visi/core/feelings.ts";
import { mount, type MountOptions, type Mounted } from "../../../lib/visi/core/render.ts";
import { createVisi, type VisiStore } from "../../../lib/visi/core/state.ts";
import { useCallFacesStore } from "../../../state/callFacesStore";

const REDUCED = "(prefers-reduced-motion: reduce)";
function watchMotion(onChange: () => void) {
  const media = window.matchMedia(REDUCED);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

/** An element's text colour as `#rrggbb`: what `var(--cf-agent-…)` comes to in this theme. */
export function hexOf(element: Element): string | undefined {
  const parts = /^rgba?\((\d+), (\d+), (\d+)/.exec(getComputedStyle(element).color);
  return parts ? `#${parts.slice(1, 4).map((n) => Number(n).toString(16).padStart(2, "0")).join("")}` : undefined;
}

/**
 * An agent's face on a call (`lib/visi`): it moves its head with its own voice, looks at whoever is
 * speaking, nods now and then while it listens, and looks away in thought while it thinks or reads the code.
 * What is being said shows on it too, said or heard (`useCallTone`).
 * Everything comes from what the call already knows — no model is asked how it feels.
 */
export function AgentFace({ shape, color, seat, working, speaking, tone, level, talker, large = false }: {
  shape: FaceShape;
  /** The agent's colour, which its own come from. */
  color: string;
  seat: CallSeat;
  working: boolean;
  /** Its voice is the one playing. */
  speaking: boolean;
  /** The look of what it is saying, or how it takes what it hears; `null` for none. */
  tone: FeelingName | null;
  level: () => number;
  /** The tile of whoever else is speaking, to look at; `null` when nobody is. */
  talker: { readonly current: Element | null } | null;
  /** The one leading, drawn larger. */
  large?: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const visi = useRef<VisiStore | null>(null);
  const mounted = useRef<Mounted | null>(null);
  const reduced = useSyncExternalStore(watchMotion, () => window.matchMedia(REDUCED).matches, () => false);
  const activity = speaking ? "speaking" : seat.state === "thinking" || seat.state === "looking" || (seat.state === "listening" && working) ? "thinking" : "listening";
  const feeling = speaking ? (tone ?? "warm") : activity === "thinking" ? "neutral" : seat.state === "hand" ? "curious" : tone;

  const now = useRef({ speaking, talker, level });
  now.current = { speaking, talker, level };
  const options = (): MountOptions => ({
    target: talker,
    // All the way, a face turned to a tile beside it loses an eye over the edge.
    reach: 0.5,
    framing: "auto",
    still: reduced,
    // Whoever speaks moves at full rate; the rest, at a glance, need half of it.
    fps: reduced ? 4 : speaking || large ? undefined : 30,
    beat: beat.current,
  });

  /** The voice, and the gestures: one on a word that stands out, a nod while somebody else speaks. */
  const gesture = useRef({ next: 0, loud: 0 });
  const beat = useRef((time: number) => {
    const face = visi.current;
    const { speaking, talker, level } = now.current;
    if (!face) return;
    const own = gesture.current;
    if (speaking) {
      const loud = level();
      face.voice(loud);
      if (loud > 0.6 && own.loud <= 0.6 && time > own.next) {
        face.accent();
        own.next = time + 1.6 + Math.random() * 2;
      }
      own.loud = loud;
    } else if (talker && time > own.next) {
      if (own.next) face.accent(Math.random() < 0.75 ? "soft-nod" : "tilt");
      own.next = time + 5 + Math.random() * 8;
    }
  });

  // A face is made once for its shape and colour; what it does is told to it below.
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const made = createVisi({ ...shape, followPointer: false, ballWhileWorking: false, restingMood: "calm", colours: faceColours(hexOf(element)) });
    try {
      mounted.current = mount(element, made, options());
    } catch (error) {
      console.error(error);
      useCallFacesStore.setState({ unavailable: true });
      return;
    }
    visi.current = made;
    return () => {
      mounted.current?.destroy();
      mounted.current = null;
      visi.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shape.head, shape.body, color]);

  useEffect(() => mounted.current?.update(options()));

  useEffect(() => {
    const face = visi.current;
    if (!face) return;
    if (activity === "speaking") face.speak();
    else if (activity === "thinking") face.think();
    else face.listen();
  }, [activity, shape.head, shape.body, color]);

  // Whoever listens takes it in slowly; no look goes on trembling for a whole sentence.
  useEffect(() => visi.current?.feel(feeling, { over: speaking ? 0.6 : 1.2, settleMotion: true }), [feeling, speaking, shape.head, shape.body, color]);

  return <canvas ref={canvas} aria-hidden className="absolute inset-0 block h-full w-full" style={{ color }} />;
}
