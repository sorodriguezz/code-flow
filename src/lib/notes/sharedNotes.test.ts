import { describe, expect, it } from "vitest";
import { packSharedNotes, transcriptBody, unlinkNotes, unpackSharedNotes } from "./sharedNotes";

const labels = { transcript: "Transcripción", when: (iso: string) => iso.slice(0, 10) };

describe("sharedNotes", () => {
  it("turns note links into their words", () => {
    expect(unlinkNotes("ver [[Plan Q1]] y [[Riesgos|los riesgos]] y [[Diario#Lunes]]")).toBe("ver Plan Q1 y los riesgos y Diario");
  });

  it("drops the heading of an exported transcript", () => {
    expect(transcriptBody("# Reunión\n\n_12 dic_\n\n**Yo** · 00:01\nhola\n")).toBe("**Yo** · 00:01\nhola");
  });

  it("round-trips a note with its meeting transcript and nothing else", () => {
    const text = packSharedNotes([
      {
        title: "Sprint",
        content: "Notas de [[Daily]]",
        tags: ["equipo"],
        meetings: [
          { startedAt: "2026-12-15T10:00:00Z", transcript: "**Ana** · 00:00\nempezamos" },
          { startedAt: "", transcript: "   " },
        ],
      },
    ]);
    const parsed = JSON.parse(text);
    expect(Object.keys(parsed.notes[0]).sort()).toEqual(["content", "meetings", "tags", "title"]);
    expect(parsed.notes[0].meetings).toHaveLength(1);
    const notes = unpackSharedNotes(text, labels)!;
    expect(notes).toHaveLength(1);
    expect(notes[0].title).toBe("Sprint");
    expect(notes[0].tags).toEqual(["equipo"]);
    expect(notes[0].content).toBe("Notas de Daily\n\n---\n\n## Transcripción · 2026-12-15\n\n**Ana** · 00:00\nempezamos\n");
  });

  it("refuses what is not a shared-notes file", () => {
    expect(unpackSharedNotes("{}", labels)).toBeNull();
    expect(unpackSharedNotes("not json", labels)).toBeNull();
    expect(unpackSharedNotes(JSON.stringify({ format: "other", notes: [] }), labels)).toBeNull();
  });
});
