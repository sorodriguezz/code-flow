import { motion } from "framer-motion";
import { Check } from "lucide-react";
import { AGENT_COLORS, COLOR_NAMES, type AgentColor } from "../../../lib/agents/agentColors";
import { SPRING } from "../kit/ui";
import { useL } from "../state";

/** The colours an agent can wear, to choose one: in its editor, and with its face from a call. */
export function ColorSwatches({ value, onChange }: { value: string | undefined; onChange: (color: AgentColor) => void }) {
  const l = useL();
  return (
    <div className="flex flex-wrap gap-2 p-1">
      {AGENT_COLORS.map((c) => (
        <motion.button
          key={c}
          type="button"
          transition={SPRING}
          aria-label={l(COLOR_NAMES[c][0], COLOR_NAMES[c][1])}
          aria-pressed={value === c}
          title={l(COLOR_NAMES[c][0], COLOR_NAMES[c][1])}
          onClick={() => onChange(c)}
          className="grid h-7 w-7 shrink-0 place-items-center rounded-full"
          style={{ background: `var(--cf-agent-${c})`, boxShadow: value === c ? `0 0 0 2px var(--cf-surface), 0 0 0 4px var(--cf-agent-${c})` : undefined }}
        >
          {value === c && <Check className="h-3.5 w-3.5 text-white" strokeWidth={3} />}
        </motion.button>
      ))}
    </div>
  );
}
