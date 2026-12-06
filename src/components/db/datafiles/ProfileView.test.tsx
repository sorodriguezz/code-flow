import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProfileView } from "./ProfileView";
import type { DataColumnProfile, DataProfile } from "../../../lib/tauri/dataFilesCommands";

const column = (over: Partial<DataColumnProfile>): DataColumnProfile => ({
  name: "total",
  typeName: "DOUBLE",
  kind: "number",
  count: 90,
  nulls: 10,
  nullPercent: 10,
  distinct: 42,
  distinctExact: true,
  min: "1.5",
  max: "980.25",
  mean: "120.4",
  std: "33.1",
  q25: "40",
  q50: "95",
  q75: "180",
  top: [],
  histogram: { lo: 0, hi: 1200, bins: [5, 9, 20, 30, 12, 6, 4, 2, 1, 1, 0, 0] },
  ...over,
});

const profile = (over: Partial<DataProfile> = {}): DataProfile => ({
  totalRows: 100,
  measuredRows: 100,
  sampled: false,
  totalColumns: 2,
  durationMs: 12,
  columns: [
    column({}),
    column({
      name: "status",
      typeName: "VARCHAR",
      kind: "text",
      count: 100,
      nulls: 0,
      nullPercent: 0,
      distinct: 3,
      mean: null,
      q25: null,
      q50: null,
      q75: null,
      histogram: null,
      top: [
        { value: "paid", count: 70 },
        { value: "pending", count: 25 },
        { value: "", count: 5 },
      ],
    }),
  ],
  ...over,
});

const render = (data: DataProfile | null, loading = false, error: string | null = null) =>
  renderToStaticMarkup(
    <ProfileView run={{ loading, runId: loading ? "r" : null, data, error }} subject="orders" onRun={() => {}} onStop={() => {}} />,
  );

describe("ProfileView", () => {
  it("opens on what profiling does and a button, before anything was measured", () => {
    const html = renderToStaticMarkup(<ProfileView run={undefined} subject="orders" onRun={() => {}} onStop={() => {}} />);
    expect(html).toContain("orders");
    expect(html.match(/<button/g)).toHaveLength(1);
  });

  it("can be stopped while it runs", () => {
    const html = render(null, true);
    expect(html).toContain('role="status"');
    expect(html.match(/<button/g)).toHaveLength(1);
  });

  it("draws one card per column, a bar per bin and a row per frequent value", () => {
    const html = render(profile());
    expect(html.match(/<h3/g)).toHaveLength(2);
    // The number's histogram: twelve bins, each with its own label for a screen reader.
    expect(html.match(/<li class="flex h-full[^"]*" aria-label=/g)).toHaveLength(12);
    expect(html).toContain("paid");
    expect(html).toContain("pending");
    // 70 of 100 non-null values.
    expect(html).toContain("70%");
    // A text column has no mean to show; the number does.
    expect(html).toContain("120.4");
  });

  it("says so when the figures are about a sample, and offers every row", () => {
    const whole = render(profile());
    const sampled = render(profile({ totalRows: 1_200_000, measuredRows: 500_000, sampled: true }));
    expect(sampled.match(/<button/g)!.length).toBe(whole.match(/<button/g)!.length + 1);
    expect(sampled).toMatch(/500[.,   ]?000/);
  });

  it("keeps the last profile on screen under an error from a newer run", () => {
    const html = render(profile(), false, "datafiles:timeout\nThe run took too long.");
    expect(html).toContain('role="alert"');
    expect(html.match(/<h3/g)).toHaveLength(2);
  });
});
