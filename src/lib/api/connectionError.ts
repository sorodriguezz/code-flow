/**
 * Why a request never got a response, read back from the sentence the transport reports
 * (`api::explain_cause` and `api::http`, which write it in English and name the host and the port).
 */
export type FailureKind = "refused" | "dns" | "closed" | "network" | "tls" | "timeout" | "cancelled" | "url" | "graphqlVariables" | "other";

export interface Failure {
  kind: FailureKind;
  host: string;
  port: string;
}

/** An unset host is its own case: a `{{variable}}` left in the address. */
function addressOf(url: string): { host: string; port: string } {
  try {
    const parsed = new URL(url);
    return { host: parsed.hostname, port: parsed.port || (parsed.protocol === "https:" ? "443" : parsed.protocol === "http:" ? "80" : "") };
  } catch {
    return { host: "", port: "" };
  }
}

export function readFailure(message: string, url: string): Failure {
  const address = addressOf(url);
  const of = (kind: FailureKind): Failure => ({ kind, ...address });
  if (/^(Error: )?Request cancelled/.test(message)) return of("cancelled");
  if (message.includes("GraphQL variables are not valid JSON")) return of("graphqlVariables");
  if (message.includes("nothing is accepting connections on")) return of("refused");
  if (message.includes("couldn't resolve \"")) return of("dns");
  if (message.includes("closed the connection before replying")) return of("closed");
  if (message.includes("no network route to")) return of("network");
  if (message.includes("the TLS connection to")) return of("tls");
  if (/timed out/i.test(message)) return of("timeout");
  if (message.includes("is not a valid URL")) return of("url");
  return of("other");
}

/** `url` as it is written, with another port — variables and paths untouched. `null` when the address
 *  is not one a port can be put on (the host is itself a variable). */
export function withPort(url: string, port: string): string | null {
  const match = /^((?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^/?#@]*@)?)(\[[^\]]+\]|[A-Za-z0-9_.-]+)(:\d*)?(?=[/?#]|$)/i.exec(url);
  if (!match) return null;
  return `${match[1]}${match[2]}:${port}${url.slice(match[0].length)}`;
}
