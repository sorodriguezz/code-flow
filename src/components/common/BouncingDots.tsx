/**
 * The loading mark of a whole page or panel: three dots in the accent, bouncing one after the
 * other — the same the editor shows while a file opens. Only there: what loads inside a button, a
 * row, a tab, a menu entry, a toolbar or a status icon keeps the spinning circle (user ask,
 * 2026-12-15 — the dots everywhere were wrong). Skeletons stay: they show the shape of what's coming.
 *
 * `md` is the panel's centred placeholder; `sm` is for a narrow pane's placeholder.
 */
export function LoadingDots({
  size = "md",
  className = "",
  label,
}: {
  size?: "sm" | "md";
  className?: string;
  /** When the dots stand alone (no text beside them), what they mean to a screen reader. */
  label?: string;
}) {
  const dot = size === "sm" ? "h-1 w-1" : "h-1.5 w-1.5";
  const a11y = label
    ? { role: "img", "aria-label": label }
    : { "aria-hidden": true };
  return (
    <span
      {...a11y}
      className={`inline-flex shrink-0 items-center ${size === "sm" ? "gap-[3px]" : "gap-1"} ${className}`}
    >
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className={`cf-bounce-dot ${dot} rounded-full bg-[var(--cf-accent-fill)]`}
          style={{ animationDelay: `${i * 0.15}s` }}
        />
      ))}
    </span>
  );
}

export function BouncingDots({ label }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-2 text-[13px] text-[var(--cf-text-muted)]">
      <LoadingDots />
      {label && <span>{label}</span>}
    </div>
  );
}
