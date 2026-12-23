import { useMemo, useState } from "react";
import { ArrowRight, SquarePen } from "lucide-react";
import { ChatModelPicker } from "../../ai/ChatModelPicker";
import { buttonClass, iconButtonClass } from "../../common/Button";
import { Select } from "../../common/Select";
import { parseCriteria } from "../../../lib/gherkin";
import { useT } from "../../../state/languageStore";
import { parseVerdicts, parseVerifyProjectIds, useStoriesStore } from "../../../state/storiesStore";
import { useActiveProjects } from "../../../state/workspaceStore";
import type { StoryBatch, StoryDraft, StoryVerdict } from "../../../types/domain";
import { VERDICT } from "../storyStatus";
import { StoryVerifyPromptModal } from "../StoryVerifyPromptModal";
import { LabeledField, ROWS_CLASS, StepPage, StepSection } from "./parts";
import { RepoChoice } from "./RepoChoice";

const NONE: StoryDraft[] = [];
/** What a check of new work is read for, first to last: what is there, what is half there, what is
 * missing, what nobody could tell. */
const ORDER: StoryVerdict[] = ["pass", "partial", "fail", "unknown"];

/** One line of a criterion: what has to happen, which is what tells two of them apart. */
function gist(text: string): string {
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  const named = lines.find((line) => /^(escenario|scenario)\s*:/i.test(line));
  return named?.replace(/^[^:]*:\s*/, "") || lines.find((line) => /^(entonces|then)\b/i.test(line)) || lines[0] || "";
}

/** Each criterion against the code of the repositories chosen here, with where it was found. */
export function CheckStep({ batch, busy }: { batch: StoryBatch; busy: boolean }) {
  const t = useT();
  const store = useStoriesStore.getState;
  const repos = useActiveProjects();
  const stories = useStoriesStore((s) => s.storiesByBatch[batch.id]) ?? NONE;
  const [editingPrompt, setEditingPrompt] = useState(false);
  const chosen = parseVerifyProjectIds(batch.verify_project_ids);

  const results = useMemo(
    () =>
      stories
        .map((story) => {
          const verdicts = parseVerdicts(story.verify_criteria);
          return { story, rows: parseCriteria(story.acceptance_criteria).map((text, at) => ({ text, at, verdict: verdicts[at] })) };
        })
        .filter((one) => one.rows.some((row) => row.verdict)),
    [stories],
  );
  const count = (verdict: StoryVerdict) => results.reduce((n, one) => n + one.rows.filter((row) => row.verdict?.verdict === verdict).length, 0);

  const goTo = (story: StoryDraft, at: number) => {
    store().openStory(batch.id, story.id);
    store().setStoryPart("criteria");
    store().setStep(batch.id, "stories");
    requestAnimationFrame(() =>
      requestAnimationFrame(() => document.getElementById(`crit-${story.id}-${at}`)?.scrollIntoView({ block: "center" })),
    );
  };

  return (
    <StepPage>
      <StepSection title={t("stories.reposRead")} hint={t("stories.checkHint")}>
        {repos.length === 0 ? (
          <p className="text-[12.5px] text-[var(--cf-warning)]">{t("qa.noRepos")}</p>
        ) : (
          <RepoChoice repos={repos} chosen={chosen} disabled={busy} onChange={(ids) => void store().setVerifyProjects(batch.id, ids)} />
        )}
        {chosen.length > 1 && (
          <LabeledField label={t("qa.featureRepository")} hint={t("qa.featureRepositoryHint")} className="max-w-xs">
            <Select
              size="field"
              value={batch.feature_project_id ?? chosen[0]}
              ariaLabel={t("qa.featureRepository")}
              onChange={(value) => void store().setFeatureProject(batch.id, value || null)}
              options={chosen.map((id) => ({ value: id, label: repos.find((repo) => repo.id === id)?.name ?? id }))}
            />
          </LabeledField>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <ChatModelPicker task="story_verify" liveModel={null} chatActive={false} title={t("stories.checkModelHint")} />
          <button type="button" onClick={() => setEditingPrompt(true)} className={buttonClass({ variant: "ghost", size: "sm" })}>
            <SquarePen size={12} />
            {t("qa.editVerifyPrompt")}
          </button>
        </div>
      </StepSection>

      {results.length > 0 && (
        <StepSection
          title={t("stories.checkResult")}
          hint={
            batch.verified_at
              ? t("qa.lastVerified", {
                  at: new Date(batch.verified_at).toLocaleString(),
                  provider: batch.verify_provider || "—",
                  model: batch.verify_model || "—",
                })
              : undefined
          }
          action={
            <span className="flex flex-wrap gap-x-3 gap-y-1 text-[12px] font-medium tabular-nums">
              {ORDER.filter((verdict) => count(verdict) > 0).map((verdict) => (
                <span key={verdict} className={VERDICT[verdict].color}>
                  {t(`stories.checkCount.${verdict}`, { n: count(verdict) })}
                </span>
              ))}
            </span>
          }
        >
          <div className="space-y-4">
            {results.map(({ story, rows }) => (
              <div key={story.id} className="space-y-1.5">
                <h4 className="text-[13px] font-medium text-[var(--cf-text)]">{story.title || t("stories.untitledStory")}</h4>
                <ul className={ROWS_CLASS}>
                  {rows.map(({ text, at, verdict }) => {
                    const look = VERDICT[verdict?.verdict ?? "unknown"] ?? VERDICT.unknown;
                    const Icon = look.icon;
                    return (
                      <li key={at} className="flex items-start gap-2.5 px-3 py-2">
                        <Icon size={14} className={`mt-[3px] shrink-0 ${look.color}`} />
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <p className="break-words text-[13px] leading-snug text-[var(--cf-text)]">{gist(text) || t("stories.criterionN", { n: at + 1 })}</p>
                          <p className={`text-[11.5px] ${look.color}`}>
                            {t(look.labelKey)}
                            {verdict?.covered_by_test && ` · ${t("stories.hasTest")}`}
                          </p>
                          {verdict?.note && <p className="text-[12px] leading-snug text-[var(--cf-text-muted)]">{verdict.note}</p>}
                          {verdict?.evidence.map((where) => (
                            <p key={where} className="break-all font-mono text-[11px] text-[var(--cf-text-muted)]">
                              {where}
                            </p>
                          ))}
                        </div>
                        <button type="button" onClick={() => goTo(story, at)} title={t("stories.openCriterion")} aria-label={t("stories.openCriterion")} className={iconButtonClass({ size: "xs" })}>
                          <ArrowRight size={13} />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
        </StepSection>
      )}

      {results.length === 0 && !busy && (
        <p className="text-[12.5px] text-[var(--cf-text-muted)]">{t(stories.length === 0 ? "stories.checkNoStories" : "stories.checkNever")}</p>
      )}
      {editingPrompt && <StoryVerifyPromptModal onClose={() => setEditingPrompt(false)} />}
    </StepPage>
  );
}
