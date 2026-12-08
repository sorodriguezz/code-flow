import { create } from "zustand";
import { aiQuotaStatus, BACKGROUND_QUOTA_PROVIDERS, getSetting, setSetting, type BackgroundQuotaProvider } from "../lib/tauri/commands";
import { onTurnSettled } from "./agentEvents";
import type { ProviderQuota, QuotaLimit } from "../types/domain";
import { accountKey } from "../lib/aiAccounts";
import { availabilityOf } from "../lib/quotaOverview";

/** Where the status-bar pick is stored. Blank — the default — means "whichever is fullest". */
const PICK_SETTING = "quota_pill_limit";

/** Whether the rail draws one ring per account. `"1"` on, anything else off — off by default, so an
 * install that never ticks the box keeps the rail it had. */
const RAIL_SETTING = "quota_rail_rings";

/** The accounts the rail leaves out, as a JSON array of `quotaKey`s. Stored as what is *hidden*
 * rather than what is shown, so an account added later appears on the rail without a second tick. */
const RAIL_HIDDEN_SETTING = "quota_rail_hidden";

/** How often the quota re-reads while somebody is watching it.
 *
 * A minute, where the spend meter beside it polls every ten seconds, and the difference is what is
 * behind each: that one reads a local SQLite aggregate, this one calls two companies' APIs. The
 * backend caches for the same minute, so a second surface opening does not double the requests. */
const POLL_MS = 60_000;
const PROVIDER_POLL_MS = 30_000;

interface QuotaState {
  providers: ProviderQuota[];
  /** Which of them this install actually routes work to — the global default plus every per-task
   * override, as the backend resolved it.
   *
   * Not a filter on the panel: every installed provider that publishes a limit is drawn, because an
   * engine you have signed into is one of yours whether or not a task points at it today. It exists
   * for the status pill, which is a single worst number and must not go red over a plan nobody is
   * spending — see `tightestLimit`. */
  routed: string[];
  /** True while a read is in flight, including a refresh over numbers that are already on screen —
   * the refresh button spins off this. What must *not* key off it is the panel body: a correct
   * panel blanked for a second to announce that it is being re-checked is worse than a stale one,
   * so `QuotaLimits` only shows a loading state when `fetched` is still false. */
  loading: boolean;
  /** Whether the full provider list has been requested this session. Individual reads can
   * populate OpenCode, Gemini and Grok while the panel is closed. */
  fetched: boolean;
  /** When the last read landed, as epoch ms — `0` before the first one. What the "updated N ago"
   * line counts from, and the only durable evidence a refresh happened at all: when every number
   * comes back identical, the timestamp moving is the answer. */
  lastReadAt: number;
  /** Which single limit the status-bar pill should show, as a [`limitKey`], or blank for "whichever
   * is fullest".
   *
   * The pill is one number and the panel is many, so *which* one it is was a guess this made on the
   * user's behalf: the fullest, which changes as windows roll over and which is not always the one
   * somebody is watching. Somebody paying for Max and living inside the weekly window wants that
   * number in the corner all day, not whatever happens to be highest at 11am. An explicit pick also
   * escapes the `routed` heuristic — asking for a plan by name is a better statement of interest
   * than anything the routing table can imply. */
  pick: string;
  /** Persists the pick and applies it immediately. Blank restores the automatic behaviour. */
  setPick: (key: string) => Promise<void>;
  /** Whether the rail shows the per-account rings (session inside, week outside). */
  railRings: boolean;
  /** Persists the rail toggle. Turning it on is a deliberate action, so it is also allowed to be the
   * first read — the one the keychain prompt hangs off. */
  setRailRings: (on: boolean) => Promise<void>;
  /** `quotaKey`s of the accounts the rail does not draw a ring for. */
  railHidden: string[];
  /** Shows or hides one account's ring, and persists the choice. */
  setRailShown: (key: string, shown: boolean) => Promise<void>;
  /** Replaces the whole list of accounts the rail leaves out. */
  setRailHidden: (keys: string[]) => Promise<void>;
  /** `trigger` says who asked. `"refresh"` skips the backend's per-provider cache — without that
   * the button re-reads a cache at most a minute old and hands back the same numbers, which looks
   * like a broken button and is in fact a working cache. `"poll"` additionally forbids starting a
   * provider's CLI, so the background timer never flashes a console window on Windows. */
  refresh: (trigger?: "poll" | "open" | "refresh") => Promise<void>;
  refreshProvider: (provider: BackgroundQuotaProvider) => Promise<void>;
  /** Watches the three background providers while visible, plus the general poll after its
   * first read. Returns a reference-counted cleanup. */
  watch: () => () => void;
}

let timer: ReturnType<typeof setInterval> | null = null;
let stopProviderWatches: (() => void) | null = null;
let watchers = 0;
let inFlight: Promise<void> | null = null;
const providerInFlight = new Map<BackgroundQuotaProvider, Promise<void>>();

/** A full poll can lag an individual read. Keep the latest result per account. */
function latestReadings(current: ProviderQuota[], incoming: ProviderQuota[]): ProviderQuota[] {
  const previous = new Map(current.map((quota) => [quotaKey(quota), quota]));
  return incoming.map((quota) => {
    const existing = previous.get(quotaKey(quota));
    return existing?.fetched_at && (!quota.fetched_at || Date.parse(existing.fetched_at) > Date.parse(quota.fetched_at))
      ? existing
      : quota;
  });
}

/** How long the spinner stays up at minimum.
 *
 * Not decoration. A forced read of four cached-nothing providers can come back in under fifty
 * milliseconds, and a spinner that appears and vanishes inside one frame is indistinguishable from
 * a button that did nothing — which is exactly what the user reported. Half a second is long enough
 * to register as "it went and asked" and short enough not to feel like waiting. */
const MIN_SPIN_MS = 500;

export const useQuotaStore = create<QuotaState>((set, get) => ({
  providers: [],
  routed: [],
  loading: false,
  fetched: false,
  lastReadAt: 0,
  pick: "",
  railRings: false,
  railHidden: [],

  setRailShown: async (key: string, shown: boolean) => {
    const rest = get().railHidden.filter((k) => k !== key);
    const next = shown ? rest : [...rest, key];
    set({ railHidden: next });
    await setSetting(RAIL_HIDDEN_SETTING, next.length ? JSON.stringify(next) : "");
  },

  setRailHidden: async (keys: string[]) => {
    const next = [...new Set(keys)];
    set({ railHidden: next });
    await setSetting(RAIL_HIDDEN_SETTING, next.length ? JSON.stringify(next) : "");
  },

  setRailRings: async (on: boolean) => {
    set({ railRings: on });
    if (on && !get().fetched) void get().refresh("open");
    await setSetting(RAIL_SETTING, on ? "1" : "");
  },

  setPick: async (key: string) => {
    // Optimistic: the pill is expected to change under the cursor that changed it, and a failed
    // write is a setting that did not persist rather than a number that is wrong.
    set({ pick: key });
    await setSetting(PICK_SETTING, key);
  },

  refresh: async (trigger = "poll") => {
    // OpenCode uses an HTTP request. Keep its full and individual reads from overlapping.
    const openCode = providerInFlight.get("opencode");
    if (openCode) await openCode;
    // Coalesced: the panel and the settings screen can both be open, and both ask on mount. A
    // forced read is *not* folded into a poll already in flight — that would return the cached
    // answer the button exists to bypass — so it waits for the poll to finish and then goes.
    if (inFlight) {
      if (trigger !== "refresh") return inFlight;
      await inFlight.catch(() => {});
    }
    set({ loading: true });
    const startedAt = Date.now();
    const settle = async () => {
      const elapsed = Date.now() - startedAt;
      if (elapsed < MIN_SPIN_MS) {
        await new Promise((resolve) => setTimeout(resolve, MIN_SPIN_MS - elapsed));
      }
    };

    inFlight = aiQuotaStatus(trigger)
      .then(async (report) => {
        await settle();
        set((state) => ({
          providers: latestReadings(state.providers, report.providers),
          routed: report.routed,
          loading: false,
          fetched: true,
          lastReadAt: Date.now(),
        }));
      })
      .catch(async () => {
        // Kept as it was: the backend already falls back to its last good reading per provider, so
        // a rejection here is the IPC hop itself failing. Emptying the panel over that would say
        // "you have no limits", which is the one thing it must never say wrongly. `lastReadAt` is
        // deliberately *not* moved — nothing was read, and the line above it must not claim it was.
        await settle();
        set({ loading: false, fetched: true });
      })
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  },

  refreshProvider: (provider) => {
    const running = providerInFlight.get(provider);
    if (running) return running;
    const request = Promise.resolve(provider === "opencode" ? inFlight : null)
      .then(() => aiQuotaStatus(`${provider}_poll`))
      .then(({ providers, routed }) => {
        set((state) => {
          const first = state.providers.findIndex((quota) => quota.provider === provider);
          const readings = latestReadings(state.providers, providers.filter((quota) => quota.provider === provider));
          if (first < 0 && readings.length === 0) return state;
          const rest = state.providers.filter((quota) => quota.provider !== provider);
          const index = first < 0 ? rest.length : first;
          return {
            providers: [...rest.slice(0, index), ...readings, ...rest.slice(index)],
            routed: state.fetched ? state.routed : routed,
          };
        });
      })
      .catch(() => {})
      .finally(() => {
        providerInFlight.delete(provider);
      });
    providerInFlight.set(provider, request);
    return request;
  },

  watch: () => {
    watchers += 1;
    if (watchers === 1) {
      void loadPrefs();
      stopProviderWatches = watchProviders(get().refreshProvider);
      timer = setInterval(() => {
        if (document.visibilityState !== "visible") return;
        if (!get().fetched) return;
        void get().refresh();
      }, POLL_MS);
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    return () => {
      watchers -= 1;
      if (watchers === 0 && timer) {
        clearInterval(timer);
        timer = null;
        stopProviderWatches?.();
        stopProviderWatches = null;
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
    };
  },
}));

function watchProviders(refresh: QuotaState["refreshProvider"]): () => void {
  const visible = () => document.visibilityState === "visible";
  const stops = BACKGROUND_QUOTA_PROVIDERS.map((provider) => {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let running = false;
    let stopped = false;

    const clear = () => {
      clearTimeout(timeout);
      timeout = undefined;
    };
    const poll = async () => {
      clear();
      if (stopped || running || !visible()) return;
      running = true;
      try {
        await refresh(provider);
      } finally {
        running = false;
        // The cache ages from completion, independently for each provider.
        if (!stopped && visible()) timeout = setTimeout(poll, PROVIDER_POLL_MS);
      }
    };
    const onVisibility = () => {
      if (visible()) void poll();
      else clear();
    };
    document.addEventListener("visibilitychange", onVisibility);
    void poll();
    return () => {
      stopped = true;
      clear();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  });
  return () => stops.forEach((stop) => stop());
}

/** Reads the stored pick once per session. Idempotent by flag rather than by comparing values: a
 * user who picks "automatic" writes a blank, which is indistinguishable from "not read yet". */
let pickLoaded = false;
async function loadPrefs(): Promise<void> {
  if (pickLoaded) return;
  pickLoaded = true;
  const [stored, rail, hidden] = await Promise.all([
    getSetting(PICK_SETTING).catch(() => null),
    getSetting(RAIL_SETTING).catch(() => null),
    getSetting(RAIL_HIDDEN_SETTING).catch(() => null),
  ]);
  if (stored?.trim()) useQuotaStore.setState({ pick: stored.trim() });
  if (hidden?.trim()) {
    try {
      const keys: unknown = JSON.parse(hidden);
      if (Array.isArray(keys)) useQuotaStore.setState({ railHidden: keys.filter((k): k is string => typeof k === "string") });
    } catch {
      // A malformed row hides nothing: every account shows, as on a fresh install.
    }
  }
  if (rail === "1") {
    useQuotaStore.setState({ railRings: true });
    // The rings are on screen all the time, so they cannot wait for a panel to be opened: the user
    // asked for them by ticking the box, which is the consent the first read needs. A poll, so it
    // never starts a CLI at startup; once this lands the minute timer and finished turns keep it live.
    const state = useQuotaStore.getState();
    if (!state.fetched) void state.refresh("poll");
  }
}

function onVisibilityChange(): void {
  const state = useQuotaStore.getState();
  if (document.visibilityState === "visible" && watchers > 0 && state.fetched) {
    void state.refresh();
  }
}

/** A finished agent turn is the one moment the remaining percentage certainly moved. Only refreshes
 * if something has already asked once — a turn must not be what triggers the first keychain
 * prompt. */
onTurnSettled(() => {
  const state = useQuotaStore.getState();
  if (watchers > 0 && state.fetched) void state.refresh();
});

/** One limit of one account of one provider — what the pill shows and the picker names. */
export interface PickedLimit {
  provider: string;
  /** The row it came from, which is also what names its account. */
  quota: ProviderQuota;
  limit: QuotaLimit;
}

/** Which row of the panel a reading is: `provider` for the system account, `provider|id` for an
 * added one — the same spelling `routed` uses for accounts. */
export function quotaKey(quota: ProviderQuota): string {
  return accountKey(quota.provider, quota.account_id);
}

/** Every limit across every provider that reported one, fullest first. */
export function allLimits(providers: ProviderQuota[]): PickedLimit[] {
  return providers
    .flatMap((quota) => quota.limits.map((limit) => ({ provider: quota.provider, quota, limit })))
    .sort((a, b) => b.limit.used_percent - a.limit.used_percent);
}

/** One provider's limits with the *slices* dropped — every window that is not already part of
 * another window in the same list.
 *
 * A provider can report one window at two grains. Anthropic publishes the whole week **and** one
 * model's slice of that same week, and the slice is by definition a part of the total sitting next
 * to it. For the panel that is the point; for a single number it is double-counting, and it fails
 * in a specific way: the pill shows the fullest limit, so a model you never touch at 95% of its
 * slice outranks the 40% of the week that is the figure you would actually act on.
 *
 * **The test is "is there a total?", not "is this scoped?"** — those come apart at Gemini, whose
 * every bucket carries its group name as a scope ("Gemini Models", "Claude and GPT models") and
 * which publishes no unscoped weekly row at all. Those groups *are* the whole allowance rather than
 * slices of one, so dropping every scoped row would take Gemini out of the pill entirely. A scoped
 * row is therefore only dropped when the same provider also reports that same `kind` unscoped.
 *
 * Session windows are unaffected: a session is reported unscoped, so it is a total and stays. */
export function wholeWindows(quota: ProviderQuota): QuotaLimit[] {
  const totalled = new Set(quota.limits.filter((limit) => !limit.scope).map((limit) => limit.kind));
  return quota.limits.filter((limit) => !limit.scope || !totalled.has(limit.kind));
}

/** How one limit is named in a setting, stably enough to survive a restart.
 *
 * `provider|kind|scope` — everything that distinguishes one row of the panel from another, and
 * nothing that moves. Deliberately **not** an index: the list is sorted by fullness, so position 0
 * is a different window every few hours, and a stored index would silently start pointing at
 * something else. The scope is the provider's own label for a model, which can change when the
 * provider renames one — that is what `pillLimit` falling back to the fullest is for.
 *
 * An added account's window takes its id as a fourth part. The system account's has none, so a pick
 * stored before accounts existed still names the same window. */
export function limitKey(provider: string, limit: QuotaLimit, accountId?: string | null): string {
  const base = `${provider}|${limit.kind}|${limit.scope}`;
  return accountId ? `${base}|${accountId}` : base;
}

/** The limit the status-bar pill should draw: the user's pick when they made one and it is still
 * being reported, and otherwise the fullest.
 *
 * **The fallback is silent on purpose.** A pick that stops matching means the provider signed out,
 * the CLI is mid-read, or a model was renamed underneath it — all of them temporary, none of them
 * worth turning a one-number pill into an error. The panel behind it says what happened, and the
 * pick is kept in the setting so it resumes the moment its window comes back. */
export function pillLimit(providers: ProviderQuota[], routed: readonly string[], pick: string): PickedLimit | null {
  if (pick) {
    for (const quota of providers) {
      const found = quota.limits.find((limit) => limitKey(quota.provider, limit, quota.account_id) === pick);
      // An explicit pick ignores `routed`: naming a plan is a stronger statement of interest than
      // anything the routing table implies, and a user who asks for opencode's week in the corner
      // means it whether or not a task points there today.
      if (found) return { provider: quota.provider, quota, limit: found };
    }
  }
  return tightestLimit(providers, routed);
}

/** The limit closest to running out — what the status pill shows when nothing is picked, because a
 * single number in a status bar can only honestly be the worst one.
 *
 * **`routed` is the one place the panel and the pill are allowed to disagree, and the disagreement
 * is the point.** The panel lists every installed provider that publishes a limit, because that is
 * the question it is titled with. The pill answers a narrower one — "am I about to run out?" — and
 * a plan this install sends no work to cannot be the answer: an untouched Grok week sitting at 96%
 * would paint the status bar red for something the user is not spending, and the panel underneath
 * would look like it was disagreeing with its own summary.
 *
 * Passing no `routed` compares everything, which is what the callers that are already looking at
 * one provider want. */
export function tightestLimit(providers: ProviderQuota[], routed?: readonly string[]): PickedLimit | null {
  // By row, not by provider: an added account is only eligible when a preference routes to it,
  // which the backend reports as `provider|id` beside the provider ids.
  const eligible = routed ? providers.filter((quota) => routed.includes(quotaKey(quota))) : providers;
  const best = allLimits(eligible.map((quota) => ({ ...quota, limits: wholeWindows(quota) })))[0];
  if (!best) return null;
  // Handed back with the untrimmed row, so a caller naming its window sees what the panel does.
  const quota = eligible.find((row) => quotaKey(row) === quotaKey(best.quota)) ?? best.quota;
  return { ...best, quota };
}

/** `95%`, `4%`, `0%`. Rounded **up** on purpose, mirroring how it used to round down when it
 * counted the other way: 0.4% consumed should not read as untouched, and the number that matters
 * is never overstated by the rounding of the one below it. */
export function formatUsed(percent: number): string {
  const clamped = Math.min(100, Math.max(0, percent));
  return `${Math.ceil(clamped)}%`;
}

/** `7d 1m`, `5h 1m`, `22h 27m`, `4m`. The provider's reset instant as a countdown, because "resets
 * at 17:00 UTC next Monday" is not a thing anybody reads off a status bar.
 *
 * `null` when there is no instant to count to, or when it has already passed — a window whose reset
 * is in the past has rolled over and the number beside it is about to be replaced anyway. */
export function formatResetIn(resetsAt: string, now: number = Date.now()): string | null {
  if (!resetsAt) return null;
  const at = Date.parse(resetsAt);
  if (Number.isNaN(at)) return null;
  const seconds = Math.floor((at - now) / 1000);
  if (seconds <= 0) return null;

  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  // Two units at most: the third never changes what the reader does about it.
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

/** The day a reset instant falls on, in the machine's own timezone, and the clock reading to show
 *  for it. */
export interface ResetAt {
  /** `today` and `tomorrow` are the two days worth naming in words; everything else carries its
   *  date in `text`. */
  day: "today" | "tomorrow" | "other";
  /** The clock reading, with a date for later days or when the caller requests it. */
  text: string;
}

/** The provider's reset instant as a wall-clock time on *this* machine — the companion to
 * [`formatResetIn`], which says how long away it is but never when.
 *
 * Both are shown together because they answer different questions: a countdown is what you read to
 * decide whether to wait, and a time is what you read to decide what else to do today. "7d 1h" on
 * its own is the one that cannot be acted on at all.
 *
 * The instant is RFC 3339 from the provider, so the conversion is exact: `Date` resolves it against
 * the OS timezone, which is why no offset arithmetic appears here and why a machine that travels
 * says the right thing without anything being recomputed. `null` on the same conditions as the
 * countdown — nothing to count to, or a window that has already rolled over.
 */
export function formatResetAt(
  resetsAt: string,
  now: number = Date.now(),
  locale?: string,
  display: "relative" | "calendar" = "relative",
): ResetAt | null {
  if (!resetsAt) return null;
  const at = Date.parse(resetsAt);
  if (Number.isNaN(at) || at - now <= 0) return null;

  const when = new Date(at);
  const today = new Date(now);
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  // `toDateString` compares calendar days in local time, which is the comparison the reader is
  // making. Arithmetic on the millisecond difference would call 23:00 → 01:00 "in a day".
  const day =
    when.toDateString() === today.toDateString()
      ? "today"
      : when.toDateString() === tomorrow.toDateString()
        ? "tomorrow"
        : "other";

  if (display === "relative" && day !== "other") {
    return { day, text: when.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" }) };
  }
  const text = when.toLocaleString(locale, {
    weekday: display === "relative" ? "short" : undefined,
    day: "numeric",
    month: "short",
    year: display === "calendar" && when.getFullYear() !== today.getFullYear() ? "numeric" : undefined,
    hour: "2-digit",
    minute: "2-digit",
  });
  return { day, text };
}

/** `justo ahora`, `hace 4 min`, `hace 2 h` — how old the numbers on screen are.
 *
 * The durable half of the refresh feedback. The spinner says a read is happening; this says one
 * happened, and it is the only thing that changes when every percentage comes back identical —
 * which, on a quiet account, is every single time. `null` before the first read. */
export function ageOf(lastReadAt: number, now: number = Date.now()): "now" | number | null {
  if (!lastReadAt) return null;
  const minutes = Math.floor((now - lastReadAt) / 60_000);
  return minutes < 1 ? "now" : minutes;
}

/** How worried the bar should look, given how much of the window is gone. Thresholds rather than a
 * gradient so the same percentage is always the same colour across the pill, the panel and the
 * settings screen — and the same thresholds «Consumo y límites» names its states by
 * (`lib/quotaOverview`): a warning from «próximo al límite» on, red from «crítico» on. */
export function severityOf(usedPercent: number): "normal" | "low" | "critical" {
  const status = availabilityOf(usedPercent);
  if (status === "critical" || status === "exhausted") return "critical";
  return status === "near" ? "low" : "normal";
}

/** Yellow from 75% used, red from 90% — and nothing in between (user, 2026-12-07). It went yellow at
 *  half, orange at three quarters and red only when nothing was left, which warned too early and
 *  then too late. Both include their own number: a ring reading "90%" is red. */
export const RAIL_YELLOW_PERCENT = 75;
export const RAIL_RED_PERCENT = 90;

/** The one colour per warning step, for the rail's rings *and* the bars in their hover card — read
 *  from here by both, so the ring and the bar beside it cannot drift apart again (user report,
 *  2026-12-08: the ring looked orange where its bar was red). */
export const RAIL_WARNING_COLOR = { yellow: "#eab308", red: "#ef4444" } as const;

/** The rail's step for a window `used` percent gone. Judged on the percent as it is shown
 *  (`formatUsed` rounds up), so the colour never disagrees with the number beside it: 89.2% reads
 *  "90%" and is red, as the number says (user report, 2026-12-07). */
export function railSeverityOf(used: number): "normal" | "yellow" | "red" {
  const shown = Math.ceil(used);
  if (shown >= RAIL_RED_PERCENT) return "red";
  if (shown >= RAIL_YELLOW_PERCENT) return "yellow";
  return "normal";
}

function fullestOf(limits: QuotaLimit[]): QuotaLimit | null {
  return limits.reduce<QuotaLimit | null>((best, l) => (!best || l.used_percent > best.used_percent ? l : best), null);
}

/** The two windows one account's rail ring draws: the session inside, the longer window outside.
 *
 * "Longer" is the fullest of every non-session limit — week, month, a model's slice of the week or a
 * kindless per-model bucket. It used to prefer the unscoped week, which hid exactly the limit about to
 * stop you: OpenCode's month at 100% behind a quiet week, or Fable's week at 90% behind a 4% total
 * (user report, 2026-11-18). A slice can only be full if you have been using that model, so it
 * earning the ring is the point, not noise. */
export function railWindows(quota: ProviderQuota): { session: QuotaLimit | null; long: QuotaLimit | null } {
  const session = fullestOf(quota.limits.filter((l) => l.kind === "session"));
  const long = fullestOf(quota.limits.filter((l) => l.kind !== "session"));
  return { session, long };
}

/** One limit as the rail popover draws it: its own heading, bar and reset line. */
export interface QuotaBlock {
  /** `session`, `weekly`, `monthly` — or anything else, which the popover names by the scope. */
  kind: string;
  limit: QuotaLimit;
}

const BLOCK_ORDER = ["session", "weekly", "monthly"];

/** Every limit a provider reported, in the order the rail popover draws them: session → week →
 *  month, each kind's total before the model slices of it («Semanal», then «Semanal · Fable»), then
 *  every kindless bucket (Gemini's per-model rows). Each is a block of its own — a slice nested under
 *  its total read oddly (user report, 2026-11-18). Nothing is dropped: a popover that shows two of
 *  four limits is the one that says "fine" while the third is at 100%. */
export function quotaBlocks(quota: ProviderQuota): QuotaBlock[] {
  const byFullness = (a: QuotaLimit, b: QuotaLimit) => b.used_percent - a.used_percent;
  const blocks: QuotaBlock[] = [];
  for (const kind of BLOCK_ORDER) {
    const ofKind = quota.limits.filter((l) => l.kind === kind);
    const totals = ofKind.filter((l) => !l.scope).sort(byFullness);
    const slices = ofKind.filter((l) => l.scope).sort(byFullness);
    for (const limit of [...totals.slice(0, 1), ...slices]) blocks.push({ kind, limit });
  }
  for (const limit of quota.limits.filter((l) => !BLOCK_ORDER.includes(l.kind)).sort(byFullness)) {
    blocks.push({ kind: limit.kind, limit });
  }
  return blocks;
}

/** A run-reported session that has rolled over since: the backend drops it (its percentage belonged
 *  to a window that is over), and the row must say "no data" rather than vanish — an account in use
 *  whose session simply disappeared read as a bug (user report, 2026-11-09). */
export function missingClaudeSession(quota: ProviderQuota): boolean {
  return quota.provider === "claude" && quota.error.split("|")[0] === "from_run"
    && !quota.limits.some((limit) => limit.kind === "session");
}

/** A run may report only the session. Missing weekly data is not zero consumption. */
export function missingClaudeWeekly(quota: ProviderQuota): boolean {
  return quota.provider === "claude" && quota.error.split("|")[0] === "from_run"
    && !quota.limits.some((limit) => limit.kind === "weekly");
}
