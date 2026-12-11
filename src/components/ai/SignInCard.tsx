import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { ChevronDown, Check, LockKeyhole } from "lucide-react";
import { Checkbox } from "../common/Checkbox";
import { ContextMenu } from "../common/ContextMenu";
import { buttonClass } from "../common/Button";
import { loginCommand } from "../../lib/aiAccounts";
import { providerDisplayLabel } from "../../lib/aiProviders";
import { aiAccountStatus } from "../../lib/tauri/accountCommands";
import { getSetting } from "../../lib/tauri/commands";
import {
  useAccountName,
  useAiAccountsStore,
  useProviderAccounts,
} from "../../state/aiAccountsStore";
import { useT } from "../../state/languageStore";

// Loaded when a sign-in opens: the terminal behind it is heavy, and every chat imports this card.
const AccountTerminalDialog = lazy(() =>
  import("./AccountTerminalDialog").then((module) => ({
    default: module.AccountTerminalDialog,
  })),
);

/** How often the open login is asked whether it has finished. A local read: it spends nothing. */
const LOGIN_POLL_MS = 3000;

/** Who the failed turn ran as, and what can be done about it from the turn itself. */
export interface SignInTarget {
  provider: string;
  /** `null` is the CLI's system account. */
  accountId: string | null;
  /** Moves the thread to another account of the same CLI and asks again. Absent → no menu. */
  onUseAccount?: (accountId: string | null) => void;
}

/**
 * A turn that failed because the CLI's login expired (or was never there), drawn as the fix rather
 * than the error: sign in again, then the same question is asked again by itself.
 *
 * The sign-in is the CLI's own, in the same terminal dialog as Settings › Accounts — the app never
 * touches the token. It finishes in two ways: the CLI starts answering "signed in" where it said
 * otherwise before the dialog opened, or the user presses «Listo». A CLI whose stale login still
 * reads as signed in (Claude's, when a token reached its time limit) cannot be told apart by asking,
 * so for that one «Listo» is the way out — no guess is made on the user's behalf.
 */
export function SignInCard({
  target,
  raw,
  onRetry,
  compact = false,
}: {
  target: SignInTarget;
  /** The CLI's own words, kept under «Detalle». */
  raw: string;
  /** Asks the failed question again. Absent while another turn runs, or on an old turn. */
  onRetry?: () => void;
  compact?: boolean;
}) {
  const t = useT();
  const nameOf = useAccountName();
  const check = useAiAccountsStore((s) => s.check);
  const others = useProviderAccounts(target.provider);
  const [login, setLogin] = useState<string | null | undefined>(undefined);
  const [resend, setResend] = useState(true);
  const [signedInAs, setSignedInAs] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const retryRef = useRef(onRetry);
  retryRef.current = onRetry;
  const resendRef = useRef(resend);
  resendRef.current = resend;

  const provider = providerDisplayLabel(target.provider, t);
  const account = nameOf(target.provider, target.accountId);
  const command = login ?? null;
  const open = login !== undefined;

  const finish = (email: string | null) => {
    setLogin(undefined);
    void check(target.provider, target.accountId);
    setSignedInAs(email);
    if (resendRef.current && retryRef.current) {
      retryRef.current();
      setDone(true);
    }
  };

  // Watches the open login: only a change from "not signed in" counts, so a CLI that already says
  // "signed in" for a dead token does not close the dialog before the user has done anything.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    let wasSignedOut: boolean | null = null;
    const ask = async () => {
      const status = await aiAccountStatus(
        target.provider,
        target.accountId,
      ).catch(() => null);
      if (cancelled || !status || status.signedIn === null) return;
      if (wasSignedOut === null) {
        wasSignedOut = !status.signedIn;
        return;
      }
      if (wasSignedOut && status.signedIn) finish(status.email || null);
    };
    void ask();
    const timer = window.setInterval(() => void ask(), LOGIN_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
    // `finish` reads its inputs through refs; the poll is per dialog.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, target.provider, target.accountId]);

  const startLogin = async () => {
    const binary = await getSetting(`${target.provider}_binary_path`).catch(
      () => null,
    );
    setLogin(loginCommand(target.provider, binary));
  };

  const closeByHand = async () => {
    const status = await aiAccountStatus(
      target.provider,
      target.accountId,
    ).catch(() => null);
    finish(status?.signedIn ? status.email || null : null);
  };

  const size = compact ? "text-[12px]" : "text-[13px]";
  const sub = compact ? "text-[11px]" : "text-[12px]";

  if (done) {
    return (
      <div
        className={`flex w-fit max-w-full items-center gap-2 rounded-lg border border-[color-mix(in_oklab,var(--cf-accent)_40%,var(--cf-border))] bg-[color-mix(in_oklab,var(--cf-accent)_7%,transparent)] px-3 py-1.5 ${sub} text-[var(--cf-text)]`}
      >
        <Check size={13} className="shrink-0 text-[var(--cf-accent)]" />
        <span className="min-w-0">
          {signedInAs
            ? t("signInCard.resentAs", { email: signedInAs })
            : t("signInCard.resent")}
        </span>
      </div>
    );
  }

  const accountChoices = [null, ...others.map((a) => a.id)].filter(
    (id) => id !== target.accountId,
  );

  return (
    <div className="select-text rounded-lg border border-[color-mix(in_oklab,var(--cf-danger)_40%,var(--cf-border))] bg-[color-mix(in_oklab,var(--cf-danger)_7%,transparent)] p-3">
      <p
        className={`flex items-center gap-2 font-medium ${size} text-[var(--cf-text)]`}
      >
        <LockKeyhole size={14} className="shrink-0 text-[var(--cf-danger)]" />
        {t("signInCard.title", { provider })}
      </p>
      <p className={`mt-1 ${sub} text-[var(--cf-text-muted)]`}>
        {onRetry
          ? t("signInCard.body", { account })
          : t("signInCard.bodyNoRetry", { account })}
      </p>
      {signedInAs !== null && !onRetry && (
        <p className={`mt-1 ${sub} text-[var(--cf-accent)]`}>
          {t("signInCard.signedInAs", { email: signedInAs })}
        </p>
      )}
      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => void startLogin()}
          className={buttonClass({ variant: "primary" })}
        >
          {onRetry ? t("signInCard.signInAndContinue") : t("signInCard.signIn")}
        </button>
        {target.onUseAccount && accountChoices.length > 0 && (
          <button
            type="button"
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              setMenu({ x: rect.left, y: rect.bottom + 4 });
            }}
            className={`${buttonClass({ variant: "secondary" })} gap-1`}
          >
            {t("signInCard.otherAccount")}
            <ChevronDown size={12} />
          </button>
        )}
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className={buttonClass({ variant: "ghost" })}
          >
            {t("signInCard.retry")}
          </button>
        )}
      </div>
      <details className={`mt-2 ${sub} text-[var(--cf-text-muted)]`}>
        <summary className="cursor-pointer select-none">
          {t("signInCard.detail")}
        </summary>
        <p className="mt-1 whitespace-pre-wrap break-words font-mono text-[11px] text-[var(--cf-danger)]">
          {raw}
        </p>
      </details>

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={accountChoices.map((id) => ({
            label: nameOf(target.provider, id),
            onClick: () => target.onUseAccount?.(id),
          }))}
          onClose={() => setMenu(null)}
        />
      )}

      {open && (
        <Suspense fallback={null}>
          <AccountTerminalDialog
            title={t("accounts.loginTitle", { provider, account })}
            provider={target.provider}
            accountId={target.accountId}
            command={command}
            hint={t("signInCard.dialogHint")}
            footer={
              onRetry ? (
                <label className="flex items-center gap-2 text-[12px] text-[var(--cf-text)]">
                  <Checkbox checked={resend} onChange={setResend} />
                  {t("signInCard.resendToggle")}
                </label>
              ) : undefined
            }
            onClose={() => void closeByHand()}
            onCancel={() => setLogin(undefined)}
          />
        </Suspense>
      )}
    </div>
  );
}
