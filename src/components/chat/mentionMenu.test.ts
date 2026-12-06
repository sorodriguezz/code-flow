import { describe, expect, it } from "vitest";
import { insertMention, insertNoteMention, mentionAt, mentionName, noteMentionAt } from "./MentionMenu";

describe("mentionAt", () => {
  it("finds the @word at the caret, not an email's", () => {
    expect(mentionAt("mira @src/ap", 12)).toEqual({ start: 5, query: "src/ap" });
    expect(mentionAt("correo@rama", 11)).toBeNull();
    expect(mentionAt("@", 1)).toEqual({ start: 0, query: "" });
  });
});

describe("insertMention", () => {
  it("ends a file with a space and leaves a folder or repository open for typing", () => {
    expect(insertMention("mira @sr y", 5, 8, "src/app.ts")).toEqual({ text: "mira @src/app.ts y", caret: 17 });
    expect(insertMention("@ap", 0, 3, "api/")).toEqual({ text: "@api/", caret: 5 });
  });
});

describe("mentionName", () => {
  it("keeps a repository's name one token, as the backend reads it", () => {
    expect(mentionName("mi api")).toBe("mi-api");
    expect(mentionName(" web ")).toBe("web");
  });
});

describe("noteMentionAt", () => {
  it("reads the title being typed after [[ and nothing once the link is closed", () => {
    expect(noteMentionAt("ver [[Plan Q", 12)).toEqual({ start: 4, query: "Plan Q" });
    expect(noteMentionAt("[[", 2)).toEqual({ start: 0, query: "" });
    expect(noteMentionAt("ver [[Plan]] y", 14)).toBeNull();
  });
});

describe("insertNoteMention", () => {
  it("closes the link, adds a space and keeps what follows", () => {
    expect(insertNoteMention("ver [[Pla y más", 4, 9, "Plan Q4")).toEqual({ text: "ver [[Plan Q4]] y más", caret: 16 });
    expect(insertNoteMention("[[Pla]]", 0, 5, "Plan")).toEqual({ text: "[[Plan]] ", caret: 9 });
  });
});

describe("storyCitation", () => {
  it("cites a story by its board key, by its title while a draft, and by its id when the title was cut", async () => {
    const { storyCitation } = await import("./MentionMenu");
    expect(storyCitation("historia:", { id: "s1", title: "Agendar una cita", key: "ABC-5" })).toBe("historia:ABC-5");
    expect(storyCitation("story:", { id: "s2", title: "Agendar una cita", key: "" })).toBe('story:"Agendar una cita"');
    expect(storyCitation("historia:", { id: "s3", title: "Login", key: "" })).toBe("historia:Login");
    expect(storyCitation("historia:", { id: "s4", title: "Como paciente quiero…", key: "" })).toBe("historia:s4");
  });
});

describe("chatCitation", () => {
  it("cites by title, quoted with spaces, by id when the title repeats", async () => {
    const { chatCitation } = await import("./MentionMenu");
    expect(chatCitation("test", "c1", [{ title: "test" }])).toBe("chat:test");
    expect(chatCitation("mi chat", "c2", [{ title: "mi chat" }])).toBe('chat:"mi chat"');
    expect(chatCitation("Test", "c3", [{ title: "test" }, { title: "Test" }])).toBe("chat:c3");
  });

  it("a bare prefix is typed on into", async () => {
    const { insertMention } = await import("./MentionMenu");
    expect(insertMention("@ch", 0, 3, "chat:").text).toBe("@chat:");
  });
});
