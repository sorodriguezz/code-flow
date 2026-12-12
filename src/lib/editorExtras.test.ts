import { describe, expect, it } from "vitest";
import { autoCloseTagAt } from "./linkedTags";
import { filterPathEntries, pathCompletionContext, resolvePathCompletion } from "./pathCompletion";
import { isDotenvName, languageForPath } from "./monacoLanguage";
import { testLensTargets } from "./testCommand";
import { parseTestFailure } from "./testFailure";
import { indentLevels } from "../components/editor/useEditorExtras";

const typed = (text: string) => autoCloseTagAt(text, text.length);

describe("autoCloseTagAt", () => {
  it("closes an opening JSX tag", () => {
    expect(typed("return (\n  <div>")).toBe("div");
    expect(typed('<Badge tone="ok" onClick={() => go(a > b)}>')).toBe("Badge");
    expect(typed("<Foo.Bar>")).toBe("Foo.Bar");
  });
  it("leaves self-closing, closing tags, arrows and comparisons alone", () => {
    expect(typed("<br />")).toBeNull();
    expect(typed("<div></div>")).toBeNull();
    expect(typed("const f = () =>")).toBeNull();
    expect(typed("if (a > b) {} x >")).toBeNull();
  });
  it("does not close TypeScript generics", () => {
    expect(typed("const [a, b] = useState<T>")).toBeNull();
    expect(typed("const id = <T,>")).toBeNull();
    expect(typed("const id = <T extends object>")).toBeNull();
    expect(typed("Array<string>")).toBeNull();
  });
  it("skips tags in line comments and when the closing tag is already there", () => {
    expect(typed("// <div>")).toBeNull();
    expect(autoCloseTagAt("<p></p>", 3)).toBeNull();
    expect(typed('<a href="https://x.dev">')).toBe("a");
  });
});

describe("pathCompletionContext", () => {
  it("finds HTML, JSX, CSS and Markdown paths", () => {
    expect(pathCompletionContext('<img src="./assets/', "html")).toEqual({ kind: "attribute", typed: "./assets/" });
    expect(pathCompletionContext('<img src="assets/lo', "html")).toEqual({ kind: "attribute", typed: "assets/lo" });
    expect(pathCompletionContext('<img src="./a', "typescript")).toEqual({ kind: "attribute", typed: "./a" });
    expect(pathCompletionContext("background: url(../img/", "css")).toEqual({ kind: "css", typed: "../img/" });
    expect(pathCompletionContext("see [docs](./docs/", "markdown")).toEqual({ kind: "markdown", typed: "./docs/" });
  });
  it("completes relative imports of other languages only", () => {
    expect(pathCompletionContext('require_relative "./lib/', "ruby")).toEqual({ kind: "import", typed: "./lib/" });
    expect(pathCompletionContext('require "json', "ruby")).toBeNull();
    expect(pathCompletionContext('import x from "./', "typescript")).toBeNull();
  });
  it("ignores URLs and anchors", () => {
    expect(pathCompletionContext('<a href="https://', "html")).toBeNull();
    expect(pathCompletionContext('<a href="#top', "html")).toBeNull();
  });
});

describe("resolvePathCompletion", () => {
  it("resolves against the file's folder or the repository root", () => {
    expect(resolvePathCompletion("src/components/Card.tsx", "./assets/av")).toEqual({ dir: "src/components/assets", partial: "av" });
    expect(resolvePathCompletion("src/components/Card.tsx", "../lib/")).toEqual({ dir: "src/lib", partial: "" });
    expect(resolvePathCompletion("src/index.html", "/public/")).toEqual({ dir: "public", partial: "" });
    expect(resolvePathCompletion("index.html", "../x")).toBeNull();
  });
});

describe("filterPathEntries", () => {
  it("filters by prefix, hides dotfiles unless asked, folders first", () => {
    const entries = [
      { name: "logo.svg", isDir: false },
      { name: "icons", isDir: true },
      { name: ".env", isDir: false },
      { name: ".git", isDir: true },
      { name: "avatar.png", isDir: false },
    ];
    expect(filterPathEntries(entries, "").map((e) => e.name)).toEqual(["icons", "avatar.png", "logo.svg"]);
    expect(filterPathEntries(entries, "L").map((e) => e.name)).toEqual(["logo.svg"]);
    expect(filterPathEntries(entries, ".").map((e) => e.name)).toEqual([".env"]);
  });
});

describe("dotenv files", () => {
  it("are dotenv whatever follows the dot", () => {
    for (const name of [".env", ".env.local", ".env.production", ".env.example", "app.env", "config/.env.test"]) {
      expect(languageForPath(name)).toBe("dotenv");
    }
    expect(isDotenvName("environment.ts")).toBe(false);
    expect(languageForPath("environment.ts")).toBe("typescript");
  });
});

describe("testLensTargets", () => {
  it("lists describe blocks and tests in JS, tests elsewhere", () => {
    const js = 'describe("total", () => {\n  it("adds", () => {});\n  test.skip("rounds", () => {});\n});';
    expect(testLensTargets("js", js)).toEqual([
      { name: "total", line: 1, suite: true },
      { name: "adds", line: 2, suite: false },
      { name: "rounds", line: 3, suite: false },
    ]);
    const py = "import pytest\n\ndef test_total():\n    assert 1\n\ndef helper():\n    pass";
    expect(testLensTargets("python", py)).toEqual([{ name: "test_total", line: 3, suite: false }]);
  });
});

describe("parseTestFailure", () => {
  it("reads jest and vitest output", () => {
    const jest = "● total › rounds\n\n    expect(received).toBe(expected)\n\n    Expected: 12\n    Received: 11.89\n\n      at Object.<anonymous> (src/lib/pricing.test.ts:10:47)";
    expect(parseTestFailure(jest, "src/lib/pricing.test.ts")).toEqual({ line: 10, message: "Expected 12 · Received 11.89" });
    const vitest = "FAIL  src/lib/pricing.test.ts > total > rounds\nAssertionError: expected 11.89 to be 12 // Object.is equality\n ❯ src/lib/pricing.test.ts:10:45";
    expect(parseTestFailure(vitest, "src/lib/pricing.test.ts")).toEqual({ line: 10, message: "expected 11.89 to be 12" });
  });
  it("reads pytest output", () => {
    const out = "    def test_total():\n>       assert total() == 12\nE       assert 11.89 == 12\n\ntests/test_pricing.py:12: AssertionError";
    expect(parseTestFailure(out, "tests/test_pricing.py")).toEqual({ line: 12, message: "assert 11.89 == 12" });
  });
});

describe("indentLevels", () => {
  it("splits leading spaces and tabs into levels", () => {
    expect(indentLevels("    x", 2)).toEqual([[1, 3], [3, 5]]);
    expect(indentLevels("\t\tx", 4)).toEqual([[1, 2], [2, 3]]);
    expect(indentLevels("   x", 2)).toEqual([[1, 3]]);
    expect(indentLevels("x", 2)).toEqual([]);
  });
});
