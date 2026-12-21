import { Bot, Cpu, Gem, HardDrive, SquareTerminal, Zap, type LucideIcon } from "lucide-react";
import type { TranslationKey } from "./i18n/translations";

export interface AiProviderOption {
  id: string;
  label?: string;
  labelKey?: TranslationKey;
  icon: LucideIcon;
  /** Claude Code and Gemini invoke a real CLI subprocess; the rest are shown disabled with a
   * "coming soon" badge so the picker reads as real infrastructure, not a placeholder. */
  available: boolean;
  /** Default binary name shown in Settings when the user hasn't set a path — mirrors each
   * engine's `default_binary()` on the Rust side. For an HTTP provider this is the endpoint. */
  defaultBinary?: string;
  /** Whether this provider can run an agentic tool loop (edit/write files, read a skill) — what
   * the "fix with AI" buttons, the tool settings and the write-capable task routes key off.
   *
   * Absent → treated as `true`, which is every provider here today: each one is a CLI agent, local
   * models included, because Cline drives the model rather than just completing text. The flag
   * stays because it is what makes a text-only engine *unroutable* to the flows that must write,
   * rather than merely expected not to be — the gate has to exist before the engine that needs it
   * does. It last had a user in the OpenAI-compatible endpoint, removed once Cline could reach the
   * same endpoints with tools. */
  agentic?: boolean;
  /** The CLI accepts a tool allow-list (Claude Code's `--allowedTools`), so configuring one
   * actually changes what it may do. The other agentic CLIs have no such flag — their access is
   * governed by a permission/sandbox mode the app sets per operation — so offering the field there
   * would be a control that does nothing. */
  usesToolAllowlist?: boolean;
  /**
   * The CLI emits intra-message text deltas in headless mode, so the transcript can type.
   *
   * `false` on five of the six engines here is a **fact about those binaries**, not a feature
   * nobody got round to. Their headless modes print structured progress — tool calls, steps, a
   * final result object — and nothing at all between the question and the completed answer. There
   * is no flag to turn on, so the chat reveals their finished reply at reading speed instead (see
   * `conversationStore`); the live activity strip under the pending bubble is what makes the wait
   * legible in the meantime.
   */
  streamsTokens?: boolean;
  /** The CLI can resume a specific past session by id, so a conversation reopens where it was.
   *  Where this is false every turn re-sends the whole transcript, which is quadratic in the length
   *  of the chat and costs real money on a long one. */
  resumesSessions?: boolean;
  /**
   * Resuming is by "the last conversation", not by id — two open chats will cross contexts.
   *
   * The sharp one, and the reason this flag exists separately from `resumesSessions` rather than
   * being folded into it. `agy` answers a headless run with a fixed `agy-last` sentinel instead of a
   * real conversation id and resumes with `--continue`, so "resume session X" means "resume
   * whichever one this binary touched most recently". With one chat rail over a repository that was
   * latent; with a ChatGPT-style sidebar where two Gemini conversations can plainly be open at once
   * it becomes a daily occurrence, and the second one silently inherits the first one's context.
   * The UI keys its warning off this until `--conversation <ID>` can be wired.
   */
  resumeIsAmbiguous?: boolean;
  /** Slash commands expand in headless (`-p`) mode. Where this is false the `/` menu must not offer
   *  pass-through commands at all — they would be sent as literal text and answered as a question
   *  about a string beginning with a slash. */
  headlessSlashCommands?: boolean;
  /** An image can reach the model (in practice: written to a temp file it is asked to read — no CLI
   *  here takes one on stdin). Where this is false the paste target is visibly disabled, because the
   *  only other option is accepting an image and quietly dropping it. */
  acceptsImages?: boolean;
  /** The model a commit message — and a chat title — is written with when its task pins none: the
   *  engine's own fast pick, tried before its base model. Mirrors `COMMIT_MESSAGE_MODEL` in the
   *  engine's Rust module (only `claude.rs` sets one), so the routing mirror in `aiProviderStore`,
   *  and every chip that reads it, names the model the run actually goes to. */
  commitMessageModel?: string;
  /** Part of the app rather than a CLI to install: no binary path, no setup command — it is ready
   * when Settings › AI engines › Local model is, and its row in Providers says so and links there. */
  builtIn?: boolean;
  /** Where to go to get this provider working. Shown in its Settings row, and surfaced up front
   * when the provider isn't detected — so "Not found" always comes with a way out. */
  setup?: {
    /** Official install / setup page. */
    url: string;
    /** Command to run once installed, e.g. signing in. */
    postCommand?: string;
  };
}

// Every entry here is selectable. `available: false` is still honoured by the UI (it renders a
// "coming soon" badge) for when a future engine is stubbed in, but nothing is stubbed today.
export const AI_PROVIDERS: AiProviderOption[] = [
  {
    id: "claude",
    label: "Claude",
    icon: Bot,
    available: true,
    defaultBinary: "claude",
    usesToolAllowlist: true,
    // The newest Haiku; mirrors `COMMIT_MESSAGE_MODEL` in `src-tauri/src/claude.rs`.
    commitMessageModel: "claude-haiku-5-5",
    // The only engine here that can type. `--include-partial-messages` on a `-p` run with
    // `--output-format stream-json --verbose` emits `content_block_delta` events carrying both
    // `text_delta` and `thinking_delta`, which is what the transcript and the reasoning block are
    // fed from respectively.
    streamsTokens: true,
    resumesSessions: true,
    headlessSlashCommands: true,
    acceptsImages: true,
    setup: {
      url: "https://docs.claude.com/en/docs/claude-code/setup",
    },
  },
  // Gemini now runs through Google's Antigravity CLI (`agy`), the successor to the retired
  // `gemini` CLI, against a Google-account login. Headless via `agy -p`. See `gemini.rs`.
  {
    id: "gemini",
    label: "Gemini",
    icon: Gem,
    available: true,
    defaultBinary: "agy",
    // Types live over ACP, the default transport (`src-tauri/src/acp.rs`); on the classic CLI the
    // answer still arrives whole and is revealed.
    streamsTokens: true,
    // Resumes *this* conversation: since agy 1.1.10 the run reports its conversation id and the
    // next turn passes it to `--conversation` (see `gemini.rs`). It used to be the fixed `agy-last`
    // sentinel and "whatever it ran last", which is what `resumeIsAmbiguous` warned about; the
    // sentinel now survives only for a CLI that printed no id, too rare to warn every chat about.
    resumesSessions: true,
    resumeIsAmbiguous: false,
    // `agy` ships `--disable-slash-commands`, which only makes sense if expansion is on by default
    // in `-p` mode.
    headlessSlashCommands: true,
    acceptsImages: false,
    setup: { url: "https://antigravity.google/docs/getting-started?tab=cli" },
  },
  // OpenAI's CLI, logged in with a **ChatGPT subscription** (`codex login`) rather than metered
  // API credits — which is what makes it its own entry rather than "OpenAI". A metered key against
  // an OpenAI-compatible endpoint is Cline's job now. Headless via `codex exec`. See `codex.rs`.
  {
    id: "codex",
    label: "Codex",
    icon: Cpu,
    available: true,
    defaultBinary: "codex",
    streamsTokens: false,
    resumesSessions: true,
    headlessSlashCommands: false,
    acceptsImages: true,
    setup: {
      url: "https://developers.openai.com/codex/",
      postCommand: "codex login",
    },
  },
  // xAI's Grok Build CLI, driven headlessly (`grok -p` / `--prompt-file`, `--output-format json`)
  // against a `grok login` session. It is the only engine here that gives a headless caller a real
  // conversation id back, so chat resumes the exact conversation rather than "the last one". See
  // `grok.rs` — every flag there was verified against the binary.
  {
    id: "grok",
    label: "Grok",
    icon: Zap,
    available: true,
    defaultBinary: "grok",
    // Types live over ACP, the default transport (`src-tauri/src/acp.rs`); on the classic CLI the
    // answer still arrives whole and is revealed.
    streamsTokens: true,
    // The one engine that gives a headless caller a real conversation id back, so a reopened Grok
    // chat resumes the exact conversation rather than "the last one" — the opposite of Gemini.
    resumesSessions: true,
    headlessSlashCommands: false,
    acceptsImages: false,
    setup: {
      url: "https://docs.x.ai/build/overview#install",
      postCommand: "grok login",
    },
  },
  // opencode is provider-agnostic: it drives whatever model providers the user configured inside
  // it, addressed as `provider/model`. Its own first-party services are addressed explicitly —
  // `opencode/…` for Zen (pay-as-you-go) and `opencode-go/…` for Go (subscription) — so both can
  // be used side by side by pointing different tasks at different prefixes. Headless via
  // `opencode run`. See `opencode.rs`.
  {
    id: "opencode",
    label: "Open Code",
    icon: SquareTerminal,
    available: true,
    defaultBinary: "opencode",
    // Types live over ACP, the default transport (`src-tauri/src/acp.rs`); on the classic CLI the
    // answer still arrives whole and is revealed.
    streamsTokens: true,
    resumesSessions: true,
    headlessSlashCommands: false,
    acceptsImages: false,
    setup: { url: "https://opencode.ai/docs/" },
  },
  // Cline is the local-model slot, and it replaced talking to Ollama directly. The reason is
  // capability: Ollama's HTTP API only completes text, so a local model could draft a commit
  // message but never open a file or apply a fix. Cline is an agent that *drives* a model, so
  // `cline auth ollama` gets the same local model the whole feature set — and its other providers
  // work the same way. Models are addressed as `provider/model`. See `cline.rs`.
  {
    id: "cline",
    label: "Cline",
    icon: HardDrive,
    available: true,
    defaultBinary: "cline",
    streamsTokens: false,
    // The only engine here with no resume at all, which is not a missing nicety: every turn has to
    // re-send the whole transcript, so the cost of a Cline conversation grows with the square of its
    // length. A long one earns a cost hint in the UI.
    resumesSessions: false,
    headlessSlashCommands: false,
    acceptsImages: false,
    setup: {
      url: "https://cline.bot",
      postCommand: "cline auth ollama",
    },
  },
  // CodeFlow itself: the «Local model» pane's model (the integrated engine, Ollama or an
  // OpenAI-compatible server), driven by the agent loop in `src-tauri/src/local_agent`. Nothing to
  // install, nothing to pay, nothing leaves the machine. It streams in text mode and enforces
  // read-only by never offering a write tool; it has no session to resume, so the chats re-send the
  // conversation like they do for Cline.
  {
    id: "codeflow",
    label: "CodeFlow",
    icon: Cpu,
    available: true,
    builtIn: true,
    streamsTokens: true,
    resumesSessions: false,
    headlessSlashCommands: false,
    acceptsImages: false,
  },
  // Any other CLI agent: the one the user configures themselves — a binary and an argument line.
  //
  // The engines above are written against a *verified* binary: every flag in `claude.rs`, `grok.rs`
  // and the rest was read off the real CLI, which is what makes them trustworthy and also what stops
  // this app from supporting the next agent that appears. This is the honest version of "every CLI
  // agent": the app runs what the user names, pipes the data in and reads the answer off stdout, and
  // claims nothing it cannot verify — no session to resume, no model list, no tool vocabulary. See
  // `src-tauri/src/custom.rs`.
  {
    id: "custom",
    labelKey: "settings.customProvider",
    icon: SquareTerminal,
    available: true,
    defaultBinary: "",
    streamsTokens: false,
    resumesSessions: false,
    headlessSlashCommands: false,
    acceptsImages: false,
  },
];

export const DEFAULT_AI_PROVIDER = "claude";

/** Whether a provider can run agentic write/tool flows. Unknown or unset → `true` (the CLI
 * engines all are); only a provider explicitly marked `agentic: false` (a bare completion
 * endpoint) gates off. */
export function isAgenticProvider(providerId: string): boolean {
  return AI_PROVIDERS.find((p) => p.id === providerId)?.agentic !== false;
}

/** The five capability flags, with every one of them answered. */
export type AiProviderCapabilities = Required<
  Pick<
    AiProviderOption,
    "streamsTokens" | "resumesSessions" | "resumeIsAmbiguous" | "headlessSlashCommands" | "acceptsImages"
  >
>;

/**
 * Nothing is claimed for an engine this build has never heard of.
 *
 * Which is the shape a stored provider id from a newer version has, and the one case where the
 * defaults matter: every flag here *enables* something — a typewriter, a resume, a paste target, a
 * pass-through slash command — so the safe answer is the one that offers nothing and lets the plain
 * path handle it. `resumeIsAmbiguous` is false alongside `resumesSessions` false for the same
 * reason: warning about a cross-context resume on an engine that does not resume at all would be
 * noise, not caution.
 */
const NO_CAPABILITIES: AiProviderCapabilities = {
  streamsTokens: false,
  resumesSessions: false,
  resumeIsAmbiguous: false,
  headlessSlashCommands: false,
  acceptsImages: false,
};

/**
 * What a provider can actually do, with no `undefined` for a caller to interpret.
 *
 * This gates the UI rather than decorating it. Four of the six engines never emit a token before
 * their answer is finished, two of six take an image, one resumes the wrong conversation — and a
 * control that silently no-ops for most of the list is worse than one that is plainly absent. Read
 * this before offering the thing, not after it fails.
 */
export function providerCapabilities(providerId: string): AiProviderCapabilities {
  const provider = AI_PROVIDERS.find((p) => p.id === providerId);
  if (!provider) return NO_CAPABILITIES;
  return {
    streamsTokens: provider.streamsTokens ?? false,
    resumesSessions: provider.resumesSessions ?? false,
    resumeIsAmbiguous: provider.resumeIsAmbiguous ?? false,
    headlessSlashCommands: provider.headlessSlashCommands ?? false,
    acceptsImages: provider.acceptsImages ?? false,
  };
}

export interface AiModelOption {
  /** Exactly what gets passed to the CLI's `--model`. */
  id: string;
  label?: string;
  labelKey?: TranslationKey;
  /** A previous generation, still served and still selectable, listed after a divider so it never
   *  reads as the one to pick by default. Not a price signal: on the providers' own price lists the
   *  older models cost the same or more per token than their successors. */
  legacy?: boolean;
}

/** Which models each provider offers, keyed by provider id — the settings dropdown and the
 * chat's "what am I talking to" chip both read from here, so wiring up Codex/Gemini later is
 * one more entry rather than a second list to keep in sync. Providers that aren't invokable
 * yet have no entry; `modelDisplayLabel` degrades to showing the raw id for them. */
export const PROVIDER_MODELS: Record<string, AiModelOption[]> = {
  // Claude Code has no "list models" command, so unlike the other providers this list can't be
  // populated live — it's maintained by hand. The "Custom" field is the escape hatch for anything
  // newer than the last release.
  claude: [
    // Newest first, and that order carries weight: `sameModelFamily` below walks this list in
    // order, so `claude-opus-5` would answer for a dated `claude-opus-5-5-…` if it came first (and
    // `claude-sonnet-5` for `claude-sonnet-5-5-…`).
    { id: "claude-opus-5-6", label: "Opus 5.6" },
    { id: "claude-sonnet-5-6", label: "Sonnet 5.6" },
    { id: "claude-opus-5-5", label: "Opus 5.5" },
    { id: "claude-sonnet-5-5", label: "Sonnet 5.5" },
    // Released 2026-10-07: the fastest of the 5.5 line, 1M context like the rest of it.
    { id: "claude-haiku-5-5", label: "Haiku 5.5" },
    { id: "claude-opus-5", label: "Opus 5" },
    { id: "claude-sonnet-5", label: "Sonnet 5" },
    { id: "claude-opus-4-8", label: "Opus 4.8" },
    { id: "claude-haiku-4-5-20251001", label: "Haiku 4.5" },
    { id: "claude-fable-5-2", label: "Fable 5.2" },
    { id: "claude-fable-5-1", label: "Fable 5.1" },
    // Earlier generations, still served. Opus 3 is not here and cannot be: Anthropic retired
    // `claude-3-opus-20240229` on 2026-01-05, so every turn would fail with "model not found".
    // `claude-fable-5` has to stay *after* `claude-fable-5-1` — see the note at the top of the list.
    { id: "claude-fable-5", label: "Fable 5", legacy: true },
    { id: "claude-opus-4-7", label: "Opus 4.7", legacy: true },
    { id: "claude-opus-4-6", label: "Opus 4.6", legacy: true },
    { id: "claude-sonnet-4-6", label: "Sonnet 4.6", legacy: true },
  ],
  // Fallback only — shown when `agy models` can't be queried (agy not installed / not signed in).
  // When it can, the Settings picker is populated live from the CLI, so these need not stay current.
  gemini: [
    { id: "gemini-3.6-flash-high", label: "Gemini 3.6 Flash (High)" },
    { id: "gemini-3.1-pro-high", label: "Gemini 3.1 Pro (High)" },
    { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6" },
  ],
  // Fallback only — the real list is read from the catalog Codex caches at
  // `~/.codex/models_cache.json`, which the CLI keeps current on its own. These are only shown
  // before Codex has ever run (no cache file yet).
  codex: [
    { id: "gpt-5.6-sol", label: "GPT-5.6 Sol" },
    { id: "gpt-5.6-terra", label: "GPT-5.6 Terra" },
    { id: "gpt-5.5", label: "GPT-5.5" },
  ],
  // Fallback only — the real list comes from `grok models`, which reports what the signed-in
  // account can actually reach. Which ids those are depends on the plan, so this is deliberately
  // just the one every account has.
  grok: [{ id: "grok-4.5", label: "Grok 4.5" }],
  // The local models themselves come from the server (`local_agent::available_models`); «auto» is
  // CodeFlow's own choice among them — the best the bench measured on this machine for the task.
  codeflow: [{ id: "auto", labelKey: "codeflow.modelAuto" }],
  // opencode addresses models as `provider/model`, and which are available depends entirely on the
  // providers configured inside it — so these are just format examples, including one of each of
  // its own services (Zen pay-as-you-go vs Go subscription). The live list from `opencode models`
  // is what's normally shown; "Custom" covers the rest.
  opencode: [
    { id: "anthropic/claude-sonnet-4-5", label: "Claude Sonnet 4.5" },
    { id: "openai/gpt-5", label: "GPT-5" },
    { id: "opencode-go/kimi-k3", label: "Kimi K3 (opencode Go)" },
  ],
  // Fallback only — the real list comes live from `GET /v1/models` once a key is set, and depends
  // entirely on which endpoint the provider points at.
  // **Deliberately absent.** Cline's list is real — the providers `cline auth` configured, each
  // asked what it currently serves — so there is nothing here to fall back to. A curated list would
  // only ever appear when that came back empty, which is exactly the moment it does most harm: it
  // named three models the machine did not have while hiding the one it did. When there is nothing
  // to offer the picker shows "CLI default" and "Custom", and the field's own hint teaches the
  // `provider/model` shape.
};

/** Display name for a provider id — its own label, its translated one, or the raw id for a
 * provider this build doesn't know (which is what a stored id from a newer version looks like). */
export function providerDisplayLabel(providerId: string, t: (key: TranslationKey) => string): string {
  const provider = AI_PROVIDERS.find((p) => p.id === providerId);
  if (!provider) return providerId;
  return provider.label ?? (provider.labelKey ? t(provider.labelKey) : providerId);
}

/** Short, human-readable name for the model a provider is currently pointed at.
 *
 * `modelId` is the raw stored setting, which has three shapes: empty means no `--model` flag
 * is passed at all and the CLI picks for itself (so the honest answer is "whatever it
 * defaults to", not a specific version), a known id maps to its short label, and anything
 * else is a custom id the user typed, shown verbatim. */
/**
 * Where an OpenCode model comes from. OpenCode is a front for many providers and addresses a model
 * as `provider/model` — and its own two sell the same models under two bills: `opencode-go/` is the
 * Go subscription, `opencode/` is Zen, charged per request against a balance. Listed flat and raw,
 * `opencode/glm-5.3` and `opencode-go/glm-5.3` looked like one model twice; picking the first on a
 * Go plan fails every request with «Insufficient balance» (2026-11-30).
 */
export interface OpencodeSource {
  /** `opencode-go`, `opencode`, or whichever provider the user plugged in (`anthropic`, `ollama`…). */
  prefix: string;
  /** The model's name without its provider. */
  model: string;
  kind: "go" | "zen" | "other";
}

export function opencodeSource(modelId: string): OpencodeSource | null {
  const at = modelId.indexOf("/");
  if (at <= 0 || at === modelId.length - 1) return null;
  const prefix = modelId.slice(0, at);
  return { prefix, model: modelId.slice(at + 1), kind: prefix === "opencode-go" ? "go" : prefix === "opencode" ? "zen" : "other" };
}

function spanishNow(): boolean {
  return typeof document === "undefined" || (document.documentElement.lang || "es").startsWith("es");
}

/** The source as a group's heading: «OpenCode Go · suscripción». */
export function opencodeSourceHeading(source: OpencodeSource, spanish = spanishNow()): string {
  if (source.kind === "go") return spanish ? "OpenCode Go · suscripción" : "OpenCode Go · subscription";
  if (source.kind === "zen") return spanish ? "OpenCode Zen · pago por uso" : "OpenCode Zen · pay as you go";
  return source.prefix;
}

/** A model with its source after it: «glm-5.3 · Go (suscripción)». What a flat list or a chip shows. */
export function opencodeModelLabel(modelId: string, spanish = spanishNow()): string {
  const source = opencodeSource(modelId);
  if (!source) return modelId;
  if (source.kind === "go") return `${source.model} · Go (${spanish ? "suscripción" : "subscription"})`;
  if (source.kind === "zen") {
    const free = /(^|-)free$/.test(source.model);
    return `${source.model} · Zen (${free ? (spanish ? "gratis" : "free") : spanish ? "pago por uso" : "pay as you go"})`;
  }
  return `${source.model} · ${source.prefix}`;
}

/** OpenCode's models with each source's together: the subscription first, then pay-as-you-go, then
 *  the providers the user plugged in, each in the order OpenCode listed it. */
export function groupOpencodeModels(ids: string[]): string[] {
  const order = new Map<string, number>();
  const rank = (id: string) => {
    const source = opencodeSource(id);
    if (!source) return 1_000_000;
    if (source.kind === "go") return 0;
    if (source.kind === "zen") return 1;
    if (!order.has(source.prefix)) order.set(source.prefix, 2 + order.size);
    return order.get(source.prefix) as number;
  };
  return ids.map((id, index) => ({ id, index, rank: rank(id) })).sort((a, b) => a.rank - b.rank || a.index - b.index).map((entry) => entry.id);
}

export function modelDisplayLabel(
  providerId: string,
  modelId: string,
  t: (key: TranslationKey) => string,
): string {
  const trimmed = modelId.trim();
  if (!trimmed) return t("ai.modelDefault");
  if (providerId === "opencode") return opencodeModelLabel(trimmed);
  if (providerId === "codeflow" && trimmed.startsWith(ADAPTER_PREFIX)) {
    return adapterNames.get(trimmed.slice(ADAPTER_PREFIX.length)) ?? t("codeflow.modelAdapter");
  }
  // Claude Code's `[1m]` names the 1M-context variant of a model (`claude-opus-4-6[1m]`), and a run
  // reports it back that way. The bracket is not part of the family, so it is matched without it
  // and said after the label rather than turning a known model into a raw id.
  const bracket = trimmed.indexOf("[");
  const base = bracket > 0 ? trimmed.slice(0, bracket) : trimmed;
  const variant = bracket > 0 ? trimmed.slice(bracket) : "";
  const models = PROVIDER_MODELS[providerId] ?? [];
  const known = models.find((m) => m.id === base) ?? models.find((m) => sameModelFamily(m.id, base));
  if (!known) return trimmed;
  const label = known.label ?? (known.labelKey ? t(known.labelKey) : base);
  if (!variant) return label;
  return variant.toLowerCase() === "[1m]" ? `${label} · 1M` : `${label} ${variant}`;
}

/** The prefix of a fine-tuned adapter among CodeFlow's models (`learning::serving::PREFIX`). */
const ADAPTER_PREFIX = "adapter:";

/** The names of the published adapters, by id — an adapter's model id is `adapter:<uuid>`, which
 *  nobody should have to read. Filled by `aiModelsStore` whenever it fetches CodeFlow's list. */
const adapterNames = new Map<string, string>();

export function registerAdapterNames(names: [string, string][]): void {
  adapterNames.clear();
  for (const [id, name] of names) adapterNames.set(id, name);
}

/** Whether a catalog id is a previous generation — see `AiModelOption.legacy`. */
export function isLegacyModel(providerId: string, modelId: string): boolean {
  return (PROVIDER_MODELS[providerId] ?? []).some((m) => m.id === modelId && m.legacy === true);
}

/** Whether two model ids name the same model at different levels of precision, e.g. the
 * catalog's `claude-opus-4-8` and the dated `claude-opus-4-8-20260101` a run actually reports.
 * The separator is required so `claude-opus-4-8` can't swallow a hypothetical
 * `claude-opus-4-80`. */
function sameModelFamily(a: string, b: string): boolean {
  const [longer, shorter] = a.length >= b.length ? [a, b] : [b, a];
  return longer.startsWith(`${shorter}-`);
}
