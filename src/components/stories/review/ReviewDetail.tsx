import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  CloudUpload,
  Copy,
  ExternalLink,
  FlaskConical,
  FolderGit2,
  Info,
  Layers,
  Lock,
  LockOpen,
  MoreHorizontal,
  Plus,
  RefreshCw,
  ScanSearch,
  Square,
  Trash2,
  Wrench,
} from "lucide-react";
import { AiGlyph } from "../../common/AiGlyph";
import { LoadingDots } from "../../common/BouncingDots";
import { buttonClass, iconButtonClass } from "../../common/Button";
import { ContextMenu, type MenuItem } from "../../common/ContextMenu";
import { EmptyState } from "../../common/EmptyState";
import { Markdown } from "../../common/Markdown";
import { chipClass } from "../../common/recipes";
import { ThinkingOrb } from "../../common/ThinkingOrb";
import { boardLabelKey } from "../../../lib/boardLabel";
import { useShortcutHandlers } from "../../../lib/shortcutHandlers";
import { openExternalUrl } from "../../../lib/tauri/commands";
import { htmlToText } from "../../../lib/workItemHtml";
import { isRewrite, stagedCount, stagedOf, type Decision, type PublishPart, type Staged } from "../../../lib/workItemReview";
import { useT } from "../../../state/languageStore";
import { pushErrorToast } from "../../../state/toastStore";
import { kindOf, stagesRunning, useWorkItemReviewStore } from "../../../state/workItemReviewStore";
import { useActiveProjects } from "../../../state/workspaceStore";
import type { BoardWorkItem, BoardWorkItemChild, WorkItemReviewStage } from "../../../types/domain";
import { SaveStatus } from "../shared/SaveStatus";
import { looksLikeChecklist } from "./criterionText";
import { ItemDetailsDialog } from "./ItemDetailsDialog";
import { EffortChip, KindChip, Provenance, copyText, counted, review, stateTone, useEditable } from "./parts";
import { BoardCriterion, CriterionCard, DescriptionCard, TaskCard } from "./proposals";
import { PublishDialog } from "./PublishDialog";
import { ReadsDialog } from "./ReadsDialog";

const openUrl = (url: string) => void openExternalUrl(url).catch((e: unknown) => pushErrorToast(String(e)));

const saveOwed = () => {
  if (review().dirty) void review().saveNow();
};

/** Under a button, which is where its menu opens. */
const below = (button: HTMLElement) => {
  const box = button.getBoundingClientRect();
  return { x: box.left, y: box.bottom + 4 };
};

/** The open review: what the board says on one side, what is proposed for it on the other, and what
 *  goes out at the bottom. */
export function ReviewDetail({ onBack }: { onBack?: () => void }) {
  const t = useT();
  const item = useWorkItemReviewStore((s) => s.item);
  const sessionId = useWorkItemReviewStore((s) => s.sessionId);
  const loading = useWorkItemReviewStore((s) => s.loading);

  // Leaving the screen writes what the timer still owes: the window may close before it fires.
  useEffect(() => () => saveOwed(), []);

  if (!item) {
    return loading ? (
      <div className="flex h-full flex-1 items-center justify-center">
        <LoadingDots label={t("huReview.loading")} />
      </div>
    ) : (
      <EmptyState icon={ScanSearch} title={t("rev.emptyTitle")} subtitle={t("rev.emptyHint")} />
    );
  }
  // Keyed: the open menu, dialog and editors are all about one review.
  return <OpenReview key={sessionId} item={item} onBack={onBack} />;
}

function OpenReview({ item, onBack }: { item: BoardWorkItem; onBack?: () => void }) {
  const t = useT();
  const sessionId = useWorkItemReviewStore((s) => s.sessionId);
  const status = useWorkItemReviewStore((s) => s.status);
  const [dialog, setDialog] = useState<"reads" | "publish" | "details" | null>(null);
  const root = useRef<HTMLDivElement>(null);
  // Taken even with nothing owed, so it never falls through to the Editor's own save.
  useShortcutHandlers({ "stories.save": saveOwed }, { root });
  const close = () => setDialog(null);

  return (
    <div ref={root} className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <Header item={item} onBack={onBack} onDialog={setDialog} />
      <div className="@container/rev min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[1500px] space-y-7 px-4 py-4">
          {status !== "open" && (
            <p className="text-[12px] text-[var(--cf-text-muted)]">
              {t(status === "published" ? "huReview.closedPublishedHint" : "huReview.closedHint")}
            </p>
          )}
          <DescriptionSection item={item} />
          <CriteriaSection />
          <TasksSection item={item} />
        </div>
      </div>
      {status === "open" && <PublishBar onPublish={() => setDialog("publish")} />}

      {dialog === "reads" && <ReadsDialog onClose={close} />}
      {dialog === "publish" && <PublishDialog key={sessionId} onClose={close} />}
      {dialog === "details" && <ItemDetailsDialog onClose={close} />}
    </div>
  );
}

// ---------- the header ----------

function Header({
  item,
  onBack,
  onDialog,
}: {
  item: BoardWorkItem;
  onBack?: () => void;
  onDialog: (dialog: "reads" | "details") => void;
}) {
  const t = useT();
  const sessionId = useWorkItemReviewStore((s) => s.sessionId);
  const title = useWorkItemReviewStore((s) => s.title);
  const provider = useWorkItemReviewStore((s) => s.provider);
  const status = useWorkItemReviewStore((s) => s.status);
  const save = useWorkItemReviewStore((s) => (s.saving ? "saving" : s.saveError ? "error" : s.dirty ? "saving" : "saved"));
  const picked = useWorkItemReviewStore((s) => s.projectIds);
  const repos = useActiveProjects().filter((repo) => picked.includes(repo.id));
  const editable = useEditable();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [ending, setEnding] = useState(false);
  const [bringing, setBringing] = useState(false);

  const board = t(boardLabelKey(provider));
  const ref = item.key || `#${item.id}`;
  const reads = repos.length === 0 ? t("rev.readsItem") : t("rev.reads", { repos: repos.map((repo) => repo.name).join(", ") });
  const end = async (act: (id: string) => Promise<void>) => {
    setEnding(true);
    await act(sessionId);
    setEnding(false);
  };

  const items: MenuItem[] = [
    { label: t("huReview.copyId"), icon: Copy, onClick: () => copyText(item.key || String(item.id), t("huReview.copied")) },
    { label: t("rev.details"), icon: Info, onClick: () => onDialog("details") },
    {
      label: t("rev.bringBoard"),
      icon: RefreshCw,
      disabled: !editable || bringing,
      onClick: () => {
        setBringing(true);
        void review()
          .bringBoard()
          .finally(() => setBringing(false));
      },
    },
    {
      label: t("rev.delete"),
      icon: Trash2,
      danger: true,
      separated: true,
      onClick: () => void review().removeSession(sessionId),
    },
  ];

  return (
    <header className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-[var(--cf-border)] px-3 py-2">
      {onBack && (
        <button type="button" onClick={onBack} title={t("rev.back")} aria-label={t("rev.back")} className={iconButtonClass({ size: "sm" })}>
          <ArrowLeft size={15} />
        </button>
      )}
      <h2 className="min-w-40 flex-1 basis-60 truncate text-[14px] font-semibold text-[var(--cf-text)]" title={title}>
        <span className="mr-1.5 font-mono text-[12px] font-normal text-[var(--cf-text-muted)]">{ref}</span>
        {title}
      </h2>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[11.5px] text-[var(--cf-text-muted)]">
        {item.work_item_type && <span className={chipClass("neutral")}>{item.work_item_type}</span>}
        {item.state.trim() && (
          <span className={`shrink-0 rounded-[5px] border px-1.5 text-[11px] font-medium leading-[18px] ${stateTone(item.state)}`}>
            {item.state}
          </span>
        )}
        <EffortChip item={item} editable={editable} />
        <SaveStatus state={save} onRetry={() => void review().saveNow()} />
        {status === "open" ? (
          <>
            <button
              type="button"
              onClick={() => onDialog("reads")}
              title={reads}
              className={buttonClass({ variant: "secondary", size: "sm", className: "max-w-60" })}
            >
              <FolderGit2 size={12} className="shrink-0" />
              <span className="min-w-0 truncate">{reads}</span>
            </button>
            <button
              type="button"
              disabled={ending || !editable}
              onClick={() => void end(review().closeReview)}
              title={t("huReview.closeReviewHint")}
              className={buttonClass({ variant: "secondary", size: "sm" })}
            >
              <Lock size={12} />
              {t("huReview.closeReview")}
            </button>
          </>
        ) : (
          <>
            <span className={chipClass("neutral")}>
              <Lock size={11} />
              {t(status === "published" ? "huReview.statusPublished" : "huReview.statusClosed")}
            </span>
            <button
              type="button"
              disabled={ending}
              onClick={() => void end(review().reopen)}
              className={buttonClass({ variant: "secondary", size: "sm" })}
            >
              <LockOpen size={12} />
              {t("rev.reopen")}
            </button>
          </>
        )}
        <button
          type="button"
          disabled={!item.url}
          onClick={() => openUrl(item.url)}
          title={t("huReview.openInAzure", { board })}
          aria-label={t("huReview.openInAzure", { board })}
          className={iconButtonClass({ size: "sm" })}
        >
          <ExternalLink size={13} />
        </button>
        <button
          type="button"
          onClick={(e) => {
            const at = below(e.currentTarget);
            setMenu((was) => (was ? null : at));
          }}
          title={t("rev.more")}
          aria-label={t("rev.more")}
          aria-haspopup="menu"
          aria-expanded={menu !== null}
          className={iconButtonClass({ size: "sm" })}
        >
          <MoreHorizontal size={15} />
        </button>
      </div>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)} />}
    </header>
  );
}

// ---------- the sections ----------

/** One part of the item: its name, what was published of it, asking the AI, and its two columns. */
function Section({
  part,
  title,
  stages,
  ask,
  board,
  proposals,
}: {
  part: PublishPart;
  title: string;
  stages: WorkItemReviewStage[];
  ask: ReactNode;
  board: ReactNode;
  proposals: ReactNode;
}) {
  const t = useT();
  const published = useWorkItemReviewStore((s) => s.published[part]);
  const running = useWorkItemReviewStore((s) => stages.some((stage) => stagesRunning(s)[stage]));
  const open = useWorkItemReviewStore((s) => s.status === "open");
  const at = published && new Date(published.at).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });
  return (
    <section aria-label={title}>
      <div className="mb-2.5 flex min-h-6 flex-wrap items-center gap-x-3 gap-y-1">
        <h3 className="text-[14px] font-semibold text-[var(--cf-text)]">{title}</h3>
        {published && (
          <span className={chipClass("ok")}>
            {part === "description" ? t("rev.publishedAt", { at: at ?? "" }) : t("rev.publishedCount", { n: published.count, at: at ?? "" })}
          </span>
        )}
        <span className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2">
          {running ? (
            <>
              <span role="status" className="flex items-center gap-1.5 text-[12px] text-[var(--cf-text-muted)]">
                <ThinkingOrb size="sm" />
                {t("rev.working")}
              </span>
              <button
                type="button"
                onClick={() => {
                  for (const stage of stages) void review().stop(stage);
                }}
                title={t("huReview.stopHint")}
                className={buttonClass({ variant: "secondary", size: "sm" })}
              >
                <Square size={10} />
                {t("huReview.stop")}
              </button>
            </>
          ) : (
            <>
              <Provenance stages={stages} />
              {open && ask}
            </>
          )}
        </span>
      </div>
      <div className="grid gap-4 @3xl/rev:grid-cols-2 @3xl/rev:gap-5">
        <div className="min-w-0 space-y-2">
          <p className="text-[12px] font-medium text-[var(--cf-text-muted)]">{t("rev.onBoard")}</p>
          {board}
        </div>
        <div className="min-w-0 space-y-2">{proposals}</div>
      </div>
    </section>
  );
}

function AskButton({ again, onAsk }: { again: string | null; onAsk: (e: React.MouseEvent<HTMLButtonElement>) => void }) {
  const t = useT();
  const editable = useEditable();
  return (
    <button type="button" disabled={!editable} onClick={onAsk} className={buttonClass({ variant: "secondary", size: "sm" })}>
      <AiGlyph size={12} />
      {again ?? t("rev.ask")}
    </button>
  );
}

/** The proposals' heading, with deciding the undecided ones at once when there are several. */
function ProposalsHead({ part, undecided }: { part?: "criteria" | "tasks"; undecided?: number }) {
  const t = useT();
  const editable = useEditable();
  const rest = (decision: Decision, label: string) => (
    <button
      type="button"
      onClick={() => part && review().decideRest(part, decision)}
      className={buttonClass({ variant: "ghost", size: "sm" })}
    >
      {label}
    </button>
  );
  return (
    <div className="flex min-h-[18px] flex-wrap items-center gap-1">
      <p className="mr-auto text-[12px] font-medium text-[var(--cf-text-muted)]">{t(part ? "rev.proposals" : "rev.proposal")}</p>
      {editable && (undecided ?? 0) > 1 && (
        <>
          {rest("accepted", t("rev.acceptAll"))}
          {rest("discarded", t("rev.discardAll"))}
        </>
      )}
    </div>
  );
}

/** What the proposals' side says with nothing in it: never asked, or asked and nothing to change. */
function NoProposals({ found }: { found: string | null }) {
  const t = useT();
  return (
    <p className="rounded-lg border border-dashed border-[var(--cf-border)] px-3 py-2.5 text-[12.5px] text-[var(--cf-text-muted)]">
      {found ?? t("rev.none")}
    </p>
  );
}

function ByHandButton({ label, onClick }: { label: string; onClick: (e: React.MouseEvent<HTMLButtonElement>) => void }) {
  return (
    <button type="button" onClick={onClick} className={buttonClass({ variant: "ghost", size: "sm" })}>
      <Plus size={12} />
      {label}
    </button>
  );
}

const Box = ({ children }: { children: ReactNode }) => (
  <div className="rounded-lg border border-[var(--cf-border)] px-3 py-2.5">{children}</div>
);

function Prose({ text }: { text: string }) {
  const t = useT();
  return text.trim() ? (
    <Markdown source={text} className="cf-markdown-preview break-words text-[13px]" />
  ) : (
    <p className="text-[12.5px] text-[var(--cf-text-muted)]">{t("huReview.noDescription")}</p>
  );
}

function DescriptionSection({ item }: { item: BoardWorkItem }) {
  const t = useT();
  const description = useWorkItemReviewStore((s) => s.description);
  const reproSteps = useWorkItemReviewStore((s) => s.reproSteps);
  const proposal = useWorkItemReviewStore((s) => s.proposedDescription);
  const produced = useWorkItemReviewStore((s) => s.producedByStage.description);
  const editable = useEditable();
  const bug = kindOf(item.work_item_type) === "bug";
  return (
    <Section
      part="description"
      title={t(bug ? "huReview.fieldRepro" : "huReview.tab_description")}
      stages={["description"]}
      ask={<AskButton again={proposal ? t("rev.askAnother") : null} onAsk={() => void review().run("description")} />}
      board={
        <>
          <Box>
            <Prose text={bug ? reproSteps : description} />
          </Box>
          {/* A bug's form does not show its description, but somebody may have filled it in. */}
          {bug && description.trim() && (
            <Box>
              <p className="mb-1 text-[12px] font-medium text-[var(--cf-text-muted)]">{t("huReview.tab_description")}</p>
              <Prose text={description} />
            </Box>
          )}
        </>
      }
      proposals={
        <>
          <ProposalsHead />
          {proposal ? (
            <DescriptionCard key={proposal.hand ? "hand" : "ai"} proposal={proposal} />
          ) : (
            <NoProposals found={produced === 0 ? t("huReview.nothingDescription") : null} />
          )}
          {editable && !proposal && <ByHandButton label={t("rev.writeByHand")} onClick={() => review().addDescription()} />}
        </>
      }
    />
  );
}

function CriteriaSection() {
  const t = useT();
  const criteria = useWorkItemReviewStore((s) => s.criteria);
  const proposals = useWorkItemReviewStore((s) => s.proposedCriteria);
  const removed = useWorkItemReviewStore((s) => s.removedCriteria);
  const produced = useWorkItemReviewStore((s) => s.producedByStage.criteria);
  const editable = useEditable();
  /** The one just added by hand, which opens ready to type in. */
  const [added, setAdded] = useState("");
  const replaced = new Set(
    proposals.filter((c) => c.decision === "accepted" && isRewrite(c, criteria.length)).map((c) => c.replaces - 1),
  );
  return (
    <Section
      part="criteria"
      title={t("huReview.tab_criteria")}
      stages={["criteria"]}
      ask={<AskButton again={proposals.length > 0 ? t("rev.askMore") : null} onAsk={() => void review().run("criteria")} />}
      board={
        criteria.length === 0 ? (
          <NoneOnBoard text={t("huReview.noCriteria")} />
        ) : (
          criteria.map((text, at) => (
            <BoardCriterion
              key={at}
              text={text}
              at={at}
              fate={replaced.has(at) ? "replaced" : removed.includes(at) ? "removed" : ""}
              format={looksLikeChecklist(text) ? "checklist" : "gherkin"}
              onRewrite={() => setAdded(review().addCriterion(at))}
            />
          ))
        )
      }
      proposals={
        <>
          <ProposalsHead part="criteria" undecided={proposals.filter((c) => !c.decision).length} />
          {proposals.map((proposal) => (
            <CriterionCard key={proposal.id} proposal={proposal} startEditing={proposal.id === added} />
          ))}
          {proposals.length === 0 && <NoProposals found={produced === 0 ? t("huReview.nothingCriteria") : null} />}
          {editable && <ByHandButton label={t("rev.addCriterion")} onClick={() => setAdded(review().addCriterion())} />}
        </>
      }
    />
  );
}

function NoneOnBoard({ text }: { text: string }) {
  return <p className="py-1 text-[12.5px] text-[var(--cf-text-muted)]">{text}</p>;
}

function TasksSection({ item }: { item: BoardWorkItem }) {
  const t = useT();
  const proposals = useWorkItemReviewStore((s) => s.proposedTasks);
  const dev = useWorkItemReviewStore((s) => s.producedByStage.tasks);
  const qa = useWorkItemReviewStore((s) => s.producedByStage.tasksqa);
  const editable = useEditable();
  const [added, setAdded] = useState("");
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);

  const ran = [dev, qa].filter((produced) => produced !== undefined);
  const nothing = ran.length > 0 && ran.every((produced) => produced === 0);
  // The work before its verification, as it will be created.
  const ordered = [...proposals.filter((task) => task.kind !== "qa"), ...proposals.filter((task) => task.kind === "qa")];
  const isQa = (child: BoardWorkItemChild) => /^\s*\[QA\]/i.test(child.title);
  const children = [...item.children.filter((child) => !isQa(child)), ...item.children.filter(isQa)];

  const toggle = (button: HTMLElement, items: MenuItem[]) => {
    const at = below(button);
    setMenu((was) => (was ? null : { ...at, items }));
  };

  return (
    <>
      <Section
        part="tasks"
        title={t("huReview.tab_tasks")}
        stages={["tasks", "tasksqa"]}
        ask={
          <button
            type="button"
            disabled={!editable}
            aria-haspopup="menu"
            onClick={(e) =>
              toggle(e.currentTarget, [
                { label: t("rev.askDev"), icon: Wrench, onClick: () => void review().runTasks("dev") },
                { label: t("rev.askQa"), icon: FlaskConical, onClick: () => void review().runTasks("qa") },
                { label: t("rev.askBoth"), icon: Layers, onClick: () => void review().runTasks("both") },
              ])
            }
            className={buttonClass({ variant: "secondary", size: "sm" })}
          >
            <AiGlyph size={12} />
            {t(proposals.length > 0 ? "rev.askMore" : "rev.ask")}
            <ChevronDown size={11} />
          </button>
        }
        board={
          children.length === 0 ? (
            <NoneOnBoard text={t("huReview.noTasks")} />
          ) : (
            children.map((child) => <BoardTask key={child.key || child.id} child={child} qa={isQa(child)} />)
          )
        }
        proposals={
          <>
            <ProposalsHead part="tasks" undecided={proposals.filter((task) => !task.decision).length} />
            {ordered.map((proposal) => (
              <TaskCard key={proposal.id} proposal={proposal} startEditing={proposal.id === added} />
            ))}
            {proposals.length === 0 && <NoProposals found={nothing ? t("huReview.nothingTasks") : null} />}
            {editable && (
              <ByHandButton
                label={t("rev.addTask")}
                onClick={(e) =>
                  toggle(e.currentTarget, [
                    { label: t("huReview.addTaskDev"), icon: Wrench, onClick: () => setAdded(review().addTask("dev", "plain")) },
                    { label: t("huReview.addTaskQaList"), icon: FlaskConical, onClick: () => setAdded(review().addTask("qa", "plain")) },
                    {
                      label: t("huReview.addTaskQaGherkin"),
                      icon: FlaskConical,
                      onClick: () => setAdded(review().addTask("qa", "gherkin")),
                    },
                  ])
                }
              />
            )}
          </>
        }
      />
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
    </>
  );
}

/** A task the item already has: its title, and what it says when opened. */
function BoardTask({ child, qa }: { child: BoardWorkItemChild; qa: boolean }) {
  const t = useT();
  const board = t(boardLabelKey(useWorkItemReviewStore((s) => s.provider)));
  const [open, setOpen] = useState(false);
  const content = open ? htmlToText(child.description_html).trim() : "";
  return (
    <div className="rounded-lg border border-[var(--cf-border)] px-3 py-2">
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => setOpen((was) => !was)}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded text-left text-[12.5px] text-[var(--cf-text)]"
        >
          <ChevronRight
            size={12}
            className={`shrink-0 text-[var(--cf-text-muted)] transition-transform ${open ? "rotate-90" : ""}`}
          />
          <KindChip kind={qa ? "qa" : "dev"} />
          <span className="min-w-0 truncate" title={child.title}>
            {child.title}
          </span>
        </button>
        {child.state && (
          <span className={`shrink-0 rounded-[5px] border px-1.5 text-[11px] font-medium leading-[18px] ${stateTone(child.state)}`}>
            {child.state}
          </span>
        )}
        {child.url && (
          <button
            type="button"
            onClick={() => openUrl(child.url)}
            title={t("huReview.openChildHint", { board })}
            aria-label={t("huReview.openChildHint", { board })}
            className={iconButtonClass({ size: "xs" })}
          >
            <ExternalLink size={12} />
          </button>
        )}
      </div>
      {open && (
        <div className="mt-2 space-y-1.5 pl-[18px]">
          <p className="text-[11.5px] text-[var(--cf-text-muted)]">
            <span className="font-mono">{child.key || `#${child.id}`}</span> · {child.assigned_to || t("huReview.unassigned")}
          </p>
          {content ? (
            <Markdown source={content} className="cf-markdown-preview break-words text-[12.5px]" />
          ) : (
            <p className="text-[12.5px] text-[var(--cf-text-muted)]">{t("huReview.taskNoContent")}</p>
          )}
        </div>
      )}
    </div>
  );
}

// ---------- the bottom bar ----------

function PublishBar({ onPublish }: { onPublish: () => void }) {
  const t = useT();
  const criteria = useWorkItemReviewStore((s) => s.criteria);
  const proposedDescription = useWorkItemReviewStore((s) => s.proposedDescription);
  const proposedCriteria = useWorkItemReviewStore((s) => s.proposedCriteria);
  const proposedTasks = useWorkItemReviewStore((s) => s.proposedTasks);
  const removedCriteria = useWorkItemReviewStore((s) => s.removedCriteria);
  const failed = useWorkItemReviewStore((s) => Object.keys(s.publishErrors).length > 0);
  const staged: Staged = stagedOf({ criteria, proposedDescription, proposedCriteria, proposedTasks, removedCriteria });
  const n = stagedCount(staged);
  const count = staged.criteria.length + staged.removed.length;
  const parts = [
    staged.description !== null && t("rev.partDescription"),
    count > 0 && counted(t, count, "rev.partCriterion", "rev.partCriteria"),
    staged.tasks.length > 0 && counted(t, staged.tasks.length, "rev.partTask", "rev.partTasks"),
  ].filter(Boolean);
  return (
    <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t border-[var(--cf-border)] px-4 py-2.5 text-[12.5px]">
      <p role="status" className="min-w-40 flex-1 text-[var(--cf-text-muted)]">
        {n === 0 ? (
          t("rev.acceptFirst")
        ) : (
          <>
            <b className="font-semibold text-[var(--cf-text)]">{t(failed ? "rev.stillWaiting" : "rev.waiting")}</b> {parts.join(" · ")}
          </>
        )}
      </p>
      <button type="button" disabled={n === 0} onClick={onPublish} className={buttonClass({ variant: "primary" })}>
        <CloudUpload size={13} />
        {t("rev.reviewAndPublish")}
      </button>
    </footer>
  );
}
