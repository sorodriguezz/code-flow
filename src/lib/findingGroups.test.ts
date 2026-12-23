import { describe, expect, it } from "vitest";
import { groupFindings, splitReportSummary } from "./findingGroups";
import { parseAnalysis } from "./parseAnalysis";

const finding = (id: string, severity: string, file: string) =>
  `### ${severity === "Mayor" ? "⚠️" : "ℹ️"} [${severity} · Bug] algo · ${id}\n\nTítulo ${id}\n\n📍 Ubicación: ${file}:3\n\n💭 Por qué: x\n\n💡 Sugerencia: y\n\n🎯 Confianza: 60/100\n\n---\n\n`;

const REPORT =
  "🔁 Re-revisión (iter 3 → 4): 2 nuevos · 1 persisten · 0 resueltos\n\n" +
  "📈 CALIDAD: Fiabilidad=C Seguridad=A Mantenibilidad=B\n\n" +
  "🚦 Quality Gate: ✅ PASSED\n🔍 Alcance: 42 archivo(s) · nivel ultra\n⚠️ Revisión incompleta — falló: seguridad.\n↪️ 1 hallazgo(s) se mantienen\n\n" +
  "La dirección es correcta.\n\n👍 **Lo que está bien:**\n- Una cosa\n\n" +
  finding("F-001", "Menor", "src/a.ts") + finding("F-002", "Mayor", "src/b.ts") + finding("F-003", "Menor", "src/b.ts");

describe("a re-review's report", () => {
  const parsed = parseAnalysis(REPORT);

  it("groups by severity, most severe first, and by file in order of appearance", () => {
    const ids = (by: "severity" | "file") => groupFindings(parsed.findings, by).map((g) => [g.key, g.findings.map((f) => f.id)]);
    expect(ids("severity")).toEqual([["Mayor", ["F-002"]], ["Menor", ["F-001", "F-003"]]]);
    expect(ids("file")).toEqual([["src/a.ts", ["F-001"]], ["src/b.ts", ["F-002", "F-003"]]]);
  });

  it("parts its status lines from the reviewer's words", () => {
    expect(splitReportSummary(parsed.summary)).toEqual({
      warnings: ["Revisión incompleta — falló: seguridad."],
      facts: ["Alcance: 42 archivo(s) · nivel ultra", "1 hallazgo(s) se mantienen"],
      lead: "La dirección es correcta.",
      body: "👍 **Lo que está bien:**\n- Una cosa",
    });
  });

  it("keeps a plain reply as it is, and never promotes a list to the opening sentence", () => {
    expect(splitReportSummary("Se ve bien ✅")).toMatchObject({ lead: "Se ve bien ✅", body: "", facts: [] });
    expect(splitReportSummary("- uno\n- dos")).toMatchObject({ lead: "", body: "- uno\n- dos" });
  });
});
