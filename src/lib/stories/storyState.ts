import { parseCriteria } from "../gherkin";
import type { TranslationKey } from "../i18n/translations";
import type { StoryDraft } from "../../types/domain";
import { readCriterion } from "./criterionFields";

/** The first thing a story still lacks before a board would take it, or `null`. */
export function storyGap(story: Pick<StoryDraft, "title" | "narrative" | "description" | "acceptance_criteria">): TranslationKey | null {
  if (!story.title.trim()) return "stories.gapTitle";
  const criteria = parseCriteria(story.acceptance_criteria);
  if (criteria.length === 0) return "stories.gapCriteria";
  const half = criteria.some((text) => {
    const fields = readCriterion(text, "es");
    return !text.trim() || (fields !== null && [fields.given, fields.when, fields.then].some((part) => !part.trim()));
  });
  if (half) return "stories.gapHalfCriterion";
  if (!story.narrative.trim() && !story.description.trim()) return "stories.gapDescription";
  return null;
}

/** What the board calls a published story: Jira's key, or Azure's id with its `#`. */
export function boardName(story: Pick<StoryDraft, "work_item_id" | "work_item_key">): string {
  return story.work_item_key || `#${story.work_item_id}`;
}
