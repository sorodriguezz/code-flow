import { useEffect, useState } from "react";
import { ChevronDown, Gauge, Loader2, RefreshCw } from "lucide-react";
import { buttonClass } from "../common/Button";
import { useT } from "../../state/languageStore";
import { ageOf, limitKey, useQuotaStore } from "../../state/quotaStore";
import { QuotaLimits, limitLabel, limitTitle, quotaAccountLabel } from "../ai/QuotaLimits";
import { useAccountName, useAiAccountsStore } from "../../state/aiAccountsStore";
import { RailRingsToggle } from "../ai/RailRingsToggle";
import { ProviderGlyph } from "../ai/ProviderGlyph";
import { providerDisplayLabel } from "../../lib/aiProviders";
import { Select, type SelectOption } from "../common/Select";
import { Checkbox } from "../common/Checkbox";
import {
  GUARD_HEAVY_LABELS,
  GUARD_PROVIDERS,
  GUARD_TARGETS,
  GUARD_THRESHOLDS,
  guardModelLabel,
  useSessionGuardStore,
  type GuardProvider,
} from "../../state/sessionGuardStore";

/** How old the numbers are, beside the button that changes it.
 *
 * The half of the feedback that survives the spinner. On a quiet account every percentage comes
 * back identical, so without this a refresh is invisible — the screen is byte-for-byte what it was
 * and the user is left guessing whether the click registered. Here, "justo ahora" is the receipt.
 *
 * It re-renders itself once a minute: this is the one line on the screen whose text goes stale on
 * its own, without any new data arriving. */
function QuotaFreshness({ lastReadAt, loading }: { lastReadAt: number; loading: boolean }) {
  const t = useT();
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => clearInterval(id);
  }, []);

  const age = ageOf(lastReadAt);
  const label = loading
    ? t("quota.refreshing")
    : age === null
      ? ""
      : age === "now"
        ? t("quota.updatedNow")
        : t("quota.updatedAgo", { minutes: age });

  return (
    <span className="min-w-0 flex-1 break-words text-[11px] leading-snug text-[var(--cf-text-muted)]">{label}</span>
  );
}

/**
 * Which single limit the status bar shows.
 *
 * The pill has room for one number, and until this existed the app chose it — the fullest window,
 * across everything routed. That is the right *default* and a poor *rule*: somebody on a weekly
 * plan watches the week all day, and the automatic answer keeps handing them whichever bucket is
 * momentarily highest, including a model they never touch. So the choice is offered where the
 * limits themselves are listed, phrased as what it is: a picker over the very rows above it.
 *
 * Options are built from the live reading, so a provider that publishes three windows offers three
 * entries and one that publishes none offers nothing — nothing here can be picked that the panel
 * cannot draw. The one exception is a stored pick whose window is not being reported *right now*
 * (signed out, mid-read, a renamed model): it stays in the list, marked, because dropping it would
 * silently reset a deliberate choice to "automatic" the moment a CLI logged out.
 */
function PillPicker() {
  const t = useT();
  const providers = useQuotaStore((s) => s.providers);
  const pick = useQuotaStore((s) => s.pick);
  const setPick = useQuotaStore((s) => s.setPick);
  const accounts = useAiAccountsStore((s) => s.accounts);
  const nameOf = useAccountName();

  const options: SelectOption[] = [
    { value: "", label: t("quota.pillAuto"), icon: Gauge },
    ...providers.flatMap((quota) =>
      quota.limits.map((limit) => ({
        value: limitKey(quota.provider, limit, quota.account_id),
        label: limitTitle(quota, limit, t, quotaAccountLabel(quota, accounts, nameOf)),
        leading: <ProviderGlyph providerId={quota.provider} size={13} />,
      })),
    ),
  ];
  // A pick nothing currently reports. Kept selectable and labelled rather than dropped — see above.
  // Its name is rebuilt from the key itself, which is exactly why the key stores the parts a label
  // is made of instead of an index: a window that is not in this reading can still say what it is.
  if (pick && !options.some((option) => option.value === pick)) {
    const [provider, kind, scope, account] = pick.split("|");
    const rebuilt = limitLabel({ kind, scope, used_percent: 0, resets_at: "" }, new Set(), t);
    const who = account
      ? `${providerDisplayLabel(provider, t)} · ${nameOf(provider, account)}`
      : providerDisplayLabel(provider, t);
    options.push({
      value: pick,
      label: t("quota.pillMissing", { limit: `${who} · ${rebuilt}` }),
      leading: <ProviderGlyph providerId={provider} size={13} />,
    });
  }

  return (
    <div className="rounded-lg border border-[var(--cf-border)] p-3">
      <p className="text-[13px] font-medium text-[var(--cf-text)]">{t("quota.pillLabel")}</p>
      <p className="mb-1.5 text-[11px] leading-snug text-[var(--cf-text-muted)]">{t("quota.pillHint")}</p>
      <Select
        size="sm"
        ariaLabel={t("quota.pillLabel")}
        value={pick}
        onChange={(value) => void setPick(value)}
        options={options}
      />
    </div>
  );
}

/**
 * How far through each provider's plan you are — its own settings tab.
 *
 * It used to sit on top of the usage screen, and the two never belonged together: this is what the
 * providers publish about a window that is still running, and that is what this app recorded about
 * windows that are over. Only one of them can run out, only one of them has a 5h/30d picker, and
 * having the picker sit directly under a set of bars it did not govern invited exactly the wrong
 * reading.
 *
 * The rail names this pane and the chrome prints the description, so neither is repeated here.
 *
 * Fetched on mount, because opening this tab is itself the deliberate action that the first
 * keychain prompt is allowed to hang off — see `quotaStore` for why quota is never read unasked.
 */
export function QuotaSection() {
  const t = useT();
  const refresh = useQuotaStore((s) => s.refresh);
  const watch = useQuotaStore((s) => s.watch);
  const loading = useQuotaStore((s) => s.loading);
  const lastReadAt = useQuotaStore((s) => s.lastReadAt);

  useEffect(() => watch(), [watch]);
  useEffect(() => {
    void refresh("open");
  }, [refresh]);

  return (
    <section className="space-y-3">
      <div className="flex items-center gap-2">
        <QuotaFreshness lastReadAt={lastReadAt} loading={loading} />
        <button
          type="button"
          onClick={() => void refresh("refresh")}
          disabled={loading}
          className={buttonClass({ variant: "secondary", size: "sm" })}
        >
          {loading ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
          {t("quota.refresh")}
        </button>
      </div>

      <QuotaLimits />

      {/* Under the limits, not above them: the picker is a choice *about* those rows, and reading
          the list first is what makes the options mean anything. */}
      <PillPicker />
      {/* Its own card under the pill's, not a fourth option in its dropdown: the pill is one
          limit picked from many, the rail draws every account at once. */}
      <RailRingsToggle />
      {/* One card per provider, each folded to a line that says what is on (user, 2026-12-11). */}
      {GUARD_PROVIDERS.map((provider) => (
        <SessionGuardCard key={provider} provider={provider} />
      ))}
    </section>
  );
}

/**
 * «Pausar antes de agotar la sesión» for one provider: folded to its check and a summary, with
 * «Opciones» unfolding the threshold and the lighter model. The limits panel's «Opciones…» opens
 * it already unfolded (`useSessionGuardStore.expand`). See `session_guard.rs`.
 */
function SessionGuardCard({ provider }: { provider: GuardProvider }) {
  const t = useT();
  const options = useSessionGuardStore((s) => s.settings[provider]);
  const loaded = useSessionGuardStore((s) => s.loaded);
  const expand = useSessionGuardStore((s) => s.expand);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!loaded) void useSessionGuardStore.getState().load();
  }, [loaded]);
  useEffect(() => {
    if (expand !== provider) return;
    setOpen(true);
    useSessionGuardStore.getState().setExpand(null);
  }, [expand, provider]);
  const update = (patch: Parameters<ReturnType<typeof useSessionGuardStore.getState>["update"]>[1]) =>
    void useSessionGuardStore.getState().update(provider, patch);
  const name = providerDisplayLabel(provider, t);
  const heavy = GUARD_HEAVY_LABELS[provider].join(provider === "claude" ? ` ${t("sessionGuard.or")} ` : ", ");
  const light = guardModelLabel(provider, options.target);
  const percent = Math.round(options.threshold);
  return (
    <div className="rounded-lg border border-[var(--cf-border)] p-3">
      <div className="flex items-start gap-2">
        <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2">
          <Checkbox checked={options.enabled} onChange={(on) => update({ enabled: on })} className="mt-0.5" />
          <span className="min-w-0">
            <span className="flex items-center gap-1.5 text-[13px] font-medium text-[var(--cf-text)]">
              <ProviderGlyph providerId={provider} size={13} />
              {t("sessionGuard.cardTitle", { provider: name })}
            </span>
            <span className="block text-[11px] leading-snug text-[var(--cf-text-muted)]">
              {t("sessionGuard.summary", { percent, heavy, light })}
            </span>
          </span>
        </label>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11.5px] text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
        >
          {t("sessionGuard.optionsShort")}
          <ChevronDown size={12} aria-hidden className={`transition-transform ${open ? "rotate-180" : ""}`} />
        </button>
      </div>
      {open && (
        <div className="ml-6 mt-2.5 space-y-2 border-t border-[var(--cf-border)] pt-2.5 text-[12px] text-[var(--cf-text-muted)]">
          <p className="text-[11px] leading-snug">{t("sessionGuard.cardHint", { provider: name })}</p>
          <div className="flex flex-wrap items-center gap-2">
            {t("sessionGuard.pauseAt")}
            <Select
              size="sm"
              ariaLabel={t("sessionGuard.pauseAt")}
              value={String(percent)}
              onChange={(value) => update({ threshold: Number(value) })}
              options={GUARD_THRESHOLDS.map((n) => ({ value: String(n), label: `${n} %` }))}
            />
            {t("sessionGuard.ofSession")}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {t("sessionGuard.with")}
            {GUARD_HEAVY_LABELS[provider].map((label) => (
              <span key={label} className="rounded-full border border-[var(--cf-border)] px-2 py-px text-[11.5px] text-[var(--cf-text)]">
                {label}
              </span>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {t("sessionGuard.propose")}
            <Select
              size="sm"
              ariaLabel={t("sessionGuard.propose")}
              value={options.target}
              onChange={(value) => update({ target: value })}
              options={GUARD_TARGETS[provider].map((id) => ({ value: id, label: guardModelLabel(provider, id) }))}
            />
          </div>
        </div>
      )}
    </div>
  );
}
