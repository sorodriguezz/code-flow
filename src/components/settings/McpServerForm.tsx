import { useMemo, useRef, useState, type ClipboardEvent } from "react";
import { Check, ClipboardPaste, Eye, Lock, Play, Plus, X } from "lucide-react";
import { mcpProbe, mcpSave, type McpProbe, type McpServer, type McpServerInput } from "../../lib/tauri/mcpCommands";
import {
  EMPTY_SPEC,
  JsonError,
  REDACTED,
  authOf,
  headersOf,
  joinCommandLine,
  keepSecretMarks,
  looksLikeManyPairs,
  parsePairs,
  readPasted,
  specsFromJson,
  specsToJson,
  splitCommandLine,
  transportOfUrl,
  unixWords,
  type McpAuth,
  type McpPair,
  type McpSpec,
  type Pasted,
} from "../../lib/mcpConfig";
import { pushErrorToast } from "../../state/toastStore";
import { useLanguageStore, useT, type Translate } from "../../state/languageStore";
import type { TranslationKey } from "../../lib/i18n/translations";
import { Checkbox } from "../common/Checkbox";
import { Segmented } from "../common/Segmented";
import { buttonClass, iconButtonClass } from "../common/Button";
import { fieldClass } from "../common/recipes";
import { currentPlatform } from "../../lib/platform";

/** The engines a declared server can be handed to — the rest take none (see `mcp_registry::supports`). */
export const MCP_PROVIDERS: Array<{ id: string; label: string }> = [
  { id: "claude", label: "Claude" },
  { id: "codex", label: "Codex" },
  { id: "grok", label: "Grok" },
];

const VALID_NAME = /^[A-Za-z0-9_-]{1,64}$/;

/** A saved server as the form edits it. */
export function specOfServer(server: McpServer): McpSpec {
  const pairs = (map: Record<string, string>, isHeader: boolean): McpPair[] =>
    Object.entries(map).map(([key, value]) => ({ key, value, secret: value === REDACTED || (isHeader && /^authorization$/i.test(key)) }));
  return {
    ...EMPTY_SPEC,
    name: server.name,
    transport: server.transport,
    commandLine: joinCommandLine(server.command, server.args),
    env: pairs(server.env, false),
    url: server.url,
    ...authOf(pairs(server.headers, true)),
  };
}

/** What the backend saves (and probes) for a spec. */
export function inputOfSpec(
  spec: McpSpec,
  base: Pick<McpServerInput, "id" | "workspaceId" | "scope" | "enabled" | "defaultOn" | "excluded">,
): McpServerInput {
  const local = spec.transport === "stdio";
  const [command = "", ...args] = local ? splitCommandLine(spec.commandLine) : [];
  const env = local ? spec.env.filter((pair) => pair.key.trim()) : [];
  const headers = local ? [] : headersOf(spec);
  const object = (pairs: McpPair[]) => Object.fromEntries(pairs.map((pair) => [pair.key.trim(), pair.value]));
  return {
    ...base,
    name: spec.name.trim(),
    transport: spec.transport,
    command,
    args,
    env: object(env),
    url: local ? "" : spec.url.trim(),
    headers: object(headers),
    plainEnv: env.filter((pair) => !pair.secret).map((pair) => pair.key.trim()),
    plainHeaders: headers.filter((pair) => !pair.secret).map((pair) => pair.key.trim()),
  };
}

/** Why a spec cannot be saved yet, or `null`. */
function missing(spec: McpSpec, t: Translate): string | null {
  if (!VALID_NAME.test(spec.name.trim())) return spec.name.trim() ? t("settings.mcpNameInvalid") : t("settings.mcpNeedName");
  if (spec.transport === "stdio") return splitCommandLine(spec.commandLine).length === 0 ? t("settings.mcpNeedCommand") : null;
  return /^https?:\/\/\S+$/.test(spec.url.trim()) ? null : t("settings.mcpNeedUrl");
}

const JSON_ERRORS: Record<string, TranslationKey> = {
  missingComma: "settings.mcpJsonErrMissingComma",
  expectedKey: "settings.mcpJsonErrExpectedKey",
  expectedColon: "settings.mcpJsonErrExpectedColon",
  expectedBrace: "settings.mcpJsonErrExpectedBrace",
  unexpectedEnd: "settings.mcpJsonErrUnexpectedEnd",
  unterminated: "settings.mcpJsonErrUnterminated",
  badString: "settings.mcpJsonErrBadString",
  unexpected: "settings.mcpJsonErrUnexpected",
  trailing: "settings.mcpJsonErrTrailing",
  notObject: "settings.mcpJsonErrNotObject",
  noServer: "settings.mcpJsonErrNoServer",
};

const KIND_KEY: Record<McpSpec["transport"], TranslationKey> = {
  stdio: "settings.mcpKindStdio",
  http: "settings.mcpKindHttp",
  sse: "settings.mcpKindSse",
};

/** The headline of a failed probe. */
export function probeFailureTitle(probe: McpProbe, remote: boolean, t: Translate): string {
  switch (probe.stage) {
    case "auth":
      return t("settings.mcpProbeFailAuth");
    case "initialize":
      return t("settings.mcpProbeFailInit");
    case "tools":
      return t("settings.mcpProbeFailTools");
    case "timeout":
      return t("settings.mcpProbeFailTimeout");
    default:
      return remote ? t("settings.mcpProbeFailConnect") : t("settings.mcpProbeFailStart");
  }
}

function probeFailureFix(probe: McpProbe, remote: boolean, t: Translate): string {
  switch (probe.stage) {
    case "auth":
      return t("settings.mcpProbeFixAuth");
    case "initialize":
    case "tools":
      return t("settings.mcpProbeFixInit");
    case "timeout":
      return t("settings.mcpProbeFixTimeout");
    default:
      return remote ? t("settings.mcpProbeFixConnect") : t("settings.mcpProbeFixStart");
  }
}

/**
 * One server being added or edited: pasted from a README, typed in a form, or written as JSON —
 * the two views edit the same server — and tried with «Probar» before it is saved.
 *
 * Replaces the old row of fields that read each shape strictly (see `lib/mcpConfig`), and that
 * offered no way to know a server worked short of using it in a chat.
 */
export function McpServerForm({
  server,
  workspaceId,
  onSaved,
  onCancel,
}: {
  /** The server being edited, or `null` for a new one. */
  server: McpServer | null;
  workspaceId: string;
  /** After a save: what was saved, and the probe that went with it, if the form ran one. */
  onSaved: (saved: McpServer[], probe: McpProbe | null) => void;
  onCancel: () => void;
}) {
  const t = useT();
  const language = useLanguageStore((s) => s.language);
  const [spec, setSpec] = useState<McpSpec>(() => (server ? specOfServer(server) : { ...EMPTY_SPEC }));
  const [scope, setScope] = useState<"global" | "workspace">(server?.scope ?? "global");
  const [defaultOn, setDefaultOn] = useState(server?.defaultOn ?? false);
  const [excluded, setExcluded] = useState<string[]>(server?.excluded ?? []);
  const [editor, setEditor] = useState<"form" | "json">("form");
  const [jsonText, setJsonText] = useState("");
  const [jsonSpecs, setJsonSpecs] = useState<McpSpec[] | null>(null);
  const [jsonError, setJsonError] = useState<{ line: number; what: string } | null>(null);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [pasteUnknown, setPasteUnknown] = useState(false);
  const [pasted, setPasted] = useState<{ summary: string; before: McpSpec } | null>(null);
  const [probing, setProbing] = useState(false);
  const [probe, setProbe] = useState<McpProbe | null>(null);
  const [probedSpec, setProbedSpec] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [allTools, setAllTools] = useState(false);

  const local = spec.transport === "stdio";
  const many = editor === "json" && jsonSpecs !== null && jsonSpecs.length > 1;
  const specKey = JSON.stringify(spec);
  const base = { id: server?.id ?? null, workspaceId, scope, enabled: server?.enabled ?? true, defaultOn, excluded };

  // --- pasting --------------------------------------------------------------------------------

  const list = (items: string[]) =>
    items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} ${language === "es" ? "y" : "and"} ${items[items.length - 1]}`;

  const summarize = (read: Pasted, next: McpSpec): string => {
    const parts: string[] = [];
    if (next.name) parts.push(t("settings.mcpPasteName"));
    if (next.transport === "stdio" && next.commandLine) {
      parts.push(t("settings.mcpPasteCommand"));
      const args = splitCommandLine(next.commandLine).length - 1;
      if (args > 0) parts.push(t("settings.mcpPasteArgs", { count: args }));
    }
    if (next.transport !== "stdio" && next.url) parts.push(t("settings.mcpPasteUrl"));
    const vars = read.env?.length ?? next.env.length;
    if (vars > 0) parts.push(t("settings.mcpPasteVars", { count: vars }));
    if (next.auth !== "none") parts.push(t("settings.mcpPasteAuth"));
    const source = t(`settings.mcpPasteSource_${read.source}` as TranslationKey);
    return t("settings.mcpPasteRead", { source, what: list(parts) });
  };

  const takePaste = (text: string) => {
    const read = readPasted(text);
    if (!read) {
      setPasteUnknown(true);
      return;
    }
    setPasteUnknown(false);
    if (read.specs.length > 1 && !server) {
      // Several servers: the JSON view is where they are added together.
      openJson(read.source === "json" ? text : specsToJson(read.specs));
      setPasteOpen(false);
      setPasteText("");
      setPasted({ summary: t("settings.mcpPasteMany", { count: read.specs.length }), before: spec });
      return;
    }
    const incoming = read.specs[0];
    const next: McpSpec = incoming
      ? {
          ...incoming,
          name: incoming.name || spec.name,
          env: incoming.transport === "stdio" && incoming.env.length === 0 ? spec.env : keepSecretMarks(incoming.env, spec.env),
        }
      : { ...spec, env: mergePairs(spec.env, read.env ?? []) };
    setPasted({ summary: summarize(read, next), before: spec });
    setSpec(next);
    setPasteOpen(false);
    setPasteText("");
  };

  // --- JSON view ------------------------------------------------------------------------------

  const readJson = (text: string) => {
    setJsonText(text);
    try {
      const specs = specsFromJson(text);
      if (server && specs.length > 1) {
        setJsonError({ line: 0, what: t("settings.mcpJsonEditOne") });
        setJsonSpecs(null);
        return;
      }
      setJsonError(null);
      setJsonSpecs(specs);
      if (specs.length === 1) {
        const only = specs[0];
        setSpec((current) => ({
          ...only,
          name: only.name || current.name,
          env: keepSecretMarks(only.env, current.env),
          headers: keepSecretMarks(only.headers, current.headers),
        }));
      }
    } catch (error) {
      setJsonSpecs(null);
      if (error instanceof JsonError) {
        const key = JSON_ERRORS[error.message];
        setJsonError({ line: error.line, what: key ? t(key) : error.message });
      } else {
        setJsonError({ line: 0, what: String(error) });
      }
    }
  };

  const openJson = (text?: string) => {
    setEditor("json");
    readJson(text ?? specsToJson([spec]));
  };

  // --- probing and saving ---------------------------------------------------------------------

  const runProbe = async () => {
    setProbing(true);
    setAllTools(false);
    const tried = specKey;
    try {
      const result = await mcpProbe(inputOfSpec(spec, base));
      setProbe(result);
      setProbedSpec(tried);
      // A server declared HTTP that answered the old way is saved as what it is.
      if (result.ok && result.transport === "sse" && spec.transport === "http") {
        setSpec((current) => ({ ...current, transport: "sse" }));
        setProbedSpec(JSON.stringify({ ...spec, transport: "sse" }));
      }
    } catch (e) {
      pushErrorToast(String(e));
    } finally {
      setProbing(false);
    }
  };

  const specsToSave = many ? jsonSpecs! : [spec];
  const blocker =
    editor === "json" && jsonError
      ? t("settings.mcpFixJson")
      : specsToSave.map((s) => missing(s, t)).find((reason) => reason !== null) ?? null;

  const save = async () => {
    if (blocker) return;
    setSaving(true);
    try {
      const saved: McpServer[] = [];
      for (const each of specsToSave) saved.push(await mcpSave(inputOfSpec(each, many ? { ...base, id: null } : base)));
      onSaved(saved, !many && probe && probedSpec === specKey ? probe : null);
    } catch (e) {
      pushErrorToast(String(e));
    } finally {
      setSaving(false);
    }
  };

  const fresh = probe !== null && probedSpec === specKey;
  const saveHint = blocker ?? (fresh ? (probe!.ok ? t("settings.mcpSaveProbed") : t("settings.mcpSaveAnyway")) : t("settings.mcpSaveNoProbe"));
  const hasPairs = spec.transport === "stdio" ? spec.env.some((p) => p.key.trim()) : headersOf(spec).length > 0;

  // --- view -----------------------------------------------------------------------------------

  const section = "flex flex-col gap-3 rounded-xl border border-[var(--cf-border)] bg-[var(--cf-surface)] p-4";
  const heading = "m-0 text-[13px] font-semibold text-[var(--cf-text)]";
  const muted = "text-[11.5px] text-[var(--cf-text-muted)]";

  return (
    <div className="mb-3 flex flex-wrap items-start gap-4 rounded-xl border border-[var(--cf-accent)]/40 p-3">
      <div className="flex min-w-0 flex-[999_1_560px] flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className={muted}>{t("settings.mcpEditorHint")}</span>
          <Segmented
            layoutId="mcp-form-editor"
            size="sm"
            ariaLabel={t("settings.mcpEditAs")}
            value={editor}
            onChange={(value) => (value === "json" ? openJson() : setEditor("form"))}
            options={[
              { value: "form", label: t("settings.mcpEditorForm"), disabled: many, title: many ? t("settings.mcpJsonNoForm") : undefined },
              { value: "json", label: "JSON" },
            ]}
          />
        </div>

        {pasted && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--cf-success)]/35 bg-[var(--cf-success)]/[0.07] px-3 py-2 text-[12.5px] text-[var(--cf-text)]">
            <Check size={14} className="shrink-0 text-[var(--cf-success)]" />
            <span className="min-w-0 flex-1">{pasted.summary}</span>
            <button
              type="button"
              onClick={() => {
                setSpec(pasted.before);
                setEditor("form");
                setJsonSpecs(null);
                setPasted(null);
              }}
              className="text-[12px] text-[var(--cf-text-muted)] underline hover:text-[var(--cf-text)]"
            >
              {t("settings.mcpUndo")}
            </button>
          </div>
        )}

        {editor === "json" ? (
          <section className={section}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className={heading}>{t("settings.mcpJsonTitle")}</h3>
              <span className={muted}>{t("settings.mcpJsonFormat")}</span>
            </div>
            <textarea
              value={jsonText}
              onChange={(e) => readJson(e.target.value)}
              spellCheck={false}
              aria-label={t("settings.mcpJsonTitle")}
              rows={14}
              className={`${fieldClass({ className: "w-full font-mono" })} h-auto min-h-[260px] resize-y whitespace-pre py-2 leading-relaxed`}
            />
            {jsonError ? (
              <div className="rounded-lg border border-[var(--cf-warning)]/40 bg-[var(--cf-warning)]/[0.07] px-3 py-2 text-[12px] text-[var(--cf-text)]">
                {jsonError.line > 0 ? t("settings.mcpJsonLine", { line: jsonError.line, what: jsonError.what }) : jsonError.what}
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2 text-[12px]">
                <span className="text-[var(--cf-success)]">
                  ✓{" "}
                  {jsonSpecs && jsonSpecs.length > 1
                    ? t("settings.mcpJsonValidMany", { count: jsonSpecs.length })
                    : t("settings.mcpJsonValidOne", { kind: t(KIND_KEY[spec.transport]) })}
                </span>
                {jsonText.includes(REDACTED) && <span className="text-[var(--cf-text-muted)]">· {t("settings.mcpJsonKeep")}</span>}
              </div>
            )}
            {!server && <span className={muted}>{t("settings.mcpJsonManyHint")}</span>}
          </section>
        ) : (
          <>
            {!server && (
              <section className="flex flex-col gap-2 rounded-xl border border-dashed border-[var(--cf-border-strong)] bg-[var(--cf-surface)] p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <ClipboardPaste size={15} className="shrink-0 text-[var(--cf-accent)]" />
                  <b className="text-[13px] font-semibold text-[var(--cf-text)]">{t("settings.mcpPasteTitle")}</b>
                  <span className={muted}>{t("settings.mcpPasteHint")}</span>
                </div>
                {pasteOpen ? (
                  <>
                    <textarea
                      autoFocus
                      value={pasteText}
                      onChange={(e) => {
                        setPasteText(e.target.value);
                        setPasteUnknown(false);
                      }}
                      onPaste={(e) => {
                        const text = e.clipboardData.getData("text");
                        if (text.trim()) {
                          e.preventDefault();
                          setPasteText(text);
                          takePaste(text);
                        }
                      }}
                      placeholder={t("settings.mcpPastePlaceholder")}
                      rows={5}
                      className={`${fieldClass({ className: "w-full font-mono" })} h-auto py-2`}
                    />
                    <div className="flex flex-wrap items-center gap-2">
                      <button type="button" disabled={!pasteText.trim()} onClick={() => takePaste(pasteText)} className={buttonClass({ size: "sm" })}>
                        {t("settings.mcpPasteRun")}
                      </button>
                      <button type="button" onClick={() => setPasteOpen(false)} className={buttonClass({ variant: "ghost", size: "sm" })}>
                        {t("common.cancel")}
                      </button>
                      {pasteUnknown && <span className="text-[12px] text-[var(--cf-warning)]">{t("settings.mcpPasteUnknown")}</span>}
                    </div>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => setPasteOpen(true)}
                    className="rounded-lg border border-[var(--cf-field-border)] bg-[var(--cf-field)] px-3 py-2.5 text-left font-mono text-[12px] text-[var(--cf-text-faint)] hover:border-[var(--cf-accent-line)]"
                  >
                    {`{"mcpServers": {"…": {"command": "npx", "args": […], "env": {…}}}}`}
                  </button>
                )}
              </section>
            )}

            <section className={section}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className={heading}>{t("settings.mcpHowConnects")}</h3>
                <Segmented
                  layoutId="mcp-form-kind"
                  size="sm"
                  value={local ? "local" : "remote"}
                  onChange={(value) =>
                    setSpec((current) => ({ ...current, transport: value === "local" ? "stdio" : transportOfUrl(current.url) }))
                  }
                  options={[
                    { value: "local", label: t("settings.mcpKindLocal") },
                    { value: "remote", label: t("settings.mcpKindRemote") },
                  ]}
                />
              </div>

              {local ? (
                <>
                  <CommandField value={spec.commandLine} onChange={(commandLine) => setSpec({ ...spec, commandLine })} />
                  <PairsEditor
                    kind="env"
                    pairs={spec.env}
                    onChange={(env) => setSpec({ ...spec, env })}
                    title={t("settings.mcpEnvTitle")}
                    accepts={t("settings.mcpEnvAccepts")}
                    rule={t("settings.mcpEnvSecretRule")}
                  />
                </>
              ) : (
                <RemoteFields spec={spec} onChange={setSpec} />
              )}
            </section>
          </>
        )}

        <section className={section}>
          <h3 className={heading}>{t("settings.mcpNameTitle")}</h3>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="mcp-form-name" className="text-[12.5px] font-medium text-[var(--cf-text)]">
                {t("settings.mcpNameLabel")}
              </label>
              <input
                id="mcp-form-name"
                value={spec.name}
                disabled={many}
                onChange={(e) => {
                  const name = e.target.value;
                  setSpec({ ...spec, name });
                  if (editor === "json") setJsonText(specsToJson([{ ...spec, name }]));
                }}
                placeholder={t("settings.mcpName")}
                className={fieldClass({ className: "w-full font-mono" })}
              />
              <span className={muted}>
                {spec.name.trim() && !VALID_NAME.test(spec.name.trim())
                  ? t("settings.mcpNameInvalid")
                  : t("settings.mcpNameHint", { name: spec.name.trim() || "nombre" })}
              </span>
            </div>
            <div className="flex flex-col gap-1.5">
              <span className="text-[12.5px] font-medium text-[var(--cf-text)]">{t("settings.mcpSpaces")}</span>
              <Segmented
                layoutId="mcp-form-scope"
                size="sm"
                className="w-fit"
                value={scope}
                onChange={setScope}
                options={[
                  { value: "global", label: t("settings.mcpScopeAll") },
                  { value: "workspace", label: t("settings.mcpScopeThis") },
                ]}
              />
            </div>
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-[12.5px] font-medium text-[var(--cf-text)]">{t("settings.mcpReceivers")}</span>
            <div className="flex flex-wrap items-center gap-1.5">
              {MCP_PROVIDERS.map((provider) => {
                const unsupported =
                  provider.id === "codex" && spec.transport === "sse"
                    ? t("settings.mcpCodexNoSse")
                    : provider.id === "grok" && hasPairs
                      ? t("settings.mcpGrokNoSecrets")
                      : null;
                const on = !excluded.includes(provider.id) && !unsupported;
                return (
                  <button
                    key={provider.id}
                    type="button"
                    aria-pressed={on}
                    disabled={unsupported !== null}
                    title={unsupported ?? undefined}
                    onClick={() =>
                      setExcluded((current) => (current.includes(provider.id) ? current.filter((p) => p !== provider.id) : [...current, provider.id]))
                    }
                    className={`inline-flex h-7 items-center gap-1 rounded-full border px-3 text-[12px] disabled:cursor-not-allowed disabled:opacity-45 ${
                      on
                        ? "border-[var(--cf-accent)] bg-[var(--cf-accent-soft)] text-[var(--cf-text)]"
                        : "border-[var(--cf-border)] text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)]"
                    }`}
                  >
                    {on ? <Check size={12} /> : <Plus size={12} />}
                    {provider.label}
                  </button>
                );
              })}
              <label className="ml-2 flex cursor-pointer items-center gap-2 text-[12px] text-[var(--cf-text)]" title={t("settings.mcpDefaultOnHint")}>
                <Checkbox checked={defaultOn} onChange={setDefaultOn} />
                {t("settings.mcpDefaultOn")}
              </label>
            </div>
          </div>
        </section>

        <div className="flex flex-wrap items-center gap-2">
          <button type="button" disabled={saving || blocker !== null} onClick={() => void save()} className={buttonClass({ variant: "primary", size: "sm" })}>
            {many ? t("settings.mcpSaveMany", { count: jsonSpecs!.length }) : t("common.save")}
          </button>
          <button type="button" onClick={onCancel} className={buttonClass({ variant: "ghost", size: "sm" })}>
            {t("common.cancel")}
          </button>
          <span className={`text-[12px] ${blocker ? "text-[var(--cf-warning)]" : "text-[var(--cf-text-muted)]"}`}>{saveHint}</span>
        </div>
      </div>

      <aside className="flex min-w-0 flex-[1_1_280px] flex-col gap-3">
        <section className={section}>
          <h3 className={heading}>{t("settings.mcpProbeTitle")}</h3>
          <p className={`m-0 leading-snug ${muted}`}>{t("settings.mcpProbeHint")}</p>
          <button
            type="button"
            disabled={probing || many || missing(spec, t) !== null}
            title={many ? t("settings.mcpProbeOneAtATime") : (missing(spec, t) ?? undefined)}
            onClick={() => void runProbe()}
            className="inline-flex h-9 items-center justify-center gap-2 rounded-lg border border-[var(--cf-accent)] bg-[var(--cf-accent-soft)] text-[12.5px] font-semibold text-[var(--cf-text)] hover:bg-[color-mix(in_oklab,var(--cf-accent)_22%,var(--cf-surface))] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Play size={13} />
            {probe ? t("settings.mcpProbeAgain") : t("settings.mcpProbe")}
          </button>

          {probing && (
            <div className="flex flex-col gap-1.5 rounded-lg border border-[var(--cf-border)] p-3">
              <div className="flex items-center gap-2 text-[12.5px] text-[var(--cf-text)]">
                <span className="h-3 w-3 animate-spin rounded-full border-2 border-[var(--cf-border-strong)] border-t-[var(--cf-accent)]" />
                {local ? t("settings.mcpProbeRunning") : t("settings.mcpProbeRunningRemote")}
              </div>
              {local && <span className={muted}>{t("settings.mcpProbeSlowHint")}</span>}
            </div>
          )}

          {!probing && probe && (
            <ProbeResult probe={probe} remote={!local} stale={!fresh} allTools={allTools} onAllTools={() => setAllTools(true)} />
          )}
        </section>
      </aside>
    </div>
  );
}

/** Pairs merged by name: a later one replaces an earlier one, keeping where it was. */
function mergePairs(current: McpPair[], incoming: McpPair[]): McpPair[] {
  const out = current.filter((pair) => pair.key.trim() || pair.value);
  for (const pair of incoming) {
    const at = out.findIndex((p) => p.key === pair.key);
    if (at >= 0) out[at] = { ...pair, secret: out[at].secret || pair.secret };
    else out.push(pair);
  }
  return out;
}

function CommandField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const t = useT();
  const words = useMemo(() => splitCommandLine(value), [value]);
  // A Windows name (`npx.cmd`, `cmd /c …`) is started under its own name here; say so.
  const native = useMemo(() => (currentPlatform() === "windows" ? null : unixWords(words)), [words]);
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor="mcp-form-command" className="text-[12.5px] font-medium text-[var(--cf-text)]">
        {t("settings.mcpCommandLabel")}
      </label>
      <input
        id="mcp-form-command"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onPaste={(e) => {
          // A multi-line paste (args one per line, a JSON array) becomes one line, cleaned.
          const text = e.clipboardData.getData("text");
          if (/\n/.test(text)) {
            e.preventDefault();
            const words = splitCommandLine(text.replace(/\r?\n/g, " "));
            onChange(joinCommandLine(words[0] ?? "", words.slice(1)));
          }
        }}
        onBlur={() => {
          // Typed or pasted with a JSON array's quotes and commas: written back clean.
          const clean = joinCommandLine(words[0] ?? "", words.slice(1));
          if (words.length > 0 && clean !== value.trim()) onChange(clean);
        }}
        placeholder={t("settings.mcpCommandPlaceholder")}
        spellCheck={false}
        className={fieldClass({ className: "w-full font-mono" })}
      />
      {words.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-[var(--cf-text-muted)]">
          <span>{t("settings.mcpRunsAs")}</span>
          {words.map((word, index) => (
            <span
              key={`${index}-${word}`}
              className="rounded-[5px] border border-[var(--cf-border)] bg-[var(--cf-sunken)] px-1.5 py-px font-mono text-[11px] text-[var(--cf-text)]"
            >
              {word || '""'}
            </span>
          ))}
          <span>· {t("settings.mcpRunsAsHint")}</span>
        </div>
      )}
      {native && (
        <p className="text-[11.5px] text-[var(--cf-text-muted)]">
          {t("settings.mcpRunsNative", { command: joinCommandLine(native[0] ?? "", native.slice(1)) })}
        </p>
      )}
    </div>
  );
}

/** Variables or headers as rows. A paste of several lines into any field becomes several rows. */
function PairsEditor({
  kind,
  pairs,
  onChange,
  title,
  accepts,
  rule,
}: {
  kind: "env" | "header";
  pairs: McpPair[];
  onChange: (pairs: McpPair[]) => void;
  title: string;
  accepts?: string;
  rule?: string;
}) {
  const t = useT();
  const lastKey = useRef<HTMLInputElement | null>(null);
  const set = (index: number, patch: Partial<McpPair>) => onChange(pairs.map((pair, i) => (i === index ? { ...pair, ...patch } : pair)));
  const pasteInto = (index: number) => (e: ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData("text");
    if (!/\n/.test(text.trim()) && !(looksLikeManyPairs(text) && /[:=]/.test(text))) return;
    const read = parsePairs(text, kind);
    if (read.length === 0) return;
    e.preventDefault();
    const rest = pairs.filter((_, i) => i !== index || pairs[i].key.trim() || pairs[i].value);
    onChange(mergePairs(rest, read));
  };
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-[12.5px] font-medium text-[var(--cf-text)]">{title}</span>
        {accepts && <span className="text-[11.5px] text-[var(--cf-text-muted)]">{accepts}</span>}
      </div>
      <div className="overflow-hidden rounded-lg border border-[var(--cf-border)]">
        {pairs.map((pair, index) => {
          const stored = pair.value === REDACTED;
          return (
            <div key={index} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto_auto] items-center gap-2 border-b border-[var(--cf-border)] px-2 py-1.5">
              <input
                ref={index === pairs.length - 1 ? lastKey : undefined}
                value={pair.key}
                onChange={(e) => set(index, { key: e.target.value })}
                onPaste={pasteInto(index)}
                placeholder={kind === "env" ? "CLAVE" : "Nombre"}
                aria-label={t("settings.mcpKeyLabel")}
                spellCheck={false}
                className={fieldClass({ size: "sm", className: "w-full font-mono" })}
              />
              <input
                type={pair.secret && !stored ? "password" : "text"}
                value={pair.value}
                onFocus={(e) => stored && e.target.select()}
                onChange={(e) => set(index, { value: e.target.value })}
                onPaste={pasteInto(index)}
                placeholder={t("settings.mcpValuePlaceholder")}
                aria-label={t("settings.mcpValueLabel")}
                title={stored && !pair.secret ? t("settings.mcpRevealOnSave") : undefined}
                spellCheck={false}
                className={fieldClass({ size: "sm", className: "w-full font-mono" })}
              />
              <button
                type="button"
                onClick={() => set(index, { secret: !pair.secret })}
                aria-pressed={pair.secret}
                title={t("settings.mcpSecretToggleHint")}
                className={`inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[11px] ${
                  pair.secret
                    ? "border-[var(--cf-warning)]/45 bg-[var(--cf-warning)]/[0.08] text-[var(--cf-warning)]"
                    : "border-[var(--cf-border)] text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)]"
                }`}
              >
                {pair.secret ? <Lock size={11} /> : <Eye size={11} />}
                {pair.secret ? t("settings.mcpSecret") : t("settings.mcpVisible")}
              </button>
              <button
                type="button"
                onClick={() => onChange(pairs.filter((_, i) => i !== index))}
                aria-label={t("settings.mcpRemove")}
                title={t("settings.mcpRemove")}
                className={iconButtonClass({ size: "xs" })}
              >
                <X size={12} />
              </button>
            </div>
          );
        })}
        <button
          type="button"
          onClick={() => {
            onChange([...pairs, { key: "", value: "", secret: false }]);
            requestAnimationFrame(() => lastKey.current?.focus());
          }}
          className="flex w-full items-center gap-1.5 px-3 py-2 text-left text-[12px] text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
        >
          <Plus size={12} />
          {kind === "env" ? t("settings.mcpAddVar") : t("settings.mcpAddHeader")}
        </button>
      </div>
      {rule && <p className="m-0 text-[11.5px] text-[var(--cf-text-faint)]">{rule}</p>}
    </div>
  );
}

const AUTHS: Array<{ id: McpAuth; title: TranslationKey; detail: TranslationKey }> = [
  { id: "none", title: "settings.mcpAuthNone", detail: "settings.mcpAuthNoneHint" },
  { id: "token", title: "settings.mcpAuthToken", detail: "settings.mcpAuthTokenHint" },
  { id: "headers", title: "settings.mcpAuthHeaders", detail: "settings.mcpAuthHeadersHint" },
  { id: "oauth", title: "settings.mcpAuthOauth", detail: "settings.mcpAuthOauthHint" },
];

function RemoteFields({ spec, onChange }: { spec: McpSpec; onChange: (spec: McpSpec) => void }) {
  const t = useT();
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="mcp-form-url" className="text-[12.5px] font-medium text-[var(--cf-text)]">
          {t("settings.mcpUrlLabel")}
        </label>
        <input
          id="mcp-form-url"
          value={spec.url}
          onChange={(e) => {
            const url = e.target.value;
            onChange({ ...spec, url, transport: transportOfUrl(url) });
          }}
          placeholder="https://…/mcp"
          spellCheck={false}
          className={fieldClass({ className: "w-full font-mono" })}
        />
        <span className="text-[11.5px] text-[var(--cf-text-muted)]">
          {spec.transport === "sse" ? t("settings.mcpDetectedSse") : t("settings.mcpDetectedHttp")}
        </span>
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-[12.5px] font-medium text-[var(--cf-text)]">{t("settings.mcpAuthTitle")}</span>
        <div className="grid grid-cols-2 gap-1.5 md:grid-cols-4">
          {AUTHS.map((option) => {
            const on = spec.auth === option.id;
            return (
              <button
                key={option.id}
                type="button"
                aria-pressed={on}
                onClick={() => onChange({ ...spec, auth: option.id })}
                className={`flex flex-col items-start rounded-lg border px-2.5 py-2 text-left ${
                  on ? "border-[var(--cf-accent)] bg-[var(--cf-accent-soft)]" : "border-[var(--cf-border)] bg-[var(--cf-field)] hover:bg-[var(--cf-hover)]"
                }`}
              >
                <b className="text-[12.5px] font-semibold text-[var(--cf-text)]">{t(option.title)}</b>
                <span className="text-[11px] text-[var(--cf-text-muted)]">{t(option.detail)}</span>
              </button>
            );
          })}
        </div>
        {spec.auth === "token" && (
          <>
            <input
              type={spec.token === REDACTED ? "text" : "password"}
              value={spec.token}
              onFocus={(e) => spec.token === REDACTED && e.target.select()}
              onChange={(e) => onChange({ ...spec, token: e.target.value.replace(/^Bearer\s+/i, "") })}
              placeholder="Token"
              aria-label="Token"
              spellCheck={false}
              className={fieldClass({ className: "w-full font-mono" })}
            />
            <span className="text-[11.5px] text-[var(--cf-text-faint)]">{t("settings.mcpTokenHint")}</span>
          </>
        )}
        {spec.auth === "headers" && (
          <PairsEditor kind="header" pairs={spec.headers} onChange={(headers) => onChange({ ...spec, headers })} title={t("settings.mcpHeadersTitle")} />
        )}
        {spec.auth === "oauth" && <span className="text-[11.5px] leading-snug text-[var(--cf-text-muted)]">{t("settings.mcpOauthHint")}</span>}
      </div>
    </>
  );
}

/** What a probe found, as the form and a list row show it. */
export function ProbeResult({
  probe,
  remote,
  stale = false,
  allTools,
  onAllTools,
}: {
  probe: McpProbe;
  remote: boolean;
  stale?: boolean;
  allTools: boolean;
  onAllTools: () => void;
}) {
  const t = useT();
  const language = useLanguageStore((s) => s.language);
  const seconds = (probe.elapsedMs / 1000).toLocaleString(language, { maximumFractionDigits: 1 });
  const shown = allTools ? probe.tools : probe.tools.slice(0, 8);
  if (probe.ok) {
    return (
      <div className={`flex flex-col gap-2 rounded-lg border border-[var(--cf-success)]/35 bg-[var(--cf-success)]/[0.06] p-3 ${stale ? "opacity-60" : ""}`}>
        <div className="flex items-center gap-2 text-[12.5px] font-semibold text-[var(--cf-success)]">
          <Check size={14} />
          {t("settings.mcpProbeOk", { seconds })}
        </div>
        {probe.serverName && (
          <span className="text-[11.5px] text-[var(--cf-text-muted)]">
            {t("settings.mcpProbeServer", { name: probe.serverName, version: probe.serverVersion, protocol: probe.protocol || "?" })}
          </span>
        )}
        {probe.transport === "sse" && <span className="text-[11.5px] text-[var(--cf-text-muted)]">{t("settings.mcpProbeSse")}</span>}
        <span className="text-[12.5px] font-medium text-[var(--cf-text)]">
          {probe.tools.length > 0 ? t("settings.mcpProbeTools", { count: probe.tools.length }) : t("settings.mcpProbeNoTools")}
        </span>
        <div className="flex flex-col gap-1">
          {shown.map((tool) => (
            <div key={tool.name} className="flex min-w-0 items-baseline gap-2" title={tool.description}>
              <span className="shrink-0 font-mono text-[11.5px] text-[var(--cf-text)]">{tool.name}</span>
              <span className="truncate text-[11.5px] text-[var(--cf-text-faint)]">{tool.description}</span>
            </div>
          ))}
          {!allTools && probe.tools.length > shown.length && (
            <button type="button" onClick={onAllTools} className="w-fit text-[11.5px] text-[var(--cf-text-muted)] underline hover:text-[var(--cf-text)]">
              {t("settings.mcpProbeMore", { count: probe.tools.length - shown.length })}
            </button>
          )}
        </div>
        {probe.stdoutNoise > 0 && <span className="text-[11.5px] text-[var(--cf-warning)]">{t("settings.mcpProbeNoise", { count: probe.stdoutNoise })}</span>}
        {stale && <span className="text-[11.5px] text-[var(--cf-text-muted)]">{t("settings.mcpProbeStale")}</span>}
      </div>
    );
  }
  return (
    <div className={`flex flex-col gap-2 rounded-lg border border-[var(--cf-danger)]/40 bg-[var(--cf-danger)]/[0.06] p-3 ${stale ? "opacity-60" : ""}`}>
      <div className="flex items-center gap-2 text-[12.5px] font-semibold text-[var(--cf-danger)]">
        <X size={14} />
        {probeFailureTitle(probe, remote, t)}
      </div>
      <span className="break-words font-mono text-[11.5px] leading-snug text-[var(--cf-text)]">{probe.error}</span>
      {probe.log.length > 0 && (
        <>
          <span className="text-[11.5px] text-[var(--cf-text-muted)]">{t("settings.mcpProbeLog")}</span>
          <pre className="m-0 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md border border-[var(--cf-border)] bg-[var(--cf-sunken)] px-2.5 py-2 font-mono text-[11px] leading-relaxed text-[var(--cf-text)]">
            {probe.log.slice(-12).join("\n")}
          </pre>
        </>
      )}
      <span className="text-[12px] text-[var(--cf-text-muted)]">{probeFailureFix(probe, remote, t)}</span>
      {stale && <span className="text-[11.5px] text-[var(--cf-text-muted)]">{t("settings.mcpProbeStale")}</span>}
    </div>
  );
}
