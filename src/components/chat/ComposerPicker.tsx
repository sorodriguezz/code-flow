import { useEffect, useRef, useState, type KeyboardEvent, type MutableRefObject } from "react";
import type { LucideIcon } from "lucide-react";
import { Loader2 } from "lucide-react";

export interface PickerRow {
  key: string;
  /** What the row is — a script's name, an action, a pull request's number. */
  label: string;
  /** Said after it, faint: the script's text, where an action lives, a PR's title. */
  detail?: string;
  icon?: LucideIcon;
  /** Monospace label: commands and references, not prose. */
  mono?: boolean;
  run: () => void;
  /** What Tab does instead of `run`, when it differs: a `:` command put in the box to go on typing. */
  complete?: () => void;
}

export interface PickerModel {
  title: string;
  rows: PickerRow[];
  /** Still being read (a repository's scripts) — the dots instead of "nothing". */
  loading?: boolean;
  /** Said when there are no rows. */
  empty?: string;
  /** A line under the rows: what Enter does when nothing is picked. */
  foot?: string;
}

/**
 * The list a prefix opens over the composer — `:` (app commands and actions), `+` (captures), `#` (references) and
 * the commands that take a name (`/run`, `/logs`, `/repo`). Drawn and walked like the `/` menu:
 * arrows move, Enter or Tab pick (Tab completes a `:` command instead), Escape hides it until the
 * text changes.
 */
export function ComposerPicker({
  model,
  keysRef,
  onDismiss,
}: {
  model: PickerModel;
  keysRef: MutableRefObject<((e: KeyboardEvent) => boolean) | null>;
  onDismiss: () => void;
}) {
  const { rows } = model;
  const [active, setActive] = useState(0);
  const signature = rows.map((row) => row.key).join("|");
  useEffect(() => setActive(0), [signature]);
  const at = rows.length === 0 ? -1 : Math.min(active, rows.length - 1);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('[data-active="true"]')?.scrollIntoView({ block: "nearest" });
  }, [at]);
  useEffect(() => {
    keysRef.current = (e) => {
      if (e.nativeEvent.isComposing) return false;
      if (e.key === "Escape") {
        e.preventDefault();
        onDismiss();
        return true;
      }
      if (rows.length === 0) return false;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const step = e.key === "ArrowDown" ? 1 : -1;
        setActive((current) => (Math.min(current, rows.length - 1) + step + rows.length) % rows.length);
        return true;
      }
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey)) {
        e.preventDefault();
        const row = rows[at];
        if (e.key === "Tab" && row?.complete) row.complete();
        else row?.run();
        return true;
      }
      return false;
    };
    return () => {
      keysRef.current = null;
    };
  }, [keysRef, rows, at, onDismiss]);

  return (
    <div
      ref={listRef}
      role="listbox"
      aria-label={model.title}
      className="cf-fade-in mb-1.5 max-h-[300px] overflow-y-auto rounded-xl border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] py-1 shadow-[var(--cf-shadow)]"
    >
      <p className="flex items-center gap-2 px-3 pb-0.5 pt-1.5 text-[10.5px] font-semibold uppercase tracking-wide text-[var(--cf-text-muted)]">
        {model.title}
        {model.loading && <Loader2 size={11} className="animate-spin" />}
      </p>
      {rows.map((row, index) => {
        const Icon = row.icon;
        return (
          <button
            key={row.key}
            type="button"
            role="option"
            aria-selected={index === at}
            data-active={index === at}
            onMouseDown={(e) => e.preventDefault()}
            onClick={row.run}
            title={row.detail || undefined}
            className={`flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-[var(--cf-hover)] ${index === at ? "bg-[var(--cf-hover)]" : ""}`}
          >
            {Icon && <Icon size={12} className="shrink-0 text-[var(--cf-text-muted)]" />}
            <span className={`min-w-0 max-w-[60%] shrink-0 truncate text-[12px] text-[var(--cf-text)] ${row.mono ? "font-mono" : ""}`}>{row.label}</span>
            {row.detail && <span className="min-w-0 flex-1 truncate text-[11px] text-[var(--cf-text-muted)]">{row.detail}</span>}
          </button>
        );
      })}
      {rows.length === 0 && !model.loading && model.empty && <p className="px-3 py-1.5 text-[11.5px] text-[var(--cf-text-muted)]">{model.empty}</p>}
      {model.foot && <p className="border-t border-[var(--cf-border)] px-3 pb-0.5 pt-1.5 text-[10.5px] text-[var(--cf-text-muted)]">{model.foot}</p>}
    </div>
  );
}
