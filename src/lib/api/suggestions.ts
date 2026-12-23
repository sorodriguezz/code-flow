/** What the request's fields offer while typing. All of them stay free text. */
import { pathToJsonPath } from "./jsonPath";

const CONTENT_TYPES = [
  "application/json",
  "application/xml",
  "application/x-www-form-urlencoded",
  "multipart/form-data",
  "text/plain",
  "text/html",
  "text/csv",
  "application/pdf",
  "application/octet-stream",
];

const LANGUAGES = ["es", "es-CL", "es-ES", "es-MX", "en", "en-US", "en-GB", "pt-BR", "fr", "de"];

/** The headers a client sends, and the values each usually takes. An empty list is a header with no
 *  usual values: a token, a date, an id. */
const REQUEST_HEADERS: Record<string, string[]> = {
  Accept: ["application/json", "application/xml", "text/html", "text/plain", "text/csv", "text/event-stream", "application/pdf", "image/*", "*/*"],
  "Accept-Charset": ["utf-8", "iso-8859-1"],
  "Accept-Encoding": ["gzip", "br", "deflate", "gzip, br, deflate", "identity"],
  "Accept-Language": LANGUAGES,
  "Access-Control-Request-Headers": ["Content-Type", "Authorization", "Content-Type, Authorization"],
  "Access-Control-Request-Method": ["GET", "POST", "PUT", "PATCH", "DELETE"],
  Authorization: ["Bearer ", "Basic ", "Digest ", "ApiKey "],
  "Cache-Control": ["no-cache", "no-store", "max-age=0", "only-if-cached"],
  Connection: ["keep-alive", "close"],
  "Content-Disposition": ["attachment", "inline", 'attachment; filename="archivo.pdf"'],
  "Content-Encoding": ["gzip", "br", "deflate"],
  "Content-Language": LANGUAGES,
  "Content-Type": CONTENT_TYPES,
  Cookie: [],
  DNT: ["1", "0"],
  Expect: ["100-continue"],
  Forwarded: [],
  From: [],
  Host: [],
  "Idempotency-Key": ["{{$guid}}"],
  "If-Match": ["*"],
  "If-Modified-Since": [],
  "If-None-Match": ["*"],
  "If-Range": [],
  "If-Unmodified-Since": [],
  "Last-Event-ID": [],
  Origin: [],
  Pragma: ["no-cache"],
  Prefer: ["return=representation", "return=minimal", "respond-async"],
  "Proxy-Authorization": ["Basic "],
  Range: ["bytes=0-1023"],
  Referer: [],
  TE: ["trailers"],
  Traceparent: [],
  "Upgrade-Insecure-Requests": ["1"],
  "User-Agent": ["CodeFlow"],
  "X-Api-Key": [],
  "X-CSRF-Token": [],
  "X-Correlation-Id": ["{{$guid}}"],
  "X-Forwarded-For": [],
  "X-Forwarded-Host": [],
  "X-Forwarded-Proto": ["https", "http"],
  "X-HTTP-Method-Override": ["PUT", "PATCH", "DELETE"],
  "X-Request-Id": ["{{$guid}}"],
  "X-Requested-With": ["XMLHttpRequest"],
};

/** Headers a server answers with, for a check on the response. */
const RESPONSE_HEADERS: Record<string, string[]> = {
  "Access-Control-Allow-Credentials": ["true"],
  "Access-Control-Allow-Origin": ["*"],
  "Cache-Control": ["no-cache", "no-store", "private", "public, max-age=3600"],
  "Content-Encoding": ["gzip", "br"],
  "Content-Length": [],
  "Content-Type": CONTENT_TYPES,
  ETag: [],
  Location: [],
  "Retry-After": [],
  Server: [],
  "Set-Cookie": [],
  "Strict-Transport-Security": ["max-age=31536000; includeSubDomains"],
  Vary: ["Accept-Encoding", "Origin"],
  "WWW-Authenticate": [],
  "X-Content-Type-Options": ["nosniff"],
  "X-Frame-Options": ["DENY", "SAMEORIGIN"],
  "X-RateLimit-Remaining": [],
};

export const HEADER_NAMES = Object.keys(REQUEST_HEADERS);

function valuesIn(table: Record<string, string[]>, name: string): string[] {
  const wanted = name.trim().toLowerCase();
  return Object.entries(table).find(([header]) => header.toLowerCase() === wanted)?.[1] ?? [];
}

export function headerValues(name: string): string[] {
  return valuesIn(REQUEST_HEADERS, name);
}

/** The headers of the response on screen first — those are known to exist — then the usual ones. */
export function responseHeaderNames(received: [string, string][]): string[] {
  const out = received.map(([name]) => name);
  const have = new Set(out.map((name) => name.toLowerCase()));
  return [...new Set(out), ...Object.keys(RESPONSE_HEADERS).filter((name) => !have.has(name.toLowerCase()))];
}

export function responseHeaderValues(name: string, received: [string, string][]): string[] {
  const got = received.filter(([key]) => key.toLowerCase() === name.trim().toLowerCase()).map(([, value]) => value);
  return [...new Set([...got, ...valuesIn(RESPONSE_HEADERS, name)])];
}

const PATHS_MAX = 200;
/** Parsing a larger body on a render for a list of suggestions would be felt. */
const PATHS_BODY_MAX = 1024 * 1024;

/** The JSONPaths of a body, outermost first. Of a list only the first item is walked: the rest have
 *  its shape, and `$.items[0].id` is the one people start from. */
export function jsonPathsOf(body: string): string[] {
  if (body.length > PATHS_BODY_MAX) return [];
  let root: unknown;
  try {
    root = JSON.parse(body);
  } catch {
    return [];
  }
  const out: string[] = [];
  let level: { path: (string | number)[]; value: unknown }[] = [{ path: [], value: root }];
  while (level.length > 0 && out.length < PATHS_MAX) {
    const next: typeof level = [];
    for (const { path, value } of level) {
      if (path.length > 0 && out.length < PATHS_MAX) out.push(pathToJsonPath(path));
      if (value === null || typeof value !== "object") continue;
      const entries: [string | number, unknown][] = Array.isArray(value) ? value.slice(0, 1).map((item) => [0, item]) : Object.entries(value);
      for (const [key, child] of entries) next.push({ path: [...path, key], value: child });
    }
    level = next;
  }
  return out;
}
