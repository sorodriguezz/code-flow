/**
 * A server's semantic tokens, translated into the editor's own legend.
 *
 * # One legend for every server
 *
 * Monaco asks a semantic-tokens provider for its legend once, and every server publishes a legend of
 * its own: rust-analyzer's has `lifetime` and `selfKeyword`, clangd's has `concept`, and the indexes
 * differ even where the names agree. So the provider declares a single legend, and each answer is
 * re-encoded into it here.
 *
 * # The legend is the theme's vocabulary
 *
 * Monaco colours a semantic token by matching its type name against the theme's token rules
 * (`standaloneThemeService.getTokenStyleMetadata`), and a name no rule covers falls through to the
 * catch-all — the plain foreground, painted *over* the syntax colour that was there. So the legend's
 * names are rule names the editor's schemes all define (`lib/codeThemes.ts` → `tokenRulesFor`), and a
 * server type with no sensible counterpart is dropped rather than flattened to plain text: the
 * Monarch colour underneath stays.
 */

export const SEMANTIC_LEGEND = {
  tokenTypes: ["type", "variable", "constant", "function", "annotation", "keyword", "comment", "string", "number", "regexp", "operator"],
  tokenModifiers: [] as string[],
};

/** LSP's standard token types (and the common extensions) → the legend's names. */
const TYPE_MAP: Record<string, string> = {
  namespace: "type",
  type: "type",
  class: "type",
  enum: "type",
  interface: "type",
  struct: "type",
  typeParameter: "type",
  typeAlias: "type",
  builtinType: "type",
  concept: "type",
  trait: "type",
  union: "type",
  lifetime: "type",
  parameter: "variable",
  variable: "variable",
  property: "variable",
  label: "variable",
  enumMember: "constant",
  boolean: "constant",
  constParameter: "constant",
  event: "function",
  function: "function",
  method: "function",
  macro: "function",
  decorator: "annotation",
  attribute: "annotation",
  builtinAttribute: "annotation",
  derive: "annotation",
  keyword: "keyword",
  modifier: "keyword",
  selfKeyword: "keyword",
  selfTypeKeyword: "keyword",
  comment: "comment",
  string: "string",
  number: "number",
  regexp: "regexp",
  operator: "operator",
};

export interface ServerLegend {
  tokenTypes: string[];
  tokenModifiers?: string[];
}

/**
 * Re-encodes `data` (LSP's relative five-integer groups) from `legend` into `SEMANTIC_LEGEND`.
 *
 * A token whose type has no counterpart is dropped, and the one after it has its deltas rebased on
 * the last token kept — the encoding is relative, so leaving a gap would shift every later token.
 * Modifiers are cleared: the editor's schemes colour by type only.
 */
export function remapSemanticTokens(data: readonly number[], legend: ServerLegend): Uint32Array {
  const lookup = legend.tokenTypes.map((name) => {
    const ours = TYPE_MAP[name];
    return ours === undefined ? -1 : SEMANTIC_LEGEND.tokenTypes.indexOf(ours);
  });
  const out: number[] = [];
  let line = 0;
  let char = 0;
  let keptLine = 0;
  let keptChar = 0;
  for (let i = 0; i + 4 < data.length; i += 5) {
    const deltaLine = data[i];
    const deltaChar = data[i + 1];
    line += deltaLine;
    char = deltaLine === 0 ? char + deltaChar : deltaChar;
    const type = lookup[data[i + 3]] ?? -1;
    if (type < 0) continue;
    const outLine = line - keptLine;
    const outChar = outLine === 0 ? char - keptChar : char;
    out.push(outLine, outChar, data[i + 2], type, 0);
    keptLine = line;
    keptChar = char;
  }
  return Uint32Array.from(out);
}
