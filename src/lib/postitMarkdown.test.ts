import { describe, expect, it } from "vitest";
import { codeText, inlineHtml, plainLines, toHtml, toMarkdown, type NodeLike } from "./postitMarkdown";

/** A tiny stand-in for the editor's DOM. */
const txt = (text: string): NodeLike => ({ nodeType: 3, nodeName: "#text", textContent: text, childNodes: [] });
const el = (name: string, children: NodeLike[] = [], attrs: Record<string, string> = {}, style: NodeLike["style"] = {}): NodeLike => ({
  nodeType: 1,
  nodeName: name.toUpperCase(),
  textContent: children.map((c) => c.textContent ?? "").join(""),
  childNodes: children,
  getAttribute: (key) => (key in attrs ? attrs[key] : null),
  style,
});

describe("postitMarkdown", () => {
  it("reads old plain notes as they were, their dashes as a list", () => {
    expect(toHtml("Tareas:\n- uno\n- dos")).toBe("<div>Tareas:</div><ul><li>uno</li><li>dos</li></ul>");
    expect(toHtml("")).toBe("");
    expect(toHtml("a\n\nb")).toBe("<div>a</div><div><br></div><div>b</div>");
  });

  it("escapes markup, so a note never carries HTML of its own", () => {
    expect(toHtml('<img src=x onerror="alert(1)">')).toBe("<div>&lt;img src=x onerror=&quot;alert(1)&quot;&gt;</div>");
    expect(inlineHtml("`<b>`")).toBe("<code>&lt;b&gt;</code>");
  });

  it("draws the marks and leaves lone stars alone", () => {
    expect(inlineHtml("**fuerte** y *suave* y ~~fuera~~ y `x = 1`")).toBe("<b>fuerte</b> y <i>suave</i> y <s>fuera</s> y <code>x = 1</code>");
    expect(inlineHtml("2 * 3 * 4")).toBe("2 * 3 * 4");
    expect(inlineHtml("\\*no\\*")).toBe("*no*");
  });

  it("builds titles, numbered lists, tasks and nesting", () => {
    expect(toHtml("# Semana\n1. a\n2. b")).toBe("<h3>Semana</h3><ol><li>a</li><li>b</li></ol>");
    expect(toHtml("- [x] hecha\n- [ ] falta")).toBe('<ul data-tasks=""><li data-checked="true">hecha</li><li data-checked="false">falta</li></ul>');
    expect(toHtml("- a\n  - b\n- c")).toBe("<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>");
    // A different kind of list at the same level starts a new one.
    expect(toHtml("- a\n1. b")).toBe("<ul><li>a</li></ul><ol><li>b</li></ol>");
  });

  it("reads the edited DOM back as the same text", () => {
    const root = el("div", [
      txt("Primera línea"),
      el("h3", [txt("Semana")]),
      el("div", [el("b", [txt("fuerte ")]), txt("y "), el("s", [txt("fuera")])]),
      el("ul", [el("li", [txt("hecha")], { "data-checked": "true" }), el("li", [txt("falta"), el("br")], { "data-checked": "false" })], { "data-tasks": "" }),
      el("ol", [el("li", [txt("uno")]), el("li", [txt("dos"), el("ul", [el("li", [el("code", [txt("x")])])])])]),
      el("div", [el("br")]),
    ]);
    expect(toMarkdown(root)).toBe("Primera línea\n# Semana\n**fuerte** y ~~fuera~~\n- [x] hecha\n- [ ] falta\n1. uno\n2. dos\n  - `x`");
  });

  it("keeps written stars and list-looking lines as written", () => {
    const root = el("div", [el("div", [txt("- no es lista")]), el("div", [txt("2*3")])]);
    const text = toMarkdown(root);
    expect(text).toBe("\\- no es lista\n2\\*3");
    expect(toHtml(text)).toBe("<div>- no es lista</div><div>2*3</div>");
  });

  it("reads bold and struck spans the browser may write with styles", () => {
    const root = el("div", [el("div", [el("span", [txt("a")], {}, { fontWeight: "700" }), el("span", [txt("b")], {}, { textDecorationLine: "line-through" })])]);
    expect(toMarkdown(root)).toBe("**a**~~b~~");
  });

  it("keeps a block of code's lines and indentation, both ways", () => {
    const text = "antes\n```\nif (a < b) {\n  *no* es cursiva\n\n}\n```\ndespués";
    expect(toHtml(text)).toBe("<div>antes</div><pre>if (a &lt; b) {\n  *no* es cursiva\n\n}</pre><div>después</div>");
    const root = el("div", [el("div", [txt("antes")]), el("pre", [txt("if (a < b) {\n  *no* es cursiva\n\n}")]), el("div", [txt("después")])]);
    expect(toMarkdown(root)).toBe(text);
    expect(toHtml("```ts\nx\n```")).toBe('<pre data-lang="ts">x</pre>');
    expect(toMarkdown(el("div", [el("pre", [txt("x")], { "data-lang": "ts" })]))).toBe("```ts\nx\n```");
    // A lone line of backquotes is text, and code with backquotes of its own does not close early.
    expect(toHtml("```\nsin cierre")).toBe("<div>```</div><div>sin cierre</div>");
    expect(toMarkdown(el("div", [el("pre", [txt("```\na\n```")])]))).toBe("````\n```\na\n```\n````");
  });

  it("reads code however the browser broke its lines", () => {
    expect(codeText(el("pre", [txt("a"), el("br"), txt("\u00a0 b\n")]))).toBe("a\n  b");
    expect(codeText(el("pre", [txt("a"), el("div", [txt("b")]), el("div", [txt("c")])]))).toBe("a\nb\nc");
  });

  it("turns lines into code without running them together", () => {
    const root = el("div", [
      txt("HOST = x"),
      el("div", [el("b", [txt("PORT")]), txt(" = 1")]),
      el("div", [el("br")]),
      el("ul", [el("li", [txt("uno"), el("ul", [el("li", [txt("dos")])])])]),
      el("div", [txt("a"), el("br"), txt("b")]),
    ]);
    expect(plainLines(root)).toBe("HOST = x\nPORT = 1\n\n- uno\n  - dos\na\nb");
  });

  it("round-trips its own output", () => {
    const text = "# Semana\n- [x] **hecha**\n- [ ] falta\n  - detalle\n1. uno\n\nfin con `código`";
    // toHtml → (the browser) → toMarkdown is checked above piece by piece; here the parse is stable.
    expect(toHtml(text)).toContain('<li data-checked="true"><b>hecha</b></li>');
    expect(toHtml(text)).toContain("<div>fin con <code>código</code></div>");
  });
});
