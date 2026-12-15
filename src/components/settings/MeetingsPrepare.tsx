import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, Circle, Sparkles, Volume2, Loader2 } from "lucide-react";
import { Button } from "../common/Button";
import { formatBytes } from "./localModelRow";
import { dictationMicPermission, dictationMicRequest, dictationMicSettings, type MicPermission } from "../../lib/tauri/dictationCommands";
import { useMeetingsStore } from "../../state/meetingsStore";
import { useDictationStore } from "../../state/dictationStore";
import { useVoiceFitStore } from "../../state/voiceFitStore";
import { useT } from "../../state/languageStore";
import { essentialModel, openSetupWizard, setupNeeds } from "../notes/meetings/meetingSetupState";

/**
 * The top of Settings › Reuniones: whether a meeting can be recorded right now, what is missing,
 * and one button that prepares it — the microphone's permission and one model to write meetings
 * with, nothing more (voice separation is offered after the first meeting). «Probar audio» opens the
 * wizard's last step: the microphone and the output, each with its meter.
 */
export function MeetingsPrepare() {
  const t = useT();
  const status = useMeetingsStore((s) => s.status);
  const settings = useMeetingsStore((s) => s.settings);
  const progress = useDictationStore((s) => s.progress);
  const installing = useDictationStore((s) => s.installing);
  const fit = useVoiceFitStore((s) => s.fit);
  const [mic, setMic] = useState<MicPermission | null>(null);
  const [preparing, setPreparing] = useState(false);

  const readMic = useCallback(() => void dictationMicPermission().then(setMic).catch(() => setMic("unknown")), []);
  useEffect(() => {
    readMic();
    void useVoiceFitStore.getState().load();
    void useDictationStore.getState().load();
    window.addEventListener("focus", readMic);
    return () => window.removeEventListener("focus", readMic);
  }, [readMic]);

  const needs = status ? setupNeeds(status, settings, mic) : [];
  const essential = useMemo(() => essentialModel(status?.models ?? [], fit?.picks.meetingsFinal), [status, fit]);
  const downloading = essential ? progress[essential.id] : undefined;
  const busy = preparing || (essential !== null && installing === essential.id);
  const percent = downloading && downloading.total > 0 ? Math.round((downloading.done / downloading.total) * 100) : null;

  const prepare = async () => {
    setPreparing(true);
    try {
      if (mic === "undetermined") setMic(await dictationMicRequest().catch(() => "unknown" as const));
      else if (mic === "denied") void dictationMicSettings().catch(() => {});
      // The cloud's key is typed, not downloaded: the wizard's step asks for it.
      if (needs.includes("cloudKey")) return openSetupWizard(1);
      if (needs.includes("model") && essential) {
        await useDictationStore.getState().install(essential.id);
        await useMeetingsStore.getState().refreshStatus();
      }
    } finally {
      setPreparing(false);
    }
  };

  if (!status) return null;
  const ready = needs.length === 0;
  const items: { key: string; ok: boolean; label: string }[] = [
    { key: "mic", ok: !needs.includes("mic"), label: t("meetings.prepare.mic") },
    settings.transcriber === "cloud"
      ? { key: "cloud", ok: !needs.includes("cloudKey"), label: t("meetings.prepare.cloud") }
      : {
          key: "model",
          ok: !needs.includes("model"),
          label: essential && needs.includes("model") ? t("meetings.prepare.modelNamed", { name: essential.label, size: formatBytes(essential.sizeBytes + essential.engineBytes) }) : t("meetings.prepare.model"),
        },
  ];

  return (
    <div className={`mb-4 flex flex-col gap-3 rounded-[12px] border p-4 ${ready ? "border-[var(--cf-border)] bg-[var(--cf-surface-2)]" : "border-[var(--cf-accent-line)] bg-[var(--cf-accent-soft)]"}`}>
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-[14px] font-semibold">{ready ? t("meetings.prepare.ready") : t("meetings.prepare.missing")}</div>
          <div className="text-[12px] text-[var(--cf-text-muted)]">{ready ? t("meetings.prepare.readyHint") : t("meetings.prepare.missingHint")}</div>
        </div>
        <Button size="sm" variant="secondary" onClick={() => openSetupWizard(2)}>
          <Volume2 size={12} />
          {t("meetings.prepare.test")}
        </Button>
        {!ready && (
          <Button size="sm" variant="primary" disabled={busy} onClick={() => void prepare()}>
            {busy ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
            {busy && percent !== null ? t("meetings.prepare.downloading", { pct: percent }) : t("meetings.prepare.all")}
          </Button>
        )}
      </div>
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {items.map((item) => (
          <li key={item.key} className="flex items-center gap-2 text-[12.5px]">
            {item.ok ? <Check size={13} className="shrink-0 text-[var(--cf-success)]" /> : <Circle size={11} className="shrink-0 text-[var(--cf-warning)]" />}
            <span className={item.ok ? "text-[var(--cf-text-muted)]" : ""}>{item.label}</span>
          </li>
        ))}
        {status.voicesSupported && !status.voicesInstalled && (
          <li className="flex items-center gap-2 text-[12.5px] text-[var(--cf-text-muted)]">
            <Circle size={11} className="shrink-0 opacity-50" />
            <span>{t("meetings.prepare.voicesLater")}</span>
          </li>
        )}
      </ul>
    </div>
  );
}
