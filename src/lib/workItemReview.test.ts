import { describe, expect, it } from "vitest";
import {
  addressOf,
  afterCriteriaPublished,
  changedParts,
  criterionText,
  followCriteria,
  mergedCriteria,
  newCriterion,
  newTask,
  stagedCount,
  stagedOf,
  withLegacyDraft,
  type Reviewed,
} from "./workItemReview";
import type { BoardWorkItem } from "../types/domain";

const reviewed = (more: Partial<Reviewed> = {}): Reviewed => ({
  criteria: ["Uno", "Dos", "Tres"],
  proposedDescription: null,
  proposedCriteria: [],
  proposedTasks: [],
  removedCriteria: [],
  ...more,
});

describe("what is waiting", () => {
  it("counts only what was accepted and says something", () => {
    const staged = stagedOf(
      reviewed({
        proposedCriteria: [newCriterion("Cuatro"), newCriterion("  "), { ...newCriterion("Cinco"), decision: "" }],
        proposedTasks: [newTask("qa", "Q", ""), newTask("dev", "D", ""), newTask("dev", " ", "")],
        removedCriteria: [0, 9],
      }),
    );
    expect(staged.criteria.map((c) => c.gherkin)).toEqual(["Cuatro"]);
    expect(staged.tasks.map((task) => task.title)).toEqual(["D", "Q"]);
    expect(staged.removed).toEqual([0]);
    expect(stagedCount(staged)).toBe(4);
  });

  it("puts a criterion's heading over its text", () => {
    const criterion = { ...newCriterion("Dado que…"), title: "Exportar", risk: "ALTO" };
    expect(criterionText(criterion)).toBe("**Exportar**\n**Riesgo:** ALTO\nDado que…");
  });
});

describe("the criteria field", () => {
  const accepted = [newCriterion("Dos mejor", 2), newCriterion("Cuatro")];

  it("keeps the order, and what nobody touched", () => {
    expect(mergedCriteria(["Uno", "Dos", "Tres"], accepted, [0])).toEqual(["Dos mejor", "Tres", "Cuatro"]);
  });

  it("leaves the undecided pointing at the same criterion once published", () => {
    const pending = [
      { ...newCriterion("Tres mejor", 3), decision: "" as const },
      { ...newCriterion("Uno mejor", 1), decision: "" as const },
    ];
    const after = afterCriteriaPublished(reviewed({ proposedCriteria: [...accepted, ...pending] }), accepted, [0]);
    expect(after.criteria).toEqual(["Dos mejor", "Tres", "Cuatro"]);
    expect(after.proposedCriteria.map((c) => c.replaces)).toEqual([2, 0]);
  });

  it("follows a criterion that moved, and adds the one whose criterion is gone", () => {
    const next = followCriteria(
      reviewed({ proposedCriteria: [newCriterion("x", 1), newCriterion("y", 2)], removedCriteria: [2] }),
      ["Tres", "Uno"],
    );
    expect(next.proposedCriteria.map((c) => c.replaces)).toEqual([2, 0]);
    expect(next.removedCriteria).toEqual([0]);
  });
});

describe("a change on the board", () => {
  const item = {
    description_html: "a",
    repro_steps_html: "",
    acceptance_criteria_html: "b",
    children: [{ id: 1 }],
  } as BoardWorkItem;

  it("is told apart by part", () => {
    expect(changedParts(item, { ...item })).toEqual([]);
    expect(changedParts(item, { ...item, acceptance_criteria_html: "c" })).toEqual(["criteria"]);
    expect(changedParts(item, { ...item, children: [...item.children, { ...item.children[0], id: 2 }] })).toEqual(["tasks"]);
  });
});

describe("a draft from an earlier build", () => {
  it("becomes the decisions that would publish the same", () => {
    const draft = { description: "Nueva", criteria: ["Uno", "Dos mejor", "Cuatro"], tasks: [{ title: "T", kind: "qa" }] };
    const read = withLegacyDraft(reviewed(), draft);
    const staged = stagedOf(read);
    expect(staged.description).toBe("Nueva");
    expect(staged.tasks).toMatchObject([{ title: "T", kind: "qa" }]);
    expect(mergedCriteria(read.criteria, staged.criteria, staged.removed)).toEqual(draft.criteria);
  });

  it("with the item's own criteria in it stages none", () => {
    const read = withLegacyDraft(reviewed(), { description: null, criteria: ["Uno", "Dos", "Tres"], tasks: [] });
    expect(stagedCount(stagedOf(read))).toBe(0);
  });
});

describe("which item a session is about", () => {
  it("is what it says, then what its link says", () => {
    expect(addressOf({ work_item_url: "" }, { provider: "linear", itemKey: "ENG-1" })).toEqual({ provider: "linear", itemKey: "ENG-1" });
    expect(addressOf({ work_item_url: "https://x.atlassian.net/browse/WEB-7" }, {})).toEqual({ provider: "jira", itemKey: "WEB-7" });
    expect(addressOf({ work_item_url: "https://github.com/a/b/issues/3" }, {}).provider).toBe("github");
    expect(addressOf({ work_item_url: "https://dev.azure.com/o/p/_workitems/edit/3" }, {}).provider).toBe("azure");
    expect(addressOf({ work_item_url: "" }, {})).toEqual({ provider: "azure", itemKey: "" });
  });
});
