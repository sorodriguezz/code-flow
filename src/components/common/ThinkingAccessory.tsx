import { useLayoutEffect, useId, useRef, type ReactElement } from "react";
import { ACCESSORY, placement, type Accessory } from "../../lib/thinking/accessories";
import { register } from "../../lib/thinking/ticker";
import type { ThinkingDesign } from "../../lib/thinkingDesigns";
import "./ThinkingAccessory.css";

const VIEW_BOX = "0 0 64 64";
const PAPER = "#f1effb";
const EDGE = "#aaaecb";
const INK = "#50559e";
const COVER = "#8264cd";
const RIBBON = "#f36d9f";
const STEEL = "#a8b2cb";
const SLATE = "#343954";
const LIGHT = "#81efff";
const AMBER = "#ffcf64";
const MINT = "#45daab";
const ALERT = "#fa637b";
const SHADOW = "#090a203d";
const BULB_DESIGN = "bulb";
const OWN_BULB_RAYS = "translate(32 28) scale(2)";
const RAYS = <path className="cf-idea-rays" stroke={AMBER} strokeWidth="1.4" d="M-8 0h-2M-6-6l-1.6-1.6M0-8v-2M6-6l1.6-1.6M8 0h2" />;
const LIGHT_BULB = (
  <g className="cf-idea">
    {RAYS}
    <path fill={AMBER} d="M-2.6 6C-2.6 3-5.5 3-5.5-.8a5.5 5.5 0 1 1 11 0C5.5 3 2.6 3 2.6 6Z" />
    <path d="M-3.5-1Q-3.3-3.5-1-4M-2 0l2 2 2-2" stroke="#fff9d9" strokeWidth="1.15" />
    <path d="M-2 6H2M-1.4 8h2.8" stroke={STEEL} strokeWidth="1.6" />
  </g>
);

const BOOK = (
  <>
    <path fill={COVER} d="M-19-1Q-8-3 0 1Q8-3 19-1L22 13Q9 12 0 16Q-9 12-22 13Z" />
    <path fill={EDGE} d="M-18-2Q-8-4 0 0Q8-4 18-2L20.5 11.5Q9 11 0 14.5Q-9 11-20.5 11.5Z" />
    <path fill={PAPER} d="M-18-3Q-8-4 0 0Q8-4 18-3L20 10Q9 9 0 13Q-9 9-20 10Z" />
    <path stroke={STEEL} d="M-15 0Q-9 0-3 2M-16 3Q-9 3-3 5M-16 6Q-9 6-6 7M3 2Q9 0 15 0M3 5Q9 3 16 3M3 8Q9 6 14 6" />
    <g className="cf-book-page">
      <path fill="#fffcf8" stroke="#cfcfe7" strokeWidth=".4" d="M0 0Q8-5 18-3L20 10Q9 9 0 13Z" />
      <path stroke={STEEL} d="M3 2Q9 0 15 0M3 5Q9 3 16 3M3 8Q9 6 12 6" />
    </g>
    <path stroke={EDGE} d="M0 0V13" />
    <path fill={RIBBON} d="M1 12l3-1v6l-1.5-1L1 17Z" />
  </>
);

const LAPTOP = (
  <>
    <g className="cf-laptop-screen">
      <rect x="-16" y="-10" width="32" height="18" rx="2" fill={SLATE} stroke={STEEL} />
      <rect x="-14.5" y="-8.5" width="29" height="15" rx="1" fill="#18233d" />
      <path stroke="#c4a1ff" strokeWidth="1.5" d="M-11-5h8M-8-2h4M-11 4h5" />
      <path className="cf-code-lines" pathLength="1" stroke={LIGHT} strokeWidth="1.5" d="M0-5h6M-1-2h10M-8 1h11M-3 4h8" />
    </g>
    <path fill={STEEL} d="M-16 7h32l5 6q0 1.5-2 1.5h-38q-2 0-2-1.5Z" />
    <path stroke={SLATE} strokeDasharray="2 1" strokeWidth="1.2" d="M-14 9h29M-15 11h30" />
    <path className="cf-key-light" stroke={LIGHT} strokeWidth="1.4" d="M-10 9h2" />
    <path stroke={SLATE} d="M-4 13h8" />
  </>
);

const MIC = (
  <>
    <ellipse cy="12" rx="7" ry="1.7" fill={SLATE} stroke={STEEL} />
    <path d="M0 11V6M-6-2v2a6 6 0 0 0 12 0v-2" stroke={STEEL} strokeWidth="1.65" />
    <rect x="-4" y="-11" width="8" height="15" rx="4" fill={SLATE} stroke={STEEL} />
    <path stroke={STEEL} d="M-2-8h4M-2.5-5.5h5M-2.5-3h5" />
    <circle cy="1" r="1.2" fill={LIGHT} />
    <path className="cf-mic-waves" d="M8-6v4M11-9V1M14-7v6" stroke={LIGHT} strokeWidth="1.6" />
  </>
);

const HEADPHONES = (
  <>
    <path stroke={SLATE} strokeWidth="4" d="M-18 1C-21-27 21-27 18 1" />
    <path stroke="#b9b1eb" strokeWidth="1.7" d="M-18 1C-21-27 21-27 18 1" />
    <path stroke={SLATE} strokeWidth="8" d="M-18-1v7M18-1v7" />
    <path stroke={COVER} strokeWidth="5" d="M-19-1v7M19-1v7" />
    <path stroke={LIGHT} strokeWidth="1.6" d="M-20 1v3M20 1v3" />
    <path className="cf-ear-waves" stroke={LIGHT} strokeWidth="1.4" d="M-25-2q-3 4 0 8M25-2q3 4 0 8" />
  </>
);

const PILLOW = (
  <>
    <g className="cf-pillow">
      <path fill="#7963bd" d="M-19 2Q-22-1-16 0Q0-3 16 0Q22-1 19 2Q22 7 19 10Q22 14 16 13Q0 16-16 13Q-22 14-19 10Q-22 7-19 2Z" />
      <path fill="#bfb4f3" d="M-19 2Q-22-1-16 0Q0-3 16 0Q22-1 19 2Q22 6 19 9Q22 12 16 11Q0 14-16 11Q-22 12-19 9Q-22 6-19 2Z" />
      <path stroke="#e5deff" d="M-16 2Q0-1 16 2M-17 9Q0 12 17 9" />
      <path stroke="#8b79ce" d="M-18 1l3 3M18 1l-3 3M-18 10l3-2M18 10l-3-2" />
    </g>
    <path className="cf-sleep-sign" stroke="#baa6fc" strokeWidth="1.7" d="M15-13h5l-5 5h5M19-21h6l-6 6h6" />
  </>
);

const STAMP = (
  <>
    <path fill={PAPER} stroke={EDGE} d="M-14 1h28l3 12h-34Z" />
    <path stroke={EDGE} d="M-12 5h4M-12 8h3" />
    <g className="cf-imprint">
      <ellipse cy="7" rx="7" ry="4.8" stroke="#269870" />
      <path d="M-3 7l2 2 4-4" stroke="#188361" strokeWidth="1.9" />
      <path stroke={MINT} strokeWidth="1.8" d="M-16-2l-3-3M16-2l3-3M-11-6l-1-4M11-6l1-4" />
    </g>
    <g className="cf-stamp">
      <path fill="#c35065" d="M-3-6a5.2 5.2 0 1 1 6 0v5h-6Z" />
      <path d="M-3-11q0-2 2-2" stroke="#ffd0be" strokeWidth="1.2" />
      <path d="M-3-4h6" stroke={AMBER} strokeWidth="1.5" />
      <rect x="-7" y="-2" width="14" height="4" rx="1.6" fill="#813858" />
      <path d="M-6-1h12" stroke="#d98282" />
    </g>
  </>
);

const DOCUMENT = (
  <g transform="rotate(-7)">
    <path fill={PAPER} stroke={EDGE} d="M-12-6H5l6 6v14h-23Z" />
    <path fill={EDGE} d="M5-6v6h6Z" />
    <path stroke={STEEL} d="M-9-2h5M-9 2H7M-9 6H5M-9 10H3" />
    <path className="cf-paper-tear" pathLength="1" stroke="#ba4a68" strokeWidth="1.4" d="M0-6L-3 0l3 3-3 4 2 2-2 5" />
    <g className="cf-alert">
      <circle cx="11" cy="8" r="6" fill={ALERT} />
      <path d="M11 4.8V8.4M11 11v.1" stroke="white" strokeWidth="1.8" />
    </g>
  </g>
);

const ART: Record<Exclude<Accessory, typeof ACCESSORY.write>, ReactElement> = {
  bulb: LIGHT_BULB,
  book: BOOK,
  laptop: LAPTOP,
  microphone: MIC,
  headphones: HEADPHONES,
  pillow: PILLOW,
  stamp: STAMP,
  document: DOCUMENT,
};

const COILS = ["M-17 1h4", "M-18 4h4", "M-19 7h4", "M-20 10h4", "M-21 13h4"];
const INK_LINES = [
  "M-10 4q1-2 2-1t2 0q1-2 2 0t3-.5q1-1 2 0t3 0q1-2 2 0t4 0",
  "M-10 7.5q2-2 3-1t2 .3q1-2 2 0t3-.2q2-2 3 0t2 0q1-1.5 2 0t4 0",
  "M-10 11q1-2 2-1t3-.2q1-1 2 0t3 0q1-1.5 2 0t3 0",
];
const PENCIL = (
  <g>
    <ellipse cx="3" cy=".35" rx="4" ry=".5" fill={SHADOW} />
    <g transform="rotate(48)">
      <path d="M-1.6-4V-19h3.2v15L0 0Z" fill="#e19731" stroke="#995a26" strokeWidth=".25" />
      <path d="M-.75-17V-4" stroke="#ffe895" strokeWidth="1.35" />
      <path d="M-1.6-4L0 0l1.6-4Z" fill="#edc597" />
      <path d="M-.6-1.5L0 0l.6-1.5Z" fill={SLATE} />
      <rect x="-1.6" y="-21" width="3.2" height="3" rx=".7" fill={RIBBON} />
      <path d="M-1.6-18h3.2" stroke={STEEL} strokeWidth="2.3" strokeLinecap="butt" />
      <path d="M-1.6-18h3.2" stroke={PAPER} strokeWidth=".55" strokeLinecap="butt" />
    </g>
  </g>
);

const LINE_SECONDS = 1.6;
const CONTACT = .82;
const LIFT = 4;
const REST_SECONDS = 2.4;
const ONE = 1;
const ZERO = 0;
const LINE_SELECTOR = "path";
const TRANSFORM = "transform";
const PEN_START = "translate(-10 4)";

function Notebook() {
  const paperId = useId();
  const ink = useRef<SVGGElement>(null);
  const pencil = useRef<SVGGElement>(null);
  useLayoutEffect(() => {
    const group = ink.current;
    const tip = pencil.current;
    if (!group || !tip) return;
    const paths = group.querySelectorAll(LINE_SELECTOR);
    const lines = Array.from(paths, (path) => ({ path, length: path.getTotalLength() }));
    const duration = LINE_SECONDS * lines.length;
    let elapsed = ZERO;
    const draw = (seconds: number) => {
      const at = seconds / LINE_SECONDS;
      const index = Math.floor(at);
      const local = at - index;
      const progress = Math.min(ONE, local / CONTACT);
      const lift = Math.max(ZERO, (local - CONTACT) / (ONE - CONTACT));
      const { path, length } = lines[index];
      const point = path.getPointAtLength(length * progress);
      const next = lines[(index + ONE) % lines.length].path.getPointAtLength(ZERO);
      const x = point.x + (next.x - point.x) * lift;
      const y = point.y + (next.y - point.y) * lift - LIFT * Math.sin(Math.PI * lift);
      tip.setAttribute(TRANSFORM, `translate(${x} ${y})`);
      lines.forEach((line, row) => {
        const filled = row < index ? ONE : row === index ? progress : ZERO;
        line.path.style.strokeDashoffset = String(ONE - filled);
      });
    };
    return register(group, {
      still: () => draw(REST_SECONDS),
      tick: (dt) => {
        elapsed = (elapsed + dt) % duration;
        draw(elapsed);
      },
      setActivity() {},
    });
  }, []);
  return (
    <>
      <defs>
        <linearGradient id={paperId} x2=".6" y2="1">
          <stop stopColor="#fffef9" />
          <stop offset="1" stopColor="#d6d9f0" />
        </linearGradient>
      </defs>
      <path fill={COVER} d="M-16-1h32l5 15q0 2-2 2h-38q-2 0-2-2Z" />
      <path fill={EDGE} d="M-15 0h30l4 13v1h-38v-1Z" />
      <path fill={`url(#${paperId})`} d="M-15 0h30l4 13h-38Z" />
      <path d="M11 13v5l1.7-1.3 1.7 1.3v-5Z" fill={RIBBON} />
      <g className="cf-paper-detail">
        <path d="M-12 1l-2 11" stroke="#e5a4bc" strokeWidth=".45" />
        <path d="M-12 4.4h26M-13 8h28M-14 11.5h30" stroke="#aabbdc" strokeWidth=".4" />
        {COILS.map((d) => <path key={d} d={d} stroke={SLATE} strokeWidth="1.6" />)}
        {COILS.map((d) => <path key={d} d={d} stroke={STEEL} strokeWidth=".8" />)}
      </g>
      <g ref={ink} stroke={INK} strokeWidth=".82" strokeDasharray="1">
        {INK_LINES.map((d) => <path key={d} pathLength="1" d={d} />)}
      </g>
      <g ref={pencil} transform={PEN_START}>{PENCIL}</g>
    </>
  );
}

interface AccessoryProps {
  design: ThinkingDesign;
  accessory: Accessory;
}

export function ThinkingAccessory({ design, accessory }: AccessoryProps) {
  const transform = placement(design, accessory);
  const ownBulb = design === BULB_DESIGN && accessory === ACCESSORY.think;
  const art = accessory === ACCESSORY.write ? <Notebook /> : ART[accessory];
  return (
    <svg className="cf-accessory" viewBox={VIEW_BOX} fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {ownBulb ? <g transform={OWN_BULB_RAYS}>{RAYS}</g> : <g transform={transform}>{art}</g>}
    </svg>
  );
}
