import { createContext, useContext } from "react";
import type { ChatAlternatives } from "../../../lib/chatAlternatives";
import type { PlanProgress, PlanState } from "../../../lib/chatPlan";
import type { ChatQuestion } from "../../../lib/chatQuestions";
import type { TurnComment } from "../../../lib/turnComments";

/** What the plan card of the conversation's latest plan can do. */
export interface ActivePlanControls {
  key: string;
  state: PlanState;
  progress: PlanProgress;
  /** Nothing is running nor waiting to be sent: the plan can move on. */
  canAct: boolean;
  change: (state: PlanState) => void;
  /** The next stretch — or, with `ignorePauses`, everything that is left. */
  run: (ignorePauses?: boolean) => void;
  retry: () => void;
  /** «Darlo por hecho», on a stretch that did not finish. */
  settle: () => void;
  adjust: () => void;
}

/**
 * What the cards under an answer need from the chat they are in: the assistant's repository and
 * workspace chats provide it, and only there a plan is run, alternatives chosen and lines commented.
 * Through a context, so a bubble (memoised on its props) is not redrawn for any of it — only the
 * card that reads it is. Where nothing provides it, the cards are read-only.
 */
export interface ChatIterationContextValue {
  plan: ActivePlanControls | null;
  comments: readonly TurnComment[];
  setComments: (comments: readonly TurnComment[]) => void;
  /** Keeps what a question card was answered as decisions of the chat. */
  answered: (questions: ChatQuestion[], answers: string[][]) => void;
  /** Sends the choice, and keeps it as a decision. */
  choose: (alternatives: ChatAlternatives, index: number) => void;
  /** «Probar dos». */
  tryTwo: (alternatives: ChatAlternatives, asked: string) => void;
}

export const ChatIterationContext = createContext<ChatIterationContextValue | null>(null);
export const useChatIterationContext = () => useContext(ChatIterationContext);
