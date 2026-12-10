import { useMemo } from "react";
import { parseSpec, useDbStore } from "../../state/dbStore";
import { useT } from "../../state/languageStore";
import { ENVIRONMENT_COLOR, type DbAiAccess, type DbEnvironment } from "../../types/database";
import { AiGlyph } from "../common/AiGlyph";

type ConnectionRowLike = { id: string; kind: string; spec: string };

function environmentOf(connection: ConnectionRowLike | undefined): DbEnvironment {
  if (!connection?.spec || !connection.kind) return "";
  const config = parseSpec(connection as Parameters<typeof parseSpec>[0]);
  const env = config?.environment ?? "";
  return env === "local" || env === "dev" || env === "test" || env === "prod" ? env : "";
}

function aiAccessOf(spec: string | undefined): DbAiAccess {
  try {
    const access = (JSON.parse(spec ?? "{}") as { ai_access?: unknown }).ai_access;
    return access === "read" || access === "write" ? access : "";
  } catch {
    return "";
  }
}

/** A connection's environment label, `""` when it has none (or the connection is gone). */
export function useConnectionEnvironment(connectionId: string): DbEnvironment {
  const spec = useDbStore((s) => s.connections.find((c) => c.id === connectionId)?.spec);
  const kind = useDbStore((s) => s.connections.find((c) => c.id === connectionId)?.kind);
  return useMemo(() => environmentOf(spec && kind ? { id: connectionId, spec, kind } : undefined), [spec, kind, connectionId]);
}

/** What a connection lets AI do (`""` = closed), from its spec — `ai_access`. */
export function useConnectionAiAccess(connectionId: string): DbAiAccess {
  const spec = useDbStore((s) => s.connections.find((c) => c.id === connectionId)?.spec);
  return useMemo(() => aiAccessOf(spec), [spec]);
}

/** Which of the tree's trailing marks any connection carries. Each one present gets a column of
 *  fixed width on every row, so the sparkle, the environment pill and the scope icon line up down
 *  the list instead of each row packing its own to the right. */
export interface MarkColumns {
  ai: boolean;
  environment: boolean;
  scope: boolean;
}

export function useConnectionMarkColumns(): MarkColumns {
  const connections = useDbStore((s) => s.connections);
  return useMemo(
    () => ({
      ai: connections.some((c) => aiAccessOf(c.spec) !== ""),
      environment: connections.some((c) => environmentOf(c) !== ""),
      scope: connections.some((c) => c.scope !== "workspace"),
    }),
    [connections],
  );
}

/** The tree's mark for a connection open to AI; the level is in its tooltip. */
export function AiAccessMark({ access }: { access: DbAiAccess }) {
  const t = useT();
  if (!access) return null;
  const label = `${t("db.aiAccess")}: ${t(access === "write" ? "db.aiAccess.write" : "db.aiAccess.read")}`;
  return (
    <span title={label} aria-label={label} className="flex shrink-0 items-center">
      <AiGlyph name="sparkles" size={12} still />
    </span>
  );
}

/**
 * The environment, said where statements are about to run: a small filled pill in its colour. Prod
 * is the loud one on purpose — the point is noticing which server this tab is on before ⌘↵.
 */
export function EnvironmentChip({ environment }: { environment: DbEnvironment }) {
  const t = useT();
  if (!environment) return null;
  const color = ENVIRONMENT_COLOR[environment];
  return (
    <span
      title={t("db.environment")}
      className="shrink-0 rounded px-1.5 py-[1px] text-[10px] font-bold uppercase tracking-wide"
      style={{
        color: environment === "prod" ? "var(--cf-on-accent)" : color,
        background: environment === "prod" ? color : `color-mix(in oklab, ${color} 16%, transparent)`,
      }}
    >
      {t(`db.env.${environment}`)}
    </span>
  );
}
