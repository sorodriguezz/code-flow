import type { LspCommand } from "./codeActions";

/**
 * What a code lens from a server can do here — or `null`, and then the lens is not drawn.
 *
 * A lens names a command, and the command belongs to one of two parties. Some are the *server's*,
 * listed in its `executeCommandProvider` (gopls' "run go mod tidy"): those go back to it as
 * `workspace/executeCommand`. Others are the *client's*, which in VS Code an extension implements
 * (rust-analyzer's "▶ Run", "3 implementations"): those are mapped here to what this editor already
 * has — a terminal, Monaco's references peek. Anything else would draw a link that does nothing when
 * pressed, which is worse than no lens.
 */
export type LensAction =
  | { kind: "server"; command: LspCommand }
  | { kind: "cargo"; label: string; commandLine: string; cwd: string | null }
  | { kind: "references"; uri: string; position: { line: number; character: number }; locations: { uri: string; range: unknown }[] };

/** rust-analyzer's `Runnable` — what its Run lens carries. */
interface Runnable {
  label?: string;
  kind?: string;
  args?: {
    cargoArgs?: string[];
    executableArgs?: string[];
    workspaceRoot?: string;
    cwd?: string;
    overrideCargo?: string | null;
  };
}

/** One argument as a shell will read it back: bare when it is plainly safe, double-quoted otherwise. */
export function shellArg(arg: string): string {
  return /^[A-Za-z0-9_\-./:=@+,]+$/.test(arg) ? arg : `"${arg.replace(/(["\\$`])/g, "\\$1")}"`;
}

/** `cargo test --package app -- tests::it_works --exact`, from a runnable. `null` when it is not a
 *  cargo runnable (rust-analyzer also has `shell` ones, which this does not run). */
export function cargoCommandLine(runnable: Runnable | undefined): string | null {
  if (!runnable || (runnable.kind && runnable.kind !== "cargo") || !runnable.args?.cargoArgs?.length) return null;
  const cargo = runnable.args.overrideCargo || "cargo";
  const parts = [cargo, ...runnable.args.cargoArgs.map(shellArg)];
  const tail = runnable.args.executableArgs ?? [];
  if (tail.length > 0) parts.push("--", ...tail.map(shellArg));
  return parts.join(" ");
}

export function lensActionFor(command: LspCommand | undefined, serverCommands: readonly string[]): LensAction | null {
  if (!command?.command) return null;
  if (serverCommands.includes(command.command)) return { kind: "server", command };
  switch (command.command) {
    case "rust-analyzer.runSingle": {
      const runnable = command.arguments?.[0] as Runnable | undefined;
      const commandLine = cargoCommandLine(runnable);
      if (!commandLine) return null;
      return {
        kind: "cargo",
        label: runnable?.label ?? commandLine,
        commandLine,
        cwd: runnable?.args?.cwd ?? runnable?.args?.workspaceRoot ?? null,
      };
    }
    case "rust-analyzer.showReferences":
    case "editor.action.showReferences": {
      const [uri, position, locations] = (command.arguments ?? []) as [unknown, unknown, unknown];
      if (typeof uri !== "string" || !position || !Array.isArray(locations)) return null;
      return {
        kind: "references",
        uri,
        position: position as { line: number; character: number },
        locations: locations as { uri: string; range: unknown }[],
      };
    }
    default:
      return null;
  }
}
