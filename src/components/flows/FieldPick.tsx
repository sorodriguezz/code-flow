import { ChoicesButton } from "./ConnectorLookup";
import { inputFieldsKey } from "../../lib/flows/inputFields";
import type { FlowChoice } from "../../lib/tauri/flowsCommands";
import { useT } from "../../state/languageStore";

/**
 * The list button of a field-name entry: the fields of the node's input (`inputFieldChoices`),
 * picked instead of typed from memory. The entry stays free text; with nothing to read yet (no run,
 * nothing declared upstream) the button says so.
 */
export function FieldPick({ choices, onPick }: { choices: FlowChoice[] | null | undefined; onPick: (value: string) => void }) {
  const t = useT();
  if (!choices) return null;
  return (
    <ChoicesButton
      cacheKey={inputFieldsKey(choices)}
      load={async () => choices}
      blocked={choices.length ? null : t("flows.choices.needsInput")}
      onPick={(choice) => onPick(choice.value)}
    />
  );
}
