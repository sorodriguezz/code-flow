import { readFileSync } from "node:fs";
import { beforeAll, expect, it } from "vitest";
import { alternativesText, chosenAlternative, splitAlternatives, trialGoal } from "./chatAlternatives";
import { hideOpenBlock, readableBlocks } from "./chatBlocks";
import { answersAsDecisions } from "./chatQuestions";
import { restoreParts, rewindFiles } from "./rewind";
import { commentsMessage, isStale, parseComments, type TurnComment } from "./turnComments";
import { launchTrial } from "./agents/trial";
import { loadLanguage, translations } from "./i18n/translations";
import { speakable } from "./speech/speakable";

beforeAll(() => loadLanguage("es"));

const ALT = '```alternativas\n{"pregunta":"¿Dónde?","alternativas":[{"titulo":"Cookie","ventajas":["simple"],"esfuerzo":"bajo"},{"titulo":"Cookie firmada","riesgo":"alto","recomendada":true}]}\n```';
const PLAN = '```plan\n{"pasos":[{"titulo":"Crear tabla"}]}\n```';

it("reads the alternatives and which one was chosen", () => {
  const { text, alternatives } = splitAlternatives(`Hola\n\n${ALT}`);
  expect(text).toBe("Hola");
  expect(alternatives?.options.map((o) => [o.title, o.effort, o.risk, o.recommended])).toEqual([["Cookie", "low", null, false], ["Cookie firmada", null, "high", true]]);
  expect(chosenAlternative(alternatives!, "Elijo «Cookie firmada».")).toBe(1);
  expect(chosenAlternative(alternatives!, "Elijo «Cookie».")).toBe(0);
  expect(chosenAlternative(alternatives!, "otra cosa")).toBe(-1);
  expect(trialGoal(alternatives!, alternatives!.options[0], "guarda la sesión", { build: "Haz", context: "Pedido:" })).toContain("«Cookie»");
});

it("one option is not a choice, and two recommendations are none", () => {
  expect(splitAlternatives('```alternativas\n[{"titulo":"A"}]\n```').alternatives).toBeNull();
  const both = splitAlternatives('```alternativas\n[{"titulo":"A","recomendada":true},{"titulo":"B","recomendada":true}]\n```').alternatives;
  expect(both?.options.some((o) => o.recommended)).toBe(false);
});

it("no reader ever gets the JSON", () => {
  const text = readableBlocks(`Enfoque\n\n${ALT}\n\n${PLAN}`);
  expect(text).not.toMatch(/```|\{/);
  expect(text).toContain("1. Crear tabla");
  expect(text).toContain(alternativesText(splitAlternatives(ALT).alternatives!));
  expect(speakable(`Enfoque\n\n${PLAN}`)).toContain("Crear tabla");
  expect(readableBlocks("```ts\nconst a = 1;\n```")).toContain("const a");
  expect(hideOpenBlock('Enfoque\n\n```plan\n{"pa')).toBe("Enfoque");
  expect(hideOpenBlock("```planner\nx")).toContain("planner");
});

it("/alternatives says the words the backend looks for", () => {
  const rust = readFileSync("src-tauri/src/chat_iteration.rs", "utf8");
  for (const language of ["es", "en"] as const) expect(rust).toContain(`"${translations[language]["iterate.alt.ask"]}"`);
});

it("choosing names the alternative the way it is read back", () => {
  for (const language of ["es", "en"] as const) expect(translations[language]["iterate.alt.message"]).toContain("«{title}»");
});

it("an answered question is one decision; an unanswered one is none", () => {
  const q = (question: string) => ({ question, options: ["a", "b"], multiple: false });
  expect(answersAsDecisions([q("¿Uno?"), q("¿Dos?")], [["a", "b"], []])).toEqual(["¿Uno? → a, b"]);
});

it("each file goes back from the oldest point that has it, in every repository", () => {
  const turns = [
    [{ repoPath: "/w/api", repo: "api", checkpointId: "1", paths: ["a", "b"] }],
    undefined,
    [{ repoPath: "/w/api/", repo: "api", checkpointId: "2", paths: ["b", "c"] }, { repoPath: "/w/web", repo: "web", checkpointId: "3", paths: ["a"] }],
  ];
  const files = rewindFiles(turns);
  expect(files.map((f) => `${f.repo}:${f.path}@${f.checkpointId}`)).toEqual(["api:a@1", "api:b@1", "api:c@2", "web:a@3"]);
  expect(restoreParts(files)).toHaveLength(3);
});

const comment = (extra: Partial<TurnComment> = {}): TurnComment => ({ id: "1", checkpointId: "c", repoPath: "/r", path: "a.ts", side: "new", from: 2, to: 3, code: "dos\ntres", text: "cambia esto", ...extra });

it("a comment is stale when its lines are no longer there", () => {
  expect(isStale(comment(), "uno\r\ndos\r\ntres")).toBe(false);
  expect(isStale(comment(), "nuevo\nuno\ndos\ntres")).toBe(true);
  expect(isStale(comment(), null)).toBe(true);
});

it("comments go together, quoting code that has its own fences", () => {
  const say = { intro: "Revisé", removed: "eliminado", stale: "cambió" };
  const text = commentsMessage([comment({ id: "2", from: 9, to: 9, code: "```js" }), comment({ repo: "api" })], say, new Set(["2"]));
  expect(text).toContain("1. `api/a.ts:2-3`\n```\ndos\ntres\n```\ncambia esto");
  expect(text).toContain("2. `a.ts:9` (cambió)\n````\n```js\n````");
  expect(parseComments(JSON.stringify([comment(), { id: 1 }]))).toHaveLength(1);
  expect(parseComments("{")).toEqual([]);
});

it("a trial makes both tasks before it sends either, each with its goal and its worktree", async () => {
  const log: string[] = [];
  const agent = { id: "a" } as never;
  const deps = {
    createTask: async (input: { goal: string; worktree: boolean; batch: string }) => (log.push(`new ${input.goal} ${input.worktree} ${input.batch}`), { id: input.goal }),
    sendTask: (id: string, goal: string) => (log.push(`send ${id} ${goal}`), true),
    newBatch: () => "b",
  };
  expect(await launchTrial("p", [{ agent, goal: "x" }, { agent, goal: "y" }], deps)).toBe("b");
  expect(log).toEqual(["new x true b", "new y true b", "send x x", "send y y"]);
  log.length = 0;
  await expect(launchTrial("p", [{ agent, goal: "x" }, { agent, goal: "y" }], { ...deps, createTask: async (i) => (i.goal === "y" ? Promise.reject(new Error("no")) : { id: "x" }) })).rejects.toThrow();
  expect(log).toEqual([]);
});
