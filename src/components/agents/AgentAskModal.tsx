import { useEffect, useRef, useState } from "react";
import { Database, Globe, KeyRound, ListChecks, MessageCircleQuestion, MessagesSquare, ShieldAlert, SquareTerminal, X, type LucideIcon } from "lucide-react";
import { buttonClass } from "../common/Button";
import { Checkbox } from "../common/Checkbox";
import { fieldClass } from "../common/recipes";
import { onScreen, useAgentCliStore } from "../../state/agentCliStore";
import { useT } from "../../state/languageStore";
import type { TranslationKey } from "../../lib/i18n/translations";
import type { AgentCliAsk } from "../../lib/tauri/events";
import type { AskChat } from "../../lib/askRouting";
import { openChat, openWorkspaceChat } from "../../lib/aiPanelNav";
import { isMainWindow } from "../../lib/windowIdentity";
import { useChatStore } from "../../state/chatStore";
import { useWorkspaceChatStore } from "../../state/workspaceChatStore";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { isImeKey, isSendKey } from "../chat/chatKeys";
import { SecretAskForm } from "../chat/SecretBox";

/**
 * What an agent asked through `cf`, in front of the user: a question (`cf ask`), a choice
 * (`cf choose`), a destructive command the guard held (`cf guard`), or a saved credential about to
 * be used on its behalf (`cf secret`, `cf db`, `cf http`).
 *
 * # Where it opens by itself, and where it waits to be opened
 *
 * A shell is blocked on the answer, so the question is a notice that waits (`status: "action"`):
 * its card stays until it is answered, with Allow and Deny on it, and its row in «Te necesitan».
 * In the main window that notice is where the question is answered: the dialog opens only on
 * «Ver», for the whole command, a note to the agent or the options of a choice. It used to open by
 * itself as well, and the same question then sat twice on screen — once over what the user was
 * doing. Escape there closes it without deciding: the notice is still waiting.
 *
 * A chat in a window of its own has no notices, so there the dialog still takes the window the way a
 * confirmation does. Either way it says which folder the question came from, because an answer
 * given to the wrong worktree is the failure that matters.
 *
 * # Why Yes and No are buttons and not something typed
 *
 * The exit code is the verdict — `cf ask "go ahead?" && …` runs the second half on a zero — so it
 * cannot come from the text: typing "no" and pressing Enter once counted as an answer, and an
 * answer as success. The box is a note that `cf` prints either way; the verdict is a button press.
 * Enter alone does nothing for that reason, ⌘/Ctrl+Enter is Yes and Escape is No.
 *
 * # Approvals show the thing itself
 *
 * A command, a statement or a request is shown verbatim (`detail`), never summarised: approving a
 * description of a command is not approving the command. "Allow in this terminal" is offered only
 * where the backend says it may be (a database read, a given saved request) — never for the guard
 * or a Llavero entry, where each use is a different command.
 */
export function AgentAskModal() {
  const t = useT();
  const asks = useAgentCliStore((s) => s.asks);
  const viewing = useAgentCliStore((s) => s.viewing);
  const answer = useAgentCliStore((s) => s.answer);
  const closeView = useAgentCliStore((s) => s.closeView);
  const ask = onScreen({ asks, viewing });
  // Opened from its notice (main window): the others wait on their own notices, not behind this one.
  const fromNotice = viewing !== null;
  const waiting = fromNotice ? 0 : asks.length - 1;
  const [text, setText] = useState("");
  const [always, setAlways] = useState(false);
  const field = useRef<HTMLInputElement>(null);

  // Cleared per question, not per render: the previous answer left in the box would be the wrong
  // default for the next one — the same rule `PromptModal` follows. So is "allow in this terminal".
  useEffect(() => {
    if (!ask) return;
    setText("");
    setAlways(false);
    field.current?.focus();
  }, [ask]);

  useEffect(() => {
    if (!ask) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (fromNotice) closeView();
      else answer(false, "");
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [ask, answer, closeView, fromNotice]);

  if (!ask) return null;
  const look = LOOKS[ask.kind] ?? LOOKS.ask;
  const Icon = look.icon;
  const choosing = ask.kind === "choose";
  const approval = look.approval;

  // Asks for a secret: the same form its chat shows over the composer.
  if (ask.fresh) {
    return (
      <div className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/40 p-6">
        <div role="dialog" aria-modal="true" className="w-full max-w-[520px] rounded-xl border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] p-4 text-[12.5px] text-[var(--cf-text)] shadow-[var(--cf-shadow)]">
          <div className="mb-2 flex items-start gap-2">
            <div className="min-w-0 flex-1">
              {ask.chat && <AskingChat chat={ask.chat} />}
              {ask.cwd && (
                <p title={ask.cwd} className="truncate font-mono text-[11px] text-[var(--cf-text-muted)]">
                  {ask.cwd}
                </p>
              )}
            </div>
            {fromNotice && (
              <button type="button" onClick={closeView} aria-label={t("common.close")} title={t("agentcli.closeView")} className="shrink-0 rounded p-1 text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]">
                <X size={13} />
              </button>
            )}
          </div>
          <SecretAskForm key={ask.id} ask={ask} autoFocus />
          <p className="mt-2 text-[10.5px] leading-relaxed text-[var(--cf-text-muted)]">{t("chat.secret.hint")}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/40 p-6">
      <div className="w-full max-w-[520px] rounded-xl border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] p-4 shadow-[var(--cf-shadow)]">
        <div className="flex items-start gap-2">
          <Icon size={16} className={`mt-0.5 shrink-0 ${ask.kind === "guard" ? "text-[var(--cf-danger)]" : "text-[var(--cf-accent)]"}`} />
          <div className="min-w-0 flex-1">
            <p className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wide text-[var(--cf-text-faint)]">
              <span className="min-w-0 flex-1 truncate">{t(look.title)}</span>
              {waiting > 0 && (
                <span className="shrink-0 normal-case tracking-normal">{t("agentcli.askMore", { count: waiting })}</span>
              )}
              {fromNotice && (
                <button
                  type="button"
                  onClick={closeView}
                  aria-label={t("common.close")}
                  title={t("agentcli.closeView")}
                  className="-my-1 shrink-0 rounded p-1 normal-case tracking-normal text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
                >
                  <X size={13} />
                </button>
              )}
            </p>
            {/* Which chat asked, before where: three chats of one workspace share a folder, and the
                chat is what the user has to look at to answer. */}
            {ask.chat && <AskingChat chat={ask.chat} />}
            {ask.cwd && (
              <p title={ask.cwd} className="mt-0.5 truncate font-mono text-[11px] text-[var(--cf-text-muted)]">
                {ask.cwd}
              </p>
            )}
            {ask.question && (
              <p className="mt-1 whitespace-pre-wrap text-[13px] leading-relaxed text-[var(--cf-text)]">{ask.question}</p>
            )}
          </div>
        </div>

        {ask.detail && (
          <pre className="mt-3 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-[var(--cf-border)] bg-[var(--cf-surface)] px-3 py-2 font-mono text-[12px] leading-relaxed text-[var(--cf-text)] select-text">
            {ask.detail}
          </pre>
        )}

        {choosing && (
          <div className="mt-3 flex flex-col gap-1.5">
            {(ask.options ?? []).map((option, index) => (
              <button
                key={`${option}-${index}`}
                type="button"
                onClick={() => answer(true, option)}
                className={buttonClass({ variant: "secondary", className: "w-full justify-start text-left" })}
              >
                {option}
              </button>
            ))}
          </div>
        )}

        <input
          ref={field}
          autoFocus
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || isImeKey(event)) return;
            // A typed answer to a choice is the answer; anywhere else Enter alone decides nothing —
            // ⌘Enter (Ctrl+Enter) approves, as on every approval in Agentes.
            if (choosing && text.trim()) answer(true, text);
            else if (!choosing && isSendKey(event, "long")) answer(true, text, always);
          }}
          placeholder={t(choosing ? "agentcli.chooseOther" : "agentcli.askPlaceholder")}
          aria-label={t(choosing ? "agentcli.chooseOther" : "agentcli.askPlaceholder")}
          className={fieldClass({ className: "mt-3 w-full" })}
        />

        {approval && ask.always && (
          <label className="mt-3 flex items-start gap-2 text-[12px] text-[var(--cf-text)]">
            <Checkbox checked={always} onChange={setAlways} className="mt-[1px]" />
            <span>{t("agentcli.allowAlways")}</span>
          </label>
        )}

        <div className="mt-3 flex items-center justify-end gap-2">
          {choosing ? (
            <>
              <button type="button" onClick={() => answer(false, "")} className={buttonClass({ variant: "ghost" })}>
                {t("agentcli.dismiss")}
              </button>
              <button type="button" disabled={!text.trim()} onClick={() => answer(true, text)} className={buttonClass({ variant: "primary" })}>
                {t("agentcli.chooseSend")}
              </button>
            </>
          ) : (
            <>
              <button type="button" onClick={() => answer(false, text)} className={buttonClass({ variant: "ghost" })}>
                {t(approval ? "agentcli.deny" : "agentcli.no")}
              </button>
              <button
                type="button"
                onClick={() => answer(true, text, always)}
                className={buttonClass({ variant: ask.kind === "guard" ? "danger" : "primary" })}
              >
                {t(approval ? "agentcli.allow" : "agentcli.yes")}
              </button>
            </>
          )}
        </div>
        <p className="mt-2 text-[10.5px] leading-relaxed text-[var(--cf-text-muted)]">
          {t(look.hint)}
          {approval && ` ${t(fromNotice ? "agentcli.approvalHintKeysView" : "agentcli.approvalHintKeys")}`}
        </p>
      </div>
    </div>
  );
}

/**
 * The chat a question comes from, by name — and, in the main window, a way to bring that chat to
 * the panel behind the dialog. In the chat's own window there is nothing to go to: it is the one
 * on screen.
 */
function AskingChat({ chat }: { chat: AskChat }) {
  const t = useT();
  const repo = useWorkspaceStore((s) => {
    if (!chat.projectId) return null;
    for (const list of Object.values(s.projectsByWorkspace)) {
      const found = list.find((project) => project.id === chat.projectId);
      if (found) return found.name;
    }
    return null;
  });
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const repoTitle = useChatStore((s) => (chat.kind === "repo" ? s.byConversation[chat.conversationId]?.title : undefined));
  const wsTitle = useWorkspaceChatStore((s) => (chat.kind === "workspace" ? s.byConversation[chat.conversationId]?.title : undefined));
  const title = (repoTitle ?? wsTitle ?? "").trim();
  const who =
    chat.kind === "repo" && repo ? t("agentcli.fromRepoChat", { repo }) : chat.kind === "workspace" ? t("agentcli.fromWorkspaceChat") : chat.kind === "chat" ? t("agentcli.fromChat") : null;
  if (!who) return null;
  // Only a chat of the panel, in the workspace on screen, and only from the window that has the panel.
  const reachable = isMainWindow() && chat.workspaceId === activeWorkspaceId && (chat.kind === "workspace" || (chat.kind === "repo" && !!chat.projectId));
  const show = () => {
    if (chat.kind === "workspace") openWorkspaceChat(chat.workspaceId, { conversationId: chat.conversationId });
    else if (chat.projectId) void openChat(chat.projectId, chat.conversationId);
  };
  return (
    <p className="mt-0.5 flex items-center gap-2 text-[12px] text-[var(--cf-text)]">
      <MessagesSquare size={12} className="shrink-0 text-[var(--cf-accent)]" />
      <span className="min-w-0 flex-1 truncate">{title ? t("agentcli.fromChatNamed", { who, title }) : who}</span>
      {reachable && (
        <button type="button" onClick={show} title={t("agentcli.goToChatHint")} className={buttonClass({ variant: "ghost", size: "sm", className: "shrink-0" })}>
          {t("agentcli.goToChat")}
        </button>
      )}
    </p>
  );
}

/** How each kind of question looks: its icon, its title, what the line under it explains, and
 *  whether it is an approval (Allow / Deny) rather than a question (Yes / No). */
const LOOKS: Record<AgentCliAsk["kind"], { icon: LucideIcon; title: TranslationKey; hint: TranslationKey; approval: boolean }> = {
  ask: { icon: MessageCircleQuestion, title: "agentcli.askTitle", hint: "agentcli.askHint", approval: false },
  choose: { icon: ListChecks, title: "agentcli.chooseTitle", hint: "agentcli.chooseHint", approval: false },
  guard: { icon: ShieldAlert, title: "agentcli.guardTitle", hint: "agentcli.guardHint", approval: true },
  secret: { icon: KeyRound, title: "agentcli.secretTitle", hint: "agentcli.secretHint", approval: true },
  db: { icon: Database, title: "agentcli.dbTitle", hint: "agentcli.dbHint", approval: true },
  http: { icon: Globe, title: "agentcli.httpTitle", hint: "agentcli.httpHint", approval: true },
  tool: { icon: SquareTerminal, title: "agentcli.toolTitle", hint: "agentcli.toolHint", approval: true },
};
