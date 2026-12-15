import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { AnimatePresence } from "framer-motion";
import { Check, Cloud, Download, Laptop, Mic, Monitor, Users, Volume2, Loader2 } from "lucide-react";
import { Modal } from "../../crew/kit/ui";
import { Segmented } from "../../common/Segmented";
import { buttonClass } from "../../common/Button";
import { MicCheck } from "./MicCheck";
import { MicPicker } from "./MicPicker";
import { OutputPicker } from "./OutputPicker";
import { verdict } from "./micLevel";
import { CloudFields } from "../../settings/MeetingsSettings";
import { formatBytes } from "../../settings/localModelRow";
import { dictationMicPermission, dictationMicRequest, dictationMicSettings, type MicPermission } from "../../../lib/tauri/dictationCommands";
import { meetingsMonitor, meetingsOutputs, meetingsSystemAudioSettings, type OutputDevice } from "../../../lib/tauri/meetingsCommands";
import { ensureMeetingEvents, useMeetingsStore } from "../../../state/meetingsStore";
import { useDictationStore } from "../../../state/dictationStore";
import { useVoiceFitStore } from "../../../state/voiceFitStore";
import { useT } from "../../../state/languageStore";
import { essentialModel, hasMeetingModel, registerSetupHost, rememberDevices, settleSetup, useMeetingSetupStore, type MeetingKind } from "./meetingSetupState";

/**
 * Draws what `prepareToRecord` asks for in this window: the first-time wizard or the check before
 * recording (see `meetingSetupState`). Rendered once per window that can start a meeting.
 */
export function MeetingSetupHost() {
  const request = useMeetingSetupStore((s) => s.request);
  useEffect(() => registerSetupHost(), []);
  return (
    <AnimatePresence>
      {request?.mode === "wizard" && <SetupWizard key="wizard" kind={request.kind} starting={request.starting} firstStep={request.step} />}
      {request?.mode === "check" && <PreRecordCheck key="check" kind={request.kind} />}
    </AnimatePresence>
  );
}

/** The meters run while a dialog is open, and stop when it closes. */
function useMonitor(system: boolean) {
  useEffect(() => {
    ensureMeetingEvents();
    void meetingsMonitor(true, system).catch(() => {});
  }, [system]);
  useEffect(() => () => void meetingsMonitor(false).catch(() => {}), []);
  return useCallback(() => void meetingsMonitor(true, system).catch(() => {}), [system]);
}

/** The outputs, read again when the window comes back to the front. */
function useOutputs(): OutputDevice[] | null {
  const [outputs, setOutputs] = useState<OutputDevice[] | null>(null);
  useEffect(() => {
    const reload = () => void meetingsOutputs().then(setOutputs).catch(() => setOutputs([]));
    reload();
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
  }, []);
  return outputs;
}

/**
 * A short chime through the system's output — something for the computer's meter to hear without
 * opening a call. Only offered when the output recorded is the one the system plays through.
 */
function playTestSound() {
  const context = new AudioContext();
  const notes = [523.25, 659.25, 783.99, 1046.5];
  notes.forEach((frequency, index) => {
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const at = context.currentTime + index * 0.22;
    oscillator.type = "sine";
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(0.25, at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, at + 0.5);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start(at);
    oscillator.stop(at + 0.55);
  });
  window.setTimeout(() => void context.close(), 1600);
}

/** The recorded output is the one the system plays through, so a chime reaches its meter. */
function playsHere(outputs: OutputDevice[] | null, chosen: string): boolean {
  if (!chosen) return true;
  return outputs?.find((o) => o.id === chosen)?.isDefault ?? false;
}

function Pill({ tone, children }: { tone: "ok" | "warn" | "muted"; children: ReactNode }) {
  const color = tone === "ok" ? "var(--cf-success)" : tone === "warn" ? "var(--cf-warning)" : "var(--cf-text-muted)";
  return (
    <span className="shrink-0 text-[12px] font-semibold" style={{ color }}>
      {children}
    </span>
  );
}

/** Microphone and output, each with what it hears — the wizard's last step and the check's body. */
function DevicesBody({ system, onDevice }: { system: boolean; onDevice: () => void }) {
  const t = useT();
  const outputs = useOutputs();
  const output = useMeetingsStore((s) => s.settings.output);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5 rounded-[10px] border border-[var(--cf-border)] bg-[var(--cf-surface-2)] p-3">
        <span className="flex items-center gap-1.5 text-[12px] font-semibold">
          <Mic size={12} className="text-[var(--cf-text-muted)]" />
          {t("meetings.setup.micLabel")}
        </span>
        <MicPicker wide onChange={onDevice} />
        <MicCheck />
      </div>
      {system && (
        <div className="flex flex-col gap-1.5 rounded-[10px] border border-[var(--cf-border)] bg-[var(--cf-surface-2)] p-3">
          <span className="flex items-center gap-1.5 text-[12px] font-semibold">
            <Monitor size={12} className="text-[var(--cf-text-muted)]" />
            {t("meetings.setup.outputLabel")}
          </span>
          <OutputPicker wide onChange={onDevice} />
          <span className="flex flex-wrap items-center gap-2">
            <MicCheck channel="system" />
            {playsHere(outputs, output) && (
              <button type="button" className={buttonClass({ variant: "ghost", size: "sm" })} onClick={playTestSound}>
                <Volume2 size={12} />
                {t("meetings.setup.testSound")}
              </button>
            )}
          </span>
          <p className="m-0 text-[11.5px] text-[var(--cf-text-muted)]">{t(output ? "meetings.setup.outputPinned" : "meetings.setup.outputFollows")}</p>
        </div>
      )}
    </div>
  );
}

/** «Antes de grabar»: the first time, and whenever the microphone or the output is a new one. */
function PreRecordCheck({ kind: initial }: { kind: MeetingKind }) {
  const t = useT();
  const [kind, setKind] = useState<MeetingKind>(initial);
  const restart = useMonitor(kind === "virtual");
  const mic = useMeetingsStore((s) => s.meter.mic);
  const judged = verdict(mic.rms, mic.peak);
  const hint = judged === "tooLow" ? t("meetings.setup.hintLow") : judged === "tooLoud" ? t("meetings.setup.hintLoud") : t("meetings.setup.hintCheck");
  const record = () => {
    void rememberDevices();
    settleSetup(kind);
  };
  return (
    <Modal
      title={t("meetings.setup.checkTitle")}
      subtitle={t("meetings.setup.checkSubtitle")}
      onClose={() => settleSetup(null)}
      footer={
        <>
          <span className="min-w-0 flex-1 text-[12px] text-[var(--cf-text-muted)]">{hint}</span>
          <button type="button" className={buttonClass({ variant: "ghost", size: "sm" })} onClick={() => settleSetup(null)}>
            {t("common.cancel")}
          </button>
          <button type="button" className={buttonClass({ variant: "primary", size: "sm" })} onClick={record}>
            <span className="h-2 w-2 rounded-full bg-[var(--cf-danger)]" aria-hidden />
            {t("meetings.setup.record")}
          </button>
        </>
      }
    >
      <div className="self-start">
        <Segmented
          size="sm"
          layoutId="cf-meeting-check-kind"
          value={kind}
          onChange={setKind}
          options={[
            { value: "virtual", icon: Monitor, label: t("meetings.kind.virtual"), title: t("meetings.kind.virtualHint") },
            { value: "room", icon: Users, label: t("meetings.kind.room"), title: t("meetings.kind.roomHint") },
          ]}
        />
      </div>
      <DevicesBody system={kind === "virtual"} onDevice={restart} />
    </Modal>
  );
}

const STEPS = ["permissions", "transcription", "audio"] as const;

/**
 * «Preparar reuniones»: Permisos → Transcripción → Probar audio. Only what a first recording needs
 * is installed — one model to write it with; voice separation is offered after the first meeting.
 */
function SetupWizard({ kind, starting, firstStep }: { kind: MeetingKind; starting: boolean; firstStep: number }) {
  const t = useT();
  const [step, setStep] = useState(firstStep);
  const [mic, setMic] = useState<MicPermission | null>(null);
  const status = useMeetingsStore((s) => s.status);
  const settings = useMeetingsStore((s) => s.settings);
  const systemError = useMeetingsStore((s) => s.meterError.system);
  const progress = useDictationStore((s) => s.progress);
  const installing = useDictationStore((s) => s.installing);
  const fit = useVoiceFitStore((s) => s.fit);
  const restart = useMonitor(true);

  const readMic = useCallback(() => void dictationMicPermission().then(setMic).catch(() => setMic("unknown")), []);
  useEffect(() => {
    readMic();
    void useVoiceFitStore.getState().load();
    void useDictationStore.getState().load();
    // Coming back from the system's privacy settings: read again, and reopen the meters.
    const back = () => {
      readMic();
      restart();
      void useMeetingsStore.getState().refreshStatus();
    };
    window.addEventListener("focus", back);
    return () => window.removeEventListener("focus", back);
  }, [readMic, restart]);

  const models = status?.models ?? [];
  const ready = hasMeetingModel(models);
  // The essential model: the one this computer is recommended for meetings, else the first that can.
  const essential = useMemo(() => essentialModel(models, fit?.picks.meetingsFinal), [models, fit]);
  const downloading = essential ? progress[essential.id] ?? (installing === essential.id ? { phase: "downloading", done: 0, total: 0 } : null) : null;
  const percent = downloading && downloading.total > 0 ? Math.round((downloading.done / downloading.total) * 100) : null;
  const failed = downloading?.phase === "failed";
  const cloud = settings.transcriber === "cloud";
  const url = settings.cloudUrl.trim();
  const keyNeeded = cloud && (!url || url.includes("openai.com") || url.includes("groq.com")) && !status?.cloudKey;
  const micOk = mic === "granted" || mic === "unknown";
  const transcriptionOk = cloud ? !keyNeeded : ready;

  const download = () => {
    if (!essential || ready || (installing && !failed)) return;
    void useDictationStore.getState().install(essential.id).then(() => useMeetingsStore.getState().refreshStatus());
  };

  const grant = async () => {
    if (mic === "undetermined") setMic(await dictationMicRequest().catch(() => "unknown" as const));
    else void dictationMicSettings().catch(() => {});
  };

  const last = step === STEPS.length - 1;
  const finishBlocked = !micOk || !transcriptionOk;
  const next = () => {
    if (step === 1 && !cloud) download();
    if (!last) return setStep(step + 1);
    void rememberDevices();
    settleSetup(kind);
  };
  const nextLabel = !last
    ? t("meetings.setup.next")
    : !transcriptionOk && !cloud && downloading && !failed
      ? percent !== null
        ? t("meetings.setup.waitingModelPct", { pct: percent })
        : t("meetings.setup.waitingModel")
      : starting
        ? t("meetings.setup.startRecording")
        : t("meetings.setup.done");

  return (
    <Modal
      title={t("meetings.setup.title")}
      subtitle={t(starting ? "meetings.setup.stepFirst" : "meetings.setup.step", { n: step + 1, total: STEPS.length })}
      onClose={() => settleSetup(null)}
      footer={
        <>
          {step > 0 && (
            <button type="button" className={buttonClass({ variant: "ghost", size: "sm" })} onClick={() => setStep(step - 1)}>
              {t("meetings.setup.back")}
            </button>
          )}
          <span className="min-w-0 flex-1 text-[12px] text-[var(--cf-text-muted)]">
            {last && !micOk ? t("meetings.setup.needMic") : last && keyNeeded ? t("meetings.setup.needKey") : last && failed ? t("meetings.setup.downloadFailed") : ""}
          </span>
          <button type="button" disabled={last && finishBlocked} className={buttonClass({ variant: "primary", size: "sm" })} onClick={next}>
            {last && starting && !finishBlocked && <span className="h-2 w-2 rounded-full bg-[var(--cf-danger)]" aria-hidden />}
            {last && finishBlocked && downloading && !failed && <Loader2 size={12} className="animate-spin" />}
            {nextLabel}
          </button>
        </>
      }
    >
      <div className="grid grid-cols-3 gap-2">
        {STEPS.map((name, index) => (
          <button key={name} type="button" className="flex flex-col gap-1.5 text-left" onClick={() => setStep(index)}>
            <span className="h-1 rounded-full" style={{ background: index <= step ? "var(--cf-accent)" : "var(--cf-border)" }} />
            <span className={`text-[12px] ${index === step ? "font-semibold" : ""} ${index <= step ? "" : "text-[var(--cf-text-muted)]"}`}>{t(`meetings.setup.steps.${name}`)}</span>
          </button>
        ))}
      </div>

      {step === 0 && (
        <div className="flex flex-col gap-2">
          <p className="m-0 text-[13px]">{t("meetings.setup.permsIntro")}</p>
          <div className="flex items-center gap-3 rounded-[10px] border border-[var(--cf-border)] bg-[var(--cf-surface-2)] px-3 py-2.5">
            <Mic size={14} className="shrink-0 text-[var(--cf-text-muted)]" />
            <span className="min-w-0 flex-1 text-[13px]">{t("meetings.setup.permMic")}</span>
            {micOk ? (
              <Pill tone="ok">
                <Check size={12} className="mr-1 inline" />
                {t("meetings.setup.allowed")}
              </Pill>
            ) : (
              <button type="button" className={buttonClass({ variant: "secondary", size: "sm" })} onClick={() => void grant()}>
                {t("meetings.setup.allow")}
              </button>
            )}
          </div>
          <div className="flex items-center gap-3 rounded-[10px] border border-[var(--cf-border)] bg-[var(--cf-surface-2)] px-3 py-2.5">
            <Monitor size={14} className="shrink-0 text-[var(--cf-text-muted)]" />
            <span className="min-w-0 flex-1 text-[13px]">{t("meetings.setup.permSystem")}</span>
            {systemError === "SYSTEM_AUDIO_DENIED" ? (
              <button type="button" className={buttonClass({ variant: "secondary", size: "sm" })} onClick={() => void meetingsSystemAudioSettings().catch(() => {})}>
                {t("meetings.setup.allow")}
              </button>
            ) : systemError ? (
              <Pill tone="warn">{t("meetings.system.unavailable")}</Pill>
            ) : (
              <Pill tone="ok">
                <Check size={12} className="mr-1 inline" />
                {t("meetings.setup.allowed")}
              </Pill>
            )}
          </div>
          <p className="m-0 text-[11.5px] text-[var(--cf-text-muted)]">{t("meetings.setup.permsHint")}</p>
        </div>
      )}

      {step === 1 && (
        <div className="flex flex-col gap-3">
          <p className="m-0 text-[13px]">{t("meetings.setup.whereTitle")}</p>
          <div className="grid grid-cols-2 gap-2">
            {(["local", "cloud"] as const).map((where) => {
              const on = settings.transcriber === where;
              return (
                <button
                  key={where}
                  type="button"
                  onClick={() => void useMeetingsStore.getState().saveSetting("transcriber", where)}
                  className={`flex flex-col gap-1 rounded-[10px] border p-3 text-left transition-colors ${on ? "border-[var(--cf-accent)] bg-[var(--cf-accent-soft)]" : "border-[var(--cf-border)] bg-[var(--cf-surface-2)] hover:bg-[var(--cf-hover)]"}`}
                >
                  <span className="flex items-center gap-1.5 text-[13px] font-semibold">
                    {where === "local" ? <Laptop size={13} /> : <Cloud size={13} />}
                    {t(`meetings.setup.where.${where}`)}
                  </span>
                  <span className="text-[12px] text-[var(--cf-text-muted)]">{t(`meetings.setup.where.${where}Hint`)}</span>
                </button>
              );
            })}
          </div>
          {cloud ? (
            <CloudFields />
          ) : ready ? (
            <p className="m-0 flex items-center gap-1.5 text-[12px] text-[var(--cf-success)]">
              <Check size={12} />
              {t("meetings.setup.modelReady")}
            </p>
          ) : essential ? (
            <div className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--cf-text-muted)]">
              {downloading && !failed ? (
                <>
                  <Loader2 size={12} className="shrink-0 animate-spin" />
                  <span>
                    {t("meetings.setup.downloading", { name: essential.label, size: formatBytes(essential.sizeBytes + essential.engineBytes) })}
                    {percent !== null ? ` · ${percent} %` : ""}
                  </span>
                </>
              ) : (
                <>
                  <span className="min-w-0 flex-1">{t("meetings.setup.willDownload", { name: essential.label, size: formatBytes(essential.sizeBytes + essential.engineBytes) })}</span>
                  <button type="button" className={buttonClass({ variant: "secondary", size: "sm" })} onClick={download}>
                    <Download size={12} />
                    {failed ? t("meetings.setup.retry") : t("meetings.setup.download")}
                  </button>
                </>
              )}
            </div>
          ) : (
            <p className="m-0 text-[12px] text-[var(--cf-warning)]">{t("meetings.setup.noModelHere")}</p>
          )}
        </div>
      )}

      {step === 2 && (
        <div className="flex flex-col gap-3">
          <p className="m-0 text-[13px]">{t("meetings.setup.testIntro")}</p>
          <DevicesBody system onDevice={restart} />
          {!cloud && !ready && downloading && !failed && (
            <p className="m-0 text-[11.5px] text-[var(--cf-text-muted)]">
              {t("meetings.setup.downloadingBehind")}
              {percent !== null ? ` · ${percent} %` : ""}
            </p>
          )}
        </div>
      )}
    </Modal>
  );
}
