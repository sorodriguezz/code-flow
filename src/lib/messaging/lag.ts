/**
 * What the window makes of a Kafka cluster's consumer groups: which ones read a topic, whether a
 * lag is growing between two readings, and how a state or an assignment is said. Pure, so it is
 * tested without a window or a broker.
 */
import type { TranslationKey } from "../i18n/translations";
import type { MessagingConsumerGroup, MessagingConsumerGroups, MessagingPartitionLag } from "../tauri/messagingCommands";

/** How often the open group is read again, and the whole list while it is on screen. */
export const GROUP_POLL_MS = 10_000;
export const LIST_POLL_MS = 30_000;
/** Two readings closer than this say nothing about a trend: the second replaces the first. */
export const MIN_GAP_MS = 3_000;

/** The groups whose name matches what was typed. */
export function narrowGroups(groups: MessagingConsumerGroup[], query: string): MessagingConsumerGroup[] {
  const needle = query.trim().toLowerCase();
  return needle ? groups.filter((group) => group.name.toLowerCase().includes(needle)) : groups;
}

export interface TopicReader {
  group: MessagingConsumerGroup;
  /** The group's lag on this topic alone. */
  lag: number | null;
  partitions: MessagingPartitionLag[];
}

/** The groups that read `topic`, the furthest behind first. */
export function readersOf(groups: MessagingConsumerGroup[], topic: string): TopicReader[] {
  const readers: TopicReader[] = [];
  for (const group of groups) {
    const found = group.topics.find((candidate) => candidate.name === topic);
    if (found) readers.push({ group, lag: found.lag, partitions: found.partitions });
  }
  return readers.sort((a, b) => (b.lag ?? -1) - (a.lag ?? -1) || a.group.name.localeCompare(b.group.name));
}

/** The lag of several groups together; `null` when none is known. */
export function totalLag(groups: MessagingConsumerGroup[]): { lag: number | null; partial: boolean } {
  const known = groups.filter((group) => group.lag !== null);
  return { lag: known.length ? known.reduce((sum, group) => sum + (group.lag ?? 0), 0) : null, partial: groups.some((group) => group.lagPartial || group.lag === null) };
}

/** A fresh reading of one group put in its place in the list; a group the list did not have is added. */
export function mergeGroup(list: MessagingConsumerGroups | null, one: MessagingConsumerGroups): MessagingConsumerGroups {
  const fresh = one.groups[0];
  if (!list) return one;
  if (!fresh) return list;
  const has = list.groups.some((group) => group.name === fresh.name);
  return { ...list, groups: has ? list.groups.map((group) => (group.name === fresh.name ? fresh : group)) : [...list.groups, fresh] };
}

// ---------------------------------------------------------------------------------------- Trend

interface Sample {
  at: number;
  /** `topic/partition` → lag, for the partitions whose lag was known. */
  lag: Record<string, number>;
}

/** Per group, its last reading and the one before. */
export type LagHistory = Record<string, { before: Sample | null; now: Sample }>;

const partitionKey = (topic: string, partition: number) => `${topic}/${partition}`;

function sampleOf(group: MessagingConsumerGroup, at: number): Sample {
  const lag: Record<string, number> = {};
  for (const topic of group.topics) for (const row of topic.partitions) if (row.lag !== null) lag[partitionKey(topic.name, row.partition)] = row.lag;
  return { at, lag };
}

/**
 * The history after a new reading of `groups` taken at `at`. A group read again too soon keeps the
 * reading before it, so a list refresh that lands right after the open group's own does not erase
 * what there was to compare with.
 */
export function remember(history: LagHistory, groups: MessagingConsumerGroup[], at: number): LagHistory {
  const next: LagHistory = { ...history };
  for (const group of groups) {
    const had = history[group.name];
    const now = sampleOf(group, at);
    if (!had) next[group.name] = { before: null, now };
    else if (at - had.now.at < MIN_GAP_MS) next[group.name] = { before: had.before, now };
    else next[group.name] = { before: had.now, now };
  }
  return next;
}

export interface Growth {
  /** `topic/partition` of every partition whose lag is bigger than in the reading before. */
  partitions: Set<string>;
  /** How much the lag grew over the partitions known in both readings; 0 or less is not growing. */
  by: number;
  /** Seconds between the two readings. */
  seconds: number;
}

/** Whether a group's lag grew between its last two readings. `null` with fewer than two. */
export function growthOf(history: LagHistory, group: string): Growth | null {
  const had = history[group];
  if (!had?.before) return null;
  const partitions = new Set<string>();
  let by = 0;
  for (const [key, lag] of Object.entries(had.now.lag)) {
    const before = had.before.lag[key];
    if (before === undefined) continue;
    by += lag - before;
    if (lag > before) partitions.add(key);
  }
  return { partitions, by, seconds: Math.max(1, Math.round((had.now.at - had.before.at) / 1000)) };
}

export function isGrowing(growth: Growth | null, topic?: string, partition?: number): boolean {
  if (!growth) return false;
  if (topic === undefined) return growth.by > 0;
  if (partition !== undefined) return growth.partitions.has(partitionKey(topic, partition));
  return [...growth.partitions].some((key) => key.startsWith(`${topic}/`));
}

// --------------------------------------------------------------------------------------- Saying

/** A subset of the chips' tones, named here so this file needs nothing of the window's. */
export type StateTone = "neutral" | "ok" | "warn" | "bad";

const STATES: Record<string, { tone: StateTone; label: TranslationKey }> = {
  Stable: { tone: "ok", label: "messaging.groups.state.stable" },
  Empty: { tone: "neutral", label: "messaging.groups.state.empty" },
  Dead: { tone: "bad", label: "messaging.groups.state.dead" },
  PreparingRebalance: { tone: "warn", label: "messaging.groups.state.preparing" },
  CompletingRebalance: { tone: "warn", label: "messaging.groups.state.completing" },
  Assigning: { tone: "warn", label: "messaging.groups.state.assigning" },
  Reconciling: { tone: "warn", label: "messaging.groups.state.reconciling" },
};

/** How a group's state is shown. A state this does not know is shown as the broker wrote it. */
export function stateOf(state: string): { tone: StateTone; label: TranslationKey | null; raw: string } {
  if (!state) return { tone: "neutral", label: "messaging.groups.state.unknown", raw: "" };
  const known = STATES[state];
  return known ? { ...known, raw: state } : { tone: "neutral", label: null, raw: state };
}

/** Partition numbers as they are read: `0–3, 7`. */
export function ranges(partitions: number[]): string {
  const sorted = [...new Set(partitions)].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i];
    while (i + 1 < sorted.length && sorted[i + 1] === sorted[i] + 1) i++;
    parts.push(sorted[i] === start ? String(start) : `${start}–${sorted[i]}`);
  }
  return parts.join(", ");
}

/** A lag as it is written: its number, or a dash for one that is not known — never a zero. */
export function lagText(lag: number | null): string {
  return lag === null ? "—" : lag.toLocaleString();
}
