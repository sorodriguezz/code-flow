import { wikiPathFrom } from "../wiki/wikiPaths";

/** What was put in the box of a new set, told from its shape alone. */
export type Pasted = "empty" | "text" | "page" | "wiki" | "item";

/** An item of a board by its address: Azure, Jira, monday, GitHub, GitLab and Linear. */
const ITEM = [
  /\/_workitems\/edit\/\d+/i,
  /\/browse\/[a-z][a-z0-9_]*-\d+/i,
  /\/boards\/\d+\/(?:views\/\d+\/)?pulses\/\d+/i,
  /\/(?:-\/)?issues\/\d+/i,
  /linear\.app\/[^/]+\/issue\/[a-z][a-z0-9]*-\d+/i,
];

export function sniff(text: string): Pasted {
  const said = text.trim();
  if (!said) return "empty";
  // One address and nothing else: a text that opens with a link is a text.
  if (!/^https?:\/\/\S+$/i.test(said)) return "text";
  if (/\/_wiki\/wikis\//i.test(said)) return "wiki";
  return ITEM.some((shape) => shape.test(said)) ? "item" : "page";
}

/** The organisation, project, wiki and page an Azure wiki address names. */
export function readWikiUrl(url: string): { org: string; project: string; wiki: string; path: string } | null {
  try {
    const { hostname, pathname } = new URL(url.trim());
    const parts = pathname.split("/").filter(Boolean).map(decodeURIComponent);
    const legacy = /^([^.]+)\.visualstudio\.com$/i.exec(hostname);
    if (!legacy && hostname.toLowerCase() !== "dev.azure.com") return null;
    const org = legacy ? legacy[1] : parts.shift();
    if (legacy && parts[0]?.toLowerCase() === "defaultcollection") parts.shift();
    const [project, marker, wikis, wiki] = parts;
    if (!org || !project || marker?.toLowerCase() !== "_wiki" || wikis?.toLowerCase() !== "wikis" || !wiki) return null;
    return { org, project, wiki, path: wikiPathFrom(url) };
  } catch {
    return null;
  }
}
