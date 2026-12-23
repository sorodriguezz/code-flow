import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, ChevronRight, CornerDownRight, RotateCcw, Wrench } from "lucide-react";
import { AiSparkles } from "../common/AiGlyph";
import { buttonClass } from "../common/Button";
import { closestName, readQueryError } from "../../lib/db/queryErrors";
import { columnsOf, indexConnection } from "../../lib/db/objectSearch";
import { referencedRelations } from "../../lib/db/sqlCompletion";
import { useDbStore, type DbConsoleTab } from "../../state/dbStore";
import { useT } from "../../state/languageStore";
import type { DbStatementResult } from "../../types/database";

/** What the console's editor can do about a failed statement — absent when the text has moved on. */
export interface ErrorPlace {
  /** 1-based line of the editor. */
  line: number;
  goTo: () => void;
  /** Swaps the word that broke for another, as one undoable edit, and runs the statement again. */
  replaceAndRun: ((word: string) => void) | null;
}

/**
 * A failed statement in words: what broke, on which line, the name that was probably meant and the
 * button that writes it. The server's own message is one click away, and is what is shown when it
 * says something this doesn't know how to read.
 */
export function QueryError({
  tab,
  entry,
  place,
  alone,
  onRetry,
}: {
  tab: DbConsoleTab;
  entry: DbStatementResult;
  place: ErrorPlace | null;
  /** The only statement of its run: nothing before it was executed either. */
  alone: boolean;
  onRetry: () => void;
}) {
  const t = useT();
  const message = entry.error ?? "";
  const reading = useMemo(() => readQueryError(entry.statement, message), [entry.statement, message]);
  const [open, setOpen] = useState(false);
  const [guess, setGuess] = useState<string | null>(null);

  // The name that was meant, looked up in the catalog of this connection — nothing leaves the app.
  useEffect(() => {
    setGuess(null);
    const word = reading?.word;
    if (!word || (reading.kind !== "column" && reading.kind !== "table")) return;
    let live = true;
    const relations = referencedRelations(entry.statement);
    const names =
      reading.kind === "column"
        ? columnsOf(tab.connectionId, tab.database || null, relations.map((relation) => ({ schema: relation.schema, name: relation.table })))
        : indexConnection(tab.connectionId).then((objects) =>
            objects.filter((object) => object.kind !== "routine" && object.kind !== "sequence" && (!tab.database || !object.database || object.database === tab.database)).map((object) => object.name),
          );
    names.then((found) => live && setGuess(closestName(word, found))).catch(() => {});
    return () => {
      live = false;
    };
  }, [reading, entry.statement, tab.connectionId, tab.database]);

  const table = reading?.kind === "column" ? referencedRelations(entry.statement) : [];
  const title = !reading
    ? t("db.errorTitle")
    : reading.kind === "column" && reading.word
      ? table.length === 1
        ? t("db.errorColumnIn", { name: reading.word, table: table[0].table })
        : t("db.errorColumn", { name: reading.word })
      : reading.kind === "table" && reading.word
        ? t("db.errorTable", { name: reading.word })
        : reading.kind === "syntax" && reading.word
          ? t("db.errorSyntax", { name: reading.word })
          : reading.kind === "column" || reading.kind === "table"
            ? t("db.errorTitle")
            : t(`db.error.${reading.kind}`);

  const askAi = () => {
    const store = useDbStore.getState();
    if (!tab.ai) store.toggleConsoleAi(tab.id);
    store.setConsoleAiQuestion(tab.id, t("db.errorAiQuestion"));
    void useDbStore.getState().askConsoleAi(tab.id);
  };

  // With nothing to say in words, the message is the explanation: it is not hidden behind a click.
  const showMessage = open || !reading;
  const executed = alone ? t("db.errorNothingRan") : t("db.errorEarlierRan");
  return (
    <div className="min-h-0 flex-1 overflow-auto p-4">
      <div role="alert" className="flex max-w-[720px] items-start gap-2.5">
        <AlertTriangle size={16} className="mt-0.5 shrink-0 text-[var(--cf-danger)]" />
        <div className="min-w-0 flex-1">
          <p className="break-words text-[13.5px] font-semibold text-[var(--cf-text)]">{title}</p>
          <p className="mt-0.5 text-[12.5px] leading-snug text-[var(--cf-text-muted)]">
            {place && `${t("db.errorLine", { n: String(place.line) })} `}
            {executed}
            {guess && ` ${t("db.errorClosest", { name: guess })}`}
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {guess && place?.replaceAndRun && (
              <button type="button" onClick={() => place.replaceAndRun?.(guess)} className={buttonClass({ variant: "primary", size: "sm" })}>
                <Wrench size={12} />
                {t("db.errorReplace", { name: guess })}
              </button>
            )}
            {place && (
              <button type="button" onClick={place.goTo} className={buttonClass({ variant: "secondary", size: "sm" })}>
                <CornerDownRight size={12} />
                {t("db.errorGoTo", { n: String(place.line) })}
              </button>
            )}
            <button type="button" onClick={onRetry} className={buttonClass({ variant: "secondary", size: "sm" })}>
              <RotateCcw size={12} />
              {t("db.errorRetry")}
            </button>
            <button type="button" onClick={askAi} disabled={tab.ai?.running} className={buttonClass({ variant: "ghost", size: "sm" })}>
              <AiSparkles size={12} />
              {t("db.errorExplain")}
              <span className="text-[11px] text-[var(--cf-text-faint)]">{t("db.errorUsesTokens")}</span>
            </button>
          </div>
          {reading && (
            <button
              type="button"
              onClick={() => setOpen((current) => !current)}
              aria-expanded={open}
              className="mt-3 flex items-center gap-1 text-[12px] text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]"
            >
              <ChevronRight size={12} className={`transition-transform ${open ? "rotate-90" : ""}`} />
              {t("db.originalMessage")}
            </button>
          )}
          {showMessage && (
            <pre className="mt-2 select-text whitespace-pre-wrap break-words rounded-md border border-[var(--cf-border)] bg-[var(--cf-sunken)] px-3 py-2 font-mono text-[12px] leading-[1.5] text-[var(--cf-text)]">
              {message}
              {`\n\n${entry.statement}`}
            </pre>
          )}
        </div>
      </div>
    </div>
  );
}
