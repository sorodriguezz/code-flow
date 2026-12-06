import { describe, expect, it } from "vitest";
import { readDataFileError, wasCancelled } from "./errors";

describe("readDataFileError", () => {
  it("words the errors the backend marked", () => {
    expect(readDataFileError("datafiles:read-only\nOnly statements that read run here.")).toEqual({
      code: "read-only",
      message: "datafiles.error.readOnly",
      detail: "",
    });
    expect(readDataFileError("datafiles:no-engine\nDuckDB is not on this computer yet.").message).toBe("datafiles.error.noEngine");
  });

  it("keeps DuckDB's words under a refusal to open a file", () => {
    const error = readDataFileError('datafiles:outside\nPermission Error: Cannot access file "/etc/hosts"');
    expect(error.message).toBe("datafiles.error.outside");
    expect(error.detail).toBe('Permission Error: Cannot access file "/etc/hosts"');
  });

  it("shows anything else as it came", () => {
    const text = 'Binder Error: Referenced column "nope" not found\n\nLINE 3: WHERE nope = 1\n              ^';
    expect(readDataFileError(text)).toEqual({ code: null, message: null, detail: text });
    expect(readDataFileError(new Error("boom")).detail).toBe("boom");
    expect(readDataFileError({ toString: () => "odd" }).detail).toBe("odd");
  });

  it("shows the sentence of a code it does not know", () => {
    expect(readDataFileError("datafiles:something-new\nA sentence.")).toEqual({ code: "something-new", message: null, detail: "A sentence." });
  });

  it("tells a stop from a failure", () => {
    expect(wasCancelled("datafiles:cancelled\nThe run was stopped.")).toBe(true);
    expect(wasCancelled("datafiles:timeout\nToo long.")).toBe(false);
    expect(wasCancelled("Parser Error")).toBe(false);
  });
});
