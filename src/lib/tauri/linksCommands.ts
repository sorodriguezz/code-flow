import { invoke } from "./invoke";
import type { LinkCard, LinkHint, LinkKind, LinkNeighbor, LinkThread, StoredLink } from "../../types/links";

/** «Hilo» — mirrors `commands::links_cmd`. These read as the person at the app. */

/** What `target` is tied to, one step out. */
export const linksList = (target: string, workspaceId: string | null) =>
  invoke<LinkNeighbor[]>("links_list", { target, workspaceId });
/** The walk from `target`; null when it is not there. */
export const linksThread = (target: string, workspaceId: string | null) =>
  invoke<LinkThread | null>("links_thread_view", { target, workspaceId });
/** The cards of `targets`, in that order; one that is not there is left out. */
export const linksDescribe = (targets: string[], workspaceId: string | null) =>
  invoke<LinkCard[]>("links_describe", { targets, workspaceId });
/** Things whose name contains `query`; an empty query lists what was touched last. */
export const linksSearch = (query: string, kinds: LinkKind[] | null, workspaceId: string | null) =>
  invoke<LinkCard[]>("links_search", { query, kinds, workspaceId });
export const linksAdd = (a: string, b: string, workspaceId: string, opts: { note?: string; aHint?: LinkHint; bHint?: LinkHint } = {}) =>
  invoke<StoredLink>("links_add", { a, b, workspaceId, note: opts.note ?? null, aHint: opts.aHint ?? null, bHint: opts.bHint ?? null });
/** Hides a link the app made on its own, and keeps it from coming back. */
export const linksDismiss = (id: string) => invoke<void>("links_dismiss", { id });
export const linksRemove = (id: string) => invoke<void>("links_remove", { id });
/** The reference a `codeflow://open` link named, once; null when none is waiting. */
export const linksTakeOpenLink = () => invoke<string | null>("links_take_open_link");
/** `target` in whichever of this person's workspaces holds it; null when it is nowhere. */
export const linksLocate = (target: string) => invoke<LinkCard | null>("links_locate", { target });
