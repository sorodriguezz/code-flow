import { describe, expect, it } from "vitest";
import type { DictationModel } from "../../../lib/tauri/dictationCommands";
import type { MeetingsStatus } from "../../../lib/tauri/meetingsCommands";
import { useMeetingsStore, type MeetingSettings } from "../../../state/meetingsStore";
import { essentialModel, hasMeetingModel, prepareToRecord, setupNeeds } from "./meetingSetupState";
import { outputOptions } from "./OutputPicker";

const model = (id: string, extra: Partial<DictationModel> = {}): DictationModel => ({
  id,
  family: "whisper",
  label: id,
  sizeBytes: 100,
  installed: false,
  usable: false,
  engineBytes: 0,
  languages: [],
  translates: false,
  licence: "MIT",
  features: ["dictation", "meetingsFinal"],
  ...extra,
});

const status = (models: DictationModel[], cloudKey = false) => ({ models, cloudKey }) as unknown as MeetingsStatus;
const settings = (extra: Partial<MeetingSettings> = {}): MeetingSettings => ({ ...useMeetingsStore.getState().settings, ...extra });

describe("setupNeeds", () => {
  it("asks for the microphone, then a model, when nothing is ready", () => {
    expect(setupNeeds(status([model("a")]), settings(), "undetermined")).toEqual(["mic", "model"]);
    expect(setupNeeds(status([model("a")]), settings(), "denied")).toEqual(["mic", "model"]);
  });

  it("is ready with a usable meetings model and the microphone allowed — or unknown, as on Windows", () => {
    const ready = [model("a", { installed: true, usable: true })];
    expect(setupNeeds(status(ready), settings(), "granted")).toEqual([]);
    expect(setupNeeds(status(ready), settings(), "unknown")).toEqual([]);
  });

  it("does not count a model that cannot write a meeting", () => {
    const canary = model("c", { installed: true, usable: true, features: ["dictation"] });
    expect(hasMeetingModel([canary])).toBe(false);
    expect(setupNeeds(status([canary]), settings(), "granted")).toEqual(["model"]);
  });

  it("in the cloud, asks for the key of a hosted service and not for a model", () => {
    expect(setupNeeds(status([]), settings({ transcriber: "cloud" }), "granted")).toEqual(["cloudKey"]);
    expect(setupNeeds(status([], true), settings({ transcriber: "cloud" }), "granted")).toEqual([]);
    // A server of the user's own may need no key.
    expect(setupNeeds(status([]), settings({ transcriber: "cloud", cloudUrl: "http://localhost:8000/v1" }), "granted")).toEqual([]);
  });
});

describe("essentialModel", () => {
  it("is the one recommended for meetings here, else the first that can write one", () => {
    const models = [model("tiny", { features: ["dictation"] }), model("small"), model("turbo")];
    expect(essentialModel(models, "turbo")?.id).toBe("turbo");
    expect(essentialModel(models, "tiny")?.id).toBe("small");
    expect(essentialModel(models, undefined)?.id).toBe("small");
    expect(essentialModel([], "turbo")).toBeNull();
  });
});

describe("prepareToRecord", () => {
  it("starts as before in a window with no host to draw the wizard", async () => {
    await expect(prepareToRecord("room")).resolves.toBe("room");
  });
});

describe("outputOptions", () => {
  const t = ((key: string, params?: Record<string, string>) => (params?.name ? `${key}:${params.name}` : key)) as never;
  it("names the system's output, lists every one, and keeps a pinned one that is unplugged", () => {
    const outputs = [
      { id: "spk", name: "Speakers", isDefault: true },
      { id: "pods", name: "AirPods", isDefault: false },
    ];
    expect(outputOptions(outputs, "", t).map((o) => o.value)).toEqual(["", "spk", "pods"]);
    expect(outputOptions(outputs, "", t)[0].label).toBe("meetings.output.defaultNamed:Speakers");
    const gone = outputOptions(outputs, "usb-headset", t);
    expect(gone[gone.length - 1]).toEqual({ value: "usb-headset", label: "meetings.output.absent" });
  });
});
