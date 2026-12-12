import { describe, expect, it } from "vitest";
import { cargoCommandLine, lensActionFor, shellArg } from "./lensCommands";

describe("lens commands", () => {
  it("builds a cargo command line from a rust-analyzer runnable", () => {
    expect(
      cargoCommandLine({
        kind: "cargo",
        args: { cargoArgs: ["test", "--package", "app", "--lib"], executableArgs: ["tests::it_works", "--exact", "--nocapture"] },
      }),
    ).toBe("cargo test --package app --lib -- tests::it_works --exact --nocapture");
    expect(cargoCommandLine({ kind: "shell", args: { cargoArgs: ["x"] } })).toBeNull();
  });

  it("quotes what a shell would split or expand", () => {
    expect(shellArg("plain-arg")).toBe("plain-arg");
    expect(shellArg("two words")).toBe('"two words"');
    expect(shellArg('a"$b')).toBe('"a\\"\\$b"');
  });

  it("sends a server's own command back to it, maps the client ones it knows, and drops the rest", () => {
    const server = lensActionFor({ title: "tidy", command: "gopls.tidy", arguments: [] }, ["gopls.tidy"]);
    expect(server).toEqual({ kind: "server", command: { title: "tidy", command: "gopls.tidy", arguments: [] } });

    const run = lensActionFor(
      { title: "▶ Run", command: "rust-analyzer.runSingle", arguments: [{ label: "run app", kind: "cargo", args: { cargoArgs: ["run"], workspaceRoot: "/r" } }] },
      [],
    );
    expect(run).toEqual({ kind: "cargo", label: "run app", commandLine: "cargo run", cwd: "/r" });

    const refs = lensActionFor(
      { title: "2 implementations", command: "rust-analyzer.showReferences", arguments: ["file:///r/a.rs", { line: 1, character: 2 }, []] },
      [],
    );
    expect(refs?.kind).toBe("references");

    expect(lensActionFor({ title: "Debug", command: "rust-analyzer.debugSingle", arguments: [] }, [])).toBeNull();
    expect(lensActionFor(undefined, [])).toBeNull();
  });
});
