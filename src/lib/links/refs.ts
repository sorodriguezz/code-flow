import { LINK_KINDS, type EntityRef, type LinkKind } from "../../types/links";

/**
 * One way to name anything the app holds: `kind:id`. The kind is what comes before the FIRST
 * colon — a Jira ticket's id carries a URL, and a chat's or a branch's has colons of its own.
 * The same cases feed this and Rust (`src-tauri/src/links/ref_cases.json`).
 */

const KINDS: ReadonlySet<string> = new Set(LINK_KINDS);

export function parseRef(text: string): EntityRef | null {
  const at = text.indexOf(":");
  if (at <= 0) return null;
  const kind = text.slice(0, at);
  const id = text.slice(at + 1).trim();
  if (!KINDS.has(kind) || !id) return null;
  return { kind: kind as LinkKind, id };
}

export function formatRef(ref: EntityRef): string {
  return `${ref.kind}:${ref.id}`;
}

export const refOf = (kind: LinkKind, id: string): string => `${kind}:${id}`;

/** `ticket:<provider>:<account>:<key>` — the uid the boards already use (`lib/tickets/ticketKeys`). */
export const ticketRef = (uid: string): string => `ticket:${uid}`;

/** The first segment of a compound id and the rest: a branch's or a PR's repository and name. */
export function splitId(id: string): [string, string] {
  const at = id.indexOf(":");
  return at < 0 ? [id, ""] : [id.slice(0, at), id.slice(at + 1)];
}

/** The address that opens a thing from outside the app. */
export const deepLink = (ref: string): string => `codeflow://open?ref=${encodeURIComponent(ref)}`;
