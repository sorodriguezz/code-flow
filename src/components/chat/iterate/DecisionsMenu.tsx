import { useLayoutEffect, useRef, useState } from "react";
import { Brain, ListChecks, NotebookPen, Pencil, Plus, Trash2, type LucideIcon } from "lucide-react";
import { buttonClass } from "../../common/Button";
import { popoverClass } from "../../common/recipes";
import { useDismiss } from "../../ai/docParts";
import type { ChatDecision } from "../../../lib/tauri/iterationCommands";
import { useT } from "../../../state/languageStore";
import { CommentForm } from "./PlanCard";

const WIDTH = 340;
const EDGE = 8;

/** What was decided in this chat, behind an icon of its header that is there once something was. */
export function DecisionsMenu({
  decisions,
  told,
  onAdd,
  onEdit,
  onRemove,
  onGo,
  onMemory,
  onNote,
}: {
  decisions: readonly ChatDecision[];
  /** The engine is told of them («Recordar decisiones a la IA»). */
  told: boolean;
  onAdd: (text: string) => void;
  onEdit: (id: string, text: string) => void;
  onRemove: (id: string) => void;
  /** Shows the part of the conversation it was taken in. */
  onGo: (decision: ChatDecision) => void;
  onMemory?: (decision: ChatDecision) => void;
  onNote?: (decision: ChatDecision) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  /** The decision being rewritten; `""` is a new one. */
  const [editing, setEditing] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, open, () => {
    setOpen(false);
    setEditing(null);
  });
  // Kept inside the header it hangs from: in a narrow panel the icon is far from the right edge, and
  // a list aligned to it was cut on the left.
  const [place, setPlace] = useState({ right: 0, width: WIDTH });
  useLayoutEffect(() => {
    const icon = ref.current?.getBoundingClientRect();
    const header = ref.current?.parentElement?.getBoundingClientRect();
    if (!open || !icon || !header) return;
    const width = Math.min(WIDTH, header.width - 2 * EDGE);
    setPlace({ right: Math.min(0, icon.right - width - header.left - EDGE), width });
  }, [open]);
  if (decisions.length === 0) return null;
  const label = t("iterate.decisions.count", { n: decisions.length });
  const action = (Icon: LucideIcon, title: string, run: () => void, danger = false) => (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={run}
      className={`flex h-6 w-6 items-center justify-center rounded-md text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] ${danger ? "hover:text-[var(--cf-danger)]" : "hover:text-[var(--cf-text)]"}`}
    >
      <Icon size={12} />
    </button>
  );
  return (
    <div ref={ref} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={label}
        aria-label={label}
        aria-expanded={open}
        className="flex h-5 items-center gap-0.5 rounded-md px-0.5 text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
      >
        <ListChecks size={12} />
        <span className="text-[10px] font-semibold tabular-nums">{decisions.length}</span>
      </button>
      {open && (
        <div role="dialog" aria-label={t("iterate.decisions.title")} style={place} className={`absolute top-full z-40 mt-1 ${popoverClass}`}>
          <p className="px-1.5 pt-1 text-[12px] font-semibold text-[var(--cf-text)]">{t("iterate.decisions.title")}</p>
          <p className="px-1.5 pb-1 text-[11px] leading-snug text-[var(--cf-text-muted)]">{t(told ? "iterate.decisions.told" : "iterate.decisions.notTold")}</p>
          <ul className="max-h-[min(50vh,360px)] overflow-y-auto">
            {decisions.map((decision) => (
              <li key={decision.id} className="border-t border-[var(--cf-border)] px-1.5 py-1.5">
                {editing === decision.id ? (
                  <CommentForm
                    label={t("iterate.decisions.edit")}
                    initial={decision.text}
                    onCancel={() => setEditing(null)}
                    onSave={(text) => {
                      setEditing(null);
                      if (text && text !== decision.text) onEdit(decision.id, text);
                    }}
                  />
                ) : (
                  <>
                    <button type="button" onClick={() => (setOpen(false), onGo(decision))} title={t("iterate.decisions.go")} className="block w-full text-left text-[12.5px] leading-snug text-[var(--cf-text)] [overflow-wrap:anywhere] hover:text-[var(--cf-accent)]">
                      {decision.text}
                    </button>
                    <div className="mt-0.5 flex items-center">
                      {action(Pencil, t("iterate.decisions.edit"), () => setEditing(decision.id))}
                      {onMemory && action(Brain, t("iterate.decisions.memory"), () => onMemory(decision))}
                      {onNote && action(NotebookPen, t("iterate.decisions.note"), () => onNote(decision))}
                      <span className="flex-1" />
                      {action(Trash2, t("iterate.decisions.remove"), () => onRemove(decision.id), true)}
                    </div>
                  </>
                )}
              </li>
            ))}
          </ul>
          <div className="border-t border-[var(--cf-border)] px-1.5 pb-0.5 pt-1.5">
            {editing === "" ? (
              <CommentForm
                label={t("iterate.decisions.new")}
                onCancel={() => setEditing(null)}
                onSave={(text) => {
                  setEditing(null);
                  if (text) onAdd(text);
                }}
              />
            ) : (
              <button type="button" onClick={() => setEditing("")} className={buttonClass({ variant: "ghost", size: "sm" })}>
                <Plus size={11} />
                {t("iterate.decisions.add")}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

