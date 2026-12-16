import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, Loader2, Search } from "lucide-react";
import { Select } from "../common/Select";
import { fieldClass } from "../common/recipes";
import { ExpressionToggle, SmartInput } from "./ParamFields";
import { str } from "./fieldRows";
import {
  flowsAppCommands,
  type FlowAppCommand,
} from "../../lib/tauri/flowsCommands";
import {
  mcpList,
  mcpTools,
  type McpProbeTool,
} from "../../lib/tauri/mcpCommands";
import type { McpServer } from "../../lib/tauri/mcpCommands";
import { useLanguageStore, useT } from "../../state/languageStore";
import { ChoicesButton } from "./ConnectorLookup";
import { argChoiceSource } from "../../lib/flows/paramChoices";
import { useWorkspaceStore } from "../../state/workspaceStore";
import type { TranslationKey } from "../../lib/i18n/translations";

/**
 * The forms of the two doors (`flows/nodes/doors.rs`): «Acción de CodeFlow» — any of the app's
 * commands, found by typing — and «Herramienta MCP» — a server, one of its tools. Both draw the
 * call's arguments from what the command or tool declares, each one fixed or an expression.
 */

type Risk = "read" | "write" | "destructive";

/** The command catalogue, asked once per session: it is static. */
let commandList: Promise<FlowAppCommand[]> | null = null;
function useAppCommands(): FlowAppCommand[] | null {
  const [list, setList] = useState<FlowAppCommand[] | null>(null);
  useEffect(() => {
    let alive = true;
    commandList ??= flowsAppCommands().catch(() => {
      commandList = null;
      return [];
    });
    void commandList.then((rows) => alive && setList(rows));
    return () => {
      alive = false;
    };
  }, []);
  return list;
}

/** A server's tools, by workspace and name — listing starts the server, so once is enough. */
const toolCache = new Map<string, Promise<McpProbeTool[]>>();

function RiskChip({ risk }: { risk: Risk }) {
  const t = useT();
  const tone =
    risk === "read"
      ? "text-[var(--cf-success)] shadow-[inset_0_0_0_1px_var(--cf-border)]"
      : risk === "destructive"
        ? "text-[var(--cf-danger)] shadow-[inset_0_0_0_1px_var(--cf-danger)]"
        : "text-[var(--cf-warning)] shadow-[inset_0_0_0_1px_var(--cf-border)]";
  return (
    <span
      className={`inline-flex h-[18px] shrink-0 items-center rounded-[5px] px-1.5 text-[10.5px] font-medium ${tone}`}
    >
      {t(`flows.door.risk.${risk}` as TranslationKey)}
    </span>
  );
}

const pretty = (name: string) => name.replace(/_/g, " ");

/** What a command or tool takes, as rows: a label, the expression switch and the value. */
function ArgRows({
  rows,
  values,
  onChange,
}: {
  rows: {
    name: string;
    hint: string;
    required: boolean;
    description?: string;
    options?: string[];
  }[];
  values: Record<string, unknown>;
  onChange: (name: string, next: unknown) => void;
}) {
  const t = useT();
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const language = useLanguageStore((s) => s.language);
  if (rows.length === 0)
    return (
      <span className="text-[12px] text-[var(--cf-text-faint)]">
        {t("flows.door.noArgs")}
      </span>
    );
  return (
    <div className="flex flex-col gap-2">
      {rows.map((row) => {
        const current = values[row.name];
        const expression =
          typeof current === "string" && current.startsWith("=");
        return (
          <div key={row.name} className="flex flex-col gap-1">
            <div className="flex min-h-[20px] items-center gap-1.5">
              <span
                className="min-w-0 shrink-0 truncate font-mono text-[11.5px] text-[var(--cf-text-muted)]"
                title={row.description || undefined}
              >
                {row.name}
                {row.required && (
                  <span className="text-[var(--cf-text-faint)]"> *</span>
                )}
              </span>
              <span
                className="min-w-0 flex-1 truncate text-right text-[11px] text-[var(--cf-text-faint)]"
                title={row.description || row.hint}
              >
                {row.description || row.hint}
              </span>
              <ExpressionToggle
                value={current}
                onChange={(next) => onChange(row.name, next)}
              />
            </div>
            {row.options && row.options.length > 0 && !expression ? (
              <Select
                value={str(current)}
                onChange={(next) => onChange(row.name, next)}
                options={[
                  { value: "", label: "—" },
                  ...row.options.map((option) => ({
                    value: option,
                    label: option,
                  })),
                ]}
                size="sm"
                ariaLabel={row.name}
              />
            ) : (
              <div className="flex items-start gap-1.5">
                <div className="min-w-0 flex-1">
                  <SmartInput
                    value={str(current)}
                    onChange={(next) => onChange(row.name, next)}
                    mono={/vec|map|value|object|array|option<.*(struct|value)|json/i.test(
                      row.hint,
                    )}
                    placeholder={row.hint}
                    ariaLabel={row.name}
                  />
                </div>
                {(() => {
                  // What the app already has for this argument: its repositories, connections, branches…
                  const listed = argChoiceSource(
                    row.name,
                    values,
                    workspaceId,
                    language,
                  );
                  return listed ? (
                    <ChoicesButton
                      cacheKey={listed.key}
                      load={listed.load}
                      blocked={listed.blocked ? t(listed.blocked) : null}
                      onPick={(choice) => onChange(row.name, choice.value)}
                    />
                  ) : null;
                })()}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** The value as the node keeps it. */
function asObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value))
    return value as Record<string, unknown>;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === "object")
        return parsed as Record<string, unknown>;
    } catch {
      /* a broken value starts over */
    }
  }
  return {};
}

/** Words that name the same thing in Spanish and in the catalogue — «cola» finds `remote_queue_put`. */
const SYNONYMS: Record<string, string> = {
  cola: "queue",
  colas: "queue",
  tabla: "table",
  tablas: "table",
  correo: "mail",
  mensaje: "message",
  nota: "note",
  notas: "note",
  historia: "story",
  historias: "story",
  tablero: "board",
  contenedor: "container",
  reunion: "meeting",
  rama: "branch",
  registro: "log",
  metrica: "metric",
  alerta: "alert",
  consulta: "query",
  archivo: "file",
  diagrama: "diagram",
  servicio: "service",
  prueba: "test",
  agente: "agent",
  equipo: "team",
  llavero: "keyvault",
  remoto: "remote",
  traza: "trace",
};

function matches(command: FlowAppCommand, words: string[]): number {
  const name = command.name.replace(/_/g, " ");
  const doc = command.doc.toLowerCase();
  let score = 0;
  for (const word of words) {
    const english = SYNONYMS[word.normalize("NFD").replace(/[̀-ͯ]/g, "")];
    const found = [word, english]
      .filter(Boolean)
      .some((w) => name.includes(w!) || command.area.includes(w!));
    if (found) score += 2;
    else if (doc.includes(word) || (english && doc.includes(english)))
      score += 1;
    else return 0;
  }
  return score;
}

/** «Acción de CodeFlow»: a command picked by typing what it does, then its arguments. */
export function AppCallField({
  value,
  onChange,
}: {
  value: unknown;
  onChange: (next: unknown) => void;
}) {
  const t = useT();
  const commands = useAppCommands();
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const call = asObject(value);
  const name = typeof call.command === "string" ? call.command : "";
  const args = asObject(call.args);
  const chosen = commands?.find((c) => c.name === name);
  const [picking, setPicking] = useState(!name);
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (picking) search.current?.focus();
  }, [picking]);

  const found = useMemo(() => {
    if (!commands) return [];
    const words = query
      .toLowerCase()
      .split(/\s+/)
      .filter((w) => w.length >= 2);
    if (words.length === 0) return commands.slice(0, 0);
    return commands
      .map((command) => ({ command, score: matches(command, words) }))
      .filter((row) => row.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 60)
      .map((row) => row.command);
  }, [commands, query]);

  const pick = (command: FlowAppCommand) => {
    // What the run already knows is filled in: its workspace.
    const kept: Record<string, unknown> = {};
    for (const arg of command.args) {
      if (args[arg.name] !== undefined) kept[arg.name] = args[arg.name];
      else if (arg.name === "workspaceId" && workspaceId)
        kept[arg.name] = workspaceId;
    }
    onChange({ command: command.name, args: kept });
    setPicking(false);
    setQuery("");
  };

  if (commands === null) {
    return (
      <span className="flex items-center gap-1.5 text-[12px] text-[var(--cf-text-faint)]">
        <Loader2 size={13} className="animate-spin" />
        {t("flows.door.loading")}
      </span>
    );
  }

  return (
    <div className="flex flex-col gap-2.5">
      {picking || !chosen ? (
        <div className="flex flex-col gap-1.5">
          <div className="relative">
            <Search
              size={13}
              className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[var(--cf-text-faint)]"
            />
            <input
              ref={search}
              className={`${fieldClass} h-[30px] w-full pl-7 text-[12.5px]`}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && found[0]) pick(found[0]);
                if (event.key === "Escape" && chosen) setPicking(false);
              }}
              placeholder={t("flows.door.searchPlaceholder", {
                count: commands.length,
              })}
              aria-label={t("flows.door.search")}
            />
          </div>
          {query.trim().length >= 2 && (
            <div className="max-h-[260px] overflow-y-auto rounded-lg shadow-[inset_0_0_0_1px_var(--cf-border)]">
              {found.length === 0 && (
                <div className="px-2.5 py-2 text-[12px] text-[var(--cf-text-faint)]">
                  {t("flows.door.noMatch")}
                </div>
              )}
              {found.map((command) => (
                <button
                  key={command.name}
                  type="button"
                  className="flex w-full flex-col gap-0.5 px-2.5 py-1.5 text-left hover:bg-[var(--cf-hover)]"
                  onClick={() => pick(command)}
                >
                  <span className="flex items-center gap-1.5">
                    <span className="min-w-0 flex-1 truncate text-[12.5px] text-[var(--cf-text)]">
                      {pretty(command.name)}
                    </span>
                    <span className="shrink-0 font-mono text-[10.5px] text-[var(--cf-text-faint)]">
                      {command.area}
                    </span>
                    <RiskChip risk={command.risk} />
                  </span>
                  {command.doc && (
                    <span className="line-clamp-1 text-[11.5px] text-[var(--cf-text-faint)]">
                      {command.doc}
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}
          {query.trim().length < 2 && (
            <span className="text-[11.5px] text-[var(--cf-text-faint)]">
              {t("flows.door.searchHint")}
            </span>
          )}
        </div>
      ) : (
        <button
          type="button"
          className="flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left shadow-[inset_0_0_0_1px_var(--cf-border)] hover:bg-[var(--cf-hover)]"
          onClick={() => setPicking(true)}
          title={t("flows.door.change")}
        >
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex items-center gap-1.5">
              <span className="min-w-0 truncate text-[12.5px] font-medium text-[var(--cf-text)]">
                {pretty(chosen.name)}
              </span>
              <span className="shrink-0 font-mono text-[10.5px] text-[var(--cf-text-faint)]">
                {chosen.area}
              </span>
              <RiskChip risk={chosen.risk} />
            </span>
            {chosen.doc && (
              <span className="line-clamp-2 text-[11.5px] text-[var(--cf-text-faint)]">
                {chosen.doc}
              </span>
            )}
          </span>
          <ChevronRight
            size={14}
            className="mt-0.5 shrink-0 text-[var(--cf-text-faint)]"
          />
        </button>
      )}
      {chosen && !picking && (
        <ArgRows
          rows={chosen.args.map((arg) => ({
            name: arg.name,
            hint: arg.type,
            required: !arg.optional,
          }))}
          values={args}
          onChange={(arg, next) =>
            onChange({ command: chosen.name, args: { ...args, [arg]: next } })
          }
        />
      )}
    </div>
  );
}

/** «Herramienta MCP»: one of the workspace's MCP servers, one of its tools, its arguments. */
export function McpCallField({
  value,
  onChange,
}: {
  value: unknown;
  onChange: (next: unknown) => void;
}) {
  const t = useT();
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const call = asObject(value);
  const server = typeof call.server === "string" ? call.server : "";
  const toolName = typeof call.tool === "string" ? call.tool : "";
  const args = asObject(call.args);
  const [servers, setServers] = useState<McpServer[] | null>(null);
  const [tools, setTools] = useState<McpProbeTool[] | null>(null);
  const [failed, setFailed] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!workspaceId) return;
    let alive = true;
    void mcpList(workspaceId)
      .then((rows) => alive && setServers(rows.filter((row) => row.enabled)))
      .catch(() => alive && setServers([]));
    return () => {
      alive = false;
    };
  }, [workspaceId]);

  useEffect(() => {
    setTools(null);
    setFailed("");
    if (!workspaceId || !server) return;
    let alive = true;
    const key = `${workspaceId}:${server}`;
    if (!toolCache.has(key)) {
      toolCache.set(
        key,
        mcpTools(workspaceId, server).then((probe) => {
          if (!probe.ok) throw new Error(probe.error || probe.stage);
          return probe.tools;
        }),
      );
    }
    setLoading(true);
    toolCache
      .get(key)!
      .then((list) => alive && setTools(list))
      .catch((error: unknown) => {
        toolCache.delete(key);
        if (alive)
          setFailed(error instanceof Error ? error.message : String(error));
      })
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [workspaceId, server]);

  if (servers === null) return null;
  if (servers.length === 0)
    return (
      <span className="text-[12px] text-[var(--cf-text-muted)]">
        {t("flows.door.noMcp")}
      </span>
    );
  const tool = tools?.find((item) => item.name === toolName);

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center gap-1.5">
        <div className="w-[150px] shrink-0">
          <Select
            value={server}
            onChange={(next) => onChange({ server: next, tool: "", args: {} })}
            options={[
              { value: "", label: t("flows.door.pickServer") },
              ...servers.map((row) => ({ value: row.name, label: row.name })),
            ]}
            size="sm"
            ariaLabel={t("flows.door.server")}
          />
        </div>
        <div className="min-w-0 flex-1">
          <Select
            value={tool ? toolName : ""}
            onChange={(next) => {
              const wanted = tools?.find((item) => item.name === next);
              const names = new Set(
                wanted?.params.map((param) => param.name) ?? [],
              );
              onChange({
                server,
                tool: next,
                args: Object.fromEntries(
                  Object.entries(args).filter(([key]) => names.has(key)),
                ),
              });
            }}
            loading={loading}
            disabled={!server || !!failed}
            options={[
              { value: "", label: t("flows.door.pickTool") },
              ...(tools ?? []).map((item) => ({
                value: item.name,
                label: item.name,
              })),
            ]}
            size="sm"
            ariaLabel={t("flows.door.tool")}
          />
        </div>
        {tool && <RiskChip risk={tool.risk} />}
      </div>
      {failed && (
        <span className="text-[11.5px] text-[var(--cf-danger)]">
          {t("flows.door.mcpFailed", { error: failed })}
        </span>
      )}
      {/* Kept when the server cannot be reached right now: the call can still be written and run later. */}
      {!tools && toolName && !loading && (
        <span className="font-mono text-[11.5px] text-[var(--cf-text-muted)]">
          {toolName}
        </span>
      )}
      {tool?.description && (
        <span className="text-[11.5px] text-[var(--cf-text-faint)]">
          {tool.description}
        </span>
      )}
      {tool && (
        <ArgRows
          rows={tool.params.map((param) => ({
            name: param.name,
            hint: param.kind || "text",
            required: param.required,
            description: param.description,
            options: param.options,
          }))}
          values={args}
          onChange={(arg, next) =>
            onChange({ server, tool: toolName, args: { ...args, [arg]: next } })
          }
        />
      )}
    </div>
  );
}
