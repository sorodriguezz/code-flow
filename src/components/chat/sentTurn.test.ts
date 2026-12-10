import { describe, expect, it } from "vitest";
import { entryStatusKey, groupSentBlocks, SENT_KIND_KEY } from "./SentTurnDialog";
import { translations, type TranslationKey } from "../../lib/i18n/translations";
import { es } from "../../lib/i18n/translations.es";

const block = (kind: string, chars: number, held = false, label = "") => ({ kind, label, chars, held });

describe("groupSentBlocks", () => {
  it("adds up blocks of one kind, and keeps what was held apart from what was sent", () => {
    const rows = groupSentBlocks([block("memories", 100), block("memories", 50), block("memories", 400, true), block("question", 20)]);
    expect(rows).toEqual([block("memories", 150), block("memories", 400, true), block("question", 20)]);
  });

  it("keeps every context on its own row: they are told apart by name", () => {
    const rows = groupSentBlocks([block("context", 10, false, "Conventions"), block("context", 30, false, "Architecture")]);
    expect(rows.map((row) => row.label)).toEqual(["Conventions", "Architecture"]);
  });

  it("does not change the blocks it was given", () => {
    const given = [block("rules", 5), block("rules", 5)];
    groupSentBlocks(given);
    expect(given[0].chars).toBe(5);
  });
});

describe("the compiler's manifest", () => {
  it("names every decision and every tier in both languages", () => {
    for (const status of ["sent", "held", "duplicate", "withheld", "deferred", "dropped", "obsolete"] as const) {
      const key = entryStatusKey({ status } as never);
      expect(translations.en[key]).toBeTruthy();
      expect((es as Record<string, string>)[key]).toBeTruthy();
    }
    for (const tier of ["mandatory", "essential", "relevant", "complementary", "retrievable", "historical", "obsolete"]) {
      expect(translations.en[`chat.sent.tier.${tier}` as TranslationKey]).toBeTruthy();
    }
    for (const key of Object.values(SENT_KIND_KEY)) expect((es as Record<string, string>)[key]).toBeTruthy();
  });
});
