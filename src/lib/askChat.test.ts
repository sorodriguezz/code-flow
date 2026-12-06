import { describe, expect, it } from "vitest";
import { ASK_RESULT_ROWS, addressWithoutSecrets, askAboutLog, askAboutNote, askAboutResponse, askAboutResult, headOf, mentionPaths, tailOf } from "./askChat";

describe("tailOf / headOf", () => {
  it("keeps a short text whole", () => {
    expect(tailOf("uno\ndos\n")).toBe("uno\ndos");
    expect(headOf("  uno  ")).toBe("uno");
  });

  it("keeps the end of a long log, from a whole line, and says it was cut", () => {
    const log = Array.from({ length: 50 }, (_, i) => `line ${i}`).join("\n");
    const tail = tailOf(log, 40);
    expect(tail.startsWith("…\n")).toBe(true);
    expect(tail.endsWith("line 49")).toBe(true);
    expect(tail.split("\n")[1]).toMatch(/^line \d+$/);
  });

  it("keeps the start of a long body and says it was cut", () => {
    expect(headOf("abcdefghij", 4)).toBe("abcd\n…");
  });
});

describe("mentionPaths", () => {
  it("mentions each path", () => {
    expect(mentionPaths(["src/app.ts", "docs/"])).toBe("@src/app.ts @docs/");
  });
});

describe("askAboutLog", () => {
  it("puts the log in a fence the log cannot close", () => {
    const text = askAboutLog("Explica este log:", "ok\n```\nboom");
    expect(text.startsWith("Explica este log:\n\n````\nok\n```\nboom\n````")).toBe(true);
    expect(askAboutLog("Explica este log:", "  ")).toBe("Explica este log:\n");
  });
});

describe("addressWithoutSecrets", () => {
  it("drops the query string, the fragment and the user of an address", () => {
    expect(addressWithoutSecrets("https://ana:secret@api.example.com/orders?token=abc123#top")).toBe("https://api.example.com/orders");
    expect(addressWithoutSecrets("{{base}}/orders?key=abc123")).toBe("{{base}}/orders");
  });
});

describe("askAboutResponse", () => {
  it("says what was asked and how it answered, without the address's keys", () => {
    const text = askAboutResponse("Explica esta respuesta:", { method: "post", url: "https://api.example.com/orders?token=abc123", status: 422, body: '{"error":"total"}' });
    expect(text).toContain("POST https://api.example.com/orders → 422");
    expect(text).toContain('{"error":"total"}');
    expect(text).not.toContain("abc123");
  });
});

describe("askAboutResult", () => {
  const more = (hidden: number) => `(${hidden} more)`;

  it("writes the statement and the first rows as a table", () => {
    const text = askAboutResult("Explica:", { sql: "select id, name from orders", columns: ["id", "name"], rows: [[1, "a|b"], [2, null]] }, more);
    expect(text).toContain("```sql\nselect id, name from orders\n```");
    expect(text).toContain("| id | name |\n| --- | --- |\n| 1 | a\\|b |\n| 2 | NULL |");
    expect(text).not.toContain("more)");
  });

  it("cuts a long result and a long cell, and says how many rows are left", () => {
    const rows = Array.from({ length: ASK_RESULT_ROWS + 5 }, (_, i) => [i, "x".repeat(500)]);
    const text = askAboutResult("Explica:", { sql: "", columns: ["id", "blob"], rows }, more);
    expect(text).toContain("(5 more)");
    expect(text).not.toContain("x".repeat(200));
    expect(text).not.toContain("```sql");
  });
});

describe("askAboutNote", () => {
  it("cites the note the way Notas links one", () => {
    expect(askAboutNote("Resume", "Plan Q4")).toBe("Resume [[Plan Q4]] ");
    expect(askAboutNote("Resume", "Plan [borrador]")).toBe("Resume [[Plan  borrador]] ");
    expect(askAboutNote("Resume", "  ")).toBe("Resume ");
  });
});
