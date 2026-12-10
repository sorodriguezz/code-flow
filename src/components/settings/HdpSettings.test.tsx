import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/**
 * «Motores» in HDP › Reglas: what HDP can promise on each engine, with how sure CodeFlow is of it.
 * Code inspection (implemented and unit-tested) must never read as observed with the real engine.
 */

vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => null }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {}, emit: async () => {} }));
vi.mock("../../state/languageStore", () => ({
  useT: () => (key: string) => key,
  translate: (key: string) => key,
  useLanguageStore: (select: (s: { language: string }) => unknown) => select({ language: "en" }),
}));

const { EnginesMatrix } = await import("./HdpSettings");

const providers = [
  {
    provider: "claude",
    capabilities: [
      { id: "steering", evidence: "real-cli" as const, note: "measured" },
      { id: "pre-interception", evidence: "code-inspection" as const, note: "layout only" },
      { id: "read-only-hold", evidence: "simulated" as const, note: "scripted engine" },
    ],
  },
  {
    provider: "cline",
    capabilities: [
      { id: "steering", evidence: "unsupported" as const, note: "waits" },
      { id: "pre-interception", evidence: "unchecked" as const, note: "nobody looked" },
      { id: "new-capability", evidence: "installed-app" as const, note: "seen in the app" },
    ],
  },
];

const cell = (html: string, evidence: string) => html.match(new RegExp(`<span[^>]*data-evidence="${evidence}"[^>]*>`))?.[0] ?? "";

describe("EnginesMatrix", () => {
  it("shows every engine and capability, each cell with its own evidence and note", () => {
    const html = renderToStaticMarkup(<EnginesMatrix providers={providers} />);
    expect(html).toContain("hdp.engines");
    expect(html).toContain(">claude<");
    expect(html).toContain(">cline<");
    expect(html).toContain("hdp.capability.steering");
    expect(html).toContain("hdp.capability.preInterception");
    // A capability the pane has no name for is still shown, by its id.
    expect(html).toContain(">new-capability<");
    for (const [evidence, label] of [
      ["code-inspection", "hdp.evidence.codeInspection"],
      ["simulated", "hdp.evidence.simulated"],
      ["real-cli", "hdp.evidence.realCli"],
      ["installed-app", "hdp.evidence.installedApp"],
      ["unsupported", "hdp.evidence.unsupported"],
      ["unchecked", "hdp.evidence.unchecked"],
    ]) {
      expect(cell(html, evidence), evidence).not.toBe("");
      expect(html).toContain(label);
    }
    expect(cell(html, "code-inspection")).toContain('title="layout only"');
  });

  it("never presents code inspection as proven, and looks different from real observation", () => {
    const html = renderToStaticMarkup(<EnginesMatrix providers={providers} />);
    expect(cell(html, "code-inspection")).toContain('data-proven="false"');
    expect(cell(html, "simulated")).toContain('data-proven="false"');
    expect(cell(html, "real-cli")).toContain('data-proven="true"');
    expect(cell(html, "installed-app")).toContain('data-proven="true"');
    const classOf = (evidence: string) => cell(html, evidence).match(/class="([^"]*)"/)?.[1];
    const classes = ["code-inspection", "simulated", "real-cli", "unsupported", "unchecked"].map(classOf);
    expect(new Set(classes).size).toBe(classes.length);
  });

  it("says nothing before the matrix has loaded", () => {
    expect(renderToStaticMarkup(<EnginesMatrix providers={[]} />)).toBe("");
  });
});
