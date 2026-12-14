import { useEffect, useState } from "react";
import { Check, Download, Pencil, Play, Plus, ShieldAlert, Trash2, X } from "lucide-react";
import {
  mcpApprove,
  mcpDelete,
  mcpImport,
  mcpImportCandidates,
  mcpList,
  mcpProbe,
  mcpSave,
  type McpImportCandidate,
  type McpProbe,
  type McpServer,
  type McpServerInput,
} from "../../lib/tauri/mcpCommands";
import { REDACTED, joinCommandLine } from "../../lib/mcpConfig";
import { ago } from "../../lib/relativeAgo";
import { MCP_PROVIDERS, McpServerForm, ProbeResult, probeFailureTitle } from "./McpServerForm";
import { pushErrorToast } from "../../state/toastStore";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { confirmAction } from "../../state/confirmStore";
import { useLanguageStore, useT } from "../../state/languageStore";
import type { TranslationKey } from "../../lib/i18n/translations";
import { Checkbox } from "../common/Checkbox";
import { SettingsHeader } from "../api/settingsChrome";
import { buttonClass } from "../common/Button";
import { getSetting, setSetting } from "../../lib/tauri/commands";

/** A probe's result and when it ran, kept for the list while this screen is open. */
interface ProbeMark {
  probe: McpProbe;
  at: number;
}

/**
 * MCP servers declared once in CodeFlow and handed to whichever engine a chat turn runs on, in that
 * engine's own terms — Claude Code, Codex and (for servers with no secrets) Grok.
 *
 * The values of environment variables and headers are secrets: the backend keeps them in the OS
 * keychain and this screen only ever sees `•••`, sending it back to mean "keep what is stored".
 * A server that arrived without being written here — a restored backup — waits for "Approve" before
 * any engine starts it.
 */
/** `bare`: inside «Herramientas de IA», whose rail names the pane — the hint stays, the heading goes. */
/** The setting that keeps the repository map out of every agent's runs; anything but "false" is on. */
const CODEMAP_MCP_KEY = "codemap_mcp";
/** The setting that keeps the chats' headless browser (Playwright) out of every Claude turn; anything
 *  but "false" is on. Read by `chat_exec::browser_server` under the same name. */
const BROWSER_MCP_KEY = "chat_browser_mcp";

/**
 * Whether the agents get CodeFlow's own server — the repository map (`codemap::mcp`) — on every run
 * in a repository: Claude Code, Codex, opencode and Cline per run, Gemini and Grok where they can,
 * and the local models' in-process agent as built-in tools. Not a row of the list below: it is not
 * the user's server, has no command, and is not per workspace.
 */
function CodemapServerToggle() {
  return <AppServerToggle settingKey={CODEMAP_MCP_KEY} labelKey="codemap.mcpLabel" hintKey="codemap.mcpHint" />;
}

/**
 * Whether Claude's chat turns get the headless browser CodeFlow adds — Microsoft's Playwright MCP
 * server (`chat_exec::browser_server`). Like the map, it is the app's server and not the user's, so
 * it is a switch here rather than a row of the list. Off saves every turn its ~25 tool schemas;
 * fetching and searching the web are the CLI's own tools and stay.
 */
function BrowserServerToggle() {
  return <AppServerToggle settingKey={BROWSER_MCP_KEY} labelKey="settings.browserMcpLabel" hintKey="settings.browserMcpHint" />;
}

/** One of the app's own servers, on unless its setting says `"false"`. */
function AppServerToggle({ settingKey, labelKey, hintKey }: { settingKey: string; labelKey: TranslationKey; hintKey: TranslationKey }) {
  const t = useT();
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    void getSetting(settingKey)
      .then((value) => setOn(value !== "false"))
      .catch(() => setOn(true));
  }, [settingKey]);
  if (on === null) return null;
  return (
    <label className="mb-3 flex items-start gap-2.5 py-1.5">
      <span className="mt-[1px]">
        <Checkbox
          checked={on}
          onChange={(next) => {
            setOn(next);
            void setSetting(settingKey, next ? "true" : "false").catch((e: unknown) => pushErrorToast(String(e)));
          }}
        />
      </span>
      <span className="text-[12.5px] text-[var(--cf-text)]">
        {t(labelKey)}
        <span className="mt-0.5 block text-[11.5px] text-[var(--cf-text-muted)]">{t(hintKey)}</span>
      </span>
    </label>
  );
}

export function McpSettings({ bare = false }: { bare?: boolean } = {}) {
  const t = useT();
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const [servers, setServers] = useState<McpServer[]>([]);
  /** The server in the form: one of the list, `"new"`, or none. */
  const [editing, setEditing] = useState<McpServer | "new" | null>(null);
  const [marks, setMarks] = useState<Record<string, ProbeMark>>({});
  const [probing, setProbing] = useState<Set<string>>(new Set());
  const [opened, setOpened] = useState<string | null>(null);
  const language = useLanguageStore((s) => s.language);
  const [candidates, setCandidates] = useState<McpImportCandidate[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());

  const reload = async (id: string) => {
    const loaded = await mcpList(id);
    // A workspace switch while this was in flight: the answer belongs to a screen that moved on.
    if (useWorkspaceStore.getState().activeWorkspaceId !== id) return;
    setServers(loaded);
  };

  useEffect(() => {
    setEditing(null);
    setCandidates(null);
    if (workspaceId) void reload(workspaceId).catch((e: unknown) => pushErrorToast(String(e)));
    else setServers([]);
  }, [workspaceId]);

  if (!workspaceId) {
    return (
      <section>
        {bare ? (
          <p className="mb-3 max-w-[62ch] text-[12px] leading-snug text-[var(--cf-text-muted)]">{t("settings.skillsSelectWorkspace")}</p>
        ) : (
          <SettingsHeader title={t("settings.mcpTitle")} hint={t("settings.skillsSelectWorkspace")} />
        )}
      </section>
    );
  }

  const update = async (server: McpServer, patch: Partial<McpServerInput>) => {
    try {
      const input: McpServerInput = {
        id: server.id,
        workspaceId: server.workspaceId,
        scope: server.scope,
        name: server.name,
        transport: server.transport,
        command: server.command,
        args: server.args,
        env: server.env,
        url: server.url,
        headers: server.headers,
        enabled: server.enabled,
        defaultOn: server.defaultOn,
        excluded: server.excluded,
        // A value that came back readable was marked visible: it stays so.
        plainEnv: Object.entries(server.env).filter(([, value]) => value !== REDACTED).map(([key]) => key),
        plainHeaders: Object.entries(server.headers).filter(([, value]) => value !== REDACTED).map(([key]) => key),
        ...patch,
      };
      await mcpSave(input);
      await reload(workspaceId);
    } catch (e) {
      pushErrorToast(String(e));
    }
  };

  /** «Probar» on a saved server: its stored secrets are read on the backend, never sent here. */
  const probeRow = async (server: McpServer) => {
    setProbing((prev) => new Set(prev).add(server.id));
    try {
      const probe = await mcpProbe({
        id: server.id,
        workspaceId: server.workspaceId,
        scope: server.scope,
        name: server.name,
        transport: server.transport,
        command: server.command,
        args: server.args,
        env: server.env,
        url: server.url,
        headers: server.headers,
        enabled: server.enabled,
        defaultOn: server.defaultOn,
        excluded: server.excluded,
      });
      setMarks((prev) => ({ ...prev, [server.id]: { probe, at: Date.now() } }));
      if (!probe.ok) setOpened(server.id);
    } catch (e) {
      pushErrorToast(String(e));
    } finally {
      setProbing((prev) => {
        const next = new Set(prev);
        next.delete(server.id);
        return next;
      });
    }
  };

  const remove = async (server: McpServer) => {
    if (!(await confirmAction(t("settings.mcpDeleteConfirm", { name: server.name })))) return;
    try {
      await mcpDelete(server.id);
      await reload(workspaceId);
    } catch (e) {
      pushErrorToast(String(e));
    }
  };

  const approve = async (server: McpServer) => {
    try {
      await mcpApprove(server.id);
      await reload(workspaceId);
    } catch (e) {
      pushErrorToast(String(e));
    }
  };

  const openImport = async () => {
    try {
      const found = await mcpImportCandidates();
      setCandidates(found.filter((c) => !servers.some((s) => s.name === c.name)));
      setPicked(new Set());
    } catch (e) {
      pushErrorToast(String(e));
    }
  };

  const runImport = async () => {
    if (!candidates) return;
    try {
      for (const source of ["claude", "codex"] as const) {
        const names = candidates.filter((c) => c.source === source && picked.has(`${source}:${c.name}`)).map((c) => c.name);
        if (names.length > 0) await mcpImport(workspaceId, source, names);
      }
      setCandidates(null);
      await reload(workspaceId);
    } catch (e) {
      pushErrorToast(String(e));
    }
  };

  return (
    <section>
      {bare ? (
        <p className="mb-3 max-w-[62ch] text-[12px] leading-snug text-[var(--cf-text-muted)]">{t("settings.mcpHint")}</p>
      ) : (
        <SettingsHeader title={t("settings.mcpTitle")} hint={t("settings.mcpHint")} />
      )}

      <CodemapServerToggle />
      <BrowserServerToggle />

      <div className="mb-3 flex flex-wrap gap-1.5">
        <button type="button" onClick={() => setEditing("new")} className={buttonClass({ variant: "primary", size: "sm" })}>
          <Plus size={13} />
          {t("settings.mcpAdd")}
        </button>
        <button type="button" onClick={() => void openImport()} className={buttonClass({ size: "sm" })}>
          <Download size={13} />
          {t("settings.mcpImport")}
        </button>
      </div>

      {candidates && (
        <div className="mb-3 space-y-1.5 rounded-lg border border-[var(--cf-border)] p-3">
          {candidates.length === 0 ? (
            <p className="text-[12px] text-[var(--cf-text-muted)]">{t("settings.mcpImportNone")}</p>
          ) : (
            candidates.map((candidate) => {
              const key = `${candidate.source}:${candidate.name}`;
              return (
                <label key={key} className="flex cursor-pointer items-center gap-2 rounded-md px-1 py-1 hover:bg-[var(--cf-hover)]">
                  <Checkbox
                    checked={picked.has(key)}
                    onChange={(checked) =>
                      setPicked((prev) => {
                        const next = new Set(prev);
                        if (checked) next.add(key);
                        else next.delete(key);
                        return next;
                      })
                    }
                  />
                  <span className="font-mono text-[12px] text-[var(--cf-text)]">{candidate.name}</span>
                  <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[var(--cf-text-muted)]" title={candidate.summary}>
                    {candidate.summary}
                  </span>
                  <span className="shrink-0 rounded-full border border-[var(--cf-border)] px-1.5 text-[10.5px] text-[var(--cf-text-muted)]">
                    {candidate.source === "claude" ? "Claude" : "Codex"}
                  </span>
                </label>
              );
            })
          )}
          <div className="flex gap-1.5 pt-1">
            <button
              type="button"
              disabled={picked.size === 0}
              onClick={() => void runImport()}
              className={buttonClass({ variant: "primary", size: "sm" })}
            >
              {t("settings.mcpImportPicked", { count: picked.size })}
            </button>
            <button type="button" onClick={() => setCandidates(null)} className={buttonClass({ variant: "ghost", size: "sm" })}>
              {t("common.cancel")}
            </button>
          </div>
        </div>
      )}

      {editing === "new" && (
        <McpServerForm
          key="new"
          server={null}
          workspaceId={workspaceId}
          onCancel={() => setEditing(null)}
          onSaved={(saved, probe) => {
            setEditing(null);
            if (probe && saved[0]) setMarks((prev) => ({ ...prev, [saved[0].id]: { probe, at: Date.now() } }));
            void reload(workspaceId).catch((e: unknown) => pushErrorToast(String(e)));
          }}
        />
      )}

      <div className="space-y-2">
        {servers.map((server) => {
          if (editing !== null && editing !== "new" && editing.id === server.id) {
            return (
              <McpServerForm
                key={server.id}
                server={server}
                workspaceId={workspaceId}
                onCancel={() => setEditing(null)}
                onSaved={(saved, probe) => {
                  setEditing(null);
                  if (probe && saved[0]) setMarks((prev) => ({ ...prev, [saved[0].id]: { probe, at: Date.now() } }));
                  void reload(workspaceId).catch((e: unknown) => pushErrorToast(String(e)));
                }}
              />
            );
          }
          const mark = marks[server.id];
          const running = probing.has(server.id);
          const remote = server.transport !== "stdio";
          return (
            <div
              key={server.id}
              className={`rounded-lg border p-3 ${server.trusted ? "border-[var(--cf-border)]" : "border-[var(--cf-warning)]/50"}`}
            >
              <div className="flex items-center gap-2">
                <Checkbox checked={server.enabled} onChange={(enabled) => void update(server, { enabled })} />
                <span className="font-mono text-[13px] font-medium text-[var(--cf-text)]">{server.name}</span>
                <span className="rounded-full border border-[var(--cf-border)] px-1.5 text-[10.5px] text-[var(--cf-text-muted)]">
                  {server.transport}
                </span>
                <span className="rounded-full border border-[var(--cf-border)] px-1.5 text-[10.5px] text-[var(--cf-text-muted)]">
                  {server.scope === "global" ? t("settings.mcpScopeGlobal") : t("settings.mcpScopeWorkspace")}
                </span>
                <span className="flex-1" />
                {!server.trusted && (
                  <button
                    type="button"
                    onClick={() => void approve(server)}
                    title={t("settings.mcpUntrustedHint")}
                    className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-[var(--cf-warning)] hover:bg-[var(--cf-hover)]"
                  >
                    <ShieldAlert size={12} />
                    {t("settings.mcpApprove")}
                  </button>
                )}
                <button
                  type="button"
                  disabled={running}
                  onClick={() => void probeRow(server)}
                  title={t("settings.mcpProbeHint")}
                  className="flex h-6 items-center gap-1 rounded-md px-1.5 text-[11.5px] font-medium text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)] disabled:opacity-60"
                >
                  {running ? (
                    <span className="h-3 w-3 animate-spin rounded-full border-2 border-[var(--cf-border-strong)] border-t-[var(--cf-accent)]" />
                  ) : (
                    <Play size={11} />
                  )}
                  {t("settings.mcpRowProbe")}
                </button>
                <button
                  type="button"
                  onClick={() => setEditing(server)}
                  aria-label={t("common.edit")}
                  title={t("common.edit")}
                  className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
                >
                  <Pencil size={12} />
                </button>
                <button
                  type="button"
                  onClick={() => void remove(server)}
                  aria-label={t("common.delete")}
                  title={t("common.delete")}
                  className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-danger)]"
                >
                  <Trash2 size={12} />
                </button>
              </div>
              <p className="mt-1 truncate font-mono text-[11.5px] text-[var(--cf-text-muted)]">
                {server.transport === "stdio" ? joinCommandLine(server.command, server.args) : server.url}
              </p>
              {mark && !running && (
                <button
                  type="button"
                  onClick={() => setOpened(opened === server.id ? null : server.id)}
                  aria-expanded={opened === server.id}
                  className={`mt-1.5 flex items-center gap-1.5 text-[11.5px] hover:underline ${
                    mark.probe.ok ? "text-[var(--cf-success)]" : "text-[var(--cf-danger)]"
                  }`}
                >
                  {mark.probe.ok ? <Check size={12} /> : <X size={12} />}
                  {mark.probe.ok
                    ? t("settings.mcpRowOk", { count: mark.probe.tools.length, when: ago(mark.at / 1000, language) })
                    : t("settings.mcpRowFail", { stage: probeFailureTitle(mark.probe, remote, t), when: ago(mark.at / 1000, language) })}
                </button>
              )}
              {mark && !running && opened === server.id && (
                <div className="mt-2 max-w-[560px]">
                  <ProbeResult probe={mark.probe} remote={remote} allTools onAllTools={() => {}} />
                </div>
              )}
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-[var(--cf-text-muted)]">
                <label className="flex cursor-pointer items-center gap-1.5" title={t("settings.mcpDefaultOnHint")}>
                  <Checkbox checked={server.defaultOn} onChange={(defaultOn) => void update(server, { defaultOn })} />
                  {t("settings.mcpDefaultOn")}
                </label>
                {MCP_PROVIDERS.map((provider) => {
                  const handed = !server.excluded.includes(provider.id);
                  return (
                    <label key={provider.id} className="flex cursor-pointer items-center gap-1.5">
                      <Checkbox
                        checked={handed}
                        onChange={(checked) =>
                          void update(server, {
                            excluded: checked
                              ? server.excluded.filter((p) => p !== provider.id)
                              : [...server.excluded, provider.id],
                          })
                        }
                      />
                      {provider.label}
                    </label>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
