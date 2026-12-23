import { useEffect, useMemo } from "react";
import { Download, ListChecks, Plus } from "lucide-react";
import { AiSparkles } from "../../common/AiGlyph";
import { buttonClass, iconButtonClass } from "../../common/Button";
import { rowClass } from "../../common/recipes";
import { lintBatch, parseCriteria } from "../../../lib/gherkin";
import { counted } from "../../../lib/stories/counted";
import { boardName, storyGap } from "../../../lib/stories/storyState";
import { coverageBadge } from "../../../lib/stories/testCases";
import { useT } from "../../../state/languageStore";
import { handOf, useStoriesStore } from "../../../state/storiesStore";
import { useStoryTestsStore } from "../../../state/storyTestsStore";
import type { StoryBatch, StoryDraft } from "../../../types/domain";
import { VERDICT } from "../storyStatus";
import { StepEmpty } from "./parts";
import { StoryEditor } from "./StoryEditor";

const NONE: StoryDraft[] = [];

/** What a row says under its title: where the story is, or the first thing it lacks. */
function RowState({ batch, story }: { batch: StoryBatch; story: StoryDraft }) {
  const t = useT();
  const verdict = story.verify_status ? VERDICT[story.verify_status] : null;
  const gap = storyGap(story);
  const Mark = verdict?.icon;
  const tested = coverageBadge(useStoryTestsStore((s) => s.overview[batch.id]?.[story.id]));
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-[11.5px] text-[var(--cf-text-muted)]">
      {story.work_item_id > 0 ? (
        <span className="truncate text-[var(--cf-success)]">
          {t("stories.publishedAs", { id: boardName(story) })}
          {story.board_state && ` · ${story.board_state}`}
        </span>
      ) : story.status === "error" ? (
        <span className="truncate text-[var(--cf-danger)]">{t("stories.withError")}</span>
      ) : gap ? (
        <span className="truncate text-[var(--cf-warning)]">{t(gap)}</span>
      ) : (
        <span className="truncate">
          {counted(t, "stories.criteriaN", parseCriteria(story.acceptance_criteria).length)}
          {handOf(batch, story) && ` · ${t(handOf(batch, story) === "added" ? "stories.byHand" : "stories.edited")}`}
        </span>
      )}
      {tested && (
        <span title={t("stories.tests.badgeHint")} className="ml-auto shrink-0 tabular-nums">
          {t("stories.tests.badge", { passing: tested.passing, criteria: tested.criteria })}
        </span>
      )}
      {verdict && Mark && (
        <span title={t(verdict.labelKey)} className={`shrink-0 ${tested ? "" : "ml-auto"} ${verdict.color}`}>
          <Mark size={12} />
        </span>
      )}
    </span>
  );
}

/** The stories of a set, one on screen at a time: the list to choose from, the open one beside it.
 * Where both do not fit, one takes the place of the other. */
export function StoriesStep({
  batch,
  generating,
  onExport,
  onGenerate,
  onReview,
}: {
  batch: StoryBatch;
  generating: boolean;
  onExport: (x: number, y: number) => void;
  onGenerate: () => void;
  onReview: (story: StoryDraft) => void;
}) {
  const t = useT();
  const store = useStoriesStore.getState;
  const stories = useStoriesStore((s) => s.storiesByBatch[batch.id]) ?? NONE;
  const chosen = useStoriesStore((s) => s.openStoryByBatch[batch.id]);
  const quality = useMemo(() => lintBatch(stories), [stories]);
  const at = Math.max(0, stories.findIndex((story) => story.id === chosen));
  const story = stories[at];
  /** Only one somebody chose takes the list's place when there is room for one. */
  const opened = Boolean(chosen && story?.id === chosen);

  // The open one stays in sight while going through them with the arrows.
  useEffect(() => {
    if (opened) document.getElementById(`story-row-${chosen}`)?.scrollIntoView({ block: "nearest" });
  }, [chosen, opened]);

  const add = async () => {
    const id = await store().addStory(batch.id);
    if (id) requestAnimationFrame(() => document.getElementById(`story-title-${id}`)?.focus());
  };

  if (!story) {
    return (
      <StepEmpty
        icon={ListChecks}
        title={t("stories.noStories")}
        subtitle={t(generating ? "stories.noStoriesWriting" : "stories.noStoriesYet")}
        action={
          <span className="flex flex-wrap justify-center gap-2">
            <button type="button" disabled={generating} onClick={onGenerate} className={buttonClass({ variant: "secondary" })}>
              <AiSparkles size={13} />
              {t("stories.generateStories")}
            </button>
            <button type="button" disabled={generating} onClick={() => void add()} className={buttonClass({ variant: "ghost" })}>
              <Plus size={13} />
              {t("stories.addStory")}
            </button>
          </span>
        }
      />
    );
  }

  return (
    <div className="@container/set flex min-h-0 flex-1 overflow-hidden">
      <div
        className={`${opened ? "hidden @2xl/set:flex" : "flex"} min-h-0 w-full shrink-0 flex-col border-[var(--cf-border)] @2xl/set:w-[280px] @2xl/set:border-r @5xl/set:w-[320px]`}
      >
        <div className="flex h-10 shrink-0 items-center gap-0.5 pl-3.5 pr-2">
          <span
            className="mr-auto min-w-0 truncate text-[12px] text-[var(--cf-text-muted)]"
            title={t("qa.batchQualityHint", { clean: quality.clean, warnings: quality.warnings, errors: quality.errors })}
          >
            {counted(t, "stories.countStories", stories.length)} · {t("stories.qualityOf", { score: quality.score })}
          </span>
          <button
            type="button"
            onClick={(e) => {
              const box = e.currentTarget.getBoundingClientRect();
              onExport(box.left, box.bottom + 4);
            }}
            aria-haspopup="menu"
            title={t("stories.export")}
            aria-label={t("stories.export")}
            className={iconButtonClass({})}
          >
            <Download size={14} />
          </button>
          <button type="button" disabled={generating} onClick={() => void add()} title={t("stories.addStory")} aria-label={t("stories.addStory")} className={iconButtonClass({})}>
            <Plus size={15} />
          </button>
        </div>
        <div className="min-h-0 flex-1 space-y-px overflow-y-auto px-1.5 pb-2">
          {stories.map((one) => (
            <button
              key={one.id}
              id={`story-row-${one.id}`}
              type="button"
              aria-current={one.id === story.id || undefined}
              onClick={() => store().openStory(batch.id, one.id)}
              className={rowClass(false, `py-1.5 ${one.id === story.id ? "@2xl/set:bg-[var(--cf-accent-soft)] @2xl/set:hover:bg-[var(--cf-accent-soft)]" : ""}`)}
            >
              <span className="min-w-0 flex-1">
                <span className="line-clamp-2 text-[13px] leading-snug">{one.title || t("stories.untitledStory")}</span>
                <RowState batch={batch} story={one} />
              </span>
            </button>
          ))}
        </div>
      </div>
      <div className={`${opened ? "block" : "hidden @2xl/set:block"} @container min-h-0 min-w-0 flex-1 overflow-y-auto`}>
        <StoryEditor
          key={story.id}
          batch={batch}
          story={story}
          index={at}
          total={stories.length}
          readOnly={generating}
          onGo={(by) => store().openStory(batch.id, stories[at + by]?.id ?? story.id)}
          onBack={() => store().openStory(batch.id, null)}
          onReview={() => onReview(story)}
        />
      </div>
    </div>
  );
}
