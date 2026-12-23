import type { DbConnectionConfig, DbKind, DbSslMode } from "../../types/database";
import { liftUrlSecret } from "./connectionSecrets";
import { urlParts } from "./connectionText";
import { DRIVER_CATALOG } from "./drivers";

/**
 * A connection address pasted into the Host box, taken apart into the form's fields.
 *
 * Only the addresses whose every part has a box: `scheme://user:password@host:port/database` of an
 * engine with fields of its own. Anything else — several hosts, a JDBC URL with its own grammar, a
 * parameter no field holds — is left for the URL half, which keeps it whole.
 */
export interface PastedAddress {
  /** The catalogue driver the scheme names. The form's own is kept when it speaks that scheme. */
  driverId: string;
  kind: DbKind;
  patch: Partial<DbConnectionConfig>;
  /** Goes to the password box, never into the config that is saved. */
  password: string | null;
}

const SCHEMES: Record<string, string> = {
  postgres: "postgresql",
  postgresql: "postgresql",
  mysql: "mysql",
  mariadb: "mariadb",
  sqlserver: "sqlserver",
  mssql: "sqlserver",
  redis: "redis",
  rediss: "redis",
  mongodb: "mongodb",
};

/** The scheme as this form knows it: `jdbc:` and SQLAlchemy's `+driver` taken off, `+srv` kept. */
function schemeOf(text: string): string | null {
  const scheme = /^(?:jdbc:)?([a-z][a-z0-9+.-]*):\/\//i.exec(text.trim())?.[1].toLowerCase();
  if (!scheme) return null;
  return scheme.endsWith("+srv") ? scheme : scheme.split("+")[0];
}

/** Whether the text is an address at all — any `scheme://`, `jdbc:` in front or not. */
export function isAddress(text: string): boolean {
  return schemeOf(text) !== null;
}

export function parseAddress(text: string, currentKind: DbKind): PastedAddress | null {
  const raw = text.trim();
  const scheme = schemeOf(raw);
  if (!scheme || /\s/.test(raw)) return null;
  const named = DRIVER_CATALOG.find((driver) => driver.id === SCHEMES[scheme]);
  if (!named) return null;
  // Supabase, CockroachDB… are reached with a `postgresql://` too: the driver already chosen stays.
  const engine: DbKind = currentKind === "supabase" ? "postgres" : currentKind;
  const kind = engine === named.engine ? currentKind : named.engine;

  const lifted = liftUrlSecret(kind, raw.replace(/^jdbc:/i, "").replace(/^([a-z][a-z0-9]*)\+[a-z0-9.-]+:/i, "$1:"));
  const parts = urlParts(lifted.url);
  if (!parts) return null;
  // `host1:27017,host2:27017/db`: a list of servers has no single Host box.
  const authority = /^[a-z][a-z0-9+.-]*:\/\/([^/?#;]*)/i.exec(lifted.url)?.[1] ?? "";
  if (authority.includes(",")) return null;

  const patch: Partial<DbConnectionConfig> = {
    host: parts.host,
    port: Number(parts.port) || 0,
    ...(parts.user || lifted.user ? { user: parts.user || (lifted.user ?? "") } : {}),
    ...(parts.database ? { database: parts.database } : {}),
  };
  let ssl: DbSslMode | null = scheme === "rediss" ? "verify_full" : null;
  // SQL Server writes its parameters after `;`, everyone else after `?`.
  const after = scheme === "sqlserver" || scheme === "mssql" ? lifted.url.split(";").slice(1).filter(Boolean).join("&") : "";
  for (const [key, value] of new URLSearchParams(after || (/\?([^#]*)/.exec(lifted.url)?.[1] ?? ""))) {
    const name = key.trim().toLowerCase();
    if (["sslmode", "ssl-mode", "ssl", "tls", "encrypt"].includes(name)) {
      const mode = value.toLowerCase().replace(/_/g, "-");
      if (["verify-full", "verify-ca", "verify-identity"].includes(mode)) ssl = "verify_full";
      else if (["require", "required", "true"].includes(mode)) ssl = "require";
      else if (["disable", "disabled", "false"].includes(mode)) ssl = "disable";
      else return null;
    } else if (after && ["databasename", "database", "initial catalog"].includes(name)) patch.database = value;
    else if (after && ["user", "username", "user id", "uid"].includes(name)) patch.user = value;
    // A parameter with no box of its own would be dropped without a word.
    else return null;
  }
  if (ssl) patch.ssl = ssl;
  return { driverId: named.id, kind, patch, password: lifted.password };
}

/** The fields as a URL without its password — what «URL» shows after filling «Campos». */
export function addressOf(config: Pick<DbConnectionConfig, "kind" | "host" | "port" | "user" | "database">, defaultPort: number): string | null {
  const scheme = ({ postgres: "postgresql", supabase: "postgresql", mysql: "mysql", mariadb: "mariadb", redis: "redis", mongodb: "mongodb" } as Partial<Record<DbKind, string>>)[config.kind];
  if (!scheme || !config.host.trim()) return null;
  const user = config.user.trim() ? `${encodeURIComponent(config.user.trim())}@` : "";
  const port = config.port || defaultPort;
  return `${scheme}://${user}${config.host.trim()}${port ? `:${port}` : ""}${config.database.trim() ? `/${encodeURIComponent(config.database.trim())}` : ""}`;
}
