type CountedKey = "stories.countStories" | "stories.questionsN" | "stories.criteriaN" | "stories.pagesChosen" | "stories.filesChosen";

/** «1 historia», «4 historias»: each key has its singular under the same name with `One`. */
export function counted(
  t: (key: CountedKey | `${CountedKey}One`, params?: Record<string, string | number>) => string,
  key: CountedKey,
  n: number,
  params: Record<string, string | number> = {},
): string {
  return t(n === 1 ? `${key}One` : key, { ...params, n });
}
