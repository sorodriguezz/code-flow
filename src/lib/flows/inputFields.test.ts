import { describe, expect, it } from "vitest";
import { inputFieldChoices, inputFieldsKey } from "./inputFields";

describe("inputFieldChoices", () => {
  it("offers top-level fields and the dotted paths of nested objects", () => {
    const choices = inputFieldChoices([{ id: 1, cliente: { email: "a@b.c", dir: { ciudad: "Talca" } }, lineas: [{ sku: "A" }] }]);
    expect(choices.map((c) => c.value)).toEqual(["id", "cliente", "cliente.email", "cliente.dir", "cliente.dir.ciudad", "lineas"]);
  });

  it("joins the fields of the first items and skips keys a path cannot hold", () => {
    const values = inputFieldChoices([{ a: 1 }, { b: 2, c: { "con espacio": 1 } }]).map((c) => c.value);
    expect(values).toEqual(["a", "b", "c"]);
    expect(inputFieldChoices([])).toEqual([]);
    expect(inputFieldChoices([null, "texto", [1]])).toEqual([]);
  });

  it("keys the list by its paths", () => {
    expect(inputFieldsKey([{ value: "a", label: "a" }])).not.toBe(inputFieldsKey([{ value: "b", label: "b" }]));
  });
});
