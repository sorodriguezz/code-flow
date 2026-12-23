import { useState } from "react";
import { FileSearch, SquarePen } from "lucide-react";
import { ChatModelPicker } from "../../ai/ChatModelPicker";
import { ModelTag } from "../../ai/ModelTag";
import { buttonClass } from "../../common/Button";
import { chipClass } from "../../common/recipes";
import { useAutosave } from "../../../lib/pendingEdits";
import { useT } from "../../../state/languageStore";
import { useStoriesStore } from "../../../state/storiesStore";
import type { StoryBatch } from "../../../types/domain";
import { SOURCE_KIND } from "../storyStatus";
import { StoryPromptModal } from "../StoryPromptModal";
import { StoryRunPromptModal } from "../StoryRunPromptModal";
import { AREA_CLASS, StepPage, StepSection } from "./parts";

/** Where the stories come from and what the model is told about it: everything the next generation
 * reads, in the place it is started from. */
export function SourceStep({ batch, busy }: { batch: StoryBatch; busy: boolean }) {
  const t = useT();
  const store = useStoriesStore.getState;
  const [text, setText] = useState(batch.source_text);
  const [instructions, setInstructions] = useState(batch.instructions);
  const [editingPrompt, setEditingPrompt] = useState(false);
  const [showingPrompt, setShowingPrompt] = useState(false);
  useAutosave(text, text === batch.source_text, (next) => store().setSource(batch.id, next));
  useAutosave(instructions, instructions === batch.instructions, (next) => store().setInstructions(batch.id, next));
  const { icon: SourceIcon, labelKey } = SOURCE_KIND[batch.source_kind];

  return (
    <StepPage>
      <StepSection
        title={t("stories.stepSource")}
        action={
          <span className={chipClass("neutral", "min-w-0 max-w-full shrink")} title={batch.source_ref || undefined}>
            <SourceIcon size={12} className="shrink-0" />
            <span className="min-w-0 truncate">{batch.source_ref || t(labelKey)}</span>
          </span>
        }
      >
        <textarea
          value={text}
          rows={14}
          readOnly={busy}
          onChange={(e) => setText(e.target.value)}
          aria-label={t("stories.sourceTextLabel")}
          className={AREA_CLASS}
        />
        {!text.trim() && <p className="text-[12px] text-[var(--cf-warning)]">{t("stories.sourceBlank")}</p>}
      </StepSection>

      <StepSection title={t("stories.forTheAi")} hint={t("stories.instructionsHint")}>
        <textarea
          data-ai-input
          value={instructions}
          rows={3}
          readOnly={busy}
          onChange={(e) => setInstructions(e.target.value)}
          placeholder={t("stories.instructionsPlaceholder")}
          aria-label={t("stories.forTheAi")}
          className={AREA_CLASS}
        />
        <div className="flex flex-wrap items-center gap-2">
          <ChatModelPicker task="stories" liveModel={null} chatActive={false} title={t("stories.modelTagHint")} />
          <button type="button" onClick={() => setShowingPrompt(true)} className={buttonClass({ variant: "ghost", size: "sm" })}>
            <FileSearch size={12} />
            {t("stories.usedPrompt")}
          </button>
          <button type="button" onClick={() => setEditingPrompt(true)} className={buttonClass({ variant: "ghost", size: "sm" })}>
            <SquarePen size={12} />
            {t("stories.editPrompt")}
          </button>
        </div>
        {/* Which model wrote what is there now: frozen on the set, so it stays true after the
            routing moves on. */}
        {batch.generated_at && batch.provider && (
          <p className="flex flex-wrap items-center gap-1.5 text-[12px] text-[var(--cf-text-muted)]">
            {t("stories.generatedWithHint", { when: new Date(batch.generated_at).toLocaleString() })}
            <ModelTag providerId={batch.provider} model={batch.model} />
          </p>
        )}
      </StepSection>

      {editingPrompt && <StoryPromptModal onClose={() => setEditingPrompt(false)} />}
      {showingPrompt && <StoryRunPromptModal batchId={batch.id} onClose={() => setShowingPrompt(false)} />}
    </StepPage>
  );
}
