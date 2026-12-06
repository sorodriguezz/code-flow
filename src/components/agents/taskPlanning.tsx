import { useEffect, useState } from "react";
import { Archive, ArchiveRestore, CalendarClock, Coins, Flag, Tag } from "lucide-react";
import { Select } from "../common/Select";
import { fieldClass } from "../common/recipes";
import { DateField } from "../common/DateField";
import { Tooltip } from "../common/Tooltip";
import type { MenuItem } from "../common/ContextMenu";
import { useAgentsStore } from "../../state/agentsStore";
import { useT, type Translate } from "../../state/languageStore";
import type { AgentTask } from "../../types/domain";
import type { TranslationKey } from "../../lib/i18n/translations";

/**
 * What the Agents view plans work with — priority, a due date, labels, archiving — and what work
 * cost. A task is a conversation first; these sit on it the way they sit on an issue, never in the
 * way of talking to it.
 */

const PRIORITY: { value: number; labelKey: TranslationKey; color: string }[] = [
  { value: 0, labelKey: "agents.priority.none", color: "var(--cf-text-faint)" },
  { value: 1, labelKey: "agents.priority.low", color: "var(--cf-blue)" },
  { value: 2, labelKey: "agents.priority.medium", color: "var(--cf-warning)" },
  { value: 3, labelKey: "agents.priority.high", color: "var(--cf-danger)" },
];

/** Today as `YYYY-MM-DD`, in local time — what a due date is compared with. */
function today(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

/** A due date as a row says it, and whether it has passed (for an unfinished task). */
export function dueInfo(task: Pick<AgentTask, "due_date" | "status">, t: Translate): { text: string; overdue: boolean } | null {
  const due = task.due_date?.trim();
  if (!due) return null;
  const [y, m, d] = due.split("-").map(Number);
  if (!y || !m || !d) return null;
  const date = new Date(y, m - 1, d);
  const text = t("agents.dueOn", { date: date.toLocaleDateString(undefined, { day: "numeric", month: "short" }) });
  return { text, overdue: task.status !== "done" && due < today() };
}

/** What a set of tasks spent, as the app shows it: dollars when an engine reported a price, tokens
 *  otherwise — `null` when nothing ran. */
export function costText(tasks: Pick<AgentTask, "cost_usd" | "costed_turns" | "input_tokens" | "output_tokens">[], t: Translate): string | null {
  const tokens = tasks.reduce((sum, task) => sum + (task.input_tokens ?? 0) + (task.output_tokens ?? 0), 0);
  const costed = tasks.reduce((sum, task) => sum + (task.costed_turns ?? 0), 0);
  const cost = tasks.reduce((sum, task) => sum + (task.cost_usd ?? 0), 0);
  if (tokens === 0 && costed === 0) return null;
  const tokenText = tokens >= 1_000_000 ? `${(tokens / 1_000_000).toFixed(1)} M` : tokens >= 1000 ? `${(tokens / 1000).toFixed(1)} k` : String(tokens);
  return costed > 0 ? t("agents.costWithPrice", { cost: cost < 0.01 ? "<0.01" : cost.toFixed(2), tokens: tokenText }) : t("agents.costTokens", { tokens: tokenText });
}

/** The menu entries every task menu carries: its priority, and archiving. `inChain` tasks are not
 *  archived on their own — the step belongs to its plan. */
export function planningMenuItems(task: AgentTask, t: Translate, inChain = false): MenuItem[] {
  const store = useAgentsStore.getState;
  const items: MenuItem[] = [
    {
      label: t("agents.priority.title"),
      icon: Flag,
      onClick: () => {},
      children: PRIORITY.map((entry) => ({
        label: t(entry.labelKey),
        checked: (task.priority ?? 0) === entry.value,
        onClick: () => void store().setPlanning(task.id, { priority: entry.value }),
      })),
    },
  ];
  if (!inChain) {
    items.push(
      task.archived
        ? { label: t("agents.unarchive"), icon: ArchiveRestore, onClick: () => void store().setArchived(task.id, false) }
        : { label: t("agents.archive"), icon: Archive, onClick: () => void store().setArchived(task.id, true) },
    );
  }
  return items;
}

/**
 * The strip under a task's toolbar: priority, due date, labels, and what its turns have cost so far.
 * One line of small controls, edited in place.
 */
export function TaskPlanningBar({ task }: { task: AgentTask }) {
  const t = useT();
  const setPlanning = useAgentsStore((s) => s.setPlanning);
  const [labels, setLabels] = useState((task.labels ?? []).join(", "));
  useEffect(() => setLabels((task.labels ?? []).join(", ")), [task.labels]);
  const commitLabels = () => {
    const next = labels.split(",").map((label) => label.trim().replace(/^#/, "")).filter(Boolean);
    if (next.join(",") !== (task.labels ?? []).join(",")) void setPlanning(task.id, { labels: [...new Set(next)] });
  };
  const due = dueInfo(task, t);
  const cost = costText([task], t);
  return (
    <div className="flex h-9 shrink-0 items-center gap-2 border-b border-[var(--cf-border)] px-3 text-[12px] text-[var(--cf-text-muted)]">
      <span className="w-[130px] shrink-0">
        <Select
          size="sm"
          value={String(task.priority ?? 0)}
          ariaLabel={t("agents.priority.title")}
          onChange={(value) => void setPlanning(task.id, { priority: Number(value) })}
          options={PRIORITY.map((entry) => ({ value: String(entry.value), label: t(entry.labelKey) }))}
        />
      </span>
      <Tooltip label={t("agents.dueHint")}>
        <label className="flex shrink-0 items-center gap-1">
          <CalendarClock size={13} className={due?.overdue ? "text-[var(--cf-danger)]" : undefined} />
          <DateField
            size="sm"
            clearable
            value={task.due_date ?? ""}
            onChange={(v) => void setPlanning(task.id, { dueDate: v })}
            ariaLabel={t("agents.dueHint")}
            placeholder={t("dateField.none")}
            className={`w-[150px] ${due?.overdue ? "text-[var(--cf-danger)]" : ""}`}
          />
        </label>
      </Tooltip>
      <label className="flex min-w-0 flex-1 items-center gap-1">
        <Tag size={13} className="shrink-0" />
        <input
          value={labels}
          onChange={(e) => setLabels(e.target.value)}
          onBlur={commitLabels}
          onKeyDown={(e) => {
            if (e.key === "Enter") commitLabels();
          }}
          placeholder={t("agents.labelsPlaceholder")}
          spellCheck={false}
          className={fieldClass({ size: "sm", className: "min-w-0 flex-1" })}
        />
      </label>
      {cost && (
        <Tooltip label={t("agents.costHint")}>
          <span className="flex shrink-0 items-center gap-1 tabular-nums">
            <Coins size={13} />
            {cost}
          </span>
        </Tooltip>
      )}
    </div>
  );
}
