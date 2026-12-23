import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, Copy, History, MoreHorizontal, Trash2, TriangleAlert, Upload } from "lucide-react";
import { AiGlyph } from "../../common/AiGlyph";
import { buttonClass, iconButtonClass } from "../../common/Button";
import { ContextMenu, type MenuItem } from "../../common/ContextMenu";
import { LoadingDots } from "../../common/BouncingDots";
import { useShortcutHandlers } from "../../../lib/shortcutHandlers";
import { flushEdits, useAutosave } from "../../../lib/pendingEdits";
import { takeStoryFocus } from "../../../lib/links/openRef";
import { parseCriteria } from "../../../lib/gherkin";
import { useT } from "../../../state/languageStore";
import {
  firstStep,
  isPublishable,
  parseVerifyProjectIds,
  STORY_STEPS,
  unanswered,
  useStoriesStore,
  type StoryStep,
} from "../../../state/storiesStore";
import { useStoryTestsStore } from "../../../state/storyTestsStore";
import type { StoryBatch, StoryDraft } from "../../../types/domain";
import type { TranslationKey } from "../../../lib/i18n/translations";
import { LoadFailed } from "../shared/LoadFailed";
import { SaveStatus } from "../shared/SaveStatus";
import { reviewPublishedStory } from "../specLinks";
import { CheckStep } from "./CheckStep";
import { SetRun } from "./parts";
import { PublishStep } from "./PublishStep";
import { QuestionsStep } from "./QuestionsStep";
import { RegenerateDialog } from "./RegenerateDialog";
import { SourceStep } from "./SourceStep";
import { StoriesStep } from "./StoriesStep";
import { useSetExport } from "./useSetExport";

const STEP_LABEL: Record<StoryStep, TranslationKey> = {
  source: "stories.stepSource",
  questions: "stories.stepQuestions",
  stories: "stories.stepStories",
  check: "stories.stepCheck",
  publish: "stories.stepPublish",
};

/**
 * One set, in the five steps from a document to a board. They are places, not a wizard: any of them
 * opens at any time, and each one carries the settings it uses and the one button that moves on.
 */
export function BatchView({ batchId, onBack }: { batchId: string; onBack: () => void }) {
  const batch = useStoriesStore((s) => s.batches.find((b) => b.id === batchId) ?? null);
  return batch ? <OpenBatch key={batch.id} batch={batch} onBack={onBack} /> : null;
}

function OpenBatch({ batch, onBack }: { batch: StoryBatch; onBack: () => void }) {
  const t = useT();
  const id = batch.id;
  const store = useStoriesStore.getState;
  const stories = useStoriesStore((s) => s.storiesByBatch[id]);
  const loadError = useStoriesStore((s) => s.detailErrors[id]);
  const generating = useStoriesStore((s) => s.runByBatch[id] !== undefined);
  const verifying = useStoriesStore((s) => s.verifyRunByBatch[id] !== undefined);
  const publishing = useStoriesStore((s) => s.publishingByBatch[id] !== undefined);
  const saving = useStoriesStore((s) => s.saveByBatch[id]);
  const previous = useStoriesStore((s) => s.previousByBatch[id] !== undefined);
  const selected = useStoriesStore((s) => s.selectionByBatch[id]?.length ?? 0);
  const chosenStep = useStoriesStore((s) => s.stepByBatch[id]);
  const step = chosenStep ?? firstStep(batch, stories?.length ?? 1);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [regenerating, setRegenerating] = useState(false);
  const { items: exportItems, copyFeature } = useSetExport(id);

  const list = stories ?? [];
  const pending = list.filter((story) => story.work_item_id === 0);
  const questions = unanswered(batch).length;
  const loaded = stories !== undefined;

  const [title, setTitle] = useState(batch.title);
  // The name changed from somewhere else (the list's own rename, the chat): it is not this field's.
  const [seenTitle, setSeenTitle] = useState(batch.title);
  if (seenTitle !== batch.title) {
    if (title === seenTitle) setTitle(batch.title);
    setSeenTitle(batch.title);
  }
  useAutosave(title, !title.trim() || title.trim() === batch.title, (next) => store().rename(id, next));

  // A link that named one story («Hilo») opens on it.
  useEffect(() => {
    const named = stories?.find((story) => takeStoryFocus(id, story.id));
    if (!named) return;
    store().openStory(id, named.id);
    store().setStep(id, "stories");
  }, [id, stories, store]);

  const storyCount = stories?.length ?? 0;
  useEffect(() => {
    if (storyCount > 0) void useStoryTestsStore.getState().loadOverview(id);
  }, [id, storyCount]);

  const generate = async () => {
    await flushEdits();
    if (pending.length > 0) {
      setRegenerating(true);
      return;
    }
    store().setStep(id, "stories");
    void store().generate(id);
  };

  const root = useRef<HTMLDivElement>(null);
  useShortcutHandlers(
    {
      "stories.copyFeature": () => {
        if (list.length === 0) return false;
        copyFeature();
      },
      "stories.export": () => {
        const box = root.current?.getBoundingClientRect();
        if (!box || list.length === 0) return false;
        setMenu({ x: Math.max(box.left, box.right - 260), y: box.top + 88, items: exportItems });
      },
      // It is all saved as it is typed; the key only does it now.
      "stories.save": () => void flushEdits(),
    },
    { root },
  );

  const actions: MenuItem[] = [
    { label: t("stories.duplicateSet"), icon: Copy, disabled: generating || !loaded, onClick: () => void store().duplicate(id) },
    ...(previous ? [{ label: t("stories.goBack"), icon: History, disabled: generating, onClick: () => void store().goBack(id) }] : []),
    { label: t("stories.deleteBatch"), icon: Trash2, danger: true, separated: true, onClick: () => void store().remove(id) },
  ];

  const done: Record<StoryStep, boolean> = {
    source: Boolean(batch.source_text.trim()),
    questions: Boolean(batch.generated_at) && questions === 0,
    stories: list.length > 0,
    check: list.some((story) => story.verified_at !== ""),
    publish: list.length > 0 && pending.length === 0,
  };
  const busy = generating || !loaded;
  const readable = list.some((story) => parseCriteria(story.acceptance_criteria).length > 0);
  const repos = parseVerifyProjectIds(batch.verify_project_ids).length;
  const failed = list.some((story) => story.status === "error" && story.work_item_id === 0);

  const primary: { label: string; icon: React.ReactNode; run: () => void; off?: boolean; why?: string } = {
    source: {
      label: t(batch.generated_at ? "stories.regenerate" : "stories.generateStories"),
      icon: <AiGlyph size={13} onFill />,
      run: () => void generate(),
      off: busy || !batch.source_text.trim(),
    },
    questions: {
      label: t("stories.updateStories"),
      icon: <AiGlyph size={13} onFill />,
      run: () => void generate(),
      off: busy || !batch.generated_at,
    },
    stories:
      list.length === 0
        ? { label: t("stories.generateStories"), icon: <AiGlyph size={13} onFill />, run: () => void generate(), off: busy || !batch.source_text.trim() }
        : { label: t("stories.goCheck"), icon: <ArrowRight size={13} />, run: () => store().setStep(id, "check"), off: busy },
    check: {
      label: t(done.check ? "stories.checkAgain" : "stories.check"),
      icon: <AiGlyph size={13} onFill />,
      run: () => void store().verify(id),
      off: busy || verifying || repos === 0 || !readable,
      why: repos === 0 ? t("qa.verifyNoRepo") : !readable ? t("stories.checkNoStories") : undefined,
    },
    publish: {
      label: t(publishing ? "stories.publishing" : failed && selected > 0 ? "stories.retryN" : "stories.publishN", { n: selected }),
      icon: <Upload size={13} />,
      run: () => void store().publish(id),
      off: busy || publishing || selected === 0 || !isPublishable(batch),
      why: !isPublishable(batch) ? t("stories.targetIncomplete") : selected === 0 ? t("stories.nothingSelected") : undefined,
    },
  }[step];

  const review = (story: StoryDraft) => void reviewPublishedStory(batch, story);

  return (
    <div ref={root} className="@container/mid flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--cf-surface)]">
      <header className="flex h-12 shrink-0 items-center gap-1.5 pl-3 pr-2.5">
        <button type="button" onClick={onBack} title={t("wiki.back")} aria-label={t("wiki.back")} className={iconButtonClass({ size: "sm" })}>
          <ArrowLeft size={15} />
        </button>
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => {
            if (!title.trim()) setTitle(batch.title);
          }}
          aria-label={t("stories.batchName")}
          className="h-8 min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-1.5 text-[15px] font-semibold text-[var(--cf-text)] outline-none hover:border-[var(--cf-field-border)] focus:border-[var(--cf-accent)] focus:bg-[var(--cf-field)]"
        />
        <SaveStatus state={saving ?? "saved"} onRetry={() => store().retrySave(id)} />
        <button
          type="button"
          aria-haspopup="menu"
          title={t("api.moreActions")}
          aria-label={t("api.moreActions")}
          onClick={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            setMenu({ x: box.right - 220, y: box.bottom + 4, items: actions });
          }}
          className={iconButtonClass({})}
        >
          <MoreHorizontal size={15} />
        </button>
      </header>

      <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-b border-[var(--cf-border)] px-3 pb-2">
        <nav aria-label={t("stories.steps")} data-tour="stories-steps" className="flex min-w-0 flex-1 basis-full gap-0.5 overflow-x-auto @md/mid:basis-0 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {STORY_STEPS.map((one, at) => {
            const on = one === step;
            const label = t(STEP_LABEL[one]);
            return (
              <button
                key={one}
                type="button"
                aria-current={on ? "step" : undefined}
                aria-label={label}
                title={label}
                onClick={() => store().setStep(id, one)}
                className={`flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2 text-[13px] font-medium transition-colors duration-100 ${
                  on ? "bg-[var(--cf-accent-soft)] text-[var(--cf-text)]" : "text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
                }`}
              >
                <span
                  aria-hidden
                  className={`flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full text-[11px] tabular-nums ${
                    on
                      ? "bg-[var(--cf-accent-fill)] text-[var(--cf-on-accent)]"
                      : done[one]
                        ? "text-[var(--cf-success)] shadow-[inset_0_0_0_1px_currentColor]"
                        : "shadow-[inset_0_0_0_1px_var(--cf-border-strong)]"
                  }`}
                >
                  {done[one] && !on ? <Check size={11} /> : at + 1}
                </span>
                {/* Where the five do not fit, only the open one says its name. */}
                <span className={on ? "" : "hidden @3xl/mid:inline"}>{label}</span>
                {one === "questions" && questions > 0 && (
                  <span title={t("stories.questionsLeft", { n: questions })} className="rounded-full bg-[color-mix(in_oklab,var(--cf-warning)_16%,transparent)] px-1.5 text-[11px] tabular-nums text-[var(--cf-warning)]">
                    {questions}
                  </span>
                )}
                {one === "stories" && list.length > 0 && <span className="hidden text-[11.5px] font-normal tabular-nums text-[var(--cf-text-muted)] @md/mid:inline">{list.length}</span>}
              </button>
            );
          })}
        </nav>
        {!loadError && (
          <button type="button" disabled={primary.off} title={primary.why} onClick={primary.run} className={buttonClass({ variant: "primary" })}>
            {primary.icon}
            {primary.label}
          </button>
        )}
      </div>

      {batch.status === "error" && batch.last_error && !generating && (
        <p role="alert" className="flex shrink-0 items-start gap-1.5 border-b border-[var(--cf-border)] bg-[color-mix(in_oklab,var(--cf-danger)_7%,transparent)] px-3 py-2 text-[12px] leading-snug text-[var(--cf-danger)]">
          <TriangleAlert size={13} className="mt-[2px] shrink-0" />
          <span className="min-w-0 break-words">{batch.last_error}</span>
        </p>
      )}
      {generating && <SetRun batchId={id} kind="generate" />}
      {verifying && <SetRun batchId={id} kind="verify" />}

      {!loaded ? (
        loadError ? (
          <LoadFailed title={t("stories.setLoadFailed")} detail={`${t("stories.setLoadFailedHint")} ${loadError}`} onRetry={() => store().loadBatch(id)} />
        ) : (
          <div className="flex flex-1 items-center justify-center">
            <LoadingDots />
          </div>
        )
      ) : step === "source" ? (
        <SourceStep batch={batch} busy={generating} />
      ) : step === "questions" ? (
        // Remounted when a generation lands: its questions are other ones.
        <QuestionsStep key={batch.generated_at} batch={batch} busy={generating} />
      ) : step === "stories" ? (
        <StoriesStep
          batch={batch}
          generating={generating}
          onExport={(x, y) => setMenu({ x, y, items: exportItems })}
          onGenerate={() => void generate()}
          onReview={review}
        />
      ) : step === "check" ? (
        <CheckStep batch={batch} busy={verifying || generating} />
      ) : (
        <PublishStep batch={batch} busy={publishing || generating} onReview={review} />
      )}

      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
      {regenerating && <RegenerateDialog batch={batch} stories={list} onClose={() => setRegenerating(false)} />}
    </div>
  );
}
