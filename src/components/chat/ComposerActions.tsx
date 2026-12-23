import type { LucideIcon } from "lucide-react";

/** The look of a round icon button inside the panel's box. */
export const roundButton = (open: boolean) =>
  `flex h-6 w-6 shrink-0 items-center justify-center rounded-full transition-colors hover:bg-[var(--cf-hover)] ${
    open ? "bg-[var(--cf-hover)] text-[var(--cf-text)]" : "text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]"
  }`;

/** One thing you add to the message — a file, pinned context — on its own button in the box. The
 *  caret stays in the box: pressing it is part of writing. */
export function ComposerAction({ icon: Icon, label, hint, onClick }: { icon: LucideIcon; label: string; hint?: string; onClick: () => void }) {
  return (
    <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={onClick} title={hint ? `${label}\n${hint}` : label} aria-label={label} className={roundButton(false)}>
      <Icon size={14} />
    </button>
  );
}
