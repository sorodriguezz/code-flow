import { useState } from "react";
import { Copy, Trash2, Type } from "lucide-react";
import { iconButtonClass } from "../../common/Button";
import type { StoryQuality } from "../../../lib/gherkin";
import { readCriterion, writeCriterion, type CriterionFields } from "../../../lib/stories/criterionFields";
import { useLanguageStore, useT } from "../../../state/languageStore";
import type { CriterionVerdict } from "../../../types/domain";
import { CriterionVerdictRow, QualityIssues } from "../StoryQualityPanel";
import { AREA_CLASS } from "./parts";

const BOX =
  "col-start-1 row-start-1 min-h-[30px] w-full min-w-0 resize-none overflow-hidden whitespace-pre-wrap break-words rounded-md border border-transparent bg-transparent px-2 py-[5px] text-[13px] leading-[18px] text-[var(--cf-text)] outline-none transition-[border-color,background-color] duration-100 placeholder:text-[var(--cf-text-faint)] hover:border-[var(--cf-field-border)] focus:border-[var(--cf-accent)] focus:bg-[var(--cf-field)] read-only:hover:border-transparent";

/**
 * One acceptance criterion: a box each for Dado, Cuando and Entonces, or the text itself when it
 * says something the boxes cannot hold (an outline, a second «Cuando») or the person prefers it.
 */
export function CriterionEditor({
  id,
  index,
  text,
  readOnly,
  quality,
  verdict,
  onChange,
  onDuplicate,
  onRemove,
}: {
  id: string;
  index: number;
  text: string;
  readOnly: boolean;
  quality: StoryQuality;
  verdict?: CriterionVerdict;
  onChange: (text: string) => void;
  onDuplicate: () => void;
  onRemove: () => void;
}) {
  const t = useT();
  const language = useLanguageStore((s) => s.language);
  const [asText, setAsText] = useState(false);
  // Kept as boxes while they are being typed in, rather than read back from the text on every key:
  // a line that happens to start with «Cuando» would jump to the next box under the cursor.
  const [fields, setFields] = useState<CriterionFields | null>(() => readCriterion(text, language));
  const [seen, setSeen] = useState(text);
  if (text !== seen) {
    setSeen(text);
    if (!fields || writeCriterion(fields) !== text) setFields(readCriterion(text, language));
  }
  const boxes = asText ? null : fields;
  const patch = (change: Partial<CriterionFields>) => {
    if (!fields) return;
    const next = { ...fields, ...change };
    setFields(next);
    onChange(writeCriterion(next));
  };
  const title = fields?.head.replace(/^[^:]*:\s?/, "") ?? "";
  const number = t("stories.criterionN", { n: index + 1 });

  return (
    <section
      id={id}
      aria-label={number}
      className="scroll-mt-4 rounded-lg border border-[var(--cf-border)] bg-[var(--cf-surface)] focus-within:border-[var(--cf-border-strong)]"
    >
      <div className="flex items-center gap-1 py-1 pl-3 pr-1.5">
        <h4 className="min-w-0 flex-1 text-[12px] font-medium text-[var(--cf-text-muted)]">{number}</h4>
        {fields && !readOnly && (
          <button
            type="button"
            onClick={() => setAsText((was) => !was)}
            aria-pressed={asText}
            title={t(asText ? "stories.asFields" : "stories.asText")}
            aria-label={t(asText ? "stories.asFields" : "stories.asText")}
            className={iconButtonClass({ size: "xs", active: asText })}
          >
            <Type size={13} />
          </button>
        )}
        {!readOnly && (
          <>
            <button type="button" onClick={onDuplicate} title={t("stories.duplicateCriterion")} aria-label={t("stories.duplicateCriterion")} className={iconButtonClass({ size: "xs" })}>
              <Copy size={13} />
            </button>
            <button type="button" onClick={onRemove} title={t("stories.removeCriterion")} aria-label={t("stories.removeCriterion")} className={iconButtonClass({ size: "xs" })}>
              <Trash2 size={13} />
            </button>
          </>
        )}
      </div>

      <div className="px-3 pb-2.5">
        {boxes ? (
          <div className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-2 gap-y-0.5">
            {(
              [
                [t("stories.scenario"), title, t("stories.scenarioPlaceholder"), (v: string) => patch({ head: v ? `${language === "en" ? "Scenario" : "Escenario"}: ${v.replace(/\n/g, " ")}` : "" })],
                [boxes.words[0], boxes.given, t("stories.givenPlaceholder"), (v: string) => patch({ given: v })],
                [boxes.words[1], boxes.when, t("stories.whenPlaceholder"), (v: string) => patch({ when: v })],
                [boxes.words[2], boxes.then, t("stories.thenPlaceholder"), (v: string) => patch({ then: v })],
              ] as const
            ).map(([word, value, placeholder, write], at) => (
              <div key={at} className="contents">
                <span className="pt-[6px] text-[12px] text-[var(--cf-text-muted)]">{word}</span>
                {/* The hidden twin is what gives the box its height: a textarea does not grow with
                    its text in every WebView this runs in. */}
                <div className="grid min-w-0">
                  <div aria-hidden className={`${BOX} pointer-events-none invisible`}>{`${value || placeholder} `}</div>
                  <textarea
                    rows={1}
                    value={value}
                    readOnly={readOnly}
                    data-first={at === 1 || undefined}
                    onChange={(e) => write(e.target.value)}
                    placeholder={placeholder}
                    aria-label={`${number}, ${word}`}
                    className={BOX}
                  />
                </div>
              </div>
            ))}
          </div>
        ) : (
          <textarea
            value={text}
            rows={5}
            readOnly={readOnly}
            onChange={(e) => onChange(e.target.value)}
            placeholder={t("stories.criterionPlaceholder")}
            aria-label={number}
            className={`${AREA_CLASS} font-mono text-[12px]`}
          />
        )}
        {/* What is wrong with how it is written, and what the code says about it: under the text
            they are about. An empty one has nothing to be wrong yet. */}
        {text.trim() && <QualityIssues quality={quality} criterion={index} />}
        {verdict && <CriterionVerdictRow verdict={verdict} />}
      </div>
    </section>
  );
}
