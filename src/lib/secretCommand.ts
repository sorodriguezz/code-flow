/**
 * What the box that asks for a secret says about the command that will get it: where it goes, and
 * whether it leaves the value in a file. Read from the text, so it only claims what the text shows —
 * a script decides its own destination, and then the answer is that nobody can tell.
 */

export interface SecretDestination {
  /** The servers the command names. Empty when it names none. */
  hosts: string[];
  /** The command is one plain request to them: nothing else in it could send the value elsewhere. */
  sure: boolean;
}

const URL_HOST = /\b[a-z][a-z0-9+.-]*:\/\/(?:[^\s/@'"]*@)?(\[[^\]\s]+\]|[^\s/'":?#\\]+)/gi;
/** Programs that send what they are given to the address on their own command line, and nowhere else. */
const CLIENTS = new Set(["curl", "wget", "http", "https", "xh"]);
const SHELLS = new Set(["ssh", "scp", "sftp", "ssh-copy-id"]);
/** Another command, a substitution or an expansion this reading does not follow. */
const COMPOUND = /[|;&`\n]|\$\(|<\(|\beval\b/;

/** The command without what is inside quotes, so an `&` of a query string is not a second command. */
function bare(command: string): string {
  return command.replace(/\\\n/g, " ").replace(/'[^']*'/g, "''").replace(/"(?:\\.|[^"\\])*"/g, (text) => (/\$\(|`/.test(text) ? "$(" : '""'));
}

export function secretDestination(command: string): SecretDestination {
  const line = command.trim().replace(/\\\n/g, " ");
  const program = (line.split(/\s+/)[0] ?? "").split("/").pop() ?? "";
  const hosts = new Set<string>();
  for (const match of line.matchAll(URL_HOST)) hosts.add(match[1].toLowerCase());
  if (SHELLS.has(program)) {
    const target = line.match(/(?:^|\s)[\w.-]+@([\w.-]+)/);
    if (target) hosts.add(target[1].toLowerCase());
  }
  // A host behind a variable is not one the text shows.
  const named = [...hosts].filter((host) => !host.includes("$"));
  // `-L` follows a redirect wherever it points; `-K` and `--next` bring more than the line shows.
  const strays = /\s(?:-[a-zA-Z]*[LKx]|--location(?:-trusted)?|--config|--next|--proxy)\b/.test(bare(line));
  const sure = named.length > 0 && named.length === hosts.size && (CLIENTS.has(program) ? !strays : SHELLS.has(program)) && !COMPOUND.test(bare(line));
  return { hosts: named, sure };
}

/** Whether the command writes to a file, where the agent could read the value afterwards. */
export function writesFile(command: string): boolean {
  const line = bare(command).replace(/\d?>{1,2}\s*(?:\/dev\/null|&\d)/g, " ");
  return />/.test(line) || /(?:^|[\s|;&])(?:tee|dd|install|cp)\s/.test(line) || /\bsed\s+(?:-\S+\s+)*-i/.test(line);
}
