import {
  BadgeCheck,
  CirclePlay,
  Database,
  FolderGit2,
  GitCommitHorizontal,
  Library,
  Send,
  Workflow,
  BookOpen,
  BookText,
  Bot,
  Box,
  FileText,
  GitBranch,
  GitPullRequest,
  LayoutTemplate,
  ListOrdered,
  MessageSquare,
  Mic,
  Network,
  Package,
  ShieldCheck,
  SquareKanban,
  Ticket,
  Users,
  type LucideIcon,
} from "lucide-react";
import { SOURCE_LABEL } from "../quality/model";
import type { QualitySource } from "../../types/quality";
import type { TranslationKey } from "../i18n/translations";
import type { LinkKind, LinkNeighbor, LinkStage, LinkCard } from "../../types/links";

/** What each kind of thing is called and drawn as, wherever «Hilo» lists one. */

export const KIND_LABEL: Record<LinkKind, TranslationKey> = {
  note: "links.kind.note",
  meeting: "links.kind.meeting",
  story: "links.kind.story",
  ticket: "links.kind.ticket",
  backlog: "links.kind.backlog",
  design: "links.kind.design",
  diagram: "links.kind.diagram",
  doc: "links.kind.doc",
  task: "links.kind.task",
  chain: "links.kind.chain",
  team_run: "links.kind.team_run",
  sandbox: "links.kind.sandbox",
  chat: "links.kind.chat",
  artifact: "links.kind.artifact",
  review: "links.kind.review",
  branch: "links.kind.branch",
  pr: "links.kind.pr",
  check: "links.kind.check",
  repo: "links.kind.repo",
  commit: "links.kind.commit",
  pipeline_run: "links.kind.pipeline_run",
  api_collection: "links.kind.api_collection",
  api_request: "links.kind.api_request",
  db_connection: "links.kind.db_connection",
  flow: "links.kind.flow",
};

export const KIND_ICON: Record<LinkKind, LucideIcon> = {
  note: FileText,
  meeting: Mic,
  story: BookOpen,
  ticket: Ticket,
  backlog: SquareKanban,
  design: LayoutTemplate,
  diagram: Network,
  doc: BookText,
  task: Bot,
  chain: ListOrdered,
  team_run: Users,
  sandbox: Box,
  chat: MessageSquare,
  artifact: Package,
  review: ShieldCheck,
  branch: GitBranch,
  pr: GitPullRequest,
  check: BadgeCheck,
  repo: FolderGit2,
  commit: GitCommitHorizontal,
  pipeline_run: CirclePlay,
  api_collection: Library,
  api_request: Send,
  db_connection: Database,
  flow: Workflow,
};

export const STAGE_LABEL: Record<LinkStage, TranslationKey> = {
  origin: "links.stage.origin",
  requirement: "links.stage.requirement",
  design: "links.stage.design",
  code: "links.stage.code",
  verification: "links.stage.verification",
  docs: "links.stage.docs",
  talk: "links.stage.talk",
};

/** The records another feature keeps that «Hilo» reads as links (`links::derived`), each with the
 *  sentence that says what it is. The same list as `said` in `links/tools.rs`. */
export const VIA_LABEL = {
  ticket_branch: "links.how.ticket_branch",
  ticket_pr: "links.how.ticket_pr",
  branch_pr: "links.how.branch_pr",
  review_pr: "links.how.review_pr",
  check_subject: "links.how.check_subject",
  backlog_ticket: "links.how.backlog_ticket",
  backlog_work: "links.how.backlog_work",
  story_ticket: "links.how.story_ticket",
  chain_ticket: "links.how.chain_ticket",
  chain_task: "links.how.chain_task",
  team_task: "links.how.team_task",
  team_branch: "links.how.team_branch",
  task_branch: "links.how.task_branch",
  sandbox_story: "links.how.sandbox_story",
  sandbox_task: "links.how.sandbox_task",
  meeting_note: "links.how.meeting_note",
  note_continues: "links.how.note_continues",
  note_related: "links.how.note_related",
  chat_artifact: "links.how.chat_artifact",
  chat_parent: "links.how.chat_parent",
  check_commit: "links.how.check_commit",
  flow_repo: "links.how.flow_repo",
  origin_repo: "links.how.origin_repo",
  collection_request: "links.how.collection_request",
} as const satisfies Record<string, TranslationKey>;

/** How a link came to be, in a few words. */
export function howKey(link: Pick<LinkNeighbor, "rel" | "via" | "origin" | "outgoing">): TranslationKey {
  if (link.rel === "derived") return (VIA_LABEL as Record<string, TranslationKey>)[link.via] ?? "links.how.other";
  if (link.rel === "mentions") return link.outgoing ? "links.how.mentionsOut" : "links.how.mentionsIn";
  if (link.rel === "produced") return link.outgoing ? "links.how.producedOut" : "links.how.producedIn";
  return link.origin === "ai" ? "links.how.ai" : link.origin === "manual" ? "links.how.manual" : "links.how.other";
}

/** Whether a link can be taken away here: one someone made, or one the app wrote down on its own.
 *  A link another feature keeps is undone where it was made. */
export const canUnlink = (link: Pick<LinkNeighbor, "linkId">): boolean => link.linkId !== null;

/** A card's name as it is drawn. A run of a check («Estado del commit») is named by its source, in the
 *  person's language, with the line the source left; everything else by its own title. */
export function titleOf(card: LinkCard, t: (key: TranslationKey) => string): string {
  if (card.kind !== "check") return card.title;
  const source = typeof card.nav?.source === "string" ? (card.nav.source as QualitySource) : null;
  const label = source && SOURCE_LABEL[source] ? t(SOURCE_LABEL[source]) : card.title;
  const summary = typeof card.nav?.summary === "string" ? card.nav.summary.trim() : "";
  return summary ? `${label} · ${summary}` : label;
}
