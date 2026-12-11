/**
 * The accent's pair: the second colour of the plan-limit rings, worn by the weekly window while the
 * session wears the accent (the user, 2026-12-10: «pareja del acento… que no siempre sea de un
 * color sino que combinen»). Computed from whatever accent is in force, so the two always belong
 * together instead of one fixed second colour that matched one accent and clashed with the rest.
 *
 * Same lightness and chroma as the accent in OKLCH — one family — with the hue turned into the cool
 * band (teal → violet). Never into the yellows and reds: those are the rings' warnings, and a calm
 * weekly arc the colour of a warning would cry wolf.
 */

const COOL_FROM = 150;
const COOL_TO = 320;
/** Turns tried in order: a neighbour first, the far side of the wheel last. */
const TURNS = [70, -70, 110, -110, 150, -150];
/** A grey accent (graphite) has almost no chroma, and its pair would be the same grey: lifted to
 *  this much, so the weekly arc is still told apart from the session. */
const MIN_PAIR_CHROMA = 0.09;

function toLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function fromLinear(c: number): number {
  return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
}

/** `#rrggbb` → OKLCH (`l` 0–1, `c`, `h` in degrees). */
export function toOklch(hex: string): { l: number; c: number; h: number } {
  const n = Number.parseInt(hex.replace("#", "").slice(0, 6), 16);
  const r = toLinear((n >> 16) & 255);
  const g = toLinear((n >> 8) & 255);
  const b = toLinear(n & 255);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return { l: L, c: Math.hypot(A, B), h: ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360 };
}

function toLinearRgb(l: number, c: number, h: number): [number, number, number] {
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const L = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const M = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const S = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S,
    -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S,
    -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S,
  ];
}

const isCool = (h: number) => h >= COOL_FROM && h <= COOL_TO;

/** The pair of `accent` (`#rrggbb`), as `#rrggbb`. Not a valid hex: returned unchanged. */
export function accentPair(accent: string): string {
  if (!/^#?[0-9a-f]{6}$/i.test(accent.trim())) return accent;
  const { l, c, h } = toOklch(accent.trim());
  const hue = TURNS.map((turn) => (h + turn + 360) % 360).find(isCool) ?? (h + 180) % 360;
  // Down to the sRGB gamut by chroma alone: the hue and lightness are what make it the pair.
  let chroma = Math.max(c, MIN_PAIR_CHROMA);
  let rgb = toLinearRgb(l, chroma, hue);
  while (!rgb.every((v) => v >= -0.001 && v <= 1.001) && chroma > 0.01) {
    chroma -= 0.004;
    rgb = toLinearRgb(l, chroma, hue);
  }
  return `#${rgb
    .map((v) => Math.round(Math.min(1, Math.max(0, fromLinear(v))) * 255).toString(16).padStart(2, "0"))
    .join("")}`;
}
