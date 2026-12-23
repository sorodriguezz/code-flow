import { isMac } from "../../lib/platform";
import { ToolInstallationLink } from "../common/ToolInstallationLink";
import { useEffect, useState, type ReactNode } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  Check,
  ChevronDown,
  CircleAlert,
  CircleCheck,
  Copy,
  ExternalLink,
  FolderOpen,
  Loader2,
  RotateCw,
  Star,
  X,
  Download,
} from "lucide-react";
import { AUTO_RESUME_QUOTA_KEY } from "../../lib/chainPause";
import {
  CLAUDE_CHAT_PLUGINS_OFF_KEY,
  CLAUDE_SUBAGENT_MAX_KEY,
  CLAUDE_SUBAGENT_MODEL_KEY,
  CODEX_SUBAGENT_MAX_KEY,
  CODEX_SUBAGENT_MODEL_KEY,
  claudeChatPlugins,
  getSetting,
  automationSetEnabled,
  automationStatus,
  providerClearError,
  providerDiagnostics,
  providerLastError,
  setSetting,
  type ClaudeChatPlugin,
  type ProviderLastError,
  cliUpdatesOnRequest,
  type CliUpdate,
} from "../../lib/tauri/commands";
import { AI_PROVIDERS, isAgenticProvider, modelDisplayLabel, type AiProviderOption } from "../../lib/aiProviders";
import { ProviderGlyph } from "../ai/ProviderGlyph";
import { AppScriptsSettings } from "./AppScriptsSettings";
import { AgentTransportSettings } from "./AgentTransportSettings";
import { openExternalUrl } from "../../lib/tauri/commands";
import { useAiProviderStore } from "../../state/aiProviderStore";
import { useProviderStatusStore } from "../../state/providerStatusStore";
import { useAiModelsStore } from "../../state/aiModelsStore";
import { useToastStore } from "../../state/toastStore";
import { useCliUpdatesStore } from "../../state/cliUpdatesStore";
import { useUiStore } from "../../state/uiStore";
import { useT } from "../../state/languageStore";
import type { TranslationKey } from "../../lib/i18n/translations";
import { buttonClass } from "../common/Button";
import { Checkbox } from "../common/Checkbox";
import { chipClass, fieldClass } from "../common/recipes";
import { Skeleton } from "../common/Skeleton";
import { Select } from "../common/Select";
import {
  CUSTOM_MODEL,
  Field,
  ModelField,
  customModelPlaceholder,
  modelOptionsFor,
  parseModel,
} from "./modelPicker";

const providerKey = (providerId: string, suffix: string) => `${providerId}_${suffix}`;

interface ToolOption {
  id: string;
  descriptionKey: TranslationKey;
  recommended?: boolean;
}

// Claude Code's built-in tools. Other providers name their tools differently, so this preset
// checklist is shown only for Claude; other providers configure raw tool names via the
// custom-tool input below (the per-provider "raw tools" model).
const TOOL_OPTIONS: ToolOption[] = [
  { id: "Read", descriptionKey: "settings.toolReadDesc", recommended: true },
  { id: "Grep", descriptionKey: "settings.toolGrepDesc", recommended: true },
  { id: "Glob", descriptionKey: "settings.toolGlobDesc", recommended: true },
  { id: "WebFetch", descriptionKey: "settings.toolWebFetchDesc" },
  { id: "WebSearch", descriptionKey: "settings.toolWebSearchDesc" },
  // Recommended: headless Claude denies any tool nobody pre-approved, and this is the one that
  // opens a skill. The free chat grants it on every turn by itself; this is the switch for the
  // repository flows (the panel chat, reviews), where the list below is what the run gets.
  { id: "Skill", descriptionKey: "settings.toolSkillDesc", recommended: true },
  { id: "Bash", descriptionKey: "settings.toolBashDesc" },
  { id: "Edit", descriptionKey: "settings.toolEditDesc" },
  { id: "Write", descriptionKey: "settings.toolWriteDesc" },
  { id: "NotebookEdit", descriptionKey: "settings.toolNotebookEditDesc" },
  // Last, and not recommended, because it is the only one here that multiplies the others: a turn
  // that may spawn sub-agents is a turn whose cost and whose reach are both decided by the model.
  { id: "Task", descriptionKey: "settings.toolTaskDesc" },
];

const KNOWN_TOOL_IDS = new Set(TOOL_OPTIONS.map((tool) => tool.id));
const DEFAULT_CLAUDE_TOOLS = TOOL_OPTIONS.filter((tool) => tool.recommended).map((tool) => tool.id);

const defaultToolsFor = (providerId: string) => (providerId === "claude" ? DEFAULT_CLAUDE_TOOLS : []);
const defaultBinaryFor = (providerId: string) =>
  AI_PROVIDERS.find((p) => p.id === providerId)?.defaultBinary ?? providerId;

/** Where to find a valid model ID for the "Custom" field — a listing command for the CLIs that
 * have one, or how the provider names its models. */
function customModelHint(providerId: string, t: (key: TranslationKey) => string): ReactNode {
  const command = providerId === "gemini" ? "agy models" : providerId === "opencode" ? "opencode models" : null;
  if (command) {
    return (
      <>
        {t("settings.modelIdHintRun")}{" "}
        <code className="rounded bg-[var(--cf-press)] px-1 py-0.5 font-mono text-[11px]">
          {command}
        </code>
      </>
    );
  }
  if (providerId === "claude") return t("settings.modelIdHintClaude");
  if (providerId === "codex") return t("settings.modelIdHintCodex");
  if (providerId === "opencode") return t("settings.modelIdHintOpencode");
  if (providerId === "cline") return t("settings.modelIdHintCline");
  return t("settings.modelIdHintGeneric");
}

/** A copyable one-line command. Installing is the user's call, so this hands them the exact string
 * rather than running anything. */
function CommandLine({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      onClick={() => {
        void navigator.clipboard.writeText(command);
        setCopied(true);
        setTimeout(() => setCopied(false), 1400);
      }}
      className="group flex h-7 w-full items-center gap-1.5 rounded-md border border-[var(--cf-border)] bg-[var(--cf-sunken)] px-2 text-left font-mono text-[12px] text-[var(--cf-text)] transition-colors duration-100 hover:border-[var(--cf-border-strong)]"
    >
      <span className="min-w-0 flex-1 truncate">{command}</span>
      {copied ? (
        <Check size={13} className="shrink-0 text-[var(--cf-success)]" />
      ) : (
        <Copy
          size={13}
          className="shrink-0 text-[var(--cf-text-muted)] opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"
        />
      )}
    </button>
  );
}

/** How to get this provider working: the install command (when there's a canonical one), whatever
 * has to run afterwards (sign-in, pulling a model), and a link to its official docs. */
function SetupHelp({ provider, missing = false }: { provider: AiProviderOption; missing?: boolean }) {
  const t = useT();
  if (!provider.setup) return null;
  const { url, postCommand } = provider.setup;
  return (
    <div className="space-y-1.5 rounded-lg border border-[var(--cf-border)] p-3">
      <p className="text-[13px] font-medium text-[var(--cf-text)]">{t("settings.setupTitle")}</p>
      {missing && <ToolInstallationLink tool={provider.id} />}
      {postCommand && <CommandLine command={postCommand} />}
      <button
        onClick={() => void openExternalUrl(url)}
        className="flex items-center gap-1 text-[12px] text-[var(--cf-accent)] hover:underline"
      >
        <ExternalLink size={12} />
        {t("settings.setupDocs")}
      </button>
    </div>
  );
}

/** Availability badge: green when the CLI/endpoint answered, amber when it didn't. Blank while the
 * first check is still running, so nothing flashes "not found" before it's actually known. */
function StatusBadge({ providerId, builtIn = false }: { providerId: string; builtIn?: boolean }) {
  const t = useT();
  const status = useProviderStatusStore((s) => s.byProvider[providerId]);
  const checking = useProviderStatusStore((s) => s.checking);

  if (!status) {
    return checking ? <Loader2 size={13} className="shrink-0 animate-spin text-[var(--cf-text-muted)]" /> : null;
  }
  return status.available ? (
    <span className={chipClass("ok")}>
      <CircleCheck size={11} />
      {t("settings.providerReady")}
    </span>
  ) : (
    <span className={chipClass("warn")}>
      <CircleAlert size={11} />
      {/* Nothing is "not found" for the provider that is part of the app — its model is not ready. */}
      {t(builtIn ? "codeflow.notReady" : "settings.providerMissing")}
    </span>
  );
}

/** What a reason code from `local_agent::status` means, for the reader. */
const BUILT_IN_REASONS: Record<string, TranslationKey> = {
  "not-downloaded": "codeflow.notDownloaded",
  "engine-missing": "codeflow.engineMissing",
  "no-models": "codeflow.noModels",
};

/** A model id's size in billions of parameters, when its name says (`qwen2.5-coder:7b`,
 * `qwen2.5-coder-14b-instruct`, `qwen3-coder-30b-a3b`): the first `<n>b` wins, which is the total
 * for a mixture-of-experts name too. */
export function modelBillions(model: string): number | null {
  const match = /(\d+(?:\.\d+)?)b(?![a-z])/i.exec(model);
  return match ? Number(match[1]) : null;
}

/**
 * The top of CodeFlow's own row: whether the «Local model» pane has something it can run, and what.
 * Where a CLI's row says how to install it, this one says where its model is chosen — and, for a
 * small model, what to expect of it as an agent, because the provider will happily take agent work
 * a 7B mostly gets wrong.
 */
function BuiltInStatus({ available, detail }: { available: boolean | undefined; detail: string }) {
  const t = useT();
  const openLocalModel = (
    <button
      onClick={() => useUiStore.getState().openSettingsAt("claude", "localModel")}
      className={buttonClass({ variant: "secondary", size: "sm" })}
    >
      {t("codeflow.openLocalModel")}
    </button>
  );
  if (available === undefined) return null;
  if (!available) {
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-md border border-[color-mix(in_oklab,var(--cf-warning)_35%,transparent)] bg-[color-mix(in_oklab,var(--cf-warning)_10%,transparent)] px-2.5 py-2">
        <span className="min-w-0 flex-1 text-[12px] leading-snug text-[var(--cf-text)]">
          {t(BUILT_IN_REASONS[detail] ?? "codeflow.unreachable")}
        </span>
        {openLocalModel}
      </div>
    );
  }
  const billions = modelBillions(detail);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 rounded-md border border-[var(--cf-border)] px-2.5 py-2">
        <span className="min-w-0 flex-1 text-[12px] leading-relaxed text-[var(--cf-text-muted)]">
          {t("codeflow.ready", { model: detail })}
        </span>
        {openLocalModel}
      </div>
      {billions !== null && billions < 10 && (
        <p className="rounded-md border border-[color-mix(in_oklab,var(--cf-warning)_35%,transparent)] bg-[color-mix(in_oklab,var(--cf-warning)_8%,transparent)] px-2.5 py-2 text-[12px] leading-relaxed text-[var(--cf-text-muted)]">
          {t("codeflow.smallModel", { model: detail })}
        </p>
      )}
    </div>
  );
}

/**
 * One provider: header always shows what it is, whether it's installed and which base model it
 * runs; expanding reveals its binary/endpoint, base model and tool access. Each row owns its own
 * settings (`{provider}_*`) and persists them as they change, so configuring one provider never
 * disturbs another — which is what made the old shared-tab form feel like it moved things on
 * its own.
 */
/**
 * What went wrong the last time this provider was used, kept after the toast is gone — with a code that
 * is safe to paste into a report and a button that copies a diagnostic with no account, path or
 * conversation in it. Nothing until there is an error; it clears itself the next time the provider answers.
 */
function LastErrorNote({ providerId }: { providerId: string }) {
  const t = useT();
  const pushToast = useToastStore((s) => s.pushToast);
  const [error, setError] = useState<ProviderLastError | null>(null);

  useEffect(() => {
    let live = true;
    providerLastError(providerId)
      .then((found) => live && setError(found))
      .catch(() => live && setError(null));
    return () => {
      live = false;
    };
  }, [providerId]);

  if (!error) return null;
  const kindKey = `settings.providerErrorKind.${error.general ?? error.kind}` as TranslationKey;
  const known = t(kindKey) !== kindKey;
  const when = new Date(error.at * 1000).toLocaleString();

  const copy = async () => {
    const text = await providerDiagnostics(providerId).catch(() => "");
    if (!text) return;
    await navigator.clipboard.writeText(text).catch(() => {});
    pushToast(t("settings.providerDiagnosticsCopied"), "success");
  };
  const dismiss = () => {
    setError(null);
    void providerClearError(providerId).catch(() => {});
  };

  return (
    <div className="rounded-md border border-[color-mix(in_oklab,var(--cf-danger)_35%,transparent)] bg-[color-mix(in_oklab,var(--cf-danger)_8%,transparent)] px-2.5 py-2 text-[12px] leading-snug">
      <div className="flex items-center gap-2">
        <CircleAlert size={13} className="shrink-0 text-[var(--cf-danger)]" />
        <span className="font-medium">{known ? t(kindKey) : t("settings.providerLastError")}</span>
        {error.reference && <span className={chipClass("neutral", "font-mono")}>{error.reference}</span>}
        <span className="ml-auto shrink-0 text-[11px] text-[var(--cf-text-faint)]">{when}</span>
        <button
          type="button"
          onClick={dismiss}
          aria-label={t("settings.providerDismissError")}
          title={t("settings.providerDismissError")}
          className="inline-flex h-5 w-5 items-center justify-center rounded text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)]"
        >
          <X size={12} />
        </button>
      </div>
      <p className="mt-1 break-words text-[var(--cf-text-muted)]">{error.message}</p>
      <button type="button" onClick={() => void copy()} className={buttonClass({ variant: "ghost", size: "sm", className: "mt-1" })}>
        <Copy size={12} />
        {t("settings.providerCopyDiagnostics")}
      </button>
    </div>
  );
}

function ProviderRow({ provider }: { provider: AiProviderOption }) {
  const t = useT();
  const defaultProviderId = useAiProviderStore((s) => s.providerId);
  const setDefaultProvider = useAiProviderStore((s) => s.setProvider);
  const refreshRouting = useAiProviderStore((s) => s.refresh);
  const recheck = useProviderStatusStore((s) => s.check);
  const invalidateModels = useAiModelsStore((s) => s.invalidate);
  const rememberModel = useAiModelsStore((s) => s.remember);
  const ensureModels = useAiModelsStore((s) => s.ensure);
  const status = useProviderStatusStore((s) => s.byProvider[provider.id]);
  const pushToast = useToastStore((s) => s.pushToast);

  const [expanded, setExpanded] = useState(false);
  const [binaryPath, setBinaryPath] = useState("");
  /** The custom CLI's argument line — only that provider has one. See `src-tauri/src/custom.rs`. */
  const [args, setArgs] = useState("");
  /** …and the line it continues a conversation with, when that differs from how it starts one. */
  const [resume, setResume] = useState("");
  const [choice, setChoice] = useState("");
  const [custom, setCustom] = useState("");
  const [tools, setTools] = useState<string[]>([]);
  const [customTool, setCustomTool] = useState("");
  const [loaded, setLoaded] = useState(false);
  // `undefined` until the shared store has this provider's list — i.e. still loading.
  const dynamicModels = useAiModelsStore((s) => s.byProvider[provider.id]);
  const modelsLoaded = dynamicModels !== undefined;
  const modelsError = useAiModelsStore((s) => s.errors[provider.id]);

  const agentic = isAgenticProvider(provider.id);
  const label = provider.label ?? (provider.labelKey ? t(provider.labelKey) : provider.id);
  const isDefault = provider.id === defaultProviderId;
  const resolvedModel = choice === CUSTOM_MODEL ? custom.trim() : choice;

  // Header data only — cheap local settings reads, so every row can show its model without
  // spawning any CLI. The live model list waits until the row is actually opened.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [storedBinary, storedModel, storedTools, storedArgs, storedResume] = await Promise.all([
        getSetting(providerKey(provider.id, "binary_path")).catch(() => null),
        getSetting(providerKey(provider.id, "model")).catch(() => null),
        getSetting(providerKey(provider.id, "allowed_tools")).catch(() => null),
        // Read with the rest rather than on expand: it is one more settings row, and the field has
        // to open filled or it reads as "no arguments configured".
        provider.id === "custom" ? getSetting(providerKey(provider.id, "args")).catch(() => null) : null,
        provider.id === "custom" ? getSetting(providerKey(provider.id, "resume")).catch(() => null) : null,
      ]);
      if (cancelled) return;
      setArgs(storedArgs ?? "");
      setResume(storedResume ?? "");
      setBinaryPath(storedBinary || defaultBinaryFor(provider.id));
      const parsed = parseModel(storedModel, modelOptionsFor(provider.id, []).map((o) => o.id));
      setChoice(parsed.choice);
      setCustom(parsed.custom);
      // **Empty when unset, and that is not the same as "nothing is allowed".** The backend only
      // passes `--allowedTools` when this list is non-empty, so an absent setting means the engine
      // runs with its own full tool set. Seeding the checkboxes with a recommendation here — which
      // is what this used to do — drew three ticked boxes over a restriction that did not exist:
      // the pane showed a read-only agent while the agent could write, and the difference only
      // appeared the first time you touched anything, because touching it is what wrote the list.
      setTools(storedTools ? storedTools.split(",").map((s) => s.trim()).filter(Boolean) : []);
      setLoaded(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [provider.id]);

  // Asking a CLI for its models spawns a process, so only do it for a row the user opened. The
  // shared store is what fetches — so the list (live ∪ hand-typed ids) is the same one the routing
  // table and the chat picker see.
  useEffect(() => {
    if (!expanded) return;
    void ensureModels([provider.id]);
  }, [expanded, provider.id, ensureModels, dynamicModels]);

  // Re-classify the stored model once the real option set is known, so a listed model isn't left
  // sitting in the "custom" box.
  useEffect(() => {
    if (!dynamicModels) return;
    let cancelled = false;
    void (async () => {
      const stored = await getSetting(providerKey(provider.id, "model")).catch(() => null);
      if (cancelled) return;
      const parsed = parseModel(stored, modelOptionsFor(provider.id, dynamicModels).map((o) => o.id));
      setChoice(parsed.choice);
      setCustom(parsed.custom);
    })();
    return () => {
      cancelled = true;
    };
  }, [dynamicModels, provider.id]);

  const saveBinary = async (value: string) => {
    setBinaryPath(value);
    await setSetting(providerKey(provider.id, "binary_path"), value);
    await recheck(provider.id);
  };

  const saveModel = async (value: string) => {
    // A hand-typed id becomes a normal option next time — the only way Claude Code and Codex,
    // which can't enumerate their models, ever learn about new ones.
    if (value.trim()) void rememberModel(provider.id, value);
    await setSetting(providerKey(provider.id, "model"), value);
    if (isDefault) useAiProviderStore.getState().setModel(value);
    // Tasks inheriting this provider now resolve to a different model.
    await refreshRouting();
  };

  const saveTools = async (next: string[]) => {
    setTools(next);
    await setSetting(providerKey(provider.id, "allowed_tools"), next.join(","));
  };

  const browseBinary = async () => {
    const file = await openDialog({ multiple: false, directory: false, title: t("settings.selectClaudeBinaryTitle") });
    if (typeof file === "string") void saveBinary(file);
  };

  const makeDefault = async () => {
    await setDefaultProvider(provider.id);
    pushToast(t("settings.providerSelectedToast", { provider: label }), "success");
  };

  const options = modelOptionsFor(provider.id, dynamicModels);
  const defaultModelLabel = provider.builtIn ? t("codeflow.modelDefault") : t("settings.modelDefault");
  // CodeFlow's default is a real model the status already named — say which, not "default".
  const modelLabel = resolvedModel
    ? modelDisplayLabel(provider.id, resolvedModel, t)
    : provider.builtIn && status?.available
      ? status.detail
      : defaultModelLabel;
  const inputClass = fieldClass({ className: "w-full flex-1 font-mono" });

  return (
    <div
      className={`rounded-lg border border-[var(--cf-border)] transition-colors duration-100 ${
        expanded ? "" : "hover:border-[var(--cf-border-strong)]"
      }`}
    >
      {/* The toggle owns the header's padding on three sides, so a click anywhere on the row's left
          part opens it — not only on the 20px of text and chevron inside that padding. */}
      <div className="flex items-center gap-2 pr-3">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex min-w-0 flex-1 items-center gap-2 self-stretch py-2.5 pl-3 text-left"
        >
          <ChevronDown
            size={14}
            className={`shrink-0 text-[var(--cf-text-faint)] transition-transform ${expanded ? "" : "-rotate-90"}`}
          />
          {/* The brand mark where the provider has one — see `ProviderGlyph`. Untinted on
              purpose: a logo whose colour is muted grey is a logo nobody recognises. */}
          <ProviderGlyph providerId={provider.id} size={14} />
          <span className="shrink-0 text-[13px] font-medium">{label}</span>
          <StatusBadge providerId={provider.id} builtIn={provider.builtIn} />
          {loaded && <span className="min-w-0 truncate text-[12px] text-[var(--cf-text-muted)]">{modelLabel}</span>}
        </button>

        {isDefault ? (
          <span title={t("settings.providerDefaultTitle")} className={chipClass("accent")}>
            <Star size={11} />
            {t("settings.providerDefault")}
          </span>
        ) : (
          <button onClick={makeDefault} className={buttonClass({ variant: "ghost", size: "sm" })}>
            {t("settings.providerMakeDefault")}
          </button>
        )}
      </div>

      {expanded && (
        <div className="space-y-3.5 border-t border-[var(--cf-border)] p-3">
          {!loaded ? (
            <>
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-8 w-full" />
            </>
          ) : (
            <>
              <LastErrorNote providerId={provider.id} />

              {provider.builtIn && <BuiltInStatus available={status?.available} detail={status?.detail ?? ""} />}

              {!provider.builtIn && status && !status.available && (
                <p className="rounded-md border border-[color-mix(in_oklab,var(--cf-warning)_35%,transparent)] bg-[color-mix(in_oklab,var(--cf-warning)_10%,transparent)] px-2.5 py-2 text-[12px] leading-snug text-[var(--cf-text)]">
                  {t("settings.providerMissingBinary", { binary: status.binary })}
                </p>
              )}

              {!agentic && (
                <p className="rounded-md border border-[var(--cf-border)] bg-[color-mix(in_oklab,var(--cf-accent)_8%,transparent)] px-2.5 py-2 text-[12px] leading-relaxed text-[var(--cf-text-muted)]">
                  {t("settings.localProviderNote")}
                </p>
              )}

              {/* Up top when it isn't working, so "Not found" is immediately actionable; tucked
                  below the config once it is, where it's reference rather than a to-do. */}
              {status && !status.available && <SetupHelp provider={provider} missing />}

              {!provider.builtIn && (
              <Field label={t("settings.binaryLabel")} hint={t("settings.binaryHint")}>
                <div className="flex items-center gap-1.5">
                  <input
                    value={binaryPath}
                    onChange={(e) => setBinaryPath(e.target.value)}
                    onBlur={(e) => void saveBinary(e.target.value)}
                    className={inputClass}
                  />
                  <button
                    onClick={browseBinary}
                    title={t("settings.selectClaudeBinaryTitle")}
                    className={buttonClass({ variant: "secondary", size: "md" })}
                  >
                    <FolderOpen size={14} />
                    {t("settings.browse")}
                  </button>
                </div>
              </Field>
              )}

              {provider.id === "custom" && (
                <>
                  <Field label={t("settings.customArgs")} hint={t("settings.customArgsHint")}>
                    <input
                      value={args}
                      placeholder="-p {prompt}"
                      onChange={(e) => setArgs(e.target.value)}
                      onBlur={(e) => void setSetting(providerKey(provider.id, "args"), e.target.value.trim())}
                      className={inputClass}
                    />
                  </Field>
                  <Field label={t("settings.customResume")} hint={t("settings.customResumeHint")}>
                    <input
                      value={resume}
                      placeholder="--resume {session}"
                      onChange={(e) => setResume(e.target.value)}
                      onBlur={(e) => void setSetting(providerKey(provider.id, "resume"), e.target.value.trim())}
                      className={inputClass}
                    />
                  </Field>
                  {/* What this engine does *not* claim, said where it is configured: everything else
                      in this pane is a flag read off a verified binary, and this one is not. */}
                  <p className="rounded-md border border-[var(--cf-border)] px-2.5 py-2 text-[12px] leading-relaxed text-[var(--cf-text-muted)]">
                    {t("settings.customNote")}
                  </p>
                </>
              )}

              <Field
                label={t("settings.baseModel")}
                hint={t("settings.baseModelHint")}
                action={
                  // The list is fetched live, but cached — this forces a re-fetch without
                  // restarting, for when the provider ships a model mid-session.
                  <button
                    onClick={() => invalidateModels(provider.id)}
                    disabled={!modelsLoaded}
                    title={t("settings.refreshModels")}
                    className={buttonClass({ variant: "ghost", size: "sm" })}
                  >
                    {modelsLoaded ? <RotateCw size={13} /> : <Loader2 size={13} className="animate-spin" />}
                    {t("settings.refreshModels")}
                  </button>
                }
              >
                <ModelField
                  options={options}
                  choice={choice}
                  custom={custom}
                  defaultLabel={defaultModelLabel}
                  customHint={customModelHint(provider.id, t)}
                  customPlaceholder={customModelPlaceholder(provider.id, t("settings.modelIdPlaceholder"))}
                  onChoice={(v) => {
                    setChoice(v);
                    // "Custom" isn't an id — wait for the text before persisting.
                    if (v !== CUSTOM_MODEL) void saveModel(v);
                  }}
                  onCustom={(v) => {
                    setCustom(v);
                    void saveModel(v.trim());
                  }}
                />
                {modelsError && (
                  <p className="mt-1.5 select-text break-words text-[11.5px] leading-relaxed text-[var(--cf-warning)]">
                    {t("settings.modelsListFailed", { error: modelsError })}
                  </p>
                )}
              </Field>

              {/* Only Claude Code's CLI takes an allow-list. For the other agentic CLIs the
                  setting would be inert, so they get an explanation of what actually governs
                  their access instead of a control that does nothing. */}
              {agentic && !provider.usesToolAllowlist && !provider.builtIn && (
                <p className="rounded-md border border-[var(--cf-border)] px-2.5 py-2 text-[12px] leading-relaxed text-[var(--cf-text-muted)]">
                  {t("settings.toolsSandboxNote")}
                </p>
              )}

              {/* CodeFlow's tools are its own (`local_agent::tools`): reading, searching and — in a
                  run that may edit — editing are decided per operation, so the one choice left to
                  the user is whether it may also run commands. Stored as `run_command` in the same
                  allow-list setting the CLIs use, which is what `local_agent::Mode` reads. */}
              {provider.builtIn && (
                <label className="flex cursor-pointer items-start gap-2 rounded-md border border-[var(--cf-border)] px-2.5 py-2 hover:bg-[var(--cf-hover)]">
                  <Checkbox
                    checked={tools.includes("run_command")}
                    onChange={() =>
                      void saveTools(tools.includes("run_command") ? tools.filter((x) => x !== "run_command") : [...tools, "run_command"])
                    }
                    className="mt-0.5"
                  />
                  <span>
                    <span className="block text-[13px] font-medium">{t("codeflow.allowCommands")}</span>
                    <span className="block text-[11px] text-[var(--cf-text-muted)]">{t("codeflow.allowCommandsHint")}</span>
                    {/* What protects the machine when a model runs a command — `tool_gateway`. Said
                        on the platform where it is not there, too, rather than left to be assumed. */}
                    <span className="mt-0.5 block text-[11px] text-[var(--cf-text-muted)]">
                      {t(isMac() ? "codeflow.commandsSandboxed" : "codeflow.commandsNotSandboxed")}
                    </span>
                  </span>
                </label>
              )}

              {agentic && provider.usesToolAllowlist && (
                <div>
                  <label className="mb-1 block text-[12px] font-medium text-[var(--cf-text-muted)]">
                    {t("settings.allowedTools")}
                  </label>
                  <p className="mb-2 text-[11px] text-[var(--cf-text-muted)]">{t("settings.allowedToolsHint")}</p>
                  {/* What an empty list actually means, said where the empty list is. Without this
                      the checklist reads as "nothing is permitted" — the opposite of the truth —
                      and the recommended set stays discoverable as a button rather than as three
                      ticks that were never saved. */}
                  {/* The second state is the one the honest empty list created. Ticking a single box
                      used to inherit the three that were pre-ticked; now it means exactly itself,
                      which is truthful and can leave an engine holding `Bash` and no way to open a
                      file. Rather than silently ticking boxes nobody asked for, the pane says what
                      the current list actually amounts to and keeps the one-click fix on screen.
                      Keyed on `Read` alone: it is the tool whose absence stops everything, while a
                      list without Edit or Write is an ordinary read-only choice and warning about
                      it would be noise. */}
                  {(tools.length === 0 || !tools.includes("Read")) && (
                    <div className="mb-2 flex flex-wrap items-center gap-2 rounded-md border border-[var(--cf-warning)]/40 bg-[color-mix(in_oklab,var(--cf-warning)_8%,transparent)] px-2.5 py-2">
                      <span className="min-w-0 flex-1 text-[12px] leading-relaxed text-[var(--cf-text-muted)]">
                        {t(tools.length === 0 ? "settings.toolsUnrestricted" : "settings.toolsNoRead")}
                      </span>
                      <button
                        onClick={() =>
                          void saveTools(
                            tools.length === 0
                              ? defaultToolsFor(provider.id)
                              : // Added to what is already ticked rather than replacing it: the user
                                // chose those, and a fix that discarded a deliberate `Bash` to
                                // install a recommendation would be the silent rewrite this whole
                                // change exists to stop.
                                [...new Set([...defaultToolsFor(provider.id), ...tools])],
                          )
                        }
                        className={buttonClass({ variant: "secondary", size: "sm" })}
                      >
                        {t(tools.length === 0 ? "settings.toolsUseRecommended" : "settings.toolsAddRecommended")}
                      </button>
                    </div>
                  )}
                  {/* The way back out. A user who ticked one box has created a restriction that also
                      governs their agent tasks, and without this the only route back to "no limit"
                      is unticking every box one at a time and guessing that empty means open. */}
                  {tools.length > 0 && (
                    <button
                      onClick={() => void saveTools([])}
                      className="mb-2 text-[11px] text-[var(--cf-text-muted)] underline hover:text-[var(--cf-accent)]"
                    >
                      {t("settings.toolsClearRestriction")}
                    </button>
                  )}
                  {(
                    <div className="space-y-1.5 rounded-lg border border-[var(--cf-border)] p-2.5">
                      {TOOL_OPTIONS.map((tool) => (
                        <label
                          key={tool.id}
                          className="flex cursor-pointer items-start gap-2 rounded-md px-1.5 py-1 hover:bg-[var(--cf-hover)]"
                        >
                          <Checkbox
                            checked={tools.includes(tool.id)}
                            onChange={() =>
                              void saveTools(
                                tools.includes(tool.id) ? tools.filter((x) => x !== tool.id) : [...tools, tool.id],
                              )
                            }
                            className="mt-0.5"
                          />
                          <span>
                            <span className="block text-[13px] font-medium">{tool.id}</span>
                            <span className="block text-[11px] text-[var(--cf-text-muted)]">
                              {t(tool.descriptionKey)}
                            </span>
                          </span>
                        </label>
                      ))}
                    </div>
                  )}

                  {tools.filter((tool) => !KNOWN_TOOL_IDS.has(tool)).length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {tools
                        .filter((tool) => !KNOWN_TOOL_IDS.has(tool))
                        .map((tool) => (
                          // 22px rather than the chip's 20, so the remove button inside it can
                          // take the whole height and still be a 22px target.
                          <span key={tool} className={chipClass("accent", "h-[22px] pr-0 font-mono")}>
                            {tool}
                            <button
                              onClick={() => void saveTools(tools.filter((x) => x !== tool))}
                              aria-label={t("settings.remove")}
                              className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-[5px] transition-colors duration-100 hover:bg-[color-mix(in_oklab,var(--cf-accent)_16%,transparent)]"
                            >
                              <X size={12} />
                            </button>
                          </span>
                        ))}
                    </div>
                  )}

                  <div className="mt-2 flex items-center gap-1.5">
                    <input
                      value={customTool}
                      onChange={(e) => setCustomTool(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key !== "Enter") return;
                        e.preventDefault();
                        const name = customTool.trim();
                        if (!name || tools.includes(name)) return;
                        void saveTools([...tools, name]);
                        setCustomTool("");
                      }}
                      placeholder={t("settings.addCustomTool")}
                      className={inputClass}
                    />
                    <button
                      onClick={() => {
                        const name = customTool.trim();
                        if (!name || tools.includes(name)) return;
                        void saveTools([...tools, name]);
                        setCustomTool("");
                      }}
                      className={buttonClass({ variant: "secondary", size: "md" })}
                    >
                      {t("settings.add")}
                    </button>
                  </div>
                </div>
              )}

              {provider.id === CLAUDE_ID && (
                <>
                  <SubagentModel setting={CLAUDE_SUBAGENT_MODEL_KEY} models={CLAUDE_SUBAGENT_MODELS} />
                  <SubagentMax setting={CLAUDE_SUBAGENT_MAX_KEY} />
                </>
              )}

              {provider.id === CODEX_ID && (
                <>
                  <SubagentModel setting={CODEX_SUBAGENT_MODEL_KEY} models={options} />
                  <SubagentMax setting={CODEX_SUBAGENT_MAX_KEY} />
                </>
              )}

              {provider.id === "claude" && <ClaudeChatPlugins />}

              {status?.available && <SetupHelp provider={provider} />}
            </>
          )}
        </div>
      )}
    </div>
  );
}

const CLAUDE_ID = "claude";
const CODEX_ID = "codex";
const DEFAULT_SUBAGENT_SETTING = "";
const CLAUDE_SUBAGENT_MODELS = [
  { id: "haiku", label: "Haiku" },
  { id: "sonnet", label: "Sonnet" },
  { id: "opus", label: "Opus" },
] as const;
const SUBAGENT_LIMITS = [DEFAULT_SUBAGENT_SETTING, "1", "2", "3", "5", "8"] as const;

function SubagentModel({ setting, models }: {
  setting: typeof CLAUDE_SUBAGENT_MODEL_KEY | typeof CODEX_SUBAGENT_MODEL_KEY;
  models: readonly { id: string; label?: string }[];
}) {
  const t = useT();
  const [value, setValue] = useState(DEFAULT_SUBAGENT_SETTING);
  const codex = setting === CODEX_SUBAGENT_MODEL_KEY;

  useEffect(() => {
    let live = true;
    void getSetting(setting)
      .then((raw) => {
        const stored = raw?.trim() ?? DEFAULT_SUBAGENT_SETTING;
        if (live) setValue(stored);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [setting]);

  const save = (next: string) => {
    const previous = value;
    setValue(next);
    void setSetting(setting, next).catch(() => setValue(previous));
  };
  const known = models.some((model) => model.id === value);
  const hint = codex ? t("settings.codexSubagentModelHint") : t("settings.subagentModelHint");
  const defaultLabel = codex ? t("settings.modelDefault") : t("settings.subagentModelSame");

  return (
    <Field label={t("settings.subagentModel")} hint={hint}>
      <Select
        size="compact"
        style={{ width: 224 }}
        value={value}
        onChange={save}
        ariaLabel={t("settings.subagentModel")}
        options={[
          { value: DEFAULT_SUBAGENT_SETTING, label: defaultLabel },
          ...(value && !known ? [{ value, label: value }] : []),
          ...models.map((model) => ({ value: model.id, label: model.label ?? model.id })),
        ]}
      />
    </Field>
  );
}

function SubagentMax({ setting }: { setting: typeof CLAUDE_SUBAGENT_MAX_KEY | typeof CODEX_SUBAGENT_MAX_KEY }) {
  const t = useT();
  const [value, setValue] = useState<string>(DEFAULT_SUBAGENT_SETTING);
  const codex = setting === CODEX_SUBAGENT_MAX_KEY;

  useEffect(() => {
    let live = true;
    void getSetting(setting)
      .then((raw) => {
        const stored = raw?.trim() ?? DEFAULT_SUBAGENT_SETTING;
        const known = (SUBAGENT_LIMITS as readonly string[]).includes(stored);
        if (live && known) setValue(stored);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [setting]);

  const save = (next: string) => {
    const previous = value;
    setValue(next);
    void setSetting(setting, next).catch(() => setValue(previous));
  };
  const hint = codex ? t("settings.codexSubagentMaxHint") : t("settings.subagentMaxHint");
  const defaultLabel = codex ? t("settings.modelDefault") : t("settings.subagentMaxNone");

  return (
    <Field label={t("settings.subagentMax")} hint={hint}>
      <Select
        size="compact"
        style={{ width: 224 }}
        value={value}
        onChange={save}
        ariaLabel={t("settings.subagentMax")}
        options={SUBAGENT_LIMITS.map((limit) => ({ value: limit, label: limit || defaultLabel }))}
      />
    </Field>
  );
}

/**
 * Which of the user's Claude Code plugins CodeFlow's chats load. Each one loaded brings its skills,
 * MCP servers and hooks into every session — Vercel's alone was ~5,600 tokens a session — so one
 * the chats never use is paid for on every new thread. Off here is off for CodeFlow's runs only
 * (`--settings`, see `claude.rs`); the user's own Claude Code is untouched.
 *
 * Nothing to show until there is a plugin: no empty-state text.
 */
function ClaudeChatPlugins() {
  const t = useT();
  const [plugins, setPlugins] = useState<ClaudeChatPlugin[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    claudeChatPlugins()
      .then((list) => !cancelled && setPlugins(list))
      .catch(() => !cancelled && setPlugins([]));
    return () => {
      cancelled = true;
    };
  }, []);

  if (!plugins || plugins.length === 0) return null;

  const toggle = (id: string) => {
    const next = plugins.map((plugin) => (plugin.id === id ? { ...plugin, off: !plugin.off } : plugin));
    setPlugins(next);
    const off = next.filter((plugin) => plugin.off).map((plugin) => plugin.id);
    void setSetting(CLAUDE_CHAT_PLUGINS_OFF_KEY, JSON.stringify(off)).catch(() => setPlugins(plugins));
  };

  return (
    <div>
      <label className="mb-1 block text-[12px] font-medium text-[var(--cf-text-muted)]">{t("settings.chatPlugins")}</label>
      <p className="mb-2 text-[11px] text-[var(--cf-text-muted)]">{t("settings.chatPluginsHint")}</p>
      <div className="space-y-1.5 rounded-lg border border-[var(--cf-border)] p-2.5">
        {plugins.map((plugin) => (
          <label key={plugin.id} className="flex cursor-pointer items-start gap-2 rounded-md px-1.5 py-1 hover:bg-[var(--cf-hover)]">
            <Checkbox checked={!plugin.off} onChange={() => toggle(plugin.id)} className="mt-0.5" />
            <span className="min-w-0">
              <span className="block text-[13px] font-medium">{plugin.name}</span>
              <span className="block truncate font-mono text-[11px] text-[var(--cf-text-muted)]">{plugin.id}</span>
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}

/** Mirrors `ai_runs::IDLE_TIMEOUT_KEY` / `DEFAULT_IDLE_MINUTES` / `MAX_IDLE_MINUTES`. */
const IDLE_TIMEOUT_KEY = "ai_idle_timeout_minutes";
const DEFAULT_IDLE_MINUTES = 20;
const MAX_IDLE_MINUTES = 24 * 60;

/**
 * The watchdog's limit: how long a run may print nothing before it is taken to be hung, stopped,
 * and its repository's lease released (`ai_runs::gone_quiet`). Minutes; `0` is off.
 *
 * Here, beside the engines, because it is about them — a CLI that stalls — and because this is the
 * pane the watchdog's own error message sends people to. Read by the backend at the start of every
 * run, so a change applies to the next one with no store to keep in step.
 */
function IdleTimeoutField() {
  const t = useT();
  const [value, setValue] = useState(String(DEFAULT_IDLE_MINUTES));

  useEffect(() => {
    let live = true;
    void getSetting(IDLE_TIMEOUT_KEY)
      .then((raw) => {
        const stored = raw?.trim();
        if (live && stored && /^\d+$/.test(stored)) setValue(stored);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  const save = (raw: string) => {
    const parsed = Math.floor(Number(raw));
    // Blank or nonsense goes back to the default rather than to "off", which is also how the
    // backend reads it: a watchdog a typo switched off would be missed on the one day it mattered.
    const minutes =
      raw.trim() !== "" && Number.isFinite(parsed)
        ? Math.min(Math.max(parsed, 0), MAX_IDLE_MINUTES)
        : DEFAULT_IDLE_MINUTES;
    setValue(String(minutes));
    void setSetting(IDLE_TIMEOUT_KEY, String(minutes));
  };

  return (
    <label
      title={t("settings.aiIdleTimeoutHint")}
      className="flex items-center gap-2 text-[12px] text-[var(--cf-text-muted)]"
    >
      {t("settings.aiIdleTimeoutLabel")}
      <input
        type="number"
        min={0}
        max={MAX_IDLE_MINUTES}
        step={1}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onBlur={(e) => save(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
        className={fieldClass({ size: "sm", className: "w-16 tabular-nums" })}
      />
      {t("settings.aiIdleTimeoutUnit")}
    </label>
  );
}

/**
 * Whether a chain that parked on a spent plan carries on by itself when the window reopens. On by
 * default; the chain's own banner still shows the time and a checkbox to take it back.
 */
function AutoResumeQuotaField() {
  const t = useT();
  const [on, setOn] = useState(true);

  useEffect(() => {
    let live = true;
    void getSetting(AUTO_RESUME_QUOTA_KEY)
      .then((raw) => live && setOn(raw !== "false"))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  return (
    <label title={t("settings.autoResumeQuotaHint")} className="flex w-fit cursor-pointer items-center gap-2 text-[12px] text-[var(--cf-text-muted)]">
      <Checkbox
        checked={on}
        onChange={() => {
          setOn(!on);
          void setSetting(AUTO_RESUME_QUOTA_KEY, on ? "false" : "true");
        }}
      />
      {t("settings.autoResumeQuotaLabel")}
    </label>
  );
}

/** `ai::AI_SIGNATURE_KEY`: `"true"` lets the AI sign its commits and pull requests; anything else keeps it off. */
const AI_SIGNATURE_KEY = "ai_sign_commits_prs";

/**
 * Whether the AI signs the commits and pull requests it writes for the user («Generated with Claude
 * Code», «Co-Authored-By»). Off by default: Claude Code is told by its own setting for each run, the
 * other engines in their instructions; the user's own CLI configuration is not touched.
 */
function AiSignatureField() {
  const t = useT();
  const [on, setOn] = useState(false);

  useEffect(() => {
    let live = true;
    void getSetting(AI_SIGNATURE_KEY)
      .then((raw) => live && setOn(raw === "true"))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  return (
    <label title={t("settings.aiSignatureHint")} className="flex w-fit cursor-pointer items-center gap-2 text-[12px] text-[var(--cf-text-muted)]">
      <Checkbox
        checked={on}
        onChange={() => {
          setOn(!on);
          void setSetting(AI_SIGNATURE_KEY, on ? "false" : "true").catch(() => setOn(on));
        }}
      />
      {t("settings.aiSignatureLabel")}
    </label>
  );
}

/**
 * Lets a script or a CI job outside the app start one of the saved plans with `cf run` and wait for how
 * it ended. Off until switched on here; turning it off removes the connection file at once. It opens
 * three verbs (list the plans, start one, read its status) and nothing else.
 */
function AutomationField() {
  const t = useT();
  const pushToast = useToastStore((s) => s.pushToast);
  const [on, setOn] = useState(false);
  const [dir, setDir] = useState("");

  useEffect(() => {
    let live = true;
    void automationStatus()
      .then(([enabled, folder]) => {
        if (!live) return;
        setOn(enabled);
        setDir(folder);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  return (
    <label title={dir ? `${t("automation.hint")}\n${dir}` : t("automation.hint")} className="flex w-fit cursor-pointer items-center gap-2 text-[12px] text-[var(--cf-text-muted)]">
      <Checkbox
        checked={on}
        onChange={() => {
          const next = !on;
          setOn(next);
          void automationSetEnabled(next).catch((error: unknown) => {
            setOn(!next);
            pushToast(String(error), "error");
          });
        }}
      />
      {t("automation.label")}
    </label>
  );
}

/** Mirrors `cli_updates::ENABLED_KEY`. */
const CLI_UPDATES_ENABLED_KEY = "cli_updates_enabled";

/** Whether the app looks for newer versions of the AI CLIs when it opens, and a way to look now. */
function CliUpdatesField() {
  const t = useT();
  const [on, setOn] = useState(true);
  const [looking, setLooking] = useState(false);
  const check = useCliUpdatesStore((s) => s.check);
  const updateOnRequest = useCliUpdatesStore((s) => s.updateOnRequest);
  const updating = useCliUpdatesStore((s) => s.cards);
  // The CLIs nothing tells us are out of date (Antigravity): an «Actualizar» of their own.
  const [onRequest, setOnRequest] = useState<CliUpdate[]>([]);

  useEffect(() => {
    void cliUpdatesOnRequest().then(setOnRequest).catch(() => setOnRequest([]));
  }, []);

  useEffect(() => {
    let live = true;
    void getSetting(CLI_UPDATES_ENABLED_KEY)
      .then((raw) => live && setOn(raw !== "false"))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  return (
    <div className="flex items-center gap-3">
      <label className="flex w-fit cursor-pointer items-center gap-2 text-[12px] text-[var(--cf-text-muted)]">
        <Checkbox
          checked={on}
          onChange={() => {
            setOn(!on);
            void setSetting(CLI_UPDATES_ENABLED_KEY, on ? "false" : "true");
          }}
        />
        {t("cliUpdates.setting")}
      </label>
      <button
        type="button"
        disabled={looking}
        onClick={() => {
          setLooking(true);
          void check(true).finally(() => setLooking(false));
        }}
        // Pulled into the line's height, so this row steps like the plain checkboxes around it.
        className={buttonClass({ variant: "ghost", size: "sm", className: "-my-1" })}
      >
        {looking ? <Loader2 size={13} className="animate-spin" /> : <RotateCw size={13} />}
        {t("cliUpdates.checkNow")}
      </button>
      {onRequest.map((cli) => (
        <button
          key={cli.provider}
          type="button"
          disabled={updating[cli.provider]?.state === "updating"}
          title={t("cliUpdates.onRequestHint")}
          onClick={() => void updateOnRequest(cli)}
          className={buttonClass({ variant: "ghost", size: "sm", className: "-my-1" })}
        >
          {updating[cli.provider]?.state === "updating" ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
          {t("cliUpdates.onRequest", { name: cli.label })}
        </button>
      ))}
    </div>
  );
}

/** Mirrors `backup_models::KEY` and `MAX`. */
const BACKUP_MODELS_KEY = "ai_backup_models";
const MAX_BACKUPS = 8;

interface BackupEntry {
  provider: string;
  model: string;
}

/**
 * The ordered list a chain step goes down when its provider says its plan is spent. Saved as JSON in
 * one setting; the backend reads it leniently (`backup_models::parse`), so an entry it cannot use is
 * dropped there rather than breaking a run.
 */
function BackupModelsField() {
  const t = useT();
  const [entries, setEntries] = useState<BackupEntry[]>([]);
  const choices = AI_PROVIDERS.filter((provider) => provider.available && isAgenticProvider(provider.id));

  useEffect(() => {
    let live = true;
    void getSetting(BACKUP_MODELS_KEY)
      .then((raw) => {
        if (!live || !raw) return;
        try {
          const parsed: unknown = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            setEntries(
              parsed
                .filter((entry): entry is BackupEntry => typeof entry?.provider === "string")
                .map((entry) => ({ provider: entry.provider, model: String(entry.model ?? "") })),
            );
          }
        } catch {
          /* an unreadable list is an empty one */
        }
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  const save = (next: BackupEntry[]) => {
    setEntries(next);
    void setSetting(BACKUP_MODELS_KEY, JSON.stringify(next.filter((entry) => entry.provider)));
  };

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between">
        <span title={t("settings.backupModelsHint")} className="text-[12px] font-medium text-[var(--cf-text-muted)]">
          {t("settings.backupModelsTitle")}
        </span>
        {entries.length < MAX_BACKUPS && (
          <button
            type="button"
            onClick={() => save([...entries, { provider: choices[0]?.id ?? "", model: "" }])}
            className={buttonClass({ variant: "ghost", size: "sm" })}
          >
            {t("settings.backupModelsAdd")}
          </button>
        )}
      </div>
      {entries.map((entry, at) => (
        <div key={at} className="flex items-center gap-1.5">
          <span className="w-4 shrink-0 text-center text-[11px] text-[var(--cf-text-faint)]">{at + 1}</span>
          <Select
            size="compact"
            className="shrink-0"
            style={{ width: 160 }}
            value={entry.provider}
            onChange={(provider) => save(entries.map((x, i) => (i === at ? { ...x, provider } : x)))}
            options={choices.map((provider) => ({
              value: provider.id,
              label: provider.label ?? (provider.labelKey ? t(provider.labelKey) : provider.id),
            }))}
          />
          <input
            value={entry.model}
            placeholder={t("settings.backupModelsModel")}
            onChange={(e) => setEntries(entries.map((x, i) => (i === at ? { ...x, model: e.target.value } : x)))}
            onBlur={() => save(entries)}
            className={fieldClass({ size: "sm", className: "min-w-0 flex-1 font-mono" })}
          />
          <button
            type="button"
            onClick={() => save(entries.filter((_, i) => i !== at))}
            aria-label={t("settings.backupModelsRemove")}
            title={t("settings.backupModelsRemove")}
            className="inline-flex h-[26px] w-[26px] items-center justify-center rounded text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)]"
          >
            <X size={13} />
          </button>
        </div>
      ))}
    </div>
  );
}

/** The "which engines do I have" half of the AI settings: every provider, its availability, and
 * its configuration — separate from the "which engine runs what" routing table below it. */
export function ProvidersSection() {
  const t = useT();
  const checkAll = useProviderStatusStore((s) => s.checkAll);
  const checking = useProviderStatusStore((s) => s.checking);

  useEffect(() => {
    void checkAll();
  }, [checkAll]);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <IdleTimeoutField />
        <button
          onClick={() => void checkAll()}
          disabled={checking}
          className={buttonClass({ variant: "ghost", size: "sm" })}
        >
          {checking ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
          {t("settings.providerRecheck")}
        </button>
      </div>
      {/* The switches read as one list: same column, same step between them. */}
      <div className="flex flex-col gap-1.5">
        <AutoResumeQuotaField />
        <AiSignatureField />
        <CliUpdatesField />
        <AutomationField />
      </div>
      <BackupModelsField />
      <AgentTransportSettings />
      <AppScriptsSettings />
      {AI_PROVIDERS.filter((p) => p.available).map((provider) => (
        <ProviderRow key={provider.id} provider={provider} />
      ))}
    </div>
  );
}
