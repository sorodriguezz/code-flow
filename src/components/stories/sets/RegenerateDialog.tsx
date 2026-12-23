import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { ApiModal, GhostButton, PrimaryButton } from "../../api/ApiModal";
import { Checkbox } from "../../common/Checkbox";
import { useT } from "../../../state/languageStore";
import { handOf, useStoriesStore } from "../../../state/storiesStore";
import type { StoryBatch, StoryDraft } from "../../../types/domain";
import { ROWS_CLASS } from "./parts";

/** Generating again over stories that are there: how many go, and which ones a person worked on and
 * stay unless they say otherwise. */
export function RegenerateDialog({ batch, stories, onClose }: { batch: StoryBatch; stories: StoryDraft[]; onClose: () => void }) {
  const t = useT();
  const pending = stories.filter((story) => story.work_item_id === 0);
  const worked = pending.map((story) => ({ story, hand: handOf(batch, story) })).filter((one) => one.hand !== null);
  const [keep, setKeep] = useState(() => new Set(worked.map((one) => one.story.id)));
  const going = pending.length - keep.size;

  return (
    <ApiModal
      icon={RefreshCw}
      title={t("stories.regenerateTitle")}
      onClose={onClose}
      footer={
        <span className="ml-auto flex items-center gap-2">
          <GhostButton onClick={onClose}>{t("common.cancel")}</GhostButton>
          <PrimaryButton
            onClick={() => {
              onClose();
              useStoriesStore.getState().setStep(batch.id, "stories");
              void useStoriesStore.getState().generate(batch.id, undefined, [...keep]);
            }}
          >
            {t("stories.generateStories")}
          </PrimaryButton>
        </span>
      }
    >
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3 text-[13px] leading-relaxed text-[var(--cf-text)]">
        <p>{going === 0 ? t("stories.regenerateNone") : t("stories.regenerateReplaces", { n: going })}</p>
        {worked.length > 0 && (
          <ul className={ROWS_CLASS}>
            {worked.map(({ story, hand }) => (
              <li key={story.id}>
                <label className="flex cursor-pointer items-center gap-2.5 px-3 py-2 hover:bg-[var(--cf-hover)]">
                  <Checkbox
                    checked={keep.has(story.id)}
                    onChange={() =>
                      setKeep((was) => {
                        const next = new Set(was);
                        if (!next.delete(story.id)) next.add(story.id);
                        return next;
                      })
                    }
                  />
                  <span className="min-w-0 flex-1 break-words">{t("stories.keepStory", { title: story.title || t("stories.untitledStory") })}</span>
                  <span className="shrink-0 text-[12px] text-[var(--cf-text-muted)]">{t(hand === "added" ? "stories.byHand" : "stories.edited")}</span>
                </label>
              </li>
            ))}
          </ul>
        )}
        <p className="text-[12.5px] text-[var(--cf-text-muted)]">{t("stories.regenerateUndoable")}</p>
      </div>
    </ApiModal>
  );
}
