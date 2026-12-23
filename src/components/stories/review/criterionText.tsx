import { useMemo } from "react";
import { renderInlineMarkdown } from "../../../lib/markdown";

/**
 * Gherkin as something you can read at a glance rather than parse.
 *
 * Only the keyword is coloured, and only at the start of a line. Highlighting the whole line would
 * make a scenario a wall of colour, and matching the keyword anywhere would light up every "cuando"
 * inside a sentence — the point is the *shape* of the scenario, which lives in the left margin.
 */
const GHERKIN_KEYWORD =
  /^(\s*)(Feature|Característica|Scenario Outline|Esquema del escenario|Scenario|Escenario|Background|Antecedentes|Given|Dado|Dada|Dados|Dadas|When|Cuando|Then|Entonces|And|Y|E|But|Pero|Examples|Ejemplos)\b/i;

/**
 * Angle brackets, kept out of the Markdown renderers' way.
 *
 * `<importe>` is a scenario-outline placeholder and `<html>` in a description is something somebody
 * wrote about, not markup: `marked` passes both straight through as inline HTML and the sanitiser
 * after it drops unknown elements, so the text would come out one word lighter than it went in.
 * Nothing is given up by escaping — everything on this screen arrives through `htmlToText`, which
 * has already turned every real tag into the text of that tag.
 */
function escapeAngles(text: string): string {
  return text.replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * One line of a criterion with its Markdown drawn rather than spelled.
 *
 * Criteria are Markdown all the way round the trip: the prompt asks for it, the publish sends it to
 * the board as HTML, and `htmlToText` brings the same marks back as `**…**` when the story is read
 * again a sprint later. Rendering them as literal asterisks was the one point in that loop where
 * the text stopped being what it meant — a scenario headed `**Riesgo:** ALTO` read as punctuation.
 *
 * Inline, not block: a criterion's line breaks are load-bearing (one step per line) and the block
 * renderer would reflow them into paragraphs, which is exactly the shape the Gherkin highlighter
 * exists to preserve.
 */
function MarkdownLine({ text }: { text: string }) {
  const html = useMemo(() => renderInlineMarkdown(escapeAngles(text)), [text]);
  return <span className="cf-markdown-inline" dangerouslySetInnerHTML={{ __html: html }} />;
}

function GherkinText({ text }: { text: string }) {
  return (
    <>
      {text.split("\n").map((line, at) => {
        const match = GHERKIN_KEYWORD.exec(line);
        return (
          <span key={at} className="block">
            {match ? (
              <>
                {match[1]}
                <span className="font-semibold text-[var(--cf-accent)]">{match[2]}</span>
                <MarkdownLine text={line.slice(match[0].length)} />
              </>
            ) : line ? (
              <MarkdownLine text={line} />
            ) : (
              " "
            )}
          </span>
        );
      })}
    </>
  );
}

/**
 * Which shape a criterion off the board is in, since Azure does not record it.
 *
 * A proposal knows its own format because the model was asked for it; a criterion the story
 * already had is just text. Every non-empty line being a bullet is the only signal there is, and
 * it is a good one — a Gherkin scenario has at most its first line bulleted, from the `<li>` it
 * was stored in.
 */
export function looksLikeChecklist(text: string): boolean {
  const lines = text.split("\n").filter((line) => line.trim());
  return lines.length > 1 && lines.every((line) => /^\s*[-*]\s+/.test(line));
}

/**
 * A criterion's short title and its body, out of the one string both live in.
 *
 * The title is a bold first line — `**Título**\nDado que…` — and that spelling is doing real work
 * rather than being a convention this screen invented. It is Markdown, so the publish turns it
 * into a `<strong>` lead-in inside the criterion's own `<li>` and it reads as a heading on the
 * board; and `htmlToText` brings that same `<strong>` back as `**…**`, so a story loaded from the
 * board a sprint later arrives with its titles already on. Nothing has to be stored beside the
 * criteria, and nothing is lost by a round trip through a field that only holds one string.
 *
 * A first line that is not bold is not a title — it is the first line of a criterion somebody else
 * wrote, and claiming it would silently retitle their work.
 */
function splitCriterion(value: string): { title: string; body: string } {
  const [first, ...rest] = value.split("\n");
  const match = /^\s*\*\*(.+?)\*\*\s*$/.exec(first ?? "");
  if (!match) return { title: "", body: value };
  return { title: match[1].trim(), body: rest.join("\n").replace(/^\n+/, "") };
}

/**
 * The one line a collapsed criterion is folded down to.
 *
 * Its title when it has one, its first line of substance otherwise — and either way with the
 * Markdown marks taken off rather than rendered. A row set entirely in bold is a row with no
 * hierarchy left in it, and the marks are what a one-line summary has no room for. Only the paired
 * ones go, so `look_up_service` survives being named in a title.
 *
 * "Of substance" is the part that matters. A criterion pasted off a board opens with whatever the
 * editor left behind — a stray `****`, a horizontal rule, an empty bullet — and a collapsed row
 * reading `#1 ****` names nothing at all. Lines with no letter or digit in them are skipped until
 * one that says something turns up.
 */
export function criterionSummary(text: string): string {
  const strip = (line: string) =>
    line
      .replace(/^\s*[-*]\s+/, "")
      .replace(/^\s*#{1,6}\s+/, "")
      .replace(/\*\*(.+?)\*\*/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .trim();
  const { title, body } = splitCriterion(text);
  const lines = title ? [title] : body.split("\n");
  return lines.map(strip).find((line) => /[\p{L}\p{N}]/u.test(line)) ?? "";
}

/**
 * A criterion's text, drawn as whatever it is.
 *
 * A checklist rendered with the Gherkin highlighter lights up every line starting with "Y", and a
 * scenario rendered as a flat block loses the one thing that makes it scannable. One component, one
 * decision, taken from the criterion's own format.
 */
export function CriterionText({ text, format }: { text: string; format: "checklist" | "gherkin" }) {
  if (format === "checklist") {
    return (
      <ul className="space-y-0.5">
        {text
          .split("\n")
          .map((line) => line.replace(/^\s*[-*]\s*/, "").trim())
          .filter(Boolean)
          .map((line, at) => (
            <li key={at} className="flex gap-1.5 text-[12px] leading-relaxed text-[var(--cf-text)]">
              <span className="mt-[5px] h-[5px] w-[5px] shrink-0 rounded-[1px] border border-[var(--cf-text-muted)]" />
              <span className="min-w-0 break-words">
                <MarkdownLine text={line} />
              </span>
            </li>
          ))}
      </ul>
    );
  }
  return (
    <p className="whitespace-pre-wrap break-words font-mono text-[12px] leading-relaxed text-[var(--cf-text)]">
      <GherkinText text={text} />
    </p>
  );
}
