import { create } from "zustand";
import { getSetting, setSetting } from "../lib/tauri/commands";
import { watchSettings } from "../lib/settingsSync";
import { pushErrorToast } from "./toastStore";

const KEY = "team_call_faces";

/** Whether the agents of a call have a face (`lib/visi`) or show their provider's mark. */
interface CallFacesState {
  on: boolean;
  /** This window could not draw one: no WebGL, or a shader that did not compile. */
  unavailable: boolean;
  load: () => void;
  set: (on: boolean) => void;
}

export const useCallFacesStore = create<CallFacesState>((set) => ({
  on: true,
  unavailable: false,
  load: () => void getSetting(KEY).then((value) => set({ on: value !== "0" })).catch(() => {}),
  set: (on) => {
    set({ on });
    void setSetting(KEY, on ? "1" : "0").catch((error) => pushErrorToast(String(error)));
  },
}));

watchSettings([KEY], () => useCallFacesStore.getState().load());
