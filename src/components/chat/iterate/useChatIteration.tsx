import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { splitAlternatives, type ChatAlternatives } from "../../../lib/chatAlternatives";
import { activePlan, adjustMessage, commentCount, planProgress, readPlanState, segmentMessage, segmentsOf, type PlanState } from "../../../lib/chatPlan";
import { answerableIndex, answersAsDecisions } from "../../../lib/chatQuestions";
import { flattenSteers } from "../../../lib/chatSteer";
import type { RewindPart } from "../../../lib/rewind";
import { commentsMessage, isStale, type TurnComment } from "../../../lib/turnComments";
import { aiCheckpointFile } from "../../../lib/tauri/commands";
import type { ChatDecision } from "../../../lib/tauri/iterationCommands";
import { aiMemoryCreate } from "../../../lib/tauri/memoryCommands";
import type { NoteTemplate } from "../../../types/notes";
import { NO_COMMENTS, NO_ITERATION, useChatIterationStore } from "../../../state/chatIterationStore";
import { confirmAction } from "../../../state/confirmStore";
import { useT } from "../../../state/languageStore";
import { useNotesStore } from "../../../state/notesStore";
import { pushErrorToast, pushSuccessToast } from "../../../state/toastStore";
import type { ChatIterationContextValue } from "./context";
import { DecisionsMenu } from "./DecisionsMenu";
import { IteratePicker } from "./IteratePicker";
import { RewindDialog } from "./RewindDialog";
import { TryTwoDialog } from "./TryTwoDialog";
import { YourTurnStrip, type StripAction } from "./YourTurnStrip";

interface IterationMessage {
  role: "user" | "assistant";
  content: string;
  isError?: boolean;
  isCancelled?: boolean;
}

/** What differs between the repository chat and the workspace chat: their stores, behind verbs. */
export interface ChatIterationHost {
  conversationId: string;
  workspaceId: string | null;
  /** The repository chat's repository; `null` in a workspace chat. */
  projectId: string | null;
  repos: readonly { id: string; name: string }[];
  messages: readonly IterationMessage[];
  sending: boolean;
  /** Something is waiting to be sent, or there is nowhere to run a turn: nothing new is offered. */
  blocked: boolean;
  planMode: boolean;
  /** What each message's turn changed, by index. */
  changes: readonly (readonly RewindPart[] | undefined)[];
  contentRef: RefObject<HTMLElement | null>;
  /** Sends `text` as the next question, with no files. */
  send: (text: string) => void;
  setPlanMode: (on: boolean) => void;
  /** Adds `text` to what is in the box and focuses it. */
  draft: (text: string) => void;
  rewindTo: (index: number) => Promise<boolean>;
  saveCopy?: () => Promise<void>;
}

const titleOf = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 80);

/**
 * The human side of a chat of the assistant: its plan run by stretches, the comments on what a turn
 * changed, going back to a point, its alternatives and its decisions — one hook for the repository
 * chat and the workspace chat, so what they offer cannot drift apart.
 *
 * Nothing in here calls a model: what costs tokens is a message sent with `host.send`, always from a
 * button the user pressed. No stretch of a plan starts another.
 */
export function useChatIteration(host: ChatIterationHost) {
  const t = useT();
  const { conversationId, messages, sending } = host;
  const live = useRef(host);
  live.current = host;
  useEffect(() => void useChatIterationStore.getState().load(conversationId), [conversationId]);
  // Cutting the conversation (going back, editing a question) takes the decisions of what left it.
  const shown = useRef({ conversationId, count: messages.length });
  useEffect(() => {
    const cut = shown.current.conversationId === conversationId && messages.length < shown.current.count;
    shown.current = { conversationId, count: messages.length };
    if (cut) void useChatIterationStore.getState().load(conversationId);
  }, [conversationId, messages.length]);
  const iteration = useChatIterationStore((s) => s.byConversation[conversationId]) ?? NO_ITERATION;
  const comments = useChatIterationStore((s) => s.comments[conversationId]) ?? NO_COMMENTS;
  const loaded = useChatIterationStore((s) => conversationId in s.byConversation);
  const canAct = !sending && !host.blocked;

  // ── Plan ───────────────────────────────────────────────────────────────────────────────────
  const found = useMemo(() => activePlan(messages), [messages]);
  const stored = found ? iteration.plans[found.plan.key] : undefined;
  const plan = useMemo(() => {
    if (!found || !loaded) return null;
    const state = readPlanState(stored, found.plan);
    // Only what was asked after the plan can be one of its stretches.
    return { key: found.plan.key, index: found.index, state, progress: planProgress(state, messages.slice(found.index + 1), sending) };
  }, [found, stored, loaded, messages, sending]);
  const planRef = useRef(plan);
  planRef.current = plan;

  const verbs = useMemo(() => {
    const store = () => useChatIterationStore.getState();
    const change = (state: PlanState) => planRef.current && store().setPlan(conversationId, planRef.current.key, state);
    /** Plan mode off first: a stretch changes files. */
    const execute = (state: PlanState, ids: string[], hasMore: boolean) => {
      const steps = state.steps.filter((step) => ids.includes(step.id));
      const text = segmentMessage(state, steps, hasMore, {
        runAll: t("iterate.plan.msgAll"),
        runSome: t("iterate.plan.msgSome"),
        stopAfter: t("iterate.plan.msgStop"),
        comment: t("iterate.plan.msgComment"),
      });
      // Kept before it is sent, so the transcript never holds a stretch the card does not know.
      change({ ...state, sent: [...state.sent.filter((s) => s.text !== text), { ids, text }] });
      live.current.setPlanMode(false);
      live.current.send(text);
    };
    return {
      change,
      run: (ignorePauses = false) => {
        const now = planRef.current;
        if (!now) return;
        const stretches = segmentsOf(now.progress.pending, ignorePauses);
        if (stretches.length > 0) execute(now.state, stretches[0].map((s) => s.id), stretches.length > 1);
      },
      retry: () => {
        const now = planRef.current;
        if (now?.progress.retry) execute(now.state, now.progress.retry.ids, now.progress.pending.length > 0);
      },
      settle: () => {
        const now = planRef.current;
        const retry = now?.progress.retry;
        if (now && retry) change({ ...now.state, sent: now.state.sent.map((s) => (s === retry ? { ...s, settled: true } : s)) });
      },
      adjust: () => {
        const now = planRef.current;
        if (!now) return;
        // The steps already done are done: only what is left is planned again.
        const text = adjustMessage({ ...now.state, steps: now.progress.pending }, t("iterate.plan.msgAdjust"), t("iterate.plan.msgComment"));
        live.current.setPlanMode(true);
        live.current.send(text);
      },
    };
  }, [conversationId, t]);

  // ── Comments on the changes ────────────────────────────────────────────────────────────────
  const setComments = useMemo(() => (next: readonly TurnComment[]) => useChatIterationStore.getState().setComments(conversationId, next), [conversationId]);
  const [sendingComments, setSendingComments] = useState(false);
  const sendComments = async () => {
    if (sendingComments) return;
    setSendingComments(true);
    try {
      const pending = useChatIterationStore.getState().comments[conversationId] ?? NO_COMMENTS;
      const stale = new Set<string>();
      // Each commented file once, as it is on disk at this moment. One that does not read is stale.
      const files = new Map<string, Promise<string | null>>();
      for (const comment of pending) {
        if (comment.side === "old") continue;
        const key = `${comment.repoPath}\n${comment.checkpointId}\n${comment.path}`;
        if (!files.has(key)) files.set(key, aiCheckpointFile(comment.repoPath, comment.checkpointId, comment.path).then((f) => f.after, () => null));
        if (isStale(comment, await files.get(key)!)) stale.add(comment.id);
      }
      if (pending.length === 0) return;
      live.current.send(commentsMessage(pending, { intro: t("iterate.comments.intro"), removed: t("iterate.comments.removed"), stale: t("iterate.comments.staleNote") }, stale));
      setComments(NO_COMMENTS);
    } finally {
      setSendingComments(false);
    }
  };
  const discardComments = async () => {
    if (await confirmAction(t("iterate.comments.discardConfirm", { n: comments.length }), true, t("iterate.comments.discard"))) setComments(NO_COMMENTS);
  };

  // ── Alternatives and decisions ─────────────────────────────────────────────────────────────
  const [trial, setTrial] = useState<{ alternatives: ChatAlternatives; asked: string } | null>(null);
  const addDecision = useMemo(
    () => async (text: string, source: "selection" | "manual") => {
      if (await useChatIterationStore.getState().addDecision(conversationId, text, source)) pushSuccessToast(t("iterate.decisions.saved"));
    },
    [conversationId, t],
  );

  const context = useMemo<ChatIterationContextValue>(
    () => ({
      plan: plan && { key: plan.key, state: plan.state, progress: plan.progress, canAct, ...verbs },
      comments,
      setComments,
      answered: (questions, answers) => {
        void (async () => {
          for (const text of answersAsDecisions(questions, answers)) await useChatIterationStore.getState().addDecision(conversationId, text, "question");
        })();
      },
      choose: (alternatives, index) => {
        const option = alternatives.options[index];
        if (!option) return;
        void useChatIterationStore.getState().addDecision(conversationId, alternatives.question ? `${alternatives.question} → ${option.title}` : option.title, "alternative");
        live.current.send(t("iterate.alt.message", { title: option.title }));
      },
      tryTwo: (alternatives, asked) => setTrial({ alternatives, asked: flattenSteers(asked) }),
    }),
    [plan, canAct, verbs, comments, setComments, conversationId, t],
  );

  const goTo = (decision: ChatDecision) => {
    const at = Date.parse(decision.at);
    const turns = [...(host.contentRef.current?.querySelectorAll<HTMLElement>("[data-at]") ?? [])];
    // The last thing said by then: the answer the decision was taken on.
    const before = turns.filter((el) => Date.parse(el.dataset.at ?? "") <= at);
    (before[before.length - 1] ?? turns[0])?.scrollIntoView({ block: "center", behavior: "smooth" });
  };
  const toMemory = async (decision: ChatDecision) => {
    const { workspaceId, projectId } = live.current;
    try {
      await aiMemoryCreate({ scope: projectId ? "project" : "workspace", workspaceId, projectId, kind: "decision", title: titleOf(decision.text), body: decision.text, approved: true });
      pushSuccessToast(t("iterate.decisions.memorySaved"));
    } catch (error) {
      pushErrorToast(String(error));
    }
  };
  const toNote = async (decision: ChatDecision) => {
    const workspaceId = live.current.workspaceId;
    if (!workspaceId) return;
    if (useNotesStore.getState().workspaceId !== workspaceId) await useNotesStore.getState().setWorkspace(workspaceId);
    const title = titleOf(decision.text);
    const template = { id: "", workspace_id: workspaceId, name: title, description: "", icon: "", content: decision.text, tags: [] } as unknown as NoteTemplate;
    if (await useNotesStore.getState().createNote(null, template)) pushSuccessToast(t("chat.cmd.noteSaved", { title }));
  };

  // ── Going back ─────────────────────────────────────────────────────────────────────────────
  const [rewindAt, setRewindAt] = useState<number | null>(null);
  const undone = useMemo(() => (rewindAt === null ? null : host.changes.slice(rewindAt)), [rewindAt, host.changes]);
  const rewindQuestion = rewindAt === null ? undefined : messages[rewindAt];

  // ── «Te toca a ti» ─────────────────────────────────────────────────────────────────────────
  const [hidden, setHidden] = useState("");
  const strip = canAct ? stripOf() : null;
  function stripOf(): ReactNode {
    const show = (key: string, text: string, actions: StripAction[], note?: string) =>
      hidden === key ? null : <YourTurnStrip key={key} text={text} note={note} actions={actions} onHide={() => setHidden(key)} />;
    const progress = plan?.progress;
    const sendAction = (primary: boolean): StripAction => ({ label: t("iterate.comments.send", { n: comments.length }), run: () => void sendComments(), primary, disabled: sendingComments });
    const planNote = host.planMode ? t("iterate.comments.inPlan") : undefined;
    if (plan && progress && (progress.phase === "paused" || progress.phase === "failed")) {
      const done = { done: progress.doneIds.size, total: plan.state.steps.length };
      const next: StripAction[] =
        progress.phase === "failed"
          ? [{ label: t("iterate.plan.retry"), run: verbs.retry, primary: comments.length === 0 }]
          : [{ label: t(comments.length > 0 ? "iterate.plan.continueAnyway" : "iterate.plan.continue"), run: () => verbs.run(), primary: comments.length === 0 }];
      const shown = show(
        `plan:${plan.key}:${progress.phase}:${progress.doneIds.size}:${comments.length}`,
        comments.length > 0
          ? t("iterate.strip.pausedComments", { ...done, n: comments.length })
          : t(progress.phase === "failed" ? "iterate.strip.failed" : "iterate.strip.paused", done),
        comments.length > 0 ? [sendAction(true), ...next] : next,
        comments.length > 0 ? planNote : undefined,
      );
      if (shown || comments.length === 0) return shown;
    }
    if (comments.length > 0)
      return show(
        `comments:${comments.length}`,
        t(comments.length === 1 ? "iterate.strip.commentsOne" : "iterate.strip.comments", { n: comments.length }),
        [sendAction(true), { label: t("iterate.comments.discard"), run: () => void discardComments() }],
        planNote,
      );
    // Only right after it was written: a plan the conversation went past is not waiting for anyone.
    if (plan && progress?.phase === "review" && plan.index === messages.length - 1) {
      const n = commentCount(plan.state);
      const stretches = segmentsOf(progress.pending).length;
      return show(`review:${plan.key}:${n}`, t("iterate.strip.review", { n: plan.state.steps.length }), [
        ...(n > 0 ? [{ label: t("iterate.plan.adjust", { n }), run: verbs.adjust, primary: true }] : []),
        { label: t(stretches > 1 ? "iterate.plan.runToPause" : "assistant.runPlan"), run: () => verbs.run(), primary: n === 0 },
      ]);
    }
    const answerable = answerableIndex(messages);
    const last = messages[answerable];
    if (last && !last.isError && !last.isCancelled && splitAlternatives(last.content).alternatives)
      return show(`alternatives:${answerable}`, t("iterate.strip.alternatives"), [
        {
          label: t("iterate.strip.see"),
          run: () => {
            const turns = host.contentRef.current?.querySelectorAll<HTMLElement>("[data-at]");
            turns?.[turns.length - 1]?.scrollIntoView({ block: "end", behavior: "smooth" });
          },
          primary: true,
        },
      ]);
    return null;
  }

  return {
    context,
    strip,
    /** Whose card carries the plan's own buttons — «Ejecutar el plan» under it would be a second one. */
    planIndex: found?.index ?? -1,
    addDecision,
    openRewind: setRewindAt,
    decisionsMenu: (
      <DecisionsMenu
        decisions={iteration.decisions}
        told={iteration.prefs.decisions}
        onAdd={(text) => void addDecision(text, "manual")}
        onEdit={(id, text) => void useChatIterationStore.getState().editDecision(conversationId, id, text)}
        onRemove={(id) => void useChatIterationStore.getState().removeDecision(conversationId, id)}
        onGo={goTo}
        onMemory={host.workspaceId ? (decision) => void toMemory(decision) : undefined}
        onNote={host.workspaceId ? (decision) => void toNote(decision) : undefined}
      />
    ),
    iteratePicker: (
      <IteratePicker
        prefs={iteration.prefs}
        onChange={(prefs) => useChatIterationStore.getState().setPrefs(conversationId, prefs)}
        onDefault={() => void useChatIterationStore.getState().saveDefaults(iteration.prefs).then((ok) => ok && pushSuccessToast(t("iterate.pref.defaultSaved")))}
      />
    ),
    dialogs: (
      <>
        {trial && host.workspaceId && (
          <TryTwoDialog alternatives={trial.alternatives} asked={trial.asked} workspaceId={host.workspaceId} repos={host.repos} onClose={() => setTrial(null)} />
        )}
        {rewindAt !== null && undone && rewindQuestion?.role === "user" && (
          <RewindDialog
            question={flattenSteers(rewindQuestion.content)}
            turns={undone}
            laterTurns={messages.slice(rewindAt + 1).filter((m) => m.role === "user").length}
            saveCopy={host.saveCopy}
            rewind={() => host.rewindTo(rewindAt)}
            onRewound={() => host.draft(flattenSteers(rewindQuestion.content))}
            onRestored={(paths) => host.draft(t("iterate.rewind.draft", { files: paths.slice(0, 20).join(", ") + (paths.length > 20 ? ` +${paths.length - 20}` : "") }))}
            onClose={() => setRewindAt(null)}
          />
        )}
      </>
    ),
  };
}

