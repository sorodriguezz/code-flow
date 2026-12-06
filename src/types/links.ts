/** «Hilo» — mirrors `src-tauri/src/links`. A reference is written `kind:id`. */

export const LINK_KINDS = [
  "note",
  "meeting",
  "story",
  "ticket",
  "backlog",
  "design",
  "diagram",
  "doc",
  "task",
  "chain",
  "team_run",
  "sandbox",
  "chat",
  "artifact",
  "review",
  "branch",
  "pr",
  "check",
  "repo",
  "commit",
  "pipeline_run",
  "api_collection",
  "api_request",
  "db_connection",
  "flow",
] as const;
export type LinkKind = (typeof LINK_KINDS)[number];

/** Where a thing sits on the way from an idea to shipped code, in the order the panel lists them. */
export const LINK_STAGES = ["origin", "requirement", "design", "code", "verification", "docs", "talk"] as const;
export type LinkStage = (typeof LINK_STAGES)[number];

export interface EntityRef {
  kind: LinkKind;
  id: string;
}

/** What a reference reads as, for whoever is looking. */
export interface LinkCard {
  /** `kind:id`. */
  ref: string;
  kind: LinkKind;
  stage: LinkStage;
  title: string;
  subtitle: string;
  state: string;
  workspaceId: string | null;
  projectId: string | null;
  /** For what lives outside the app: where a browser opens it. */
  url: string;
  /** What opening it takes beyond the id: a story's batch, a meeting's note, a diagram's format. */
  nav: Record<string, unknown>;
}

export type LinkRel = "related" | "mentions" | "produced" | "derived";
export type LinkOrigin = "manual" | "auto" | "ai" | "derived";

/** One thing tied to another, one step out. */
export interface LinkNeighbor {
  card: LinkCard;
  /** The stored link, when this is one; a link another feature keeps has none. */
  linkId: string | null;
  rel: LinkRel;
  /** For a derived link, the record that holds it (`ticket_branch`, `meeting_note`…). */
  via: string;
  origin: LinkOrigin;
  note: string;
  /** Whether the thing asked about is the link's first end (the chat that cites). */
  outgoing: boolean;
}

export interface LinkThreadNode {
  card: LinkCard;
  /** Steps from the start: 1 is tied to it directly. */
  depth: number;
  /** The reference it was reached from. */
  from: string;
  rel: LinkRel;
  via: string;
}

export interface LinkThread {
  root: LinkCard;
  nodes: LinkThreadNode[];
  truncated: boolean;
}

export interface StoredLink {
  id: string;
  workspaceId: string;
  a: string;
  b: string;
  rel: LinkRel;
  origin: LinkOrigin;
  status: "linked" | "dismissed";
  note: string;
  createdAt: string;
}

/** What a ticket, a branch or a pull request is called, from the screen that links it. */
export interface LinkHint {
  title: string;
  url: string;
}
