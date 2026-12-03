import { Check, CheckCheck } from "lucide-react";
import { useT } from "../../state/languageStore";

/**
 * How far a message written mid-turn got, read like a messaging app's ticks (user, 2026-12-02:
 * «necesito que tenga un visto y los ticks para que se sepa que el modelo lo tomó»):
 *
 * - `queued`: one grey tick — written, waiting in the queue; the turn has not been offered it.
 * - `offered`: two grey ticks — handed to the running turn (`steeredTo`); the model reads it at its
 *   next step, or it goes out as the next turn.
 * - `read`: two ticks in the accent and «Visto» — the model took it in this turn (`ai:steer`
 *   `absorbed`), which is the only way a message lands under the question as «añadido».
 */
export type SteerStage = "queued" | "offered" | "read";

export function SteerTicks({ stage, showLabel = false }: { stage: SteerStage; showLabel?: boolean }) {
  const t = useT();
  const label = t(stage === "read" ? "chat.steerRead" : stage === "offered" ? "chat.steerOffered" : "chat.steerQueued");
  const tone = stage === "read" ? "text-[var(--cf-accent)]" : "text-[var(--cf-text-faint)]";
  return (
    <span title={label} aria-label={label} className={`inline-flex shrink-0 items-center gap-0.5 text-[10.5px] font-medium ${tone}`}>
      {stage === "queued" ? <Check size={12} className="shrink-0" /> : <CheckCheck size={12} className="shrink-0" />}
      {showLabel && <span>{t(stage === "read" ? "chat.steerSeen" : stage === "offered" ? "chat.steerDelivered" : "chat.steerWaiting")}</span>}
    </span>
  );
}
