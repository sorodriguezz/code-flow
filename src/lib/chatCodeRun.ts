/**
 * The ▶ on a chat code block: which blocks get it, what of the block is typed into the terminal,
 * and in which repository.
 *
 * The block is run in the repository's own terminal (`terminalStore.sendText`), visibly — typed at
 * the prompt line by line, the way the user would paste it — never in a hidden process.
 */

/** Fence labels of a shell the dock's terminal can take as typed. */
const SHELL_LABELS = new Set(["bash", "sh", "zsh", "shell", "shellscript", "console", "terminal", "fish", "powershell", "pwsh", "ps1", "ps", "cmd", "bat", "batch"]);

export function isRunnableFence(label: string | null): boolean {
  return !!label && SHELL_LABELS.has(label.toLowerCase());
}

/**
 * What of the block is a command. A `console` block is a transcript — `$ cmd` lines with the
 * output under them — so only its prompt lines run. Any other shell block runs whole, minus a
 * `$ ` the model put in front of *every* command (pasted as is, `$` is not a command).
 */
export function commandsOf(label: string, source: string): string {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const prompt = /^\s*[$%>]\s/;
  if (label.toLowerCase() === "console" || label.toLowerCase() === "terminal") {
    const commands = lines.filter((line) => prompt.test(line)).map((line) => line.replace(prompt, ""));
    if (commands.length > 0) return commands.join("\n");
  }
  const filled = lines.filter((line) => line.trim() !== "");
  if (filled.length > 0 && filled.every((line) => /^\s*\$\s/.test(line))) {
    return lines.map((line) => line.replace(/^\s*\$\s/, "")).join("\n").trim();
  }
  return source.trim();
}

export interface RunRepo {
  id: string;
  name: string;
  path: string;
}

function baseName(path: string): string {
  return path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? path;
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Where in `text` the repository is named last, or -1. By its name and by its folder's name. */
function lastMention(text: string, repo: RunRepo): number {
  let at = -1;
  for (const word of new Set([repo.name, baseName(repo.path)])) {
    if (word.length < 2) continue;
    const re = new RegExp(`(^|[^\\w-])${escape(word)}(?![\\w-])`, "gi");
    for (const m of text.matchAll(re)) at = Math.max(at, m.index + m[1].length);
  }
  return at;
}

/**
 * The repository a block belongs to, or `null` when the answer does not say and there is more than
 * one it could be — then the user picks, rather than a command running in the wrong folder.
 *
 * In order: the only candidate; the folder the block itself `cd`s into first; the repository the
 * text right before the block names last («desde la carpeta de api»); then `fallback`, which
 * is the repository a repository chat belongs to.
 */
export function pickRunRepo(candidates: readonly RunRepo[], code: string, context: string, fallback?: string | null): string | null {
  if (candidates.length === 1) return candidates[0].id;
  const first = code.split("\n").find((line) => line.trim() !== "")?.trim() ?? "";
  const cd = first.match(/^cd\s+["']?([^"'\s;&]+)/);
  if (cd) {
    const target = baseName(cd[1]).toLowerCase();
    const hit = candidates.find((repo) => repo.name.toLowerCase() === target || baseName(repo.path).toLowerCase() === target);
    if (hit) return hit.id;
  }
  let best: { id: string; at: number } | null = null;
  for (const repo of candidates) {
    const at = lastMention(context, repo);
    if (at >= 0 && (!best || at > best.at)) best = { id: repo.id, at };
  }
  if (best) return best.id;
  if (fallback && (candidates.length === 0 || candidates.some((repo) => repo.id === fallback))) return fallback;
  return null;
}
