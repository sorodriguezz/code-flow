import { describe, expect, it } from "vitest";
import {
  EMPTY_SPEC,
  JsonError,
  REDACTED,
  authOf,
  headersOf,
  isSecretName,
  joinCommandLine,
  keepSecretMarks,
  parseLenientJson,
  parsePairs,
  readPasted,
  specsFromJson,
  specsToJson,
  splitCommandLine,
  unixWords,
  transportOfUrl,
} from "./mcpConfig";

describe("splitCommandLine", () => {
  it("splits like a shell and keeps quoted arguments whole", () => {
    expect(splitCommandLine(`npx -y "@acme/tickets mcp" --flag='a b'`)).toEqual(["npx", "-y", "@acme/tickets mcp", "--flag=a b"]);
  });

  it("drops the quotes and commas a pasted JSON array leaves behind", () => {
    expect(splitCommandLine(`npx "--yes", "--prefer-online", "fc-devs-mcp"`)).toEqual(["npx", "--yes", "--prefer-online", "fc-devs-mcp"]);
    expect(splitCommandLine(`npx --yes, --prefer-online, fc-devs-mcp`)).toEqual(["npx", "--yes", "--prefer-online", "fc-devs-mcp"]);
    expect(splitCommandLine(`["-y", "pkg"]`)).toEqual(["-y", "pkg"]);
  });

  it("round-trips through joinCommandLine", () => {
    const line = joinCommandLine("node", ["server.js", "--root", "/Users/me/My Docs", 'say "hi"']);
    expect(splitCommandLine(line)).toEqual(["node", "server.js", "--root", "/Users/me/My Docs", 'say "hi"']);
  });
});

describe("parsePairs", () => {
  it("reads KEY=value, KEY: \"value\", and a JSON object alike", () => {
    const lines = parsePairs(`IRIS_ENABLED: "false",\nMSSQL_ENABLED=true\nexport API_TOKEN='abc'\n# comment`);
    expect(lines).toEqual([
      { key: "IRIS_ENABLED", value: "false", secret: false },
      { key: "MSSQL_ENABLED", value: "true", secret: false },
      { key: "API_TOKEN", value: "abc", secret: true },
    ]);
    expect(parsePairs(`{"HOST": "10.0.0.1", "PORT": 1433}`)).toEqual([
      { key: "HOST", value: "10.0.0.1", secret: false },
      { key: "PORT", value: "1433", secret: false },
    ]);
  });

  it("keeps an equals sign inside the value", () => {
    expect(parsePairs(`CONN=Server=x;Database=y`)[0].value).toBe("Server=x;Database=y");
  });

  it("reads headers with their own syntax", () => {
    expect(parsePairs(`X-Api-Key: abc\nAccept: application/json`, "header").map((p) => [p.key, p.secret])).toEqual([
      ["X-Api-Key", true],
      ["Accept", false],
    ]);
  });
});

describe("isSecretName", () => {
  it("tells secrets from configuration by name", () => {
    for (const name of ["GITHUB_TOKEN", "API_KEY", "DB_PASSWORD", "AWS_SECRET_ACCESS_KEY", "Authorization", "STORAGE_SAS"]) expect(isSecretName(name)).toBe(true);
    for (const name of ["LOG_LEVEL", "IRIS_ENABLED", "MSSQL_HOSTNAME", "PORT", "BASE_URL"]) expect(isSecretName(name)).toBe(false);
  });
});

describe("parseLenientJson", () => {
  it("takes comments and trailing commas", () => {
    expect(parseLenientJson(`{ // a server\n "a": [1, 2,], /* x */ "b": true, }`)).toEqual({ a: [1, 2], b: true });
  });

  it("says on which line it failed", () => {
    try {
      parseLenientJson(`{\n  "args": ["-y"\n    "pkg"]\n}`);
      throw new Error("no error");
    } catch (error) {
      expect(error).toBeInstanceOf(JsonError);
      expect((error as JsonError).message).toBe("missingComma");
      expect((error as JsonError).line).toBe(3);
    }
  });
});

describe("specsFromJson", () => {
  it("reads Claude's, VS Code's and a bare entry", () => {
    const claude = specsFromJson(`{"mcpServers": {"tickets": {"command": "npx", "args": ["-y", "@acme/tickets"], "env": {"TICKETS_TOKEN": "t", "LOG_LEVEL": "info"}}}}`);
    expect(claude[0].name).toBe("tickets");
    expect(claude[0].commandLine).toBe("npx -y @acme/tickets");
    expect(claude[0].env.map((p) => p.secret)).toEqual([true, false]);
    const vscode = specsFromJson(`{"servers": {"docs": {"type": "http", "url": "https://x.dev/mcp", "headers": {"Authorization": "Bearer abc"}}}}`);
    expect(vscode[0]).toMatchObject({ name: "docs", transport: "http", auth: "token", token: "abc" });
    expect(specsFromJson(`"web": {"url": "https://x.dev/sse"}`)[0]).toMatchObject({ name: "web", transport: "sse" });
    expect(specsFromJson(`{"command": "uvx", "args": ["srv"]}`)[0].commandLine).toBe("uvx srv");
  });

  it("round-trips through specsToJson, stored secrets as •••", () => {
    const spec = { ...EMPTY_SPEC, name: "t", commandLine: "npx -y pkg", env: [{ key: "TOKEN", value: REDACTED, secret: true }] };
    const back = specsFromJson(specsToJson([spec]))[0];
    expect(back.commandLine).toBe("npx -y pkg");
    expect(back.env).toEqual([{ key: "TOKEN", value: REDACTED, secret: true }]);
  });
});

describe("readPasted", () => {
  it("knows a claude mcp add line", () => {
    const local = readPasted(`claude mcp add tickets -e TICKETS_TOKEN=abc -s user -- npx -y @acme/tickets`)!;
    expect(local.source).toBe("claude");
    expect(local.specs[0]).toMatchObject({ name: "tickets", transport: "stdio", commandLine: "npx -y @acme/tickets" });
    expect(local.specs[0].env[0]).toEqual({ key: "TICKETS_TOKEN", value: "abc", secret: true });
    const remote = readPasted(`claude mcp add --transport http docs https://x.dev/mcp --header "Authorization: Bearer k"`)!;
    expect(remote.specs[0]).toMatchObject({ name: "docs", transport: "http", url: "https://x.dev/mcp", auth: "token", token: "k" });
  });

  it("knows a URL, a .env and a command", () => {
    expect(readPasted("https://x.dev/mcp")!.specs[0]).toMatchObject({ transport: "http", url: "https://x.dev/mcp" });
    expect(readPasted("A=1\nB_TOKEN=2")!.env!.map((p) => p.key)).toEqual(["A", "B_TOKEN"]);
    expect(readPasted("npx -y pkg")!.specs[0].commandLine).toBe("npx -y pkg");
  });
});

describe("auth", () => {
  it("reads one bearer header as a token and writes it back", () => {
    const auth = authOf([{ key: "Authorization", value: "Bearer abc", secret: true }]);
    expect(auth).toEqual({ auth: "token", token: "abc", headers: [] });
    expect(headersOf({ ...EMPTY_SPEC, ...auth })).toEqual([{ key: "Authorization", value: "Bearer abc", secret: true }]);
    expect(headersOf({ ...EMPTY_SPEC, auth: "token", token: REDACTED })[0].value).toBe(REDACTED);
  });

  it("sees /sse as the old transport", () => {
    expect(transportOfUrl("https://x.dev/sse")).toBe("sse");
    expect(transportOfUrl("https://x.dev/mcp")).toBe("http");
  });
});

describe("keepSecretMarks", () => {
  it("keeps what the person chose for a pair that is still there", () => {
    const kept = keepSecretMarks([{ key: "HOST", value: "x", secret: false }, { key: "NEW", value: "y", secret: false }], [{ key: "HOST", value: "x", secret: true }]);
    expect(kept.map((p) => p.secret)).toEqual([true, false]);
  });
});

describe("unixWords", () => {
  it("runs a Windows launcher under its macOS and Linux name", () => {
    expect(unixWords(["npx.cmd", "-y", "pkg"])).toEqual(["npx", "-y", "pkg"]);
    expect(unixWords(["cmd", "/c", "npx", "-y", "pkg"])).toEqual(["npx", "-y", "pkg"]);
    expect(unixWords(["CMD.EXE", "/C", "uvx.exe", "srv"])).toEqual(["uvx", "srv"]);
  });
  it("leaves a native command or a path alone", () => {
    expect(unixWords(["npx", "-y"])).toBeNull();
    expect(unixWords(["./bin/run.cmd"])).toBeNull();
    expect(unixWords([])).toBeNull();
  });
});
