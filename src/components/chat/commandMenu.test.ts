import { describe, expect, it } from "vitest";
import { appCommandFor, cliEscape, commandsForSurface } from "./CommandMenu";
import { helpCommands, startWith } from "./ComposerCommandsHelp";

/**
 * What a typed line does when Enter is pressed.
 *
 * This function decides between "run something" and "send this to the model", and both mistakes are
 * bad in ways the user cannot undo: a message swallowed as a command is gone from the composer, and
 * a command sent as a message is a turn spent asking a model about a slash.
 */
describe("appCommandFor", () => {
  it("runs a bare command", () => {
    expect(appCommandFor("/compact")).toEqual({ id: "compact", args: "" });
    expect(appCommandFor("/new")).toEqual({ id: "new", args: "" });
  });

  it("hands everything after the name to a command that takes arguments", () => {
    expect(appCommandFor("/compact quédate con las rutas de archivo")).toEqual({
      id: "compact",
      args: "quédate con las rutas de archivo",
    });
  });

  it("carries a caveman level, and the bare command too", () => {
    // Both spellings have to reach the handler: bare means the default level, and the handler is
    // the only place that knows what the default is.
    expect(appCommandFor("/caveman")).toEqual({ id: "caveman", args: "" });
    expect(appCommandFor("/caveman ultra")).toEqual({ id: "caveman", args: "ultra" });
    expect(appCommandFor("/caveman wenyan-full")).toEqual({ id: "caveman", args: "wenyan-full" });
    // "off" is an argument like any other here — turning the mode off is the handler's business,
    // not the parser's.
    expect(appCommandFor("/caveman off")).toEqual({ id: "caveman", args: "off" });
  });

  it("treats arguments to a command that takes none as an ordinary message", () => {
    // `/new empezar de cero` must not silently run `/new` and drop the sentence. The safe reading
    // of an unrecognised shape is always "this is a message": the worst case is a model answering a
    // question about a slash command, rather than an action taken by surprise.
    expect(appCommandFor("/new empezar de cero")).toBeNull();
    expect(appCommandFor("/branch desde el turno 3")).toBeNull();
  });

  it("does not match a line that merely begins with the same letters", () => {
    expect(appCommandFor("/compactar")).toBeNull();
    expect(appCommandFor("/compacta esto")).toBeNull();
    expect(appCommandFor("/nuevo")).toBeNull();
  });

  it("leaves ordinary text alone, including text about commands", () => {
    expect(appCommandFor("qué hace /compact")).toBeNull();
    expect(appCommandFor("hola")).toBeNull();
    expect(appCommandFor("")).toBeNull();
    expect(appCommandFor("   ")).toBeNull();
    expect(appCommandFor("/")).toBeNull();
  });

  it("is not fooled by a pasted paragraph under the command", () => {
    // A command with a second line is a message *about* a command. Running it would swallow the
    // paragraph, which is the one thing here that loses the user's own words.
    expect(appCommandFor("/compact\ny aquí va el texto que pegué")).toBeNull();
  });

  it("ignores the case of the name but not of the arguments", () => {
    expect(appCommandFor("/COMPACT")).toEqual({ id: "compact", args: "" });
    // The steer is prose handed to a model — "Conserva los IDs" must survive as written.
    expect(appCommandFor("/Compact Conserva los IDs")).toEqual({
      id: "compact",
      args: "Conserva los IDs",
    });
  });

  it("tolerates the whitespace a real keystroke leaves behind", () => {
    expect(appCommandFor("  /compact  ")).toEqual({ id: "compact", args: "" });
    expect(appCommandFor("/compact    sé breve")).toEqual({ id: "compact", args: "sé breve" });
  });
});

describe("appCommandFor, per composer", () => {
  it("gives the panel its own /clear and /compact", () => {
    // `/compact` is the app's in the panel too, routed by engine: Claude's own inside its session,
    // the app's for the rest — before, on Codex or OpenCode it opened a terminal.
    expect(appCommandFor("/clear", "panel")).toEqual({ id: "clear", args: "" });
    expect(appCommandFor("/compact", "panel")).toEqual({ id: "compact", args: "" });
    expect(appCommandFor("/compact conserva las rutas", "panel")).toEqual({ id: "compact", args: "conserva las rutas" });
    expect(appCommandFor("/new", "panel")).toEqual({ id: "new", args: "" });
    expect(appCommandFor("/caveman", "panel")).toBeNull();
  });

  it("continues a chat in a new thread with /continue, carrying what the summary should keep", () => {
    expect(appCommandFor("/continue")).toEqual({ id: "continue", args: "" });
    expect(appCommandFor("/continue céntrate en el esquema")).toEqual({ id: "continue", args: "céntrate en el esquema" });
    // A repository conversation in the panel has its own way out (`/move`), not this one.
    expect(appCommandFor("/continue", "panel")).toBeNull();
  });

  it("moves a repository conversation to the chat workspace with /move, only from the panel", () => {
    expect(appCommandFor("/move", "panel")).toEqual({ id: "move", args: "" });
    // A sentence that starts with the word is a message, not a move.
    expect(appCommandFor("/move esto a otro lado", "panel")).toBeNull();
    // Nothing to move it to from the chat workspace itself — typed there, it goes to the CLI.
    expect(appCommandFor("/move", "chat")).toBeNull();
  });

  it("keeps the free chat's commands as they were", () => {
    expect(appCommandFor("/compact")).toEqual({ id: "compact", args: "" });
    // `/clear` is the app's here too: Claude's reset its session without the app knowing.
    expect(appCommandFor("/clear", "chat")).toEqual({ id: "clear", args: "" });
  });
});

describe("appCommandFor on the workspace chat", () => {
  it("offers the app's own commands, and not /move", () => {
    expect(appCommandFor("/new", "workspace")).toEqual({ id: "new", args: "" });
    expect(appCommandFor("/export", "workspace")).toEqual({ id: "export", args: "" });
    expect(appCommandFor("/clear", "workspace")).toEqual({ id: "clear", args: "" });
    expect(appCommandFor("/compact keep the paths", "workspace")).toEqual({ id: "compact", args: "keep the paths" });
    expect(appCommandFor("/branch", "workspace")).toEqual({ id: "branch", args: "" });
    expect(appCommandFor("/continue", "workspace")).toEqual({ id: "continue", args: "" });
    expect(appCommandFor("/move", "workspace")).toBeNull();
  });
});

describe("/mcp", () => {
  it("is the app's in the repository and workspace chats, with what follows it", () => {
    expect(appCommandFor("/mcp", "panel")).toEqual({ id: "mcp", args: "" });
    expect(appCommandFor("/mcp jira qué tengo abierto", "workspace")).toEqual({ id: "mcp", args: "jira qué tengo abierto" });
  });
  it("passes through in the Chat app, where the CLI's own commands are offered", () => {
    expect(appCommandFor("/mcp", "chat")).toBeNull();
  });
});

describe("collisions with the CLIs' own commands", () => {
  it("leaves every / to the CLI in the quick ask box, instead of swallowing it", () => {
    expect(appCommandFor("/new", "quick")).toBeNull();
    expect(appCommandFor("/compact", "quick")).toBeNull();
  });
  it("reaches a CLI command hidden by an app one with //name", () => {
    expect(cliEscape("//test unit")).toBe("/test unit");
    expect(cliEscape("  //review-pr 12")).toBe("/review-pr 12");
    expect(cliEscape("/test")).toBeNull();
    expect(cliEscape("// comentario")).toBeNull();
    expect(cliEscape("//a\nb")).toBeNull();
  });
});

describe("the «/» list", () => {
  it("lists each chat's own commands, and none in the quick ask box", () => {
    const panel = commandsForSurface("panel").map((c) => c.name);
    expect(panel).toContain("/goal");
    expect(panel).toContain("/mcp");
    expect(commandsForSurface("chat").map((c) => c.name)).toContain("/branch");
    expect(commandsForSurface("quick")).toEqual([]);
  });

  it("puts what is picked at the start of the box, keeping what was written after it", () => {
    expect(startWith("", "/goal ")).toEqual({ draft: "/goal ", caret: 6 });
    expect(startWith("arregla el build", "/goal ")).toEqual({ draft: "/goal arregla el build", caret: 6 });
    expect(startWith("  npm test", "!")).toEqual({ draft: "!npm test", caret: 1 });
    expect(startWith("algo", "/status")).toEqual({ draft: "/status algo", caret: 8 });
  });

  it("groups the commands by what they are for, every one of them, and searches names and descriptions", () => {
    const workspace = commandsForSurface("workspace");
    const describe = (command: { descriptionKey: string }) => command.descriptionKey;
    const all = helpCommands(workspace, "", describe);
    expect(all).toHaveLength(workspace.length);
    expect(all.map((row) => row.group)).toEqual([...all.map((row) => row.group)].sort((a, b) => a - b));
    expect(all.slice(0, 4).map((row) => row.command.name)).toEqual(["/new", "/export", "/branch", "/continue"]);
    expect(helpCommands(workspace, "comp", describe).map((row) => row.command.name)).toEqual(["/compact"]);
    expect(helpCommands(workspace, "cmddiff", describe).map((row) => row.command.name)).toEqual(["/diff"]);
    expect(helpCommands(workspace, "nada-asi", describe)).toEqual([]);
    expect(helpCommands([{ name: "/unknown" }], "", () => "").map((row) => row.group)).toEqual([3]);
  });
});
