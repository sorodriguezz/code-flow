import { useCallback, useEffect, useState } from "react";
import { Select, type SelectOption } from "../../common/Select";
import { meetingsOutputs, type OutputDevice } from "../../../lib/tauri/meetingsCommands";
import { useMeetingsStore } from "../../../state/meetingsStore";
import { useT, type Translate } from "../../../state/languageStore";

/**
 * The outputs as a list to choose from: the system's own first — named, when it is known — then
 * every speaker and headset, and the chosen one even when it is unplugged now.
 */
export function outputOptions(outputs: OutputDevice[] | null, device: string, t: Translate): SelectOption[] {
  const fallback = outputs?.find((output) => output.isDefault);
  const options: SelectOption[] = [
    { value: "", label: fallback ? t("meetings.output.defaultNamed", { name: fallback.name }) : t("meetings.output.default") },
    ...(outputs ?? []).map((output) => ({ value: output.id, label: output.name })),
  ];
  if (device && outputs && !outputs.some((output) => output.id === device)) {
    options.push({ value: device, label: t("meetings.output.absent") });
  }
  return options;
}

/**
 * Which output the meeting's other voices are recorded from — the speakers or the headset the call
 * plays through. `""` follows the system's output as it changes; a pinned one stays, even when the
 * system moves to another (it comes back by itself when it is plugged in again).
 *
 * `onChange` runs once the choice is saved, with the new one and the one it replaces, for whoever
 * has the output open — the meter before a meeting, the recording during it.
 */
export function OutputPicker({ onChange, disabled = false, wide = false }: { onChange?: (next: string, previous: string) => void; disabled?: boolean; wide?: boolean }) {
  const t = useT();
  const device = useMeetingsStore((s) => s.settings.output);
  const [outputs, setOutputs] = useState<OutputDevice[] | null>(null);
  const reload = useCallback(() => {
    void meetingsOutputs().then(setOutputs).catch(() => setOutputs([]));
  }, []);
  useEffect(() => {
    reload();
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
  }, [reload]);
  return (
    <div className={wide ? "w-full" : "w-[230px] shrink-0"}>
      <Select
        size="sm"
        value={device}
        loading={outputs === null}
        disabled={disabled}
        ariaLabel={t("meetings.output.label")}
        options={outputOptions(outputs, device, t)}
        onChange={(next) => {
          if (next === device) return;
          void useMeetingsStore.getState().saveSetting("output", next).then(() => onChange?.(next, device));
        }}
      />
    </div>
  );
}
