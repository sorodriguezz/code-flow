import { useState } from "react";
import { CircleCheck, Plus, Trash2 } from "lucide-react";
import { buttonClass, iconButtonClass } from "../../common/Button";
import { fieldClass } from "../../common/recipes";
import { useAutosave } from "../../../lib/pendingEdits";
import { useT } from "../../../state/languageStore";
import { parseOpenQuestions, parseQuestionAnswers, useStoriesStore } from "../../../state/storiesStore";
import type { StoryBatch } from "../../../types/domain";
import { offerUndo } from "../shared/undo";
import { AREA_CLASS, StepEmpty, StepPage, StepSection } from "./parts";

interface Entry {
  key: string;
  question: string;
  answer: string;
  /** Asked by the model. One of the person's own can be reworded and taken away. */
  asked: boolean;
}

function entriesOf(batch: StoryBatch): Entry[] {
  const open = parseOpenQuestions(batch.open_questions);
  const stored = parseQuestionAnswers(batch.question_answers);
  const answers = new Map(stored.map((qa) => [qa.question, qa.answer]));
  return [
    ...open.map((question) => ({ key: question, question, answer: answers.get(question) ?? "", asked: true })),
    // Answered before and not asked again: still part of what the next generation is told.
    ...stored.filter((qa) => !open.includes(qa.question)).map((qa) => ({ key: qa.question, ...qa, asked: false })),
  ];
}

/** What gets stored. A clarification with no heading of its own still counts. */
function sheetOf(entries: Entry[], clarification: string): string {
  const taken = new Set<string>();
  const sheet = entries
    .filter((entry) => entry.answer.trim())
    .map((entry) => {
      const base = entry.question.trim() || clarification;
      // The sheet is keyed by its questions: two clarifications called the same would be one.
      let question = base;
      for (let n = 2; taken.has(question); n += 1) question = `${base} ${n}`;
      taken.add(question);
      return { question, answer: entry.answer.trim() };
    });
  return JSON.stringify(sheet);
}

/** What the source leaves open, answered where it is read. A blank one is simply not told to the
 * model. */
export function QuestionsStep({ batch, busy }: { batch: StoryBatch; busy: boolean }) {
  const t = useT();
  const [entries, setEntries] = useState(() => entriesOf(batch));
  const sheet = sheetOf(entries, t("stories.clarification"));
  const stored = JSON.stringify(
    parseQuestionAnswers(batch.question_answers).map((qa) => ({ question: qa.question, answer: qa.answer })),
  );
  // Compared as sets: the sheet follows the screen's order, the row the order they were answered in.
  const same = [...JSON.parse(sheet)].map((x) => JSON.stringify(x)).sort().join() === [...JSON.parse(stored)].map((x) => JSON.stringify(x)).sort().join();
  useAutosave(sheet, same, (next) => useStoriesStore.getState().setAnswers(batch.id, JSON.parse(next)));

  const patch = (key: string, fields: Partial<Entry>) =>
    setEntries((all) => all.map((entry) => (entry.key === key ? { ...entry, ...fields } : entry)));
  const add = () => {
    const key = crypto.randomUUID();
    setEntries((all) => [...all, { key, question: "", answer: "", asked: false }]);
    requestAnimationFrame(() => document.getElementById(`clar-${key}`)?.focus());
  };
  const remove = (entry: Entry) => {
    const at = entries.indexOf(entry);
    setEntries((all) => all.filter((one) => one.key !== entry.key));
    offerUndo(t("stories.clarificationRemoved"), () =>
      setEntries((all) => (all.some((one) => one.key === entry.key) ? all : [...all.slice(0, at), entry, ...all.slice(at)])),
    );
  };

  const addButton = (
    <button type="button" disabled={busy} onClick={add} className={buttonClass({ variant: "ghost" })}>
      <Plus size={13} />
      {t("stories.addClarification")}
    </button>
  );

  if (entries.length === 0) {
    return (
      <StepEmpty
        icon={CircleCheck}
        title={t("stories.noQuestions")}
        subtitle={t(batch.generated_at ? "stories.noQuestionsHint" : "stories.noQuestionsYet")}
        action={addButton}
      />
    );
  }

  return (
    <StepPage>
      <StepSection title={t("stories.questionsTitle")} hint={t("stories.questionsHint")}>
        <div className="space-y-4">
          {entries.map((entry) => (
            <div key={entry.key} className="space-y-1.5">
              {entry.asked ? (
                <p className="text-[13px] font-medium leading-snug text-[var(--cf-text)]">{entry.question}</p>
              ) : (
                <div className="flex items-center gap-1.5">
                  <input
                    id={`clar-${entry.key}`}
                    value={entry.question}
                    readOnly={busy}
                    onChange={(e) => patch(entry.key, { question: e.target.value })}
                    placeholder={t("stories.clarificationAbout")}
                    aria-label={t("stories.clarificationAbout")}
                    className={fieldClass({ className: "min-w-0 flex-1 font-medium" })}
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => remove(entry)}
                    title={t("stories.removeClarification")}
                    aria-label={t("stories.removeClarification")}
                    className={iconButtonClass({})}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              )}
              <textarea
                value={entry.answer}
                rows={2}
                readOnly={busy}
                onChange={(e) => patch(entry.key, { answer: e.target.value })}
                placeholder={t("stories.answerPlaceholder")}
                aria-label={entry.question || t("stories.answerPlaceholder")}
                className={AREA_CLASS}
              />
            </div>
          ))}
        </div>
        {addButton}
      </StepSection>
    </StepPage>
  );
}
