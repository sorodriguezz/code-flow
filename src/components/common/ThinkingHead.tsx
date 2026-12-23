import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { agentColorVar } from "../../lib/agents/agentColors";
import { thinkingState, type ThinkingActivity } from "../../lib/thinking/activity";
import type { Head } from "../../lib/thinking/head";
import { loadHead } from "../../lib/thinking/headLoader";
import { headState } from "../../lib/thinking/headMotion";
import { ORB_PX, type OrbSize } from "../../lib/thinking/ticker";
import { setHeadLook, setHome, takeSeat, type SeatHandle, type SeatRole } from "../../lib/thinking/traveller";
import type { HeadName } from "../../lib/visi/core/parts/heads.ts";
import { useThinkingDesignStore } from "../../state/thinkingDesignStore";

/** `ThinkingOrb` as a head: a place for the one that travels (`lib/thinking/traveller`), or one of its own. */
export function ThinkingHead({ size, activity, follow, inline, seat, head, children }: {
  size: OrbSize;
  activity?: ThinkingActivity;
  /** The rail's: it looks at the pointer, and it is where the other one comes out of. */
  follow?: boolean;
  inline: boolean;
  seat: SeatRole;
  /** Pinned to this shape: Settings' previews. */
  head?: HeadName;
  children?: ReactNode;
}) {
  const state = thinkingState(activity);
  return (
    <span className={`cf-orb cf-orb-${size} cf-orb--head`} data-state={state === "run" ? undefined : state} aria-hidden="true">
      {inline ? (
        <OwnHead size={size} activity={activity} follow={follow} head={head} />
      ) : (
        <Seat size={size} activity={activity} role={seat}>
          {children}
        </Seat>
      )}
    </span>
  );
}

const useColor = () => useThinkingDesignStore((s) => (s.headColor ? agentColorVar(s.headColor, "") : "var(--cf-accent)"));

function noHeads() {
  useThinkingDesignStore.setState({ headless: true });
}

function OwnHead({ size, activity, follow = false, head }: { size: OrbSize; activity?: ThinkingActivity; follow?: boolean; head?: HeadName }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const made = useRef<Head | null>(null);
  const chosen = useThinkingDesignStore((s) => s.head);
  const color = useColor();
  const shape = head ?? chosen;
  const px = ORB_PX[size];
  const state = headState(activity, true);
  const at = activity?.cue?.at;
  const now = useRef({ state, at });
  now.current = { state, at };

  useEffect(() => {
    let live = true;
    void loadHead().then((drawing) => {
      const element = canvas.current;
      if (!live || !element) return;
      if (!drawing) return noHeads();
      element.style.width = element.style.height = `${drawing.headPx(px)}px`;
      try {
        made.current = drawing.createHead(element, { head: shape, color, px, follow });
        made.current.set(now.current.state, now.current.at);
      } catch (error) {
        console.error(error);
        noHeads();
      }
    });
    return () => {
      live = false;
      made.current?.destroy();
      made.current = null;
    };
  }, [shape, color, px, follow]);

  useEffect(() => made.current?.set(state, at), [state, at]);

  useEffect(() => (follow && canvas.current?.parentElement ? setHome(canvas.current.parentElement, px) : undefined), [follow, px]);

  return <canvas ref={canvas} className="cf-head-own" />;
}

function Seat({ size, activity, role, children }: { size: OrbSize; activity?: ThinkingActivity; role: SeatRole; children?: ReactNode }) {
  const rest = useRef<HTMLSpanElement>(null);
  const handle = useRef<SeatHandle | null>(null);
  const head = useThinkingDesignStore((s) => s.head);
  const color = useColor();
  const state = headState(activity);
  const at = activity?.cue?.at;
  const now = useRef({ state, at });
  now.current = { state, at };

  useEffect(() => setHeadLook({ head, color }), [head, color]);
  useEffect(() => {
    let live = true;
    void loadHead().then((drawing) => {
      if (live && !drawing) noHeads();
    });
    return () => {
      live = false;
    };
  }, []);
  // A layout effect, for its clean-up: the head gets up before React takes the place away from under it.
  useLayoutEffect(() => {
    const el = rest.current?.parentElement;
    if (!el) return;
    const taken = takeSeat(el, ORB_PX[size], role, now.current);
    handle.current = taken;
    return () => {
      handle.current = null;
      taken.leave();
    };
  }, [size, role]);
  useEffect(() => handle.current?.update({ state, at }), [state, at]);

  return (
    <span ref={rest} className="cf-head-rest">
      {children ?? <span className="cf-head-dot" />}
    </span>
  );
}
