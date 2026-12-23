/** The file a response is saved as: the name the server gave it, or one made from its address and type. */
import type { ApiResponse } from "../../types/api";

const EXTENSION_BY_MIME: Record<string, string> = {
  "application/pdf": "pdf",
  "application/zip": "zip",
  "application/x-zip-compressed": "zip",
  "application/gzip": "gz",
  "application/x-tar": "tar",
  "application/x-7z-compressed": "7z",
  "application/json": "json",
  "application/xml": "xml",
  "application/javascript": "js",
  "application/x-ndjson": "ndjson",
  "application/yaml": "yaml",
  "application/rtf": "rtf",
  "application/epub+zip": "epub",
  "application/msword": "doc",
  "application/vnd.ms-excel": "xls",
  "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "application/vnd.oasis.opendocument.text": "odt",
  "application/vnd.oasis.opendocument.spreadsheet": "ods",
  "application/vnd.apache.parquet": "parquet",
  "application/wasm": "wasm",
  "font/woff": "woff",
  "font/woff2": "woff2",
  "font/ttf": "ttf",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/svg+xml": "svg",
  "image/bmp": "bmp",
  "image/tiff": "tiff",
  "image/avif": "avif",
  "image/heic": "heic",
  "image/x-icon": "ico",
  "image/vnd.microsoft.icon": "ico",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/ogg": "ogg",
  "audio/mp4": "m4a",
  "audio/flac": "flac",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
  "text/html": "html",
  "text/css": "css",
  "text/csv": "csv",
  "text/xml": "xml",
  "text/yaml": "yaml",
  "text/markdown": "md",
  "text/javascript": "js",
  "text/plain": "txt",
};

function headerOf(response: Pick<ApiResponse, "headers">, name: string): string {
  return response.headers.find(([key]) => key.toLowerCase() === name)?.[1] ?? "";
}

export function extensionFor(contentType: string, binary: boolean): string {
  const mime = contentType.split(";")[0].trim().toLowerCase();
  const known = EXTENSION_BY_MIME[mime];
  if (known) return known;
  if (mime.endsWith("+json")) return "json";
  if (mime.endsWith("+xml")) return "xml";
  return binary ? "bin" : "txt";
}

/** A name with nothing in it that a file system reads as something else. It came from a server. */
function safeName(name: string): string {
  return name
    .split(/[\\/]/)
    .pop()!
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .slice(0, 150);
}

/** `Content-Disposition`'s name: the encoded form first, which is the one that carries accents. */
function dispositionName(value: string): string {
  const encoded = /filename\*\s*=\s*([\w-]*)'[^']*'([^;]+)/i.exec(value);
  if (encoded) {
    try {
      return decodeURIComponent(encoded[2].trim().replace(/^"|"$/g, ""));
    } catch {
      // Not UTF-8, or not encoded at all: the plain one below says the same.
    }
  }
  const plain = /filename\s*=\s*("(?:[^"\\]|\\.)*"|[^;]+)/i.exec(value);
  if (!plain) return "";
  const raw = plain[1].trim();
  return raw.startsWith('"') ? raw.slice(1, -1).replace(/\\(.)/g, "$1") : raw;
}

export function responseFileName(response: Pick<ApiResponse, "headers" | "body_base64" | "sent">): string {
  const binary = isBinary(response);
  const extension = extensionFor(headerOf(response, "content-type"), binary);
  const given = safeName(dispositionName(headerOf(response, "content-disposition")));
  if (given) return /\.[A-Za-z0-9]{1,8}$/.test(given) ? given : `${given}.${extension}`;

  let last = "";
  try {
    last = safeName(decodeURIComponent(new URL(response.sent.url).pathname.split("/").filter(Boolean).pop() ?? ""));
  } catch {
    // An address that does not parse has no last segment; the generic name is the point.
  }
  if (!last) return `response.${extension}`;
  return /\.[A-Za-z][A-Za-z0-9]{0,7}$/.test(last) ? last : `${last}.${extension}`;
}

export function isBinary(response: Pick<ApiResponse, "body_base64">): boolean {
  return response.body_base64 !== null && response.body_base64 !== "";
}

/** What «Guardar y abrir» is offered for. The same list the backend enforces: something the system
 *  would run instead of show is only ever saved. */
const DOCUMENTS = new Set(
  "pdf png jpg jpeg gif webp bmp tif tiff ico heic avif csv txt xlsx docx pptx odt ods odp rtf epub mp3 wav ogg m4a flac mp4 mov webm".split(" "),
);
export function opensAsDocument(name: string): boolean {
  return DOCUMENTS.has(name.split(".").pop()?.toLowerCase() ?? "");
}
