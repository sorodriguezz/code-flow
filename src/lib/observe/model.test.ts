import { describe, expect, it } from "vitest";
import { clock, formatDuration, formatValue, guessService, lastValue, logMillis, nearestIndex, rangeLabel, runbook, seriesColor, seriesName, slotsOf, sourceFor, stretches, ticks, waterfall } from "./model";
import type { ObserveSource, ObserveTrace } from "../tauri/observeCommands";

const source = (id: string, kind: ObserveSource["kind"]): ObserveSource => ({ id, workspaceId: "w", name: id, kind, spec: { url: "", auth: "", user: "", tenant: "", aiAccess: "" } });

describe("observe model", () => {
  it("asks each signal to a source of its kind, the picked one while it is there", () => {
    const sources = [source("p", "prometheus"), source("t", "tempo"), source("j", "jaeger")];
    expect(sourceFor(sources, "metrics")?.id).toBe("p");
    expect(sourceFor(sources, "traces")?.id).toBe("t");
    expect(sourceFor(sources, "traces", "j")?.id).toBe("j");
    // A picked source that was removed, or one of another signal, falls back to the first.
    expect(sourceFor(sources, "traces", "p")?.id).toBe("t");
    expect(sourceFor(sources, "logs")).toBeNull();
  });

  it("finds the service a container is under what Compose and Kubernetes add to its name", () => {
    const services = ["orders", "orders-worker", "db", "payments"];
    expect(guessService("Orders", services)).toBe("orders");
    expect(guessService("shop-orders-1", services)).toBe("orders");
    // The longest name that fits: the worker is not the API.
    expect(guessService("shop-orders-worker-1", services)).toBe("orders-worker");
    expect(guessService("payments-7d9f8b6c5-x2x", services)).toBe("payments");
    expect(guessService("reorders", services)).toBeNull();
    // Two letters are part of too many names to mean anything.
    expect(guessService("shop-db-1", services)).toBeNull();
    expect(guessService("", services)).toBeNull();
  });

  it("writes a value in the unit that reads best", () => {
    expect(formatValue(12.44, "rps", "en")).toBe("12.4 /s");
    expect(formatValue(0.5, "rps", "en")).toBe("0.5 /s");
    expect(formatValue(25_000, "rps", "en")).toBe("25K /s");
    expect(formatValue(0.025, "ratio", "en")).toBe("2.5 %");
    expect(formatValue(0.0004, "ratio", "en")).toBe("0.04 %");
    expect(formatValue(Number.NaN, "ratio", "en")).toBe("—");
    expect(formatDuration(0.25, "en")).toBe("250 µs");
    expect(formatDuration(12.34, "en")).toBe("12.3 ms");
    expect(formatDuration(450, "en")).toBe("450 ms");
    expect(formatDuration(1234, "en")).toBe("1.23 s");
    expect(formatDuration(90_000, "en")).toBe("1.5 min");
    expect([15, 60, 360, 1440, 10080].map(rangeLabel)).toEqual(["15 min", "1 h", "6 h", "1 d", "7 d"]);
  });

  it("scales a chart on round numbers from zero", () => {
    expect(ticks(7.3)).toEqual([0, 2, 4, 6, 8]);
    expect(ticks(0.26)).toEqual([0, 0.1, 0.2, 0.3]);
    expect(ticks(100)).toEqual([0, 25, 50, 75, 100]);
    expect(ticks(0)).toEqual([0, 1]);
    expect(ticks(Number.NaN)).toEqual([0, 1]);
    // Never short of the value it has to hold.
    for (const max of [0.0007, 3, 41, 999, 12_345]) expect(ticks(max).slice(-1)[0]).toBeGreaterThanOrEqual(max);
  });

  it("reads a series: its name, its nearest point, and where it was not measured", () => {
    expect(seriesName({ __name__: "up", job: "api", code: "500" })).toBe('job="api", code="500"');
    expect(seriesName({ __name__: "up" })).toBe("up");
    expect(seriesName({})).toBe("");
    const points: [number, number][] = [[0, 1], [15, 2], [30, 3], [45, 4]];
    expect([-5, 7, 8, 29, 100].map((at) => nearestIndex(points, at))).toEqual([0, 0, 1, 2, 3]);
    expect(nearestIndex([], 3)).toBe(-1);
    // Fifteen seconds apart, then nothing for two minutes: two stretches, not a line across.
    const broken: [number, number][] = [[0, 1], [15, 1], [30, 1], [150, 1], [165, 1]];
    expect(stretches(broken).map((stretch) => stretch.length)).toEqual([3, 2]);
    expect(stretches(points)).toHaveLength(1);
    expect(stretches([])).toEqual([]);
    expect(lastValue([{ labels: {}, points }])).toBe(4);
    expect(lastValue([])).toBeNull();
    expect(logMillis("1764892800123456789")).toBe(1764892800123);
    expect(clock(1764892800, 60, "en-GB")).toMatch(/^\d{2}:\d{2}$/);
    expect(clock(1764892800, 10080, "en-GB")).toMatch(/^\d{2}\/\d{2} \d{2}:\d{2}$/);
  });

  it("gives a colour to a name, not to its place, and a shared one past the eighth", () => {
    const names = ["a", "b", "a", ...Array.from({ length: 9 }, (_, i) => `s${i}`)];
    const slots = slotsOf(names);
    expect([slots.get("a"), slots.get("b"), slots.get("s0"), slots.get("s5"), slots.get("s6"), slots.get("s8")]).toEqual([0, 1, 2, 7, 8, 8]);
    expect(seriesColor(0)).toBe("var(--cf-series-1)");
    expect(seriesColor(8)).toBe("var(--cf-text-faint)");
  });

  it("places each span along its trace", () => {
    const span = (offsetMs: number, durationMs: number) => ({ id: "", parent: null, service: "", name: "", depth: 0, offsetMs, durationMs, error: false, attributes: [] as [string, string][] });
    const trace: ObserveTrace = { id: "t", startedMs: 0, durationMs: 200, spans: [span(0, 200), span(50, 100), span(190, 30)], cut: false };
    expect(waterfall(trace)).toEqual([{ left: 0, width: 100 }, { left: 25, width: 50 }, { left: 95, width: 5 }]);
    // A trace of no length still has somewhere to draw.
    expect(waterfall({ ...trace, durationMs: 0, spans: [span(0, 0)] })).toEqual([{ left: 0, width: 0 }]);
  });

  it("leaves a runbook with the numbers, their queries, the bad lines and the traces", () => {
    const words = { title: "Runbook", window: "Window", metrics: "Metrics", last: "last", peak: "peak", logs: "Logs", traces: "Traces", failed: "failed", nothing: "Nothing.", happened: "What happened", done: "What was done", next: "Next time" };
    const text = runbook(
      {
        service: "orders",
        minutes: 60,
        at: "2026-12-05 10:00",
        panels: [
          { title: "Rate", panel: { expr: "sum(rate(x[1m]))", unit: "rps", error: null, series: [{ labels: {}, points: [[0, 4], [15, 9], [30, 6]] }] } },
          { title: "Errors", panel: { expr: "", unit: "ratio", error: "no status", series: [] } },
          { title: "Duration", panel: null },
        ],
        logQuery: '{service_name="orders"}',
        lines: [
          { at: "1764892800000000000", line: "charge failed", level: "error", labels: [] },
          { at: "1764892801000000000", line: "order accepted", level: "info", labels: [] },
        ],
        traces: [
          { id: "aa", root: "GET /orders", service: "orders", startedMs: 0, durationMs: 900, spans: 3, error: false },
          { id: "bb", root: "POST /orders", service: "orders", startedMs: 0, durationMs: 120, spans: 4, error: true },
        ],
      },
      words,
      "en",
    );
    expect(text).toContain("# Runbook: orders");
    expect(text).toContain("- **Rate** — last 6 /s, peak 9 /s\n  `sum(rate(x[1m]))`");
    // A panel with nothing drawn says nothing.
    expect(text).not.toContain("Errors");
    expect(text).toContain("charge failed");
    expect(text).not.toContain("order accepted");
    // The failed trace first, though it was the faster one.
    expect(text.indexOf("`bb`")).toBeLessThan(text.indexOf("`aa`"));
    expect(text).toContain("`bb` — POST /orders · 120 ms · failed");
    expect(text.trimEnd().endsWith("## Next time")).toBe(true);
    const empty = runbook({ service: "x", minutes: 15, at: "", panels: [], logQuery: "", lines: [], traces: [] }, words, "en");
    expect(empty.match(/Nothing\./g)).toHaveLength(3);
  });
});
