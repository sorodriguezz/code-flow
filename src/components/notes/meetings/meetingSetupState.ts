import { create } from "zustand";
import { dictationInputs, dictationMicPermission, type DictationModel, type MicPermission } from "../../../lib/tauri/dictationCommands";
import { meetingsOutputs, type MeetingsStatus } from "../../../lib/tauri/meetingsCommands";
import { useDictationStore } from "../../../state/dictationStore";
import { useMeetingsStore, type MeetingSettings } from "../../../state/meetingsStore";

/**
 * Getting a meeting ready to record without a trip to Settings:
 *
 * - **The wizard** (Permisos → Transcripción → Probar audio) when something a recording needs is
 *   missing: the microphone refused, no model to write the meeting with, or the cloud without its
 *   key. Opened by a start («Reunión ahora», the detected call, `:notes meeting`), it ends in
 *   «Empezar a grabar» and the meeting records; opened from Settings, it ends in «Listo».
 * - **The check before recording** the first time, and again whenever the microphone or the output
 *   that would be recorded is another one than the last time — a headset put on since. Kind,
 *   microphone and output, each with its meter, and «Grabar».
 *
 * One host per window draws them (`MeetingSetupHost`); a window without one starts as before.
 */

export type MeetingKind = "virtual" | "room";
export type SetupNeed = "mic" | "model" | "cloudKey";
export type SetupMode = "wizard" | "check";

interface SetupRequest {
  mode: SetupMode;
  kind: MeetingKind;
  /** `true` when a start waits on it: the last button records. */
  starting: boolean;
  /** The wizard's first step shown. */
  step: number;
  resolve: (kind: MeetingKind | null) => void;
}

interface SetupStore {
  request: SetupRequest | null;
  hosts: number;
}

export const useMeetingSetupStore = create<SetupStore>(() => ({ request: null, hosts: 0 }));

/** Called by the host as it mounts; the returned function as it goes. */
export function registerSetupHost(): () => void {
  useMeetingSetupStore.setState((s) => ({ hosts: s.hosts + 1 }));
  return () => useMeetingSetupStore.setState((s) => ({ hosts: s.hosts - 1 }));
}

/** A model the final pass can write a meeting with is downloaded and runs. */
export function hasMeetingModel(models: DictationModel[]): boolean {
  return models.some((m) => m.usable && m.features.includes("meetingsFinal"));
}

/** The one model «Preparar» downloads: the one recommended for meetings on this computer, else the
 *  first that can write one. Nothing else is installed until it is asked for. */
export function essentialModel(models: DictationModel[], recommended: string | undefined): DictationModel | null {
  const capable = models.filter((m) => m.features.includes("meetingsFinal"));
  return capable.find((m) => m.id === recommended) ?? capable[0] ?? null;
}

/** What a recording still needs, in the order the wizard asks for it. */
export function setupNeeds(status: MeetingsStatus | null, settings: MeetingSettings, mic: MicPermission | null): SetupNeed[] {
  const needs: SetupNeed[] = [];
  if (mic === "denied" || mic === "undetermined") needs.push("mic");
  if (!status) return needs;
  if (settings.transcriber === "cloud") {
    // A server of the user's own may need no key; only the hosted services always do.
    const url = settings.cloudUrl.trim();
    const hosted = !url || url.includes("openai.com") || url.includes("groq.com");
    if (hosted && !status.cloudKey) needs.push("cloudKey");
  } else if (!hasMeetingModel(status.models)) {
    needs.push("model");
  }
  return needs;
}

/** The microphone and the output a recording would use now, as `"mic|output"` resolved ids: the
 *  system's own resolved to which one that is, so plugging a headset in changes it. */
export async function currentDevices(): Promise<string> {
  const [inputs, outputs] = await Promise.all([dictationInputs().catch(() => []), meetingsOutputs().catch(() => [])]);
  const micChoice = useDictationStore.getState().device;
  const outChoice = useMeetingsStore.getState().settings.output;
  const mic = (micChoice && inputs.some((i) => i.id === micChoice) ? micChoice : inputs.find((i) => i.isDefault)?.id) ?? "";
  const out = (outChoice && outputs.some((o) => o.id === outChoice) ? outChoice : outputs.find((o) => o.isDefault)?.id) ?? "";
  return `${mic}|${out}`;
}

/** Remembers the devices a recording was checked with, so the check waits for the next change. */
export async function rememberDevices(): Promise<void> {
  const devices = await currentDevices();
  if (devices !== useMeetingsStore.getState().settings.checkedDevices) {
    await useMeetingsStore.getState().saveSetting("checked", devices).catch(() => {});
  }
}

async function freshState() {
  const meetings = useMeetingsStore.getState();
  await Promise.all([
    meetings.status ? Promise.resolve() : meetings.refreshStatus(),
    meetings.loadSettings(),
    useDictationStore.getState().load(),
  ]);
  const mic = await dictationMicPermission().catch(() => null);
  const { status, settings } = useMeetingsStore.getState();
  return { status, settings, mic };
}

function ask(mode: SetupMode, kind: MeetingKind, starting: boolean, step = 0): Promise<MeetingKind | null> {
  return new Promise((resolve) => {
    useMeetingSetupStore.getState().request?.resolve(null);
    useMeetingSetupStore.setState({ request: { mode, kind, starting, step, resolve } });
  });
}

/** Settles the open request: the kind to record, or `null` when it was closed. */
export function settleSetup(kind: MeetingKind | null) {
  const request = useMeetingSetupStore.getState().request;
  useMeetingSetupStore.setState({ request: null });
  request?.resolve(kind);
}

/**
 * Before a meeting records: the wizard when something is missing, the check when the devices are
 * new, nothing otherwise. Resolves with the kind to record (the check may change it), or `null`
 * when the user closed it. `checked: true` — started from a place that already shows the
 * microphone and the output with their meters — skips the check and remembers the devices.
 */
export async function prepareToRecord(kind: MeetingKind, opts: { checked?: boolean } = {}): Promise<MeetingKind | null> {
  if (useMeetingSetupStore.getState().hosts <= 0) return kind;
  const { status, settings, mic } = await freshState();
  if (setupNeeds(status, settings, mic).length > 0) return ask("wizard", kind, true);
  if (opts.checked) {
    void rememberDevices();
    return kind;
  }
  if ((await currentDevices()) !== settings.checkedDevices) return ask("check", kind, true);
  return kind;
}

/** The wizard opened on purpose (Settings › Reuniones), at `step` (2 = «Probar audio»), ending in «Listo». */
export function openSetupWizard(step = 0): void {
  void ask("wizard", "virtual", false, step);
}
