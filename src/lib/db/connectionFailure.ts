import type { DbConnectionConfig } from "../../types/database";

/**
 * A failed connection test read into: how far it got, what stopped it, and the one change that
 * would fix it. Decided from the driver's text (shown beside it, whole) and from the form — a port
 * that isn't the engine's own is only worth suggesting when it was typed.
 */

/** The three things a connect does in order; everything before the failing one worked. */
export type ConnectStage = "reach" | "login" | "database";

export type ConnectFailureReason =
  | "file"
  | "refused"
  | "unknownHost"
  | "timeout"
  | "noRoute"
  | "tlsRequired"
  | "tlsUnsupported"
  | "certificate"
  | "tunnel"
  | "passwordMissing"
  | "passwordWrong"
  | "database"
  | "other";

export type ConnectFix =
  | { kind: "port"; port: number }
  | { kind: "ssl"; ssl: "require" | "disable" }
  | { kind: "goto"; field: "host" | "port" | "password" | "database" | "ssh" | "ssl" | "file" };

export interface ConnectFailure {
  /** `null` when the text doesn't say how far it got — better than drawing a guess. */
  stage: ConnectStage | null;
  reason: ConnectFailureReason;
  fix: ConnectFix | null;
}

export interface FailureContext {
  config: Pick<DbConnectionConfig, "host" | "port" | "user" | "database" | "ssl" | "ssh_enabled" | "auth_method">;
  defaultPort: number;
  /** The URL half of the form is what connected: the fields aren't, so no fix can change them. */
  urlMode: boolean;
  /** A file on this machine rather than a server. */
  file: boolean;
  /** A password is typed or saved. */
  hasPassword: boolean;
  /** The form has an SSL mode to change (a JDBC driver doesn't). */
  hasSsl: boolean;
}

export function readConnectionFailure(message: string, context: FailureContext): ConnectFailure {
  const text = message.toLowerCase();
  const has = (...needles: string[]) => needles.some((needle) => text.includes(needle));
  const { config, urlMode } = context;
  const field = (name: Extract<ConnectFix, { kind: "goto" }>["field"]): ConnectFix | null =>
    urlMode && name !== "ssh" && name !== "ssl" && name !== "password" ? null : { kind: "goto", field: name };

  if (context.file) return { stage: null, reason: "file", fix: field("file") };

  if (config.ssh_enabled && has("ssh", "tunnel", "known_hosts", "bastion")) {
    return { stage: "reach", reason: "tunnel", fix: field("ssh") };
  }
  // Before the TLS words below: this one names SSL too, and means the opposite.
  if (has("no pg_hba.conf entry") && has("ssl off", "no encryption")) {
    return { stage: "reach", reason: "tlsRequired", fix: context.hasSsl && !urlMode ? { kind: "ssl", ssl: "require" } : field("ssl") };
  }
  if (has("require_secure_transport", "ssl connection is required", "requires ssl", "encryption is required", "connections using insecure transport")) {
    return { stage: "reach", reason: "tlsRequired", fix: context.hasSsl && !urlMode ? { kind: "ssl", ssl: "require" } : field("ssl") };
  }
  if (has("server does not support ssl", "server does not support tls", "does not support secure connection", "ssl is not enabled on the server")) {
    return { stage: "reach", reason: "tlsUnsupported", fix: context.hasSsl && !urlMode ? { kind: "ssl", ssl: "disable" } : field("ssl") };
  }
  if (has("password authentication failed", "login failed for user", "access denied for user", "authentication failed", "wrongpass", "noauth", "auth failed", "ora-01017", "invalid username", "invalid password", "password missing", "access denied")) {
    // SQL Server also answers «login failed» for a database it can't open, and names it.
    if (has("cannot open database")) return { stage: "database", reason: "database", fix: field("database") };
    const noPassword = !context.hasPassword && (config.auth_method || "password") === "password";
    return { stage: "login", reason: noPassword ? "passwordMissing" : "passwordWrong", fix: config.auth_method === "entra_cli" ? null : field("password") };
  }
  if (/database "?[^"]*"? does not exist/.test(text) || has("unknown database", "cannot open database", "ora-12514", "ora-12505", "invalid db index", "db index is out of range", "namespace")) {
    return { stage: "database", reason: "database", fix: field("database") };
  }
  if (has("no password supplied", "password is required", "requires a password", "password required")) {
    return { stage: "login", reason: "passwordMissing", fix: field("password") };
  }
  if (has("nothing is accepting connections", "connection refused", "actively refused")) {
    const typed = config.port !== 0 && config.port !== context.defaultPort;
    const fix: ConnectFix | null = typed && context.defaultPort > 0 && !urlMode ? { kind: "port", port: context.defaultPort } : field("port");
    return { stage: "reach", reason: "refused", fix };
  }
  if (has("couldn't resolve", "nodename nor servname", "name or service not known", "no such host", "failed to lookup address", "unknownhostexception")) {
    return { stage: "reach", reason: "unknownHost", fix: field("host") };
  }
  if (has("no network route", "network is unreachable", "no route to host")) return { stage: "reach", reason: "noRoute", fix: null };
  if (has("certificate", "unknownissuer", "private authority")) return { stage: "reach", reason: "certificate", fix: field("ssl") };
  if (has("timed out", "timeout")) return { stage: "reach", reason: "timeout", fix: field("host") };
  return { stage: null, reason: "other", fix: null };
}
