import { Plug } from "lucide-react";
import { buttonClass } from "../../common/Button";
import { useT } from "../../../state/languageStore";
import { useUiStore } from "../../../state/uiStore";

/** What a wiki form offers where there is no organisation to read from. */
export function ConnectAzure() {
  const t = useT();
  return (
    <button
      type="button"
      onClick={() => useUiStore.getState().openSettings("azure", "azure")}
      className={buttonClass({ variant: "secondary", size: "sm" })}
    >
      <Plug size={12} />
      {t("huReview.connectAzure")}
    </button>
  );
}
