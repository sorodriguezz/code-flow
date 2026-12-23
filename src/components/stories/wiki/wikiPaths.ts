function decode(text: string): string {
  try {
    return decodeURIComponent(text.replace(/\+/g, " "));
  } catch {
    return text;
  }
}

/**
 * A wiki page's path out of whatever the user had on the clipboard.
 *
 * People copy the address bar, not the path, and Azure writes that address two different ways:
 *
 * - `…/_wiki/wikis/My.wiki?pagePath=%2FGuías` — the query form, which carries the path outright.
 * - `…/_wiki/wikis/My.wiki/12345/Guías` — the friendly form, and the one that used to come out
 *   wrong. That `12345` is the page's **id**, not a folder: the path is `/Guías`, and sending
 *   `/12345/Guías` gets a 404 naming a page nobody was looking for.
 *
 * Anything that is not a wiki URL is passed through as typed — a path is what this field is for,
 * and silently reshaping one would be worse than refusing it.
 *
 * One thing is deliberately *not* undone: Azure spells a space in the friendly form as `-`, and a
 * page whose name really does contain a hyphen spells that `-` too. Turning them all back into
 * spaces would break the second case as surely as leaving them breaks the first, so the segments
 * come back as they were written and the field stays editable. Pages without spaces in their names
 * — the ordinary case — land exactly right.
 */
export function wikiPathFrom(input: string): string {
  const raw = input.trim();
  if (!raw) return "";

  const query = raw.indexOf("pagePath=");
  if (query !== -1) return decode(raw.slice(query + "pagePath=".length).split("&")[0]);

  // `/_wiki/wikis/` is the marker, on dev.azure.com and on the older `{org}.visualstudio.com` alike.
  const wikis = raw.split(/\/_wiki\/wikis\//i)[1];
  if (wikis === undefined) return raw;

  const segments = wikis.split("?")[0].split("#")[0].split("/").filter(Boolean);
  // [0] is the wiki itself; a page id follows it when the URL names one page rather than the wiki.
  const rest = /^\d+$/.test(segments[1] ?? "") ? segments.slice(2) : segments.slice(1);
  return rest.length > 0 ? `/${rest.map(decode).join("/")}` : "";
}

/**
 * The key two wiki paths are *the same page* under.
 *
 * The paragraph above `wikiPathFrom` is why this exists: the address bar spells a space `-`, the
 * REST API wants the space, and neither spelling can be turned into the other without guessing. So
 * nothing is rewritten — this key only decides whether a page the wiki *itself just listed* is the
 * one that was asked for, and the real path is then taken from that listing rather than invented
 * here.
 *
 * Accents are composed because a path copied on macOS arrives decomposed (`e` + U+0301) where the
 * wiki holds it composed: the same word to everyone except a byte comparison, and a second way for
 * this field to 404 on a path that looks right on screen.
 */
export function wikiPathKey(path: string): string {
  return path
    .normalize("NFC")
    .replace(/-/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\/+$/, "")
    .toLocaleLowerCase();
}
