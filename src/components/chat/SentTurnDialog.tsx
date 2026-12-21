import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Copy, X } from "lucide-react";
import { aiSentLast, type SentBlock, type SentEntry, type SentTurn } from "../../lib/tauri/commands";
import { writeClipboardText } from "../../lib/clipboard";
import { useDialog } from "../../lib/useFocusTrap";
import { useT } from "../../state/languageStore";
import type { TranslationKey } from "../../lib/i18n/translations";
import { useLocale } from "./chatChrome";

/** A block's kind, as the backend files it (`ai_sent::Block`), in the user's words. */
export const SENT_KIND_KEY: Record<string, TranslationKey> = {
  question: "chat.sent.kind.question",
  system: "chat.sent.kind.system",
  context: "chat.sent.kind.context",
  rules: "chat.sent.kind.rules",
  workspace: "chat.sent.kind.workspace",
  memories: "chat.sent.kind.memories",
  memory_catalog: "chat.sent.kind.memoryCatalog",
  editor: "chat.sent.kind.editor",
  editor_file: "chat.sent.kind.editorFile",
  editor_selection: "chat.sent.kind.editorSelection",
  editor_unsaved: "chat.sent.kind.editorUnsaved",
  editor_diagnostics: "chat.sent.kind.editorDiagnostics",
  // The workspace chat's line saying which repository the Editor shows.
  editor_repo: "chat.sent.kind.editor",
  // One slot per pin (`context::pinned::KINDS`), so a changed pin is resent alone.
  ...Object.fromEntries(Array.from({ length: 8 }, (_, slot) => [`pinned_${slot + 1}`, "chat.sent.kind.pinned" as const])),
  attached: "chat.sent.kind.attached",
  skills: "chat.sent.kind.skills",
  // HDP's core rules, index and layout (`standards::instructions`), said once to a session.
  standards: "chat.sent.kind.standards",
  data: "chat.sent.kind.data",
  // Pieces only the Context Compiler's manifest names (`context::compiler`).
  account: "chat.sent.kind.account",
  mention: "chat.sent.kind.mention",
  notes: "chat.sent.kind.notes",
  diff: "chat.sent.kind.diff",
  evidence: "chat.sent.kind.evidence",
  thread: "chat.sent.kind.thread",
  links: "chat.sent.kind.links",
  knowledge: "chat.sent.kind.knowledge",
  plan: "chat.sent.kind.plan",
  skill: "chat.sent.kind.skill",
  steer: "chat.sent.kind.steer",
  presence: "chat.sent.kind.presence",
  hdp_profile: "chat.sent.kind.hdpProfile",
  hdp_guidance: "chat.sent.kind.hdpGuidance",
};

/** A manifest entry's decision in the user's words, with what it points at when it has one. */
export function entryStatusKey(entry: SentEntry): TranslationKey {
  return `chat.sent.status.${entry.status}` as TranslationKey;
}

/** Rows of the same kind and state shown as one — except contexts, which are told apart by name. */
export function groupSentBlocks(blocks: SentBlock[]): SentBlock[] {
  const out: SentBlock[] = [];
  for (const block of blocks) {
    const same = block.kind === "context" ? undefined : out.find((row) => row.kind === block.kind && row.held === block.held);
    if (same) same.chars += block.chars;
    else out.push({ ...block });
  }
  return out;
}

/**
 * «Ver lo enviado»: the last turn of a conversation exactly as it left the app — every block
 * CodeFlow put around the question with what it weighed, and the text itself.
 *
 * The context meter says how full the model's window is; this says what filled the part the app
 * decides. It answers the two questions a number alone cannot: "why is this turn so large" and
 * "did the model actually get the file I had open". What was *left out* because the engine's
 * session already held it is listed too, struck through: that is the saving, and without it the
 * second turn of a conversation would look as if the rules had gone missing.
 *
 * In characters, as the backend counts it: how many tokens they make is each provider's own
 * arithmetic, and the comparison between blocks does not depend on it.
 */
export function SentTurnDialog({ conversationId, onClose }: { conversationId: string; onClose: () => void }) {
  const t = useT();
  const locale = useLocale();
  const panel = useRef<HTMLDivElement>(null);
  const [turn, setTurn] = useState<SentTurn | null | undefined>(undefined);
  const [copied, setCopied] = useState(false);
  useDialog(panel, true, onClose);

  useEffect(() => {
    let alive = true;
    aiSentLast(conversationId).then(
      (found) => alive && setTurn(found),
      () => alive && setTurn(null),
    );
    return () => {
      alive = false;
    };
  }, [conversationId]);

  const rows = useMemo(() => (turn ? groupSentBlocks(turn.blocks) : []), [turn]);
  const sent = rows.filter((row) => !row.held);
  const total = sent.reduce((sum, row) => sum + row.chars, 0);
  const saved = rows.filter((row) => row.held).reduce((sum, row) => sum + row.chars, 0);
  const widest = Math.max(1, ...sent.map((row) => row.chars));
  const number = (value: number) => value.toLocaleString(locale);
  const nameOf = (row: SentBlock) => {
    const key = SENT_KIND_KEY[row.kind];
    const kind = key ? t(key) : row.kind;
    return row.label ? `${kind}: ${row.label}` : kind;
  };

  const copy = () => {
    if (!turn) return;
    void writeClipboardText(turn.text).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    });
  };

  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/30 p-4" onClick={onClose}>
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={t("chat.sent.title")}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
        className="cf-fade-in flex max-h-[calc(100vh-2rem)] w-[720px] max-w-[94vw] flex-col overflow-hidden rounded-[14px] border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] shadow-[var(--cf-shadow-modal)]"
      >
        <header className="flex items-start gap-3 border-b border-[var(--cf-border)] px-5 py-3.5">
          <div className="min-w-0 flex-1">
            <h2 className="m-0 text-[14px] font-semibold text-[var(--cf-text)]">{t("chat.sent.title")}</h2>
            <p className="mt-0.5 text-[11.5px] leading-relaxed text-[var(--cf-text-muted)]">{t("chat.sent.subtitle")}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("common.close")}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
          >
            <X size={14} />
          </button>
        </header>

        {turn === undefined ? (
          <p className="px-5 py-8 text-center text-[12px] text-[var(--cf-text-muted)]">{t("chat.sent.loading")}</p>
        ) : turn === null ? (
          // Kept in memory by the backend, so there is none after a restart until a turn runs.
          <p className="px-5 py-8 text-center text-[12px] leading-relaxed text-[var(--cf-text-muted)]">{t("chat.sent.none")}</p>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-4">
            <p className="text-[11.5px] text-[var(--cf-text-muted)]">
              {t(turn.resumed ? "chat.sent.resumed" : "chat.sent.fresh", { model: turn.model || turn.provider })}
            </p>

            <table className="w-full border-collapse text-[12px]">
              <thead>
                <tr className="text-left text-[10.5px] text-[var(--cf-text-muted)]">
                  <th className="pb-1 font-semibold">{t("chat.sent.colBlock")}</th>
                  <th className="w-[40%] pb-1 font-semibold" />
                  <th className="pb-1 text-right font-semibold">{t("chat.sent.colChars")}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row, index) => (
                  <tr key={`${row.kind}:${row.label}:${row.held}:${index}`} className="border-t border-[var(--cf-border)]/60">
                    <td className={`py-1.5 pr-3 ${row.held ? "text-[var(--cf-text-muted)]" : "text-[var(--cf-text)]"}`}>
                      <span className={row.held ? "line-through" : undefined}>{nameOf(row)}</span>
                      {row.held && <span className="ml-1.5 text-[10.5px]">{t("chat.sent.held")}</span>}
                    </td>
                    <td className="py-1.5 pr-3">
                      {!row.held && (
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--cf-press)]">
                          <div
                            className="h-full rounded-full bg-[var(--cf-accent)]"
                            style={{ width: `${Math.max(2, (row.chars / widest) * 100)}%` }}
                          />
                        </div>
                      )}
                    </td>
                    <td className={`py-1.5 text-right tabular-nums ${row.held ? "text-[var(--cf-text-muted)] line-through" : "text-[var(--cf-text)]"}`}>
                      {number(row.chars)}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t border-[var(--cf-border)] font-semibold text-[var(--cf-text)]">
                  <td className="py-1.5" colSpan={2}>
                    {t("chat.sent.total")}
                  </td>
                  <td className="py-1.5 text-right tabular-nums">{number(total)}</td>
                </tr>
              </tfoot>
            </table>
            {saved > 0 && (
              <p className="text-[11px] leading-relaxed text-[var(--cf-text-muted)]">{t("chat.sent.saved", { chars: number(saved) })}</p>
            )}
            <p className="text-[11px] leading-relaxed text-[var(--cf-text-muted)]">{t("chat.sent.note")}</p>

            {turn.manifest && turn.manifest.entries.length > 0 && (
              <details className="rounded-lg border border-[var(--cf-border)] px-3 py-2">
                <summary className="cursor-pointer text-[11.5px] font-semibold text-[var(--cf-text)]">
                  {t("chat.sent.manifest.title", { count: String(turn.manifest.entries.length) })}
                </summary>
                <p className="mt-2 text-[11px] leading-relaxed text-[var(--cf-text-muted)]">
                  {t("chat.sent.manifest.summary", {
                    sent: number(turn.manifest.sentChars),
                    budget: number(turn.manifest.budgetChars),
                    reserved: number(turn.manifest.reservedChars),
                    saved: number(turn.manifest.savedChars),
                  })}
                </p>
                {turn.manifest.overBudget && (
                  <p className="mt-1 text-[11px] leading-relaxed text-[var(--cf-text-muted)]">{t("chat.sent.manifest.overBudget")}</p>
                )}
                {(turn.memoryUses ?? 0) > 0 && (
                  <p className="mt-1 text-[11px] leading-relaxed text-[var(--cf-text-muted)]">{t("chat.sent.manifest.memoryUses", { count: String(turn.memoryUses) })}</p>
                )}
                <table className="mt-2 w-full border-collapse text-[11.5px]">
                  <thead>
                    <tr className="text-left text-[10.5px] text-[var(--cf-text-muted)]">
                      <th className="pb-1 font-semibold">{t("chat.sent.colBlock")}</th>
                      <th className="pb-1 font-semibold">{t("chat.sent.manifest.colTier")}</th>
                      <th className="pb-1 font-semibold">{t("chat.sent.manifest.colStatus")}</th>
                      <th className="pb-1 text-right font-semibold">{t("chat.sent.manifest.colTokens")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {turn.manifest.entries.map((entry, index) => {
                      const key = SENT_KIND_KEY[entry.kind];
                      const went = entry.status === "sent";
                      return (
                        <tr key={`${entry.kind}:${entry.version}:${index}`} className="border-t border-[var(--cf-border)]/60">
                          <td className={`py-1 pr-3 ${went ? "text-[var(--cf-text)]" : "text-[var(--cf-text-muted)]"}`}>{key ? t(key) : entry.kind}</td>
                          <td className="py-1 pr-3 text-[var(--cf-text-muted)]">{t(`chat.sent.tier.${entry.tier}` as TranslationKey)}</td>
                          <td className="py-1 pr-3 text-[var(--cf-text-muted)]">
                            {t(entryStatusKey(entry))}
                            {entry.detail ? ` · ${SENT_KIND_KEY[entry.detail] ? t(SENT_KIND_KEY[entry.detail]) : entry.detail}` : ""}
                            {entry.dedupedChars > 0 ? ` · ${t("chat.sent.status.deduped", { chars: number(entry.dedupedChars) })}` : ""}
                          </td>
                          <td className="py-1 text-right tabular-nums text-[var(--cf-text-muted)]">{number(entry.estTokens)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                <p className="mt-2 text-[10.5px] leading-relaxed text-[var(--cf-text-muted)]">{t("chat.sent.manifest.estimated")}</p>
              </details>
            )}

            <div className="flex items-center gap-2">
              <h3 className="m-0 flex-1 text-[11.5px] font-semibold text-[var(--cf-text)]">{t("chat.sent.text")}</h3>
              <button
                type="button"
                onClick={copy}
                className="flex h-6 items-center gap-1 rounded-md px-2 text-[11px] text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
              >
                {copied ? <Check size={11} /> : <Copy size={11} />}
                {t(copied ? "common.copied" : "chat.sent.copy")}
              </button>
            </div>
            <pre
              tabIndex={0}
              className="m-0 max-h-[38vh] min-h-[120px] overflow-auto whitespace-pre-wrap break-words rounded-lg bg-[var(--cf-hover)] p-3 font-mono text-[11px] leading-relaxed text-[var(--cf-text)]"
            >
              {turn.text}
            </pre>
            {turn.truncated && <p className="text-[11px] text-[var(--cf-text-muted)]">{t("chat.sent.truncated")}</p>}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
