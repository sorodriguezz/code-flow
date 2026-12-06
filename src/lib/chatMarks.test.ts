import { describe, expect, it } from "vitest";
import { EMPTY_MARKS, MAX_MARKS, forgetMarks, parseChatMarks, setArchived, setPinned, splitByMarks } from "./chatMarks";

describe("parseChatMarks", () => {
  it("reads a stored row and ignores what is not a stamp", () => {
    const marks = parseChatMarks(JSON.stringify({ pinned: { a: 5, b: "x", "": 3 }, archived: { c: 9 } }));
    expect(marks).toEqual({ pinned: { a: 5 }, archived: { c: 9 } });
  });

  it("answers no marks for a missing or broken row", () => {
    expect(parseChatMarks(null)).toEqual(EMPTY_MARKS);
    expect(parseChatMarks("{nope")).toEqual(EMPTY_MARKS);
    expect(parseChatMarks("[1,2]")).toEqual(EMPTY_MARKS);
  });
});

describe("setPinned / setArchived", () => {
  it("pinning brings an archived chat back, and archiving unpins", () => {
    const archived = setArchived(EMPTY_MARKS, "a", true, 1);
    const pinned = setPinned(archived, "a", true, 2);
    expect(pinned).toEqual({ pinned: { a: 2 }, archived: {} });
    expect(setArchived(pinned, "a", true, 3)).toEqual({ pinned: {}, archived: { a: 3 } });
  });

  it("unmarking something that was not marked changes nothing", () => {
    expect(setPinned(EMPTY_MARKS, "a", false, 1)).toEqual(EMPTY_MARKS);
    expect(forgetMarks(EMPTY_MARKS, "a")).toBe(EMPTY_MARKS);
  });

  it("keeps the newest marks past the limit", () => {
    let marks = EMPTY_MARKS;
    for (let i = 0; i <= MAX_MARKS; i++) marks = setPinned(marks, `c${i}`, true, i);
    expect(Object.keys(marks.pinned)).toHaveLength(MAX_MARKS);
    expect(marks.pinned.c0).toBeUndefined();
    expect(marks.pinned[`c${MAX_MARKS}`]).toBe(MAX_MARKS);
  });
});

describe("splitByMarks", () => {
  const rows = [{ id: "a" }, { id: "b" }, { id: null }, { id: "c" }, { id: "d" }];
  const marks = { pinned: { c: 1, a: 2 }, archived: { b: 3 } };
  const idOf = (row: { id: string | null }) => row.id;

  it("puts the pinned first, newest pin on top, and hides the archived", () => {
    const out = splitByMarks(rows, idOf, marks, false);
    expect(out.pinned.map(idOf)).toEqual(["a", "c"]);
    expect(out.rest.map(idOf)).toEqual([null, "d"]);
    expect(out.archived).toBe(1);
  });

  it("lists the archived in their place when asked", () => {
    const out = splitByMarks(rows, idOf, marks, true);
    expect(out.rest.map(idOf)).toEqual(["b", null, "d"]);
    expect(out.archived).toBe(1);
  });
});
