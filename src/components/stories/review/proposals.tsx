import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, ChevronRight, Pencil, Repeat2, Trash2, Undo2 } from "lucide-react";
import { buttonClass, iconButtonClass } from "../../common/Button";
import { Markdown } from "../../common/Markdown";
import { MarkdownEditor } from "../../common/MarkdownEditor";
import { chipClass, fieldClass } from "../../common/recipes";
import {
  criterionText,
  isRewrite,
  shownFormat,
  type CriterionProposal,
  type Decision,
  type DescriptionProposal,
  type PublishPart,
  type TaskProposal,
} from "../../../lib/workItemReview";
import { useT } from "../../../state/languageStore";
import { useWorkItemReviewStore } from "../../../state/workItemReviewStore";
import { CriterionText, criterionSummary } from "./criterionText";
import { CopyButton, KindChip, PlanningRow, RepoChip, review, useEditable } from "./parts";

const AREA =
  "block w-full resize-y rounded-md border border-[var(--cf-field-border)] bg-[var(--cf-field)] px-2.5 py-2 text-[12.5px] leading-relaxed text-[var(--cf-text)] outline-none focus:border-[var(--cf-accent)]";

const rowsFor = (text: string, least: number) => Math.min(24, Math.max(least, text.split("\n").length + 1));

/** What every proposal has around its text: what it is, why, and what was decided about it. */
function ProposalCard({
  part,
  id,
  proposal,
  head,
  copy,
  editing,
  onEdit,
  summary,
  onDecide,
  children,
}: {
  part: PublishPart;
  id: string;
  proposal: { decision?: Decision; hand?: boolean; rationale?: string; evidence: string[] };
  head: ReactNode;
  copy: string;
  editing: boolean;
  onEdit: (editing: boolean) => void;
  /** The one line a discarded proposal is folded down to. */
  summary: string;
  onDecide: (decision: Decision) => void;
  children: ReactNode;
}) {
  const t = useT();
  const editable = useEditable();
  const decision = proposal.decision ?? "";
  const discarded = decision === "discarded";

  // The button that was pressed is replaced by the opposite one, so the keyboard goes with it.
  const actions = useRef<HTMLDivElement>(null);
  const pressed = useRef(false);
  useEffect(() => {
    if (!pressed.current) return;
    pressed.current = false;
    actions.current?.querySelector("button")?.focus();
  }, [decision]);
  const decide = (next: Decision) => {
    pressed.current = true;
    if (next) onEdit(false);
    onDecide(next);
  };

  return (
    <article
      className={`rounded-lg border bg-[var(--cf-surface)] px-3 py-2.5 ${
        decision === "accepted"
          ? "border-[color-mix(in_oklab,var(--cf-success)_45%,var(--cf-border))]"
          : "border-[var(--cf-border)]"
      }`}
    >
      <div className="flex min-h-[22px] flex-wrap items-center gap-1.5">
        {head}
        <span className="ml-auto flex shrink-0 items-center gap-0.5">
          <CopyButton text={copy} />
          {editable && !discarded && (
            <button
              type="button"
              onClick={() => onEdit(!editing)}
              aria-pressed={editing}
              title={t(editing ? "huReview.doneEditing" : "huReview.edit")}
              aria-label={t(editing ? "huReview.doneEditing" : "huReview.edit")}
              className={iconButtonClass({ size: "xs", active: editing })}
            >
              {editing ? <Check size={12} /> : <Pencil size={12} />}
            </button>
          )}
        </span>
      </div>

      {discarded ? (
        <p className="mt-1.5 truncate text-[12.5px] text-[var(--cf-text-faint)] line-through">{summary}</p>
      ) : (
        <div className="mt-2 space-y-2">
          {children}
          {proposal.rationale && (
            <p className="break-words text-[12px] leading-snug text-[var(--cf-text-muted)]">{proposal.rationale}</p>
          )}
          {proposal.evidence.length > 0 && (
            <p className="break-words font-mono text-[10.5px] text-[var(--cf-text-muted)]">{proposal.evidence.join(" · ")}</p>
          )}
        </div>
      )}

      {(editable || decision) && (
        <div ref={actions} className="mt-2.5 flex flex-wrap items-center gap-1.5">
          {decision && (
            <span className={chipClass(decision === "accepted" ? "ok" : "neutral")}>
              {decision === "accepted" && <Check size={11} />}
              {t(proposal.hand ? "rev.byHand" : decision === "accepted" ? "rev.accepted" : "rev.discarded")}
            </span>
          )}
          {!editable ? null : proposal.hand ? (
            <button
              type="button"
              onClick={() => review().removeProposal(part, id)}
              className={buttonClass({ variant: "ghost", size: "sm" })}
            >
              <Trash2 size={11} />
              {t("rev.remove")}
            </button>
          ) : decision ? (
            <button type="button" onClick={() => decide("")} className={buttonClass({ variant: "ghost", size: "sm" })}>
              {t("rev.change")}
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => decide("accepted")}
                className={buttonClass({ variant: "secondary", size: "sm" })}
              >
                <Check size={11} />
                {t("rev.accept")}
              </button>
              <button type="button" onClick={() => decide("discarded")} className={buttonClass({ variant: "ghost", size: "sm" })}>
                {t("rev.discard")}
              </button>
            </>
          )}
        </div>
      )}
    </article>
  );
}

export function DescriptionCard({ proposal }: { proposal: DescriptionProposal }) {
  const t = useT();
  const editable = useEditable();
  const itemId = useWorkItemReviewStore((s) => s.item?.id);
  const [editing, setEditing] = useState(Boolean(proposal.hand));
  return (
    <ProposalCard
      part="description"
      id=""
      proposal={proposal}
      head={
        proposal.previous && editable ? (
          <button
            type="button"
            onClick={() => review().swapDescription()}
            title={t("rev.previousHint")}
            className={buttonClass({ variant: "ghost", size: "sm" })}
          >
            <Undo2 size={11} />
            {t("rev.previous")}
          </button>
        ) : null
      }
      copy={proposal.description}
      editing={editing}
      onEdit={setEditing}
      summary={criterionSummary(proposal.description)}
      onDecide={(decision) => review().decideDescription(decision)}
    >
      {editing && editable ? (
        <div className="h-[26rem] max-h-[70vh]">
          <MarkdownEditor
            value={proposal.description}
            onChange={(text) => review().editDescription(text)}
            placeholder={t("rev.descriptionPlaceholder")}
            ariaLabel={t("rev.descriptionProposal")}
            historyKey={`${itemId}:proposal`}
          />
        </div>
      ) : (
        <Markdown source={proposal.description} className="cf-markdown-preview break-words text-[13px]" />
      )}
    </ProposalCard>
  );
}

export function CriterionCard({ proposal, startEditing }: { proposal: CriterionProposal; startEditing: boolean }) {
  const t = useT();
  const editable = useEditable();
  const count = useWorkItemReviewStore((s) => s.criteria.length);
  const [editing, setEditing] = useState(startEditing);
  const shown = shownFormat(proposal);
  const text = criterionText(proposal);
  const formatLabel = { gherkin: t("huReview.formatGherkin"), checklist: t("huReview.formatChecklist") };

  return (
    <ProposalCard
      part="criteria"
      id={proposal.id}
      proposal={proposal}
      head={
        <>
          <b className="text-[12.5px] font-semibold text-[var(--cf-text)]">
            {isRewrite(proposal, count) ? t("rev.replaces", { n: proposal.replaces }) : t("huReview.newCriterion")}
          </b>
          {proposal.format !== "ambos" && !proposal.hand && (
            <span className="text-[11px] text-[var(--cf-text-muted)]">{formatLabel[proposal.format]}</span>
          )}
          {/* The two texts are one requirement written two ways: only the chosen one is published. */}
          {proposal.format === "ambos" && (
            <span role="group" aria-label={t("rev.format")} className="flex items-center gap-1">
              {(["gherkin", "checklist"] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  disabled={!editable}
                  aria-pressed={proposal.pick === option}
                  onClick={() => review().editCriterionProposal(proposal.id, { pick: option })}
                  className={chipClass(proposal.pick === option ? "accent" : "neutral", "disabled:opacity-60")}
                >
                  {formatLabel[option]}
                </button>
              ))}
            </span>
          )}
          <RepoChip repo={proposal.repo} />
        </>
      }
      copy={text}
      editing={editing}
      onEdit={setEditing}
      summary={criterionSummary(text)}
      onDecide={(decision) => review().decideCriterion(proposal.id, decision)}
    >
      {editing && editable ? (
        <textarea
          autoFocus
          value={text}
          rows={rowsFor(text, 4)}
          aria-label={t("rev.criterionText")}
          placeholder={t("rev.criterionPlaceholder")}
          // The heading lines are in the text being typed, so they stop being fields of their own.
          onChange={(e) =>
            review().editCriterionProposal(proposal.id, { [shown]: e.target.value, title: "", slice: "", risk: "" })
          }
          className={`${AREA} font-mono`}
        />
      ) : (
        <CriterionText text={text} format={shown} />
      )}
    </ProposalCard>
  );
}

const QUESTIONS = [
  ["what", "¿Qué?"],
  ["how", "¿Cómo?"],
  ["why", "¿Para qué?"],
] as const;

export function TaskCard({ proposal, startEditing }: { proposal: TaskProposal; startEditing: boolean }) {
  const t = useT();
  const editable = useEditable();
  const [editing, setEditing] = useState(startEditing);
  const [open, setOpen] = useState(startEditing);
  // A prompt of the workspace's own may answer in one block instead of the three questions.
  const asked = QUESTIONS.some(([part]) => proposal[part].trim());

  /** `detail` is what gets published, spelled the way the backend composes it, so it follows. */
  const answer = (part: "what" | "how" | "why", value: string) => {
    const next = { ...proposal, [part]: value };
    review().editTaskProposal(proposal.id, {
      [part]: value,
      detail: QUESTIONS.filter(([each]) => next[each].trim())
        .map(([each, label]) => `**${label}**\n${next[each].trim()}`)
        .join("\n\n"),
    });
  };
  const edit = (next: boolean) => {
    setEditing(next);
    if (next) setOpen(true);
  };

  return (
    <ProposalCard
      part="tasks"
      id={proposal.id}
      proposal={proposal}
      head={
        <>
          <KindChip kind={proposal.kind} />
          <RepoChip repo={proposal.repo} />
        </>
      }
      copy={`${proposal.title}\n\n${proposal.detail}`}
      editing={editing}
      onEdit={edit}
      summary={proposal.title}
      onDecide={(decision) => review().decideTask(proposal.id, decision)}
    >
      {editing && editable ? (
        <input
          autoFocus
          value={proposal.title}
          onChange={(e) => review().editTaskProposal(proposal.id, { title: e.target.value })}
          placeholder={t("huReview.taskTitlePlaceholder")}
          aria-label={t("huReview.taskTitlePlaceholder")}
          className={fieldClass({ className: "w-full" })}
        />
      ) : (
        <button
          type="button"
          onClick={() => setOpen((was) => !was)}
          aria-expanded={open}
          className="flex w-full items-start gap-1 rounded text-left text-[13px] font-medium leading-snug text-[var(--cf-text)]"
        >
          <ChevronRight
            size={13}
            className={`mt-[2px] shrink-0 text-[var(--cf-text-muted)] transition-transform ${open ? "rotate-90" : ""}`}
          />
          <span className="min-w-0 break-words">{proposal.title.trim() || t("rev.untitledTask")}</span>
        </button>
      )}

      <PlanningRow
        priority={proposal.priority}
        hours={proposal.estimate_hours}
        kind={proposal.kind}
        readOnly={!editable}
        onPriority={(priority) => review().editTaskProposal(proposal.id, { priority })}
        onHours={(estimate_hours) => review().editTaskProposal(proposal.id, { estimate_hours })}
      />

      {open &&
        (!asked ? (
          editing && editable ? (
            <textarea
              value={proposal.detail}
              rows={rowsFor(proposal.detail, 5)}
              aria-label={t("rev.taskDetail")}
              onChange={(e) => review().editTaskProposal(proposal.id, { detail: e.target.value })}
              className={AREA}
            />
          ) : (
            <Markdown source={proposal.detail} className="cf-markdown-preview break-words text-[12.5px]" />
          )
        ) : (
          QUESTIONS.filter(([part]) => editing || proposal[part].trim()).map(([part, label]) => (
            <div key={part}>
              <p className="text-[11.5px] font-semibold text-[var(--cf-text-muted)]">{label}</p>
              {editing && editable ? (
                <textarea
                  value={proposal[part]}
                  rows={rowsFor(proposal[part], 2)}
                  aria-label={label}
                  onChange={(e) => answer(part, e.target.value)}
                  className={`${AREA} mt-1`}
                />
              ) : (
                <Markdown source={proposal[part]} className="cf-markdown-preview break-words text-[12.5px]" />
              )}
            </div>
          ))
        ))}
    </ProposalCard>
  );
}

/** One of the item's own criteria: struck when an accepted proposal replaces it or it is being taken
 * out, with the two things a person does to it without a model. */
export function BoardCriterion({
  text,
  at,
  fate,
  format,
  onRewrite,
}: {
  text: string;
  at: number;
  fate: "" | "replaced" | "removed";
  format: "gherkin" | "checklist";
  onRewrite: () => void;
}) {
  const t = useT();
  const editable = useEditable();
  const removed = fate === "removed";
  return (
    <div className="group rounded-lg border border-[var(--cf-border)] px-3 py-2">
      <div className="flex min-h-[22px] items-center gap-1.5">
        <span className="font-mono text-[11px] text-[var(--cf-text-muted)]">{at + 1}</span>
        {fate && (
          <span className={chipClass(removed ? "bad" : "neutral")}>{t(removed ? "rev.willRemove" : "rev.willReplace")}</span>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-0.5">
          <CopyButton text={text} />
          {editable && fate !== "replaced" && (
            <>
              {!removed && (
                <button
                  type="button"
                  onClick={onRewrite}
                  title={t("rev.rewrite")}
                  aria-label={t("rev.rewrite")}
                  className={iconButtonClass({ size: "xs" })}
                >
                  <Repeat2 size={12} />
                </button>
              )}
              <button
                type="button"
                onClick={() => review().toggleRemovedCriterion(at)}
                title={t(removed ? "rev.keepCriterion" : "rev.removeCriterion")}
                aria-label={t(removed ? "rev.keepCriterion" : "rev.removeCriterion")}
                className={iconButtonClass({ size: "xs" })}
              >
                {removed ? <Undo2 size={12} /> : <Trash2 size={12} />}
              </button>
            </>
          )}
        </span>
      </div>
      <div className={fate ? "line-through opacity-55" : ""}>
        <CriterionText text={text} format={format} />
      </div>
    </div>
  );
}
