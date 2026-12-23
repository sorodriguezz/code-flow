import { apiSaveBinaryFile, apiSaveFile } from "../../lib/tauri/apiCommands";
import { isBinary, responseFileName } from "../../lib/api/responseFile";
import { translate } from "../../state/languageStore";
import { pushErrorToast, useToastStore } from "../../state/toastStore";
import type { ApiResponse } from "../../types/api";

/** Writes a response to the file the user picks — the bytes themselves when it is binary — and, when
 *  asked, opens it with whatever the system opens that kind of document with. */
export async function saveResponseToFile(response: ApiResponse, open = false): Promise<void> {
  const name = responseFileName(response);
  try {
    const path = isBinary(response)
      ? await apiSaveBinaryFile(name, response.body_base64 ?? "", open)
      : await apiSaveFile(name, response.body_text);
    if (path) useToastStore.getState().pushToast(translate("api.response.savedTo", { path }), "success");
  } catch (e) {
    pushErrorToast(String(e));
  }
}
