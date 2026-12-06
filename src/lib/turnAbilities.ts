import type { ChatPermissions } from "./chatPermissions";
import type { TranslationKey } from "./i18n/translations";

/**
 * «Qué puede hacer este turno»: what the next turn of a panel chat may do, read off what the
 * composer already knows — the chat (one repository or the workspace), the engine, plan mode and
 * the permissions. Pure, so the table below can be tested against the rules the backend applies:
 *
 * - **Plan mode is read-only** (`chat_cmd.rs`, «What a turn may write»): no edit; commands that only
 *   look or test (`chat_exec::plan_refusal`). Enforced by the CLI of some engines and merely asked of
 *   the others — `ai_read_only_engines`, passed in as `enforcesReadOnly`, never listed here.
 * - **The app's tools** ride the map's MCP server (`codemap/mcp.rs`): queries for every run that
 *   gets it, actions only for one that may act. Claude Code, Codex, opencode, Cline and the app's own
 *   agent always get it. Gemini and Grok get it over ACP (the default transport); on their CLI a
 *   token in a file opens the queries alone, and only on a turn that may write. A plan turn of Grok
 *   stays on its CLI, where every MCP tool is denied (`acp::eligible`).
 * - **In a workspace chat** Gemini and Grok are not handed the server: the best passages of the
 *   knowledge travel with the question instead.
 * - **The web** is the app's browser tools — reading a page for any run that has the server, acting
 *   on one for a run that may act.
 *
 * It describes the turn as configured; whether a tool exists to call still depends on what the
 * workspace has (a service running, a connection opened to AI), which no row promises.
 */

export type TurnAbilityId = "read" | "edit" | "run" | "app" | "browse";
export type TurnAbilityState = "yes" | "limited" | "no";

export interface TurnAbility {
  id: TurnAbilityId;
  state: TurnAbilityState;
  label: TranslationKey;
  detail: TranslationKey;
}

export interface TurnSetup {
  chat: "repo" | "workspace";
  provider: string;
  plan: boolean;
  permissions: ChatPermissions;
  /** The engine's read-only mode is a limit its CLI enforces (`useEnforcesReadOnly`). */
  enforcesReadOnly: boolean;
  /** The user chose «CLI» as this engine's transport (Ajustes › Proveedores); ACP when unset. */
  transportCli: boolean;
}

/** The engines handed the app's server on every turn, whatever the transport. */
const ALWAYS_SERVED = new Set(["claude", "codex", "opencode", "cline", "codeflow"]);
/** The engines that take it over ACP and, on their CLI, from a file. */
const FILE_SERVED = new Set(["gemini", "grok"]);

type AppReach = "acts" | "queries" | "passages" | "none";

function appReach({ chat, provider, plan, enforcesReadOnly, transportCli }: TurnSetup): AppReach {
  if (ALWAYS_SERVED.has(provider)) return plan ? "queries" : "acts";
  if (!FILE_SERVED.has(provider)) return "none";
  if (chat === "workspace") return "passages";
  // A read-only turn of an engine that enforces it stays on the CLI, with its MCP tools denied.
  const overAcp = !transportCli && !(plan && enforcesReadOnly);
  if (overAcp) return plan ? "queries" : "acts";
  return plan ? "none" : "queries";
}

export function turnAbilities(setup: TurnSetup): TurnAbility[] {
  const { chat, plan, permissions, enforcesReadOnly } = setup;
  const full = !plan && permissions === "full";
  const reach = appReach(setup);

  const app: Pick<TurnAbility, "state" | "detail"> =
    reach === "acts"
      ? { state: "yes", detail: full ? "turnCan.app.full" : "turnCan.app.yes" }
      : reach === "queries"
        ? { state: "limited", detail: "turnCan.app.queries" }
        : reach === "passages"
          ? { state: "limited", detail: "turnCan.app.passages" }
          : { state: "no", detail: "turnCan.app.no" };

  const browse: Pick<TurnAbility, "state" | "detail"> =
    reach === "acts"
      ? { state: "yes", detail: "turnCan.browse.yes" }
      : reach === "queries" && ALWAYS_SERVED.has(setup.provider)
        ? { state: "limited", detail: "turnCan.browse.read" }
        : { state: "no", detail: "turnCan.browse.own" };

  return [
    { id: "read", state: "yes", label: "turnCan.read", detail: chat === "repo" ? "turnCan.read.repo" : "turnCan.read.workspace" },
    {
      id: "edit",
      label: "turnCan.edit",
      ...(plan
        ? { state: "no" as const, detail: enforcesReadOnly ? ("turnCan.edit.plan" as const) : ("turnCan.edit.planAsked" as const) }
        : { state: "yes" as const, detail: "turnCan.edit.yes" as const }),
    },
    {
      id: "run",
      label: "turnCan.run",
      ...(plan
        ? { state: "limited" as const, detail: "turnCan.run.plan" as const }
        : { state: "yes" as const, detail: full ? ("turnCan.run.full" as const) : ("turnCan.run.restricted" as const) }),
    },
    { id: "app", label: "turnCan.app", ...app },
    { id: "browse", label: "turnCan.browse", ...browse },
  ];
}
