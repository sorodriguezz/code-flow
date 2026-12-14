import { useEffect, useState } from "react";
import { Select } from "../common/Select";
import { EFFORT_LABEL, NEUTRAL_EFFORTS, fitEffort } from "../../lib/effortLevels";
import { useT } from "../../state/languageStore";

/**
 * Whether `(provider, model)` takes a reasoning level, asked of the backend each time the pair
 * changes. `null` while the answer is on its way, so the caller can keep the control hidden rather
 * than flash one that may not apply.
 */
export function useEffortSupport(provider: string, model: string, ask: (provider: string, model: string) => Promise<boolean>) {
  const [supported, setSupported] = useState<boolean | null>(null);
  useEffect(() => {
    if (!provider) {
      setSupported(false);
      return;
    }
    let live = true;
    setSupported(null);
    ask(provider, model)
      .then((answer) => live && setSupported(answer))
      .catch(() => live && setSupported(false));
    return () => {
      live = false;
    };
  }, [provider, model, ask]);
  return supported;
}

/** The reasoning level as a field: the model's own steps (`useEffortLevels`) plus «the CLI's own
 *  default». A level the model lacks is shown as the step it will run at. */
export function EffortSelect({ value, onChange, levels = NEUTRAL_EFFORTS }: { value: string; onChange: (effort: string) => void; levels?: string[] }) {
  const t = useT();
  return (
    <Select
      size="field"
      value={fitEffort(value, levels) ?? ""}
      onChange={onChange}
      ariaLabel={t("chat.effortTitle")}
      options={["", ...levels].map((level) => ({ value: level, label: t(EFFORT_LABEL[level] ?? "chat.effortDefault") }))}
    />
  );
}
