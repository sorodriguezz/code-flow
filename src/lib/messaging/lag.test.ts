import { describe, expect, it } from "vitest";
import { MIN_GAP_MS, growthOf, isGrowing, lagText, mergeGroup, narrowGroups, ranges, readersOf, remember, stateOf, totalLag } from "./lag";
import type { MessagingConsumerGroup, MessagingPartitionLag } from "../tauri/messagingCommands";

const row = (partition: number, lag: number | null): MessagingPartitionLag => ({ partition, committed: lag === null ? null : 100, latest: lag === null ? null : 100 + lag, lag, member: null });
const group = (name: string, topics: Record<string, (number | null)[]>, over: Partial<MessagingConsumerGroup> = {}): MessagingConsumerGroup => {
  const list = Object.entries(topics).map(([topic, lags]) => {
    const partitions = lags.map((lag, index) => row(index, lag));
    const known = partitions.filter((p) => p.lag !== null);
    return { name: topic, partitions, lag: known.length ? known.reduce((sum, p) => sum + (p.lag ?? 0), 0) : null };
  });
  const known = list.filter((topic) => topic.lag !== null);
  return { name, state: "Stable", protocolType: "consumer", assignor: "range", members: [], topics: list, lag: known.length ? known.reduce((sum, topic) => sum + (topic.lag ?? 0), 0) : null, lagPartial: list.some((topic) => topic.partitions.some((p) => p.lag === null)), unread: false, problem: null, ...over };
};

describe("consumer groups", () => {
  it("lists the groups that read a topic, the furthest behind first", () => {
    const groups = [group("orders-audit", { orders: [1, 2] }), group("orders-billing", { orders: [40, 0], customers: [8] }), group("customers-mailer", { customers: [null] })];
    expect(readersOf(groups, "orders").map((reader) => [reader.group.name, reader.lag, reader.partitions.length])).toEqual([
      ["orders-billing", 40, 2],
      ["orders-audit", 3, 2],
    ]);
    // A lag that is not known goes last and stays unknown.
    expect(readersOf(groups, "customers").map((reader) => [reader.group.name, reader.lag])).toEqual([
      ["orders-billing", 8],
      ["customers-mailer", null],
    ]);
    expect(readersOf(groups, "invoices")).toEqual([]);
    expect(narrowGroups(groups, " ORDERS ").map((g) => g.name)).toEqual(["orders-audit", "orders-billing"]);
    expect(narrowGroups(groups, "")).toHaveLength(3);
  });

  it("adds up what is known and says when something is missing", () => {
    expect(totalLag([group("a", { orders: [5] }), group("b", { orders: [7] })])).toEqual({ lag: 12, partial: false });
    expect(totalLag([group("a", { orders: [5] }), group("b", { orders: [null] })])).toEqual({ lag: 5, partial: true });
    // Nothing known is not zero.
    expect(totalLag([group("b", { orders: [null] })])).toEqual({ lag: null, partial: true });
    expect(totalLag([])).toEqual({ lag: null, partial: false });
    expect([lagText(null), lagText(0)]).toEqual(["—", "0"]);
  });

  it("tells a growing lag from two readings a few seconds apart", () => {
    const first = remember({}, [group("orders-billing", { orders: [10, 50], customers: [3] })], 1_000);
    // One reading compares with nothing.
    expect(growthOf(first, "orders-billing")).toBeNull();
    expect(isGrowing(growthOf(first, "orders-billing"))).toBe(false);

    const second = remember(first, [group("orders-billing", { orders: [25, 40], customers: [3] })], 11_000);
    const growth = growthOf(second, "orders-billing");
    expect(growth).toMatchObject({ by: 5, seconds: 10 });
    expect([...(growth?.partitions ?? [])]).toEqual(["orders/0"]);
    expect([isGrowing(growth), isGrowing(growth, "orders"), isGrowing(growth, "orders", 0), isGrowing(growth, "orders", 1), isGrowing(growth, "customers")]).toEqual([true, true, true, false, false]);

    // Catching up: one partition grew, the group as a whole did not.
    const third = remember(second, [group("orders-billing", { orders: [30, 0], customers: [0] })], 21_000);
    const catching = growthOf(third, "orders-billing");
    expect([isGrowing(catching), isGrowing(catching, "orders", 0)]).toEqual([false, true]);
  });

  it("does not take a re-read a moment later for a second reading", () => {
    const first = remember({}, [group("orders-billing", { orders: [10] })], 1_000);
    const second = remember(first, [group("orders-billing", { orders: [20] })], 11_000);
    // The list lands right after the group's own refresh: what there was to compare with stays.
    const third = remember(second, [group("orders-billing", { orders: [21] })], 11_000 + MIN_GAP_MS - 1);
    expect(growthOf(third, "orders-billing")).toMatchObject({ by: 11 });
    // The very first two, too close: still nothing to compare.
    expect(growthOf(remember(first, [group("orders-billing", { orders: [11] })], 1_500), "orders-billing")).toBeNull();
    // A partition that was not known before, or is not known now, is left out rather than counted from zero.
    const appeared = remember(first, [group("orders-billing", { orders: [10, 900] })], 20_000);
    expect(growthOf(appeared, "orders-billing")).toMatchObject({ by: 0 });
    const lost = remember(first, [group("orders-billing", { orders: [null] })], 20_000);
    expect(growthOf(lost, "orders-billing")?.partitions.size).toBe(0);
    // Another group's reading does not touch this one's.
    expect(remember(second, [group("orders-audit", { orders: [1] })], 30_000)["orders-billing"]).toBe(second["orders-billing"]);
  });

  it("puts a fresh reading of one group in its place", () => {
    const list = { groups: [group("a", { orders: [1] }), group("b", { orders: [2] })], notes: ["n"], readAt: 5 };
    const fresh = { groups: [group("b", { orders: [9] })], notes: [], readAt: 9 };
    const merged = mergeGroup(list, fresh);
    expect(merged.groups.map((g) => [g.name, g.lag])).toEqual([
      ["a", 1],
      ["b", 9],
    ]);
    expect([merged.notes, merged.readAt]).toEqual([["n"], 5]);
    expect(mergeGroup(null, fresh)).toBe(fresh);
    expect(mergeGroup(list, { groups: [], notes: [], readAt: 9 })).toBe(list);
    expect(mergeGroup(list, { groups: [group("c", {})], notes: [], readAt: 9 }).groups.map((g) => g.name)).toEqual(["a", "b", "c"]);
  });

  it("says a state and an assignment plainly", () => {
    expect(stateOf("Stable")).toMatchObject({ tone: "ok", label: "messaging.groups.state.stable" });
    expect(stateOf("PreparingRebalance").tone).toBe("warn");
    expect(stateOf("Dead").tone).toBe("bad");
    // Not said by the coordinator, and one this app has never heard of.
    expect(stateOf("")).toMatchObject({ label: "messaging.groups.state.unknown" });
    expect(stateOf("Fenced")).toEqual({ tone: "neutral", label: null, raw: "Fenced" });
    expect(ranges([3, 0, 1, 2, 7])).toBe("0–3, 7");
    expect(ranges([5])).toBe("5");
    expect(ranges([1, 3, 4, 4])).toBe("1, 3–4");
    expect(ranges([])).toBe("");
  });
});
