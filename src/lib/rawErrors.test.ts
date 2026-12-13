import { describe, expect, it } from "vitest";
import { explainRaw, humanizeRaw } from "./rawErrors";

describe("humanizeRaw", () => {
  it("explains a branch held by another worktree", () => {
    const raw = "cannot set HEAD to reference 'refs/heads/main' as it is the current HEAD of a linked repository.";
    expect(humanizeRaw(raw, true)).toContain("La rama «main» está abierta en otro worktree");
  });
  it("explains a folder that is gone", () => {
    expect(humanizeRaw("failed to resolve path '/tmp/wt': No such file or directory", false)).toContain("/tmp/wt no longer exists");
  });
  it("leaves anything else alone", () => {
    expect(humanizeRaw("something odd", true)).toBe("something odd");
  });

  const cases: [raw: string, en: string][] = [
    [" ! [rejected]        main -> main (fetch first)\nerror: failed to push some refs to 'origin'", "Pull them first"],
    ["Updates were rejected because the tip of your current branch is behind (non-fast-forward)", "Pull them first"],
    ["CONFLICT (content): Merge conflict in src/a.ts\nAutomatic merge failed; fix conflicts and then commit the result.", "The changes conflict"],
    ["error: Your local changes to the following files would be overwritten by checkout:\n\ta.ts", "uncommitted changes"],
    ["fatal: not a git repository (or any of the parent directories): .git", "isn't a git repository"],
    ["could not find repository at '/Users/x/gone'", "isn't a git repository"],
    ["fatal: The current branch feat has no upstream branch.", "isn't linked to a remote branch"],
    ["fatal: No such remote 'upstream'", "«upstream» doesn't exist"],
    ["remote: Repository not found.\nfatal: repository 'https://github.com/a/b.git/' not found", "remote repository wasn't found"],
    ["fatal: unable to access 'https://github.com/a/b.git/': Could not resolve host: github.com", "couldn't be found"],
    ["getaddrinfo ENOTFOUND api.example.com", "couldn't be found"],
    ["connect ENETUNREACH 10.0.0.1:443", "no network connection"],
    ["connect ECONNREFUSED 127.0.0.1:5432", "refused the connection"],
    ["error sending request for url (https://x): operation timed out", "took too long"],
    ["read ECONNRESET", "connection to the server dropped"],
    ["TypeError: Failed to fetch", "Couldn't connect to the server"],
    ["SSL certificate problem: unable to get local issuer certificate", "certificate couldn't be verified"],
    ["HTTP status client error (429 Too Many Requests) for url", "limiting requests"],
    ["API rate limit exceeded for user", "limiting requests"],
    ["The requested URL returned error: 401", "didn't accept your credentials"],
    ["HTTP status client error (403 Forbidden) for url (https://x)", "doesn't allow you"],
    ["HTTP status server error (502 Bad Gateway) for url", "failing on its side (502)"],
    ["EACCES: permission denied, open '/etc/hosts'", "no permission"],
    ["Permission denied (os error 13)", "no permission"],
    ["No space left on device (os error 28)", "disk is full"],
    ["fatal: a branch named 'feat' already exists", "«feat» already exists"],
    ["File exists (os error 17)", "already exists"],
    ["ENOENT: no such file or directory, open '/tmp/a.txt'", "/tmp/a.txt doesn't exist"],
    ["No such file or directory (os error 2)", "file or folder doesn't exist"],
    ["zsh: command not found: claude", "«claude» wasn't found"],
    ["spawn /usr/local/bin/opencode ENOENT", "«opencode» wasn't found"],
    ["failed to spawn codex: No such file or directory (os error 2)", "«codex» wasn't found"],
    ["Command git_magic not found", "isn't available in this version"],
    ["SyntaxError: Unexpected end of JSON input", "invalid JSON"],
    ["JSON Parse error: Unrecognized token '<'", "invalid JSON"],
    ["expected value at line 1 column 1", "invalid JSON"],
  ];
  it.each(cases)("says %j in plain words", (raw, en) => {
    const result = explainRaw(raw, false);
    expect(result.matched).toBe(true);
    expect(result.text).toContain(en);
    // Every rule speaks Spanish too, and differently.
    expect(humanizeRaw(raw, true)).not.toBe(result.text);
  });

  it("keeps the app's own words in front of a raw error", () => {
    expect(humanizeRaw("No se pudo guardar el token: fatal: unable to access 'https://x/': Could not resolve host: x", true)).toBe(
      "No se pudo guardar el token: No se encontró el servidor. Revisa tu conexión a internet y la dirección.",
    );
    expect(humanizeRaw("Couldn't push: connect ECONNREFUSED 127.0.0.1:22", false)).toMatch(/^Couldn't push: The server refused/);
  });

  it("never mistakes raw tool text for the app's own words", () => {
    expect(humanizeRaw("fatal: unable to access 'https://x/': Could not resolve host: x", false)).toMatch(/^The server couldn't be found/);
  });

  it("does not rewrite the app's own sentences that merely mention the words", () => {
    for (const own of ["The row is not valid JSON", "In conflict (not open)", "Request timeout (ms)", "A file exists"]) {
      expect(explainRaw(own, false).matched).toBe(false);
    }
  });

  it("strips the wrappers that only say it is an error when nothing matches", () => {
    expect(explainRaw("Error: fatal: the bundle is odd", false)).toEqual({ text: "the bundle is odd", matched: false });
    expect(humanizeRaw('Os { code: 99, kind: Other, message: "strange thing" }', false)).toBe("strange thing");
    expect(humanizeRaw("Couldn't save: error: odd", false)).toBe("Couldn't save: odd");
    expect(humanizeRaw("Error: ", false)).toBe("Error: ");
  });
});
