/**
 * What a drawn page is made of, as numbers two pages can be compared by: the text on it and how it
 * is set, the colours and how often each is used, the typefaces, the corner radii, the controls and
 * their sizes. «Comparar con lo construido» runs it twice — on a designed screen and on the real
 * page built from it — and `design::compare` (Rust) reads one answer against the other.
 *
 * It measures what the browser drew, not what the stylesheet says: a colour written as `oklch()`,
 * a token three variables deep and a utility class all come out as the same sRGB bytes.
 *
 * Self-contained on purpose (no imports, no closures over this module), like `layoutCheck`: its
 * source is sent to a headless browser as it is. Mirrors `design::compare::Profile`.
 */

export interface PageText {
  text: string;
  size: number;
  weight: number;
  color: string;
  font: string;
}

export interface PageControl {
  text: string;
  kind: "button" | "link" | "input";
  w: number;
  h: number;
  radius: number;
  fill: string;
  color: string;
}

export interface PageProfile {
  width: number;
  height: number;
  scrollWidth: number;
  background: string;
  /** Text colours, `#rrggbb` → how many texts. */
  colors: Record<string, number>;
  /** Background colours → how many boxes. */
  fills: Record<string, number>;
  /** First family of each text → how many texts. */
  fonts: Record<string, number>;
  /** Font sizes in px → how many texts. */
  sizes: Record<string, number>;
  /** Corner radii in px → how many boxes that draw a corner. */
  radii: Record<string, number>;
  texts: PageText[];
  controls: PageControl[];
}

export function pageProfile(root: Element | null): PageProfile {
  const doc = root?.ownerDocument ?? document;
  const view = doc.defaultView ?? window;
  const profile: PageProfile = {
    width: view.innerWidth,
    height: doc.documentElement.scrollHeight,
    scrollWidth: doc.documentElement.scrollWidth,
    background: "#ffffff",
    colors: {},
    fills: {},
    fonts: {},
    sizes: {},
    radii: {},
    texts: [],
    controls: [],
  };
  if (!root) return profile;

  // Any CSS colour as the bytes the browser paints: one pixel filled and read back. `""` for a
  // colour that is not there (transparent, or nearly).
  const canvas = doc.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const known: Record<string, string> = {};
  const hex = (css: string): string => {
    if (!css || css === "transparent" || css === "rgba(0, 0, 0, 0)") return "";
    if (css in known) return known[css];
    let out = "";
    if (ctx) {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = "#000";
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
      if (a >= 13) {
        // Un-premultiplied by the read; a translucent colour is compared by its own hue.
        out = `#${[r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
      }
    }
    known[css] = out;
    return out;
  };
  const bump = (map: Record<string, number>, key: string) => {
    if (key) map[key] = (map[key] ?? 0) + 1;
  };
  const tidy = (text: string) => text.replace(/\s+/g, " ").trim();
  const ownText = (el: Element): string =>
    tidy(
      Array.from(el.childNodes)
        .filter((n) => n.nodeType === 3)
        .map((n) => n.textContent ?? "")
        .join(" "),
    );
  const family = (css: string) => (css.split(",")[0] ?? "").replace(/["']/g, "").trim().toLowerCase();
  const weightOf = (css: string) => (css === "bold" ? 700 : css === "normal" ? 400 : Number.parseInt(css, 10) || 400);

  // The page's own ground: the first painted background from the root outwards.
  for (let el: Element | null = root; el; el = el.parentElement) {
    const fill = hex(view.getComputedStyle(el).backgroundColor);
    if (fill) {
      profile.background = fill;
      break;
    }
  }

  const SKIP = new Set(["script", "style", "noscript", "template", "head", "meta", "link", "title"]);
  const elements = [root, ...Array.from(root.querySelectorAll("*"))];
  for (const el of elements) {
    const tag = el.tagName.toLowerCase();
    if (SKIP.has(tag)) continue;
    const cs = view.getComputedStyle(el);
    const box = el.getBoundingClientRect();
    if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0 || box.width === 0 || box.height === 0) continue;

    const fill = hex(cs.backgroundColor);
    if (el !== root) bump(profile.fills, fill);
    const radius = Number.parseFloat(cs.borderTopLeftRadius) || 0;
    const bordered = (Number.parseFloat(cs.borderTopWidth) || 0) > 0 && cs.borderTopStyle !== "none";
    // A circle is a shape, not a corner: an avatar's 9999px would become the page's radius.
    if (radius > 0 && radius < Math.min(box.width, box.height) / 2 - 0.5 && (fill || bordered)) bump(profile.radii, String(Math.round(radius)));

    const text = ownText(el);
    const color = hex(cs.color);
    const size = Number.parseFloat(cs.fontSize) || 0;
    if (text && size > 0) {
      bump(profile.colors, color);
      bump(profile.fonts, family(cs.fontFamily));
      bump(profile.sizes, String(Math.round(size)));
      if (profile.texts.length < 400) {
        profile.texts.push({ text: text.slice(0, 120), size: Math.round(size * 10) / 10, weight: weightOf(cs.fontWeight), color, font: family(cs.fontFamily) });
      }
    }

    const role = el.getAttribute("role");
    const field = tag === "input" || tag === "select" || tag === "textarea";
    const link = tag === "a" && el.hasAttribute("href");
    // What reads as a button without being one: a pointer cursor of its own, not its parent's.
    const pressable = cs.cursor === "pointer" && (!el.parentElement || view.getComputedStyle(el.parentElement).cursor !== "pointer");
    const button = tag === "button" || role === "button" || (!field && !link && pressable && Boolean(text));
    if ((button || link || field) && profile.controls.length < 160) {
      const input = el as HTMLInputElement;
      const label = field
        ? tidy(input.placeholder || el.getAttribute("aria-label") || el.getAttribute("name") || "")
        : tidy((el as HTMLElement).innerText || el.getAttribute("aria-label") || "");
      if (!(field && input.type === "hidden")) {
        profile.controls.push({
          text: label.slice(0, 80),
          kind: field ? "input" : link ? "link" : "button",
          w: Math.round(box.width),
          h: Math.round(box.height),
          radius: Math.round(radius),
          fill,
          color,
        });
      }
    }
  }
  return profile;
}
