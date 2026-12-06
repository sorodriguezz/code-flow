import { describe, expect, it } from "vitest";
import type { QualityFinding } from "../../types/quality";
import { appliable, docFix, docPlace, markedLines } from "./docs";

const finding = (change: Partial<QualityFinding>): QualityFinding => ({ severity: "medium", rule: "docs:path", title: "", path: "docs/guide.md", line: 12, detail: "", fix: "", ...change });

describe("where a finding of the documents is", () => {
  it("tells a note and an architecture document from a file of the repository", () => {
    expect(docPlace("note:n1")).toEqual({ kind: "note", id: "n1" });
    expect(docPlace("arch:d1")).toEqual({ kind: "arch", id: "d1" });
    expect(docPlace("docs/guide.md")).toEqual({ kind: "file", path: "docs/guide.md" });
    expect(docPlace("")).toBeNull();
    expect(docPlace("note:")).toBeNull();
  });
});

describe("the fix a finding offers", () => {
  const renamed = "Cambia `orders/api.ts` por `orders/place.ts`: git registra que se renombró en el commit 1a2b3c4.";

  it("is read only from the sentence the check writes for a rename", () => {
    expect(docFix(renamed)).toEqual({ from: "orders/api.ts", to: "orders/place.ts" });
    expect(docFix("Cambia `../img/a.png` por `../assets/a.png`: el mismo contenido está ahora ahí, en un cambio sin commit.")).toEqual({ from: "../img/a.png", to: "../assets/a.png" });
    expect(docFix("Puede que ahora sea `orders/place.ts`: es el único archivo con ese nombre. Compruébalo antes de cambiar la cita.")).toBeNull();
    expect(docFix("Cita el archivo que lo reemplazó o quita la mención.")).toBeNull();
    expect(docFix("")).toBeNull();
  });

  it("can be applied on a line of a repository's file, never in a note", () => {
    expect(appliable(finding({ fix: renamed }))).toEqual({ path: "docs/guide.md", line: 12, from: "orders/api.ts", to: "orders/place.ts" });
    expect(appliable(finding({ fix: renamed, path: "note:n1" }))).toBeNull();
    expect(appliable(finding({ fix: renamed, path: "arch:d1", line: null }))).toBeNull();
    expect(appliable(finding({ fix: renamed, line: null }))).toBeNull();
    expect(appliable(finding({ fix: "Corrige la ruta o quita el enlace." }))).toBeNull();
  });
});

describe("a note's marks", () => {
  it("are one per line, in order", () => {
    expect(markedLines([{ line: 9 }, { line: 3 }, { line: 9 }])).toEqual([3, 9]);
    expect(markedLines([])).toEqual([]);
  });
});
