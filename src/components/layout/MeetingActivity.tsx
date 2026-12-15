import { useEffect, useState } from "react";
import { AudioLines, FileText, Pause, Play, Square, Trash2 } from "lucide-react";
import { Tooltip } from "../common/Tooltip";
import { ContextMenu, type MenuItem } from "../common/ContextMenu";
import { ensureMeetingEvents, useMeetingsStore } from "../../state/meetingsStore";
import { meetingsDetail } from "../../lib/tauri/meetingsCommands";
import { revealNote } from "../../lib/notesBridge";
import { pushErrorToast } from "../../state/toastStore";
import { useT } from "../../state/languageStore";

function clock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}` : `${pad(Math.floor(total / 60))}:${pad(total % 60)}`;
}

/**
 * «Reuniones» in the bar: the meeting being recorded — a red dot and its time, from every view and
 * window — or the one being finished, with how far along it is. Nothing at all otherwise, the rule
 * `FlowsActivity` keeps. Pressing a recording opens its menu: its note, pause, stop — stop always
 * there, so a recording whose note was lost or is somewhere out of reach can still be ended from
 * here. Pressing one being finished opens its note.
 */
export function MeetingActivity() {
  const t = useT();
  const recording = useMeetingsStore((s) => s.status?.recording ?? null);
  const processing = useMeetingsStore((s) => s.status?.processing ?? null);
  const queued = useMeetingsStore((s) => s.status?.queued.length ?? 0);
  const progress = useMeetingsStore((s) => (s.status?.processing ? s.progress[s.status.processing] : undefined));
  const at = useMeetingsStore((s) => s.statusAt);
  const [now, setNow] = useState(Date.now());
  const [menu, setMenu] = useState<DOMRect | null>(null);

  useEffect(() => ensureMeetingEvents(), []);
  useEffect(() => {
    if (!recording || recording.paused) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [recording]);

  if (!recording && !processing) return null;

  // Wherever the Notes app is — its island when it has one — on the meeting's own workspace.
  const open = (meetingId: string) =>
    void meetingsDetail(meetingId)
      .then(({ meeting }) => revealNote(meeting.workspaceId, meeting.noteId))
      .catch((error: unknown) => pushErrorToast(String(error)));

  if (recording) {
    const elapsed = recording.paused ? recording.elapsedMs : recording.elapsedMs + Math.max(0, now - at);
    const meetings = useMeetingsStore.getState();
    const items: MenuItem[] = [
      { label: t("meetings.bar.open"), icon: FileText, onClick: () => open(recording.meetingId) },
      {
        label: recording.paused ? t("meetings.resume") : t("meetings.pause"),
        icon: recording.paused ? Play : Pause,
        onClick: () => void meetings.pause(recording.meetingId, !recording.paused),
      },
      { label: t("meetings.stop"), icon: Square, separated: true, onClick: () => void meetings.stop(recording.meetingId) },
      { label: t("meetings.discard"), icon: Trash2, danger: true, onClick: () => void meetings.discard(recording.meetingId) },
    ];
    return (
      <>
        <Tooltip label={recording.paused ? t("meetings.bar.paused") : t("meetings.bar.recording")} description={t("meetings.bar.menu")}>
          <button
            type="button"
            onClick={(event) => {
              setMenu(event.currentTarget.getBoundingClientRect());
            }}
            className="flex h-[22px] items-center gap-[5px] rounded-md px-1.5 text-[12px] tabular-nums text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
          >
            <span className={`h-[7px] w-[7px] rounded-full bg-[var(--cf-danger)] ${recording.paused ? "opacity-40" : "animate-pulse"}`} aria-hidden />
            {clock(elapsed)}
          </button>
        </Tooltip>
        {menu && (
          <ContextMenu
            x={menu.left}
            y={menu.top}
            anchor={{ top: menu.top, bottom: menu.bottom, left: menu.left, right: menu.right }}
            items={items}
            onClose={() => setMenu(null)}
          />
        )}
      </>
    );
  }
  const percent = progress ? Math.round(progress.fraction * 100) : null;
  return (
    <Tooltip label={t("meetings.bar.processing")} description={queued > 0 ? t("meetings.bar.queued", { n: queued }) : undefined}>
      <button
        type="button"
        onClick={() => processing && open(processing)}
        className="flex h-[22px] items-center gap-[5px] rounded-md px-1.5 text-[12px] tabular-nums text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
      >
        <AudioLines size={13} className="text-[var(--cf-accent)]" />
        {percent !== null ? `${percent} %` : "…"}
      </button>
    </Tooltip>
  );
}
