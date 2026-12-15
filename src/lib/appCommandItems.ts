/**
 * The lists `:` commands name things from — notes, hosts, flows… — read per workspace.
 *
 * `appCommands` is pure: it asks `ctx.items(list, workspaceId)` and takes `null` for "not read yet".
 * This module answers that from a short-lived cache and reads on a miss, telling whoever listens
 * (`onItemsRead`) so the suggestions can be drawn again once the names are in. `readItems` is the
 * fresh read a verb uses to resolve a typed name when it runs.
 *
 * Every read here goes through the same commands the apps use to draw their own trees: names and
 * ids only, nothing a list did not already show.
 */
import type { CmdItem } from "./appCommands";
import { notesLoadTree } from "./tauri/notesCommands";
import { diagramsLoadTree } from "./tauri/diagramsCommands";
import { designList } from "./tauri/designCommands";
import { apiListEnvironments, apiLoadTree } from "./tauri/apiCommands";
import { dbLoadTree } from "./tauri/dbCommands";
import { teamList } from "./tauri/teamCommands";
import { listDocPages, listStoryBatches, listWorkspaceAgents } from "./tauri/commands";
import { remoteLoadTree } from "./tauri/remoteCommands";
import { flowsLoadTree } from "./tauri/flowsCommands";
import { chatListConversations } from "./tauri/chatCommands";
import { isRunnableAgent } from "../state/agentsStore";
import { useVaultStore } from "../state/vaultStore";
import { listKey, useContainersStore } from "../state/containersStore";
import type { ContainerRow } from "../types/containers";

const FRESH_MS = 30_000;

type Reader = (workspaceId: string) => Promise<CmdItem[]>;

const named = <T extends { id: string; name: string }>(rows: readonly T[]): CmdItem[] => rows.map((r) => ({ id: r.id, name: r.name }));
const titled = <T extends { id: string; title: string }>(rows: readonly T[]): CmdItem[] =>
  rows.map((r) => ({ id: r.id, name: r.title || r.id }));

/** Lists read from disk. The vault and the containers are live, below: they are never cached. */
const READERS: Record<string, Reader> = {
  notes: async (ws) => titled((await notesLoadTree(ws)).notes),
  books: async (ws) => named((await notesLoadTree(ws)).books),
  diagrams: async (ws) => titled((await diagramsLoadTree(ws)).diagrams.filter((d) => d.format !== "arch")),
  arch: async (ws) => titled((await diagramsLoadTree(ws)).diagrams.filter((d) => d.format === "arch")),
  designs: async (ws) => named(await designList(ws)),
  requests: async (ws) => named((await apiLoadTree(ws)).requests),
  collections: async (ws) => named((await apiLoadTree(ws)).collections),
  environments: async (ws) => named(await apiListEnvironments(ws)),
  connections: async (ws) => named((await dbLoadTree(ws)).connections),
  consoles: async (ws) => named((await dbLoadTree(ws)).consoles),
  teams: async (ws) => named(await teamList(ws)),
  agents: async (ws) => named((await listWorkspaceAgents(ws)).filter(isRunnableAgent)),
  batches: async (ws) => titled(await listStoryBatches(ws)),
  pages: async (ws) => titled(await listDocPages(ws)),
  hosts: async (ws) => named((await remoteLoadTree(ws)).hosts),
  flows: async (ws) => named((await flowsLoadTree(ws)).flows),
  conversations: async (ws) => titled((await chatListConversations(false)).filter((c) => c.workspaceId === ws)),
};

/** The keyring's entries — only while it is open: a locked one lists nothing to name. */
function vaultItems(): CmdItem[] | null {
  const { unlocked, items } = useVaultStore.getState();
  return unlocked ? items.map((i) => ({ id: i.id, name: i.title || i.id })) : null;
}

/** The containers of the engine the app shows, as far as the app has read them. */
function containerItems(): CmdItem[] | null {
  const store = useContainersStore.getState();
  const runtime = store.nav().runtime;
  const engine = runtime === "podman" ? "podman" : "docker";
  const list = store.lists[listKey(engine, store.contextOf(engine), null, "containers")];
  if (!list) return null;
  return (list.rows as ContainerRow[]).map((c) => ({ id: c.id, name: c.name || c.id.slice(0, 12), detail: c.state }));
}

function live(list: string): CmdItem[] | null | undefined {
  if (list === "vault") return vaultItems();
  if (list === "containers") return containerItems();
  return undefined;
}

const cache = new Map<string, { at: number; items: CmdItem[] }>();
const loading = new Set<string>();
const listeners = new Set<() => void>();

const keyOf = (list: string, workspaceId: string) => `${list}:${workspaceId}`;

/** Called whenever a list arrives. Returns the unsubscribe. */
export function onItemsRead(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

async function load(list: string, workspaceId: string): Promise<CmdItem[] | null> {
  const reader = READERS[list];
  if (!reader) return null;
  const key = keyOf(list, workspaceId);
  loading.add(key);
  try {
    const items = await reader(workspaceId);
    cache.set(key, { at: Date.now(), items });
    return items;
  } catch {
    // A list that cannot be read names nothing: the command still runs on the typed name.
    cache.set(key, { at: Date.now(), items: [] });
    return [];
  } finally {
    loading.delete(key);
    listeners.forEach((l) => l());
  }
}

/** What the suggestions show right now: the cached list, or `null` while it is being read. */
export function itemsNow(list: string, workspaceId: string | null): CmdItem[] | null {
  const now = live(list);
  if (now !== undefined) return now;
  if (!workspaceId || !READERS[list]) return null;
  const key = keyOf(list, workspaceId);
  const hit = cache.get(key);
  if ((!hit || Date.now() - hit.at > FRESH_MS) && !loading.has(key)) void load(list, workspaceId);
  return hit?.items ?? null;
}

/** A fresh read, for a verb resolving the name it was given. */
export async function readItems(list: string, workspaceId: string | null): Promise<CmdItem[] | null> {
  const now = live(list);
  if (now !== undefined) return now;
  if (!workspaceId) return null;
  return load(list, workspaceId);
}

/** Forget what was read — after a write that renamed or removed something. */
export function forgetItems(): void {
  cache.clear();
}
