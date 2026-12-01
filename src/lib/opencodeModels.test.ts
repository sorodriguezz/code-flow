import { describe, expect, it } from "vitest";
import { groupOpencodeModels, modelDisplayLabel, opencodeModelLabel, opencodeSource, opencodeSourceHeading } from "./aiProviders";

const t = (key: string) => key;

/**
 * OpenCode sells the same models under two bills, and takes any provider the user plugs in. A model
 * says which in its label, and a list keeps each source's models together.
 */
describe("OpenCode's models by who bills them", () => {
  it("tells the subscription from pay as you go and from a plugged-in provider", () => {
    expect(opencodeSource("opencode-go/glm-5.3")).toEqual({ prefix: "opencode-go", model: "glm-5.3", kind: "go" });
    expect(opencodeSource("opencode/glm-5.3")?.kind).toBe("zen");
    expect(opencodeSource("anthropic/claude-sonnet-5")?.kind).toBe("other");
    expect(opencodeSource("not-a-pair")).toBeNull();

    expect(opencodeModelLabel("opencode-go/glm-5.3", true)).toBe("glm-5.3 · Go (suscripción)");
    expect(opencodeModelLabel("opencode/glm-5.3", true)).toBe("glm-5.3 · Zen (pago por uso)");
    expect(opencodeModelLabel("opencode/beam-free", true)).toBe("beam-free · Zen (gratis)");
    expect(opencodeModelLabel("anthropic/claude-sonnet-5", false)).toBe("claude-sonnet-5 · anthropic");
    expect(opencodeSourceHeading(opencodeSource("opencode/x")!, false)).toBe("OpenCode Zen · pay as you go");
  });

  it("labels the chip of an OpenCode model, and leaves other providers' ids alone", () => {
    expect(modelDisplayLabel("opencode", "opencode-go/glm-5.3", t as never)).toContain("glm-5.3 · Go");
    expect(modelDisplayLabel("cline", "ollama/qwen2.5-coder", t as never)).toBe("ollama/qwen2.5-coder");
  });

  it("keeps each source together: the subscription, pay as you go, then the rest as listed", () => {
    expect(groupOpencodeModels(["opencode/a", "ollama/x", "opencode-go/b", "anthropic/y", "opencode/c", "ollama/z", "opencode-go/d"])).toEqual([
      "opencode-go/b",
      "opencode-go/d",
      "opencode/a",
      "opencode/c",
      "ollama/x",
      "ollama/z",
      "anthropic/y",
    ]);
  });
});
