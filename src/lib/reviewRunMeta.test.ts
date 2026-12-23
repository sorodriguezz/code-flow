import { describe, expect, it } from "vitest";
import { isReviewNote, runShaping } from "./reviewRunMeta";

describe("runShaping", () => {
  it("reads the calibration and the rules a run froze", () => {
    const meta = {
      calibration: {
        minConfidence: 85,
        heldBack: 2,
        categories: [{ categoria: "missing-validation", slug: "missing-validation", dismissed: 3, total: 4, motivo: null }],
      },
      rules: [
        { id: "R-0002", severity: "Mayor", status: "facts" },
        { id: "R-0004", severity: "Info", status: "not_evaluated", reason: "sin red" },
        { id: "R-9", status: "weird" },
      ],
    };
    expect(runShaping(meta)).toEqual({
      calibration: { minConfidence: 85, categories: ["missing-validation"], heldBack: 2 },
      rules: [
        { id: "R-0002", status: "facts", reason: null },
        { id: "R-0004", status: "not_evaluated", reason: "sin red" },
      ],
    });
  });

  it("is empty for a run saved before either was kept", () => {
    expect(runShaping({ level: "completo" })).toEqual({ calibration: null, rules: [] });
    expect(runShaping(null)).toEqual({ calibration: null, rules: [] });
    expect(runShaping({ calibration: { minConfidence: 85, categories: [] } }).calibration).toBeNull();
  });
});

describe("isReviewNote", () => {
  it("reads a re-review as a review, though it opens with the emoji of «no changes»", () => {
    expect(isReviewNote("🔁 Re-revisión (iter 3 → 4): 28 nuevos · 3 persisten · 0 resueltos\n\n### ⚠️ …")).toBe(false);
    expect(isReviewNote("🔁 Sin cambios desde la última revisión (mismo commit `abc`, nivel ultra). No se volvió a analizar.")).toBe(true);
    expect(isReviewNote("⏭️ Solo cambia documentación")).toBe(true);
    expect(isReviewNote("📈 CALIDAD: Fiabilidad=A Seguridad=A Mantenibilidad=A")).toBe(false);
  });
});
