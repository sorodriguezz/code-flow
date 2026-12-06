/**
 * «Herramientas»: what a tool says about itself beyond its name — the paragraph in its header, the
 * line of help over its input and its output, the example «Cargar ejemplo» loads, and the guide
 * folded under it.
 *
 * Apart from `catalog.ts` on purpose: the command palette and Codi import the catalog to *list* the
 * tools, and none of this is needed to list them.
 *
 * Every part is optional, and so is the entry. A tool with nothing here keeps its catalog
 * description, the generic hints and no guide — and a guide is only written where choosing between
 * the tool's options is the hard part (which hash, which UUID), never as decoration.
 *
 * An example is a patch over the tool's session fields (`useToolField`), which is all a tool's state
 * is; that is why the header can load one into a tool it knows nothing else about.
 */
import type { TranslationKey } from "../i18n/translations";

/** A translation key, or text that reads the same in every language (`SHA-256`, `4.5:1`). */
export type GuideCell = TranslationKey | { text: string };

export interface ToolGuide {
  title: TranslationKey;
  columns: TranslationKey[];
  rows: GuideCell[][];
}

/** The fields to set, or a way to make them — a JWT example is signed when it is asked for. */
export type ToolExample = Record<string, unknown> | (() => Promise<Record<string, unknown>>);

export interface ToolHelp {
  /** What the tool is for, in a sentence or two. The catalog's description when absent. */
  about?: TranslationKey;
  /** Over the tool's editable panes. */
  inputHint?: TranslationKey;
  /** Over its read-only ones. */
  outputHint?: TranslationKey;
  example?: ToolExample;
  guide?: ToolGuide;
}

const lit = (text: string): GuideCell => ({ text });

/** A two-way tool's example: plain text, to encode. */
const toEncode = (input: string): Record<string, unknown> => ({ input, direction: "encode" });

const COL_USE: TranslationKey = "toolbox.guide.col.use";
const COL_NOTE: TranslationKey = "toolbox.guide.col.note";
const WHICH: TranslationKey = "toolbox.guide.which";

export const TOOL_HELP: Record<string, ToolHelp> = {
  // ── Codificar ────────────────────────────────────────────────────────────────────────────────
  base64: {
    about: "toolbox.tool.base64.about",
    inputHint: "toolbox.tool.base64.in",
    outputHint: "toolbox.tool.base64.out",
    example: { mode: "text", ...toEncode("Hola, mundo — texto de ejemplo ✓") },
    guide: {
      title: WHICH,
      columns: ["toolbox.guide.col.variant", COL_USE, COL_NOTE],
      rows: [
        ["toolbox.guide.base64.standard", "toolbox.guide.base64.standard.use", "toolbox.guide.base64.standard.note"],
        [lit("Base64URL"), "toolbox.guide.base64.url.use", "toolbox.guide.base64.url.note"],
        [lit("Data URI"), "toolbox.guide.base64.dataUri.use", "toolbox.guide.base64.dataUri.note"],
      ],
    },
  },
  url: {
    about: "toolbox.tool.url.about",
    inputHint: "toolbox.tool.url.in",
    outputHint: "toolbox.tool.url.out",
    example: toEncode("https://example.com/buscar?q=año nuevo&tag=c#"),
    guide: {
      title: WHICH,
      columns: ["toolbox.guide.col.option", COL_USE, COL_NOTE],
      rows: [
        ["toolbox.guide.url.component", "toolbox.guide.url.component.use", "toolbox.guide.url.component.note"],
        ["toolbox.guide.url.full", "toolbox.guide.url.full.use", "toolbox.guide.url.full.note"],
        ["toolbox.url.plus", "toolbox.guide.url.plus.use", "toolbox.guide.url.plus.note"],
      ],
    },
  },
  html: { example: toEncode('<a href="/x?a=1&b=2">Ñandú «café»</a>') },
  unicode: { example: toEncode("Año 2026 — ¡listo! 🚀") },
  hex: { example: toEncode("Hola ñ") },
  binary: { example: toEncode("Hola") },
  punycode: { example: toEncode("mañana.example") },
  qp: { example: toEncode("Información de prueba: año 2026 = ✓") },
  gzip: { example: toEncode('{"hello":"world","items":[1,2,3,4,5,6,7,8,9,10]}') },
  base32: { example: toEncode("Hola, mundo") },
  base58: { example: toEncode("Hola, mundo") },

  // ── JWT ──────────────────────────────────────────────────────────────────────────────────────
  jwt: {
    about: "toolbox.tool.jwt.about",
    inputHint: "toolbox.tool.jwt.in",
    outputHint: "toolbox.tool.jwt.out",
    // Signed on demand rather than written down: a stored token would carry a date that only ever
    // gets older. Loaded lazily so listing the help does not pull the JWT code in with it.
    example: async () => {
      const { generateExample } = await import("./jwt");
      const { token, key } = await generateExample("HS256");
      return { token, key, b64Secret: false };
    },
    guide: {
      title: "toolbox.guide.jwt.title",
      columns: ["toolbox.guide.col.field", "toolbox.guide.col.means", COL_NOTE],
      rows: [
        [lit("alg"), "toolbox.guide.jwt.alg", "toolbox.guide.jwt.alg.note"],
        [lit("exp"), "toolbox.guide.jwt.exp", "toolbox.guide.jwt.exp.note"],
        [lit("iat · nbf"), "toolbox.guide.jwt.iat", "toolbox.guide.jwt.iat.note"],
        [lit("iss · aud · sub"), "toolbox.guide.jwt.iss", "toolbox.guide.jwt.iss.note"],
      ],
    },
  },

  // ── Formatear y convertir ────────────────────────────────────────────────────────────────────
  json: {
    about: "toolbox.tool.json.about",
    inputHint: "toolbox.tool.json.in",
    outputHint: "toolbox.tool.json.out",
    example: { input: '{"id":42,"name":"Ana","active":true,"tags":["a","b"],"address":{"city":"Santiago","zip":"8320000"}}' },
  },
  convert: { example: { input: '{"servicio":"api","puerto":8080,"etiquetas":["web","interno"]}', from: "json", to: "yaml" } },
  xml: { example: { input: '<pedido id="42"><cliente>Ana</cliente><items><item sku="A1" cantidad="2"/></items></pedido>' } },
  csv: { example: toEncode('id;nombre;activo\n1;Ana;true\n2;"Pérez; Juan";false') },
  jsonpath: { example: { input: '{"items":[{"id":1,"price":8},{"id":2,"price":15}]}', path: "$..id" } },
  sql: { example: { input: "select id, name from users where active = true order by name" } },
  "json-code": { example: { input: '{"id": 1, "name": "Ana", "tags": ["a"]}' } },
  query: {
    about: "toolbox.tool.query.about",
    inputHint: "toolbox.tool.query.in",
    outputHint: "toolbox.tool.query.out",
    example: toEncode("https://example.com/?q=café&page=2&tag=a&tag=b&filter[status]=open"),
  },
  curl: { example: { input: "curl -X POST https://api.example.com/items \\\n  -H 'Content-Type: application/json' \\\n  -d '{\"name\":\"demo\"}'" } },
  "json-diff": {
    example: { left: '{"id":1,"name":"Ana","tags":["a"]}', right: '{"id":1,"name":"Ana María","tags":["a","b"],"active":true}' },
  },
  "json-schema": {
    example: {
      schema: `{
  "type": "object",
  "required": ["id", "email"],
  "properties": {
    "id": { "type": "integer" },
    "email": { "type": "string", "format": "email" },
    "roles": { "type": "array", "items": { "enum": ["admin", "user"] } }
  }
}`,
      document: `{
  "id": "7",
  "email": "ana@example.com",
  "roles": ["admin", "invitado"]
}`,
    },
  },
  env: { example: toEncode('# Base de datos\nDB_HOST=localhost\nDB_PORT=5432\nexport API_KEY="abc 123"') },

  // ── Texto ────────────────────────────────────────────────────────────────────────────────────
  diff: {
    about: "toolbox.tool.diff.about",
    example: {
      left: "nombre: servicio-api\nversión: 1.4.0\npuerto: 8080\nréplicas: 2\n",
      right: "nombre: servicio-api\nversión: 1.5.0\npuerto: 8080\nréplicas: 3\nregión: sur\n",
    },
  },
  case: {
    about: "toolbox.tool.case.about",
    inputHint: "toolbox.tool.case.in",
    example: { input: "getUserById\nuser_name\nHTTP server error" },
    guide: {
      title: WHICH,
      columns: ["toolbox.guide.col.style", "toolbox.guide.col.where"],
      rows: [
        [lit("camelCase"), "toolbox.guide.case.camel"],
        [lit("PascalCase"), "toolbox.guide.case.pascal"],
        [lit("snake_case"), "toolbox.guide.case.snake"],
        [lit("CONSTANT_CASE"), "toolbox.guide.case.constant"],
        [lit("kebab-case"), "toolbox.guide.case.kebab"],
      ],
    },
  },
  count: { example: { input: "El veloz murciélago hindú comía feliz cardillo y kiwi.\nLa cigüeña tocaba el saxofón detrás del palenque de paja." } },
  lines: { example: { input: "pera\nmanzana\n  uva\npera\n\nkiwi" } },
  escape: { example: toEncode('Dijo "hola"\n\tC:\\ruta\\archivo — it\'s ok') },
  slug: { example: { input: "Árbol de decisión: ¿qué hacemos en 2026?" } },
  inspect: { example: { input: "texto​con espacios raros﻿" } },
  regex: {
    about: "toolbox.tool.regex.about",
    inputHint: "toolbox.tool.regex.in",
    example: {
      pattern: "(?<user>[\\w.+-]+)@(?<domain>[\\w-]+(?:\\.[\\w-]+)+)",
      flags: "g",
      text: "Escribe a ana@example.com o a soporte@example.org.\nNo es correo: arroba@",
      view: "matches",
    },
  },

  // ── Generadores ──────────────────────────────────────────────────────────────────────────────
  uuid: {
    about: "toolbox.tool.uuid.about",
    outputHint: "toolbox.tool.uuid.out",
    // A UUID v7, so «Revisar un identificador» has a version and a date to show.
    example: { inspect: "018f6b1c-7c3a-7d2e-9a4b-3f2e1d0c5b6a" },
    guide: {
      title: WHICH,
      columns: ["toolbox.guide.col.type", "toolbox.guide.col.chars", COL_USE, COL_NOTE],
      rows: [
        [lit("UUID v4"), lit("36"), "toolbox.guide.uuid.v4.use", "toolbox.guide.uuid.v4.note"],
        [lit("UUID v7"), lit("36"), "toolbox.guide.uuid.v7.use", "toolbox.guide.uuid.v7.note"],
        [lit("ULID"), lit("26"), "toolbox.guide.uuid.ulid.use", "toolbox.guide.uuid.ulid.note"],
        [lit("nanoid"), lit("21"), "toolbox.guide.uuid.nanoid.use", "toolbox.guide.uuid.nanoid.note"],
      ],
    },
  },
  password: {
    about: "toolbox.tool.password.about",
    outputHint: "toolbox.tool.password.out",
    guide: {
      title: WHICH,
      columns: ["toolbox.guide.col.type", COL_USE, COL_NOTE],
      rows: [
        ["toolbox.password.password", "toolbox.guide.password.password.use", "toolbox.guide.password.password.note"],
        ["toolbox.password.passphrase", "toolbox.guide.password.passphrase.use", "toolbox.guide.password.passphrase.note"],
        ["toolbox.password.random", "toolbox.guide.password.random.use", "toolbox.guide.password.random.note"],
      ],
    },
  },
  hash: {
    about: "toolbox.tool.hash.about",
    inputHint: "toolbox.tool.hash.in",
    example: { mode: "text", input: "Hola, esta es una prueba de hashing.", compare: "" },
    guide: {
      title: WHICH,
      columns: ["toolbox.guide.col.algorithm", "toolbox.guide.col.size", COL_USE, COL_NOTE],
      rows: [
        [lit("MD5"), lit("128 bits"), "toolbox.hash.alg.md5.use", "toolbox.hash.alg.md5.note"],
        [lit("SHA-1"), lit("160 bits"), "toolbox.hash.alg.sha1.use", "toolbox.hash.alg.sha1.note"],
        [lit("SHA-256"), lit("256 bits"), "toolbox.hash.alg.sha256.use", "toolbox.hash.alg.sha256.note"],
        [lit("SHA-384"), lit("384 bits"), "toolbox.hash.alg.sha384.use", "toolbox.hash.alg.sha384.note"],
        [lit("SHA-512"), lit("512 bits"), "toolbox.hash.alg.sha512.use", "toolbox.hash.alg.sha512.note"],
        [lit("CRC32"), lit("32 bits"), "toolbox.hash.alg.crc32.use", "toolbox.hash.alg.crc32.note"],
      ],
    },
  },
  hmac: { example: { input: '{"evento":"pago.creado","id":42}', key: "secreto-de-ejemplo", keyFormat: "text" } },
  rut: { example: { input: "12.345.678-5\n76086428-5\n11111111" } },
  "id-decode": { example: { input: "507f1f77bcf86cd799439011" } },

  // ── Tiempo ───────────────────────────────────────────────────────────────────────────────────
  timestamp: {
    about: "toolbox.tool.timestamp.about",
    example: { input: "1767225600", unit: "auto" },
    guide: {
      title: "toolbox.guide.timestamp.title",
      columns: ["toolbox.guide.col.unit", "toolbox.guide.col.digits", "toolbox.guide.col.where"],
      rows: [
        ["toolbox.guide.timestamp.s", lit("10"), "toolbox.guide.timestamp.s.where"],
        ["toolbox.guide.timestamp.ms", lit("13"), "toolbox.guide.timestamp.ms.where"],
        ["toolbox.guide.timestamp.us", lit("16"), "toolbox.guide.timestamp.us.where"],
        ["toolbox.guide.timestamp.ns", lit("19"), "toolbox.guide.timestamp.ns.where"],
      ],
    },
  },
  cron: {
    about: "toolbox.tool.cron.about",
    example: { expr: "*/15 9-17 * * 1-5" },
    guide: {
      title: "toolbox.guide.cron.title",
      columns: ["toolbox.guide.col.field", "toolbox.guide.col.values", "toolbox.guide.col.example"],
      rows: [
        ["toolbox.guide.cron.minute", lit("0–59"), "toolbox.guide.cron.minute.example"],
        ["toolbox.guide.cron.hour", lit("0–23"), "toolbox.guide.cron.hour.example"],
        ["toolbox.guide.cron.dom", lit("1–31"), "toolbox.guide.cron.dom.example"],
        ["toolbox.guide.cron.month", lit("1–12 · JAN–DEC"), "toolbox.guide.cron.month.example"],
        ["toolbox.guide.cron.dow", lit("0–7 · SUN–SAT"), "toolbox.guide.cron.dow.example"],
      ],
    },
  },
  duration: { example: { input: "P1Y2M10DT2H30M" } },

  // ── Red y web ────────────────────────────────────────────────────────────────────────────────
  "url-parse": {
    about: "toolbox.tool.url-parse.about",
    inputHint: "toolbox.tool.url-parse.in",
    example: { input: "https://usuario:clave@api.example.com:8443/v1/items/42?expand=owner&tag=a&tag=b#detalle" },
  },
  cidr: { example: { input: "192.168.10.37/22" } },
  color: {
    about: "toolbox.tool.color.about",
    example: { input: "#3b82f6", bg: "#ffffff" },
    guide: {
      title: "toolbox.guide.color.title",
      columns: ["toolbox.guide.col.level", "toolbox.guide.col.minimum", COL_USE],
      rows: [
        ["toolbox.color.aaNormal", lit("4.5:1"), "toolbox.guide.color.aaNormal"],
        ["toolbox.color.aaLarge", lit("3:1"), "toolbox.guide.color.aaLarge"],
        ["toolbox.color.aaaNormal", lit("7:1"), "toolbox.guide.color.aaaNormal"],
        ["toolbox.color.aaaLarge", lit("4.5:1"), "toolbox.guide.color.aaaLarge"],
      ],
    },
  },

  // ── Números ──────────────────────────────────────────────────────────────────────────────────
  base: {
    about: "toolbox.tool.base.about",
    example: { input: "255", from: "10" },
  },

  // ── Certificados y cifrado ───────────────────────────────────────────────────────────────────
  totp: { example: { secret: "JBSWY3DPEHPK3PXP" } },
};

export function toolHelp(id: string): ToolHelp {
  return TOOL_HELP[id] ?? {};
}

/** The fields of a tool's example, made if they have to be. */
export async function resolveExample(example: ToolExample): Promise<Record<string, unknown>> {
  return typeof example === "function" ? example() : example;
}
