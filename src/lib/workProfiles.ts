import {
  Boxes,
  Braces,
  Compass,
  Database,
  FlaskConical,
  LayoutTemplate,
  Network,
  PenTool,
  Server,
  SlidersHorizontal,
  type LucideIcon,
} from "lucide-react";
import type { TranslationKey } from "./i18n/translations";
import { APPS, appKey } from "./railApps";

/**
 * Work profiles: the rail arranged for a kind of work.
 *
 * A profile is two lists of rail keys and nothing else — the order the apps it shows come in, and
 * the ones it puts away. It installs nothing and removes nothing: an app a profile hides is one
 * click away under the rail's «Más», and the palette, the tray's own list and a deep link open it
 * exactly as before. So choosing one is never a decision somebody has to be careful about.
 *
 * An app a profile was written before — the next one to ship — is shown, after the ones the profile
 * names: a profile says what to put away, never what may exist.
 */

export const WORK_PROFILE_IDS = [
  "fullstack",
  "backend",
  "frontend",
  "architecture",
  "devops",
  "qa",
  "design",
  "data",
  "lead",
] as const;

export type WorkProfileId = (typeof WORK_PROFILE_IDS)[number];

/** What the rail is when it matches no profile: somebody arranged it by hand. */
export const CUSTOM_PROFILE = "custom";
export type WorkProfileChoice = WorkProfileId | typeof CUSTOM_PROFILE;

export interface WorkProfile {
  id: WorkProfileId;
  icon: LucideIcon;
  labelKey: TranslationKey;
  hintKey: TranslationKey;
  /** The apps it shows, in the order the rail gives them. */
  order: string[];
  /** The apps it puts away. */
  hidden: string[];
}

export const WORK_PROFILES: WorkProfile[] = [
  {
    id: "fullstack",
    icon: Boxes,
    labelKey: "profiles.fullstack",
    hintKey: "profiles.fullstackHint",
    order: [],
    hidden: [],
  },
  {
    id: "backend",
    icon: Server,
    labelKey: "profiles.backend",
    hintKey: "profiles.backendHint",
    order: ["api:requests", "api:database", "containers", "remote", "agents", "flows", "architecture", "notes", "chat", "vault", "toolbox"],
    hidden: ["design", "stories", "diagrams"],
  },
  {
    id: "frontend",
    icon: LayoutTemplate,
    labelKey: "profiles.frontend",
    hintKey: "profiles.frontendHint",
    order: ["design", "api:requests", "agents", "stories", "notes", "diagrams", "chat", "vault", "toolbox"],
    hidden: ["api:database", "remote", "flows", "architecture", "containers"],
  },
  {
    id: "architecture",
    icon: Network,
    labelKey: "profiles.architecture",
    hintKey: "profiles.architectureHint",
    order: ["architecture", "diagrams", "notes", "stories", "agents", "api:requests", "api:database", "containers", "chat", "vault", "toolbox"],
    hidden: ["remote", "flows", "design"],
  },
  {
    id: "devops",
    icon: Braces,
    labelKey: "profiles.devops",
    hintKey: "profiles.devopsHint",
    order: ["containers", "remote", "flows", "api:database", "api:requests", "agents", "vault", "notes", "chat", "toolbox", "architecture"],
    hidden: ["design", "stories", "diagrams"],
  },
  {
    id: "qa",
    icon: FlaskConical,
    labelKey: "profiles.qa",
    hintKey: "profiles.qaHint",
    order: ["api:requests", "stories", "agents", "api:database", "containers", "notes", "chat", "vault", "toolbox"],
    hidden: ["design", "architecture", "diagrams", "flows", "remote"],
  },
  {
    id: "design",
    icon: PenTool,
    labelKey: "profiles.design",
    hintKey: "profiles.designHint",
    order: ["design", "stories", "notes", "diagrams", "chat", "agents", "toolbox"],
    hidden: ["api:requests", "api:database", "remote", "vault", "flows", "architecture", "containers"],
  },
  {
    id: "data",
    icon: Database,
    labelKey: "profiles.data",
    hintKey: "profiles.dataHint",
    order: ["api:database", "notes", "flows", "api:requests", "remote", "containers", "agents", "chat", "vault", "toolbox"],
    hidden: ["design", "stories", "diagrams", "architecture"],
  },
  {
    id: "lead",
    icon: Compass,
    labelKey: "profiles.lead",
    hintKey: "profiles.leadHint",
    order: ["stories", "agents", "notes", "architecture", "diagrams", "chat", "api:requests", "design", "toolbox"],
    hidden: ["api:database", "remote", "vault", "flows", "containers"],
  },
];

/** What «Personalizado» is drawn with. */
export const CUSTOM_PROFILE_ICON: LucideIcon = SlidersHorizontal;

export function profileById(id: string): WorkProfile | undefined {
  return WORK_PROFILES.find((profile) => profile.id === id);
}

/** Every rail key, in the order the rail declares them. */
export function railKeys(): string[] {
  return APPS.map(appKey);
}

/**
 * The rail as two lists of keys that exist today: what shows, in order, and what is put away.
 *
 * `order` is advisory, as it is for the rail (`ordered` in `AppRail`): keys it does not mention
 * follow the ones it does in their declared order, and a key that names no app is dropped. A key in
 * `hidden` that names no app is dropped too, so neither list can grow a ghost.
 */
export function arrange(order: string[], hidden: string[]): { visible: string[]; hidden: string[] } {
  const keys = railKeys();
  const rank = new Map(order.map((key, index) => [key, index]));
  const sorted = keys.slice().sort((a, b) => (rank.get(a) ?? order.length) - (rank.get(b) ?? order.length));
  const away = new Set(hidden);
  return {
    visible: sorted.filter((key) => !away.has(key)),
    hidden: sorted.filter((key) => away.has(key)),
  };
}

/** The rail a profile gives. */
export function arrangeProfile(profile: WorkProfile): { visible: string[]; hidden: string[] } {
  return arrange(profile.order, profile.hidden);
}

const same = (a: string[], b: string[]) => a.length === b.length && a.every((key, index) => key === b[index]);

/**
 * Which profile the rail is in: the one whose rail it matches, shown apps in the same order and
 * the same apps away, or «custom» when it matches none. Decided from the rail and never stored
 * apart from it, so the name can not drift from what is on screen.
 */
export function matchProfile(order: string[], hidden: string[]): WorkProfileChoice {
  const now = arrange(order, hidden);
  const away = new Set(now.hidden);
  for (const profile of WORK_PROFILES) {
    const want = arrangeProfile(profile);
    if (same(now.visible, want.visible) && want.hidden.length === away.size && want.hidden.every((key) => away.has(key))) {
      return profile.id;
    }
  }
  return CUSTOM_PROFILE;
}
