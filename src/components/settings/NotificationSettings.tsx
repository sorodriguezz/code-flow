/**
 * What the app tells you about, and how loudly.
 *
 * These preferences existed before this screen did — they just had nowhere to live. The sound
 * toggle was inside the notification bell's own popover, which is a reasonable place to *find* it
 * once and an unreasonable place to look for it ever again: it is the only application preference
 * in the app that was not behind the Settings window.
 *
 * Three questions, in the order somebody actually asks them: what does it sound like, does it reach
 * me when I am not looking at the app, and which of these do I care about at all. The sound
 * catalogue has its own pane, with a preview for each cue.
 */

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { Bell, BellOff, Check, Play, RotateCcw, Volume1, Volume2, VolumeX } from "lucide-react";
import { nativePermission, requestNativePermission } from "../../lib/nativeNotify";
import {
  NOTIFICATION_SOUNDS,
  previewNotificationSound,
  soundById,
  type NotificationSoundDef,
  type NotificationSoundId,
} from "../../lib/notificationSound";
import { NOTIFICATION_SOURCE_LABEL, notify, type NotificationSource } from "../../state/notificationStore";
import { usePreferencesStore } from "../../state/preferencesStore";
import { NOTICE_DEFAULTS, NOTICE_SPOTS, useNoticePositionStore, type NoticeKind } from "../../state/noticePositionStore";
import {
  APPEARANCE_DEFAULTS,
  COLORBLIND_COLORS,
  DURATION_MS,
  MAX_VISIBLE_RANGE,
  NOTICE_CLICKS,
  NOTICE_DURATIONS,
  NOTICE_GAPS,
  NOTICE_GROUPINGS,
  NOTICE_MOTIONS,
  NOTICE_PRESETS,
  NOTICE_OFFSETS,
  NOTICE_PALETTES,
  NOTICE_SPEEDS,
  NOTICE_TEXT_SIZES,
  NOTICE_TONES,
  piecesFor,
  RESET_GROUPS,
  TEXT_SCALE,
  toneColors,
  useNoticeAppearanceStore,
  type NoticeAppearance,
  type NoticeResetGroup,
  type NoticeTarget,
  type NoticeToneKey,
} from "../../state/noticeAppearanceStore";
import { ColorSwatchPicker } from "../common/ColorSwatchPicker";
import { NoticeStage } from "./notices/NoticeStage";
import {
  ClickPicture,
  CountPicture,
  DurationPicture,
  GapPicture,
  GroupingPicture,
  MiniNotice,
  MotionPicture,
  OffsetPicture,
  PalettePicture,
  RepeatsPicture,
  StickyPicture,
  SwipePicture,
  VisualChoice,
  VisualToggle,
} from "./notices/NoticeVisuals";
import { Select } from "../common/Select";
import { useShortcutChord } from "../../lib/useShortcutHint";
import { NoticeStyleBuilder } from "./NoticeStyleBuilder";
import type { TranslationKey } from "../../lib/i18n/translations";
import { useSpeechStore } from "../../state/speechStore";
import { useUiStore } from "../../state/uiStore";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { useT } from "../../state/languageStore";
import { Checkbox } from "../common/Checkbox";
import { buttonClass, iconButtonClass } from "../common/Button";
import { rowClass } from "../common/recipes";
import { Note, Panel, SettingsHeader } from "../api/settingsChrome";
import { onRadioKeys, PaneBlock, SettingsRail, useSectionTab } from "./settingsNav";
import { tabsFor } from "../../lib/settingsCatalog";

/** Every source, in the order the bell groups them. Derived from the label map so a source added
 *  there cannot be forgotten here. */
const SOURCES = Object.keys(NOTIFICATION_SOURCE_LABEL) as NotificationSource[];

/**
 * A labelled switch with its explanation underneath, which is the shape every toggle on this screen
 * takes.
 *
 * The label wraps rather than truncating — as everything in this window now does. A preference you
 * can only half-read is a preference you have to toggle to understand.
 */
function Toggle({
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div className={`py-2 ${disabled ? "opacity-50" : ""}`}>
      <label className="flex cursor-pointer items-start gap-2.5">
        <span className="mt-[1px] shrink-0">
          <Checkbox checked={checked} onChange={disabled ? () => {} : onChange} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block break-words text-[13px] leading-snug text-[var(--cf-text)]">{label}</span>
          {hint && (
            <span className="mt-0.5 block break-words text-[11px] leading-snug text-[var(--cf-text-muted)]">
              {hint}
            </span>
          )}
        </span>
      </label>
    </div>
  );
}

const SCORE_W = 56;
const SCORE_H = 22;
const SCORE_PAD = 4;

/** Scores for generated tones, actual waveforms for recordings. Both span the full cue. */
function ScoreGlyph({ sound, playing }: { sound: NotificationSoundDef; playing: number | null }) {
  const pitches = sound.score.map((note) => Math.log2(note.hz));
  const high = pitches.length ? Math.max(...pitches) : 0;
  const low = pitches.length ? Math.min(...pitches) : 0;
  const middle = (high + low) / 2;
  const span = Math.max(high - low, 1);
  const y = (hz: number) => SCORE_H / 2 - ((Math.log2(hz) - middle) / span) * (SCORE_H - SCORE_PAD * 2);
  const x = (seconds: number) => SCORE_PAD + (seconds / sound.length) * (SCORE_W - SCORE_PAD * 2);

  return (
    <span
      aria-hidden
      className="relative block shrink-0 overflow-hidden rounded-[5px] bg-[var(--cf-sunken)] shadow-[inset_0_0_0_1px_var(--cf-border)]"
      style={{ width: SCORE_W, height: SCORE_H }}
    >
      <svg viewBox={`0 0 ${SCORE_W} ${SCORE_H}`} width={SCORE_W} height={SCORE_H} className="absolute inset-0">
        {sound.waveform ? sound.waveform.map((amplitude, index) => {
          const height = Math.max(2, amplitude * (SCORE_H - SCORE_PAD * 2));
          return (
            <rect key={index} x={SCORE_PAD + index * 2} y={(SCORE_H - height) / 2}
              width={1.2} height={height} rx={0.6} fill="currentColor" />
          );
        }) : sound.score.map((note, index) => (
          <rect key={index} x={x(note.at)} y={y(note.hz) - 1}
            width={Math.max(3, x(note.at + note.dur * 0.65) - x(note.at))}
            height={2} rx={1} fill="currentColor" />
        ))}
      </svg>
      {playing !== null && (
        <span key={playing} className="cf-score-playhead" style={{ animationDuration: `${sound.length}s` }} />
      )}
    </span>
  );
}

/** What it sounds like: whether it sounds at all, how loud, and which cue. */
function SoundPane() {
  const t = useT();
  const enabled = usePreferencesStore((s) => s.notificationSoundEnabled);
  const setEnabled = usePreferencesStore((s) => s.setNotificationSoundEnabled);
  const soundId = usePreferencesStore((s) => s.notificationSoundId);
  const setSoundId = usePreferencesStore((s) => s.setNotificationSoundId);
  const volume = usePreferencesStore((s) => s.notificationSoundVolume);
  const setVolume = usePreferencesStore((s) => s.setNotificationSoundVolume);

  // The slider's position while it is being dragged. Saved, and heard, once it is let go: a setting
  // write per pixel would announce itself to every window, and a preview per pixel is a stutter.
  const [draft, setDraft] = useState<number | null>(null);
  const shown = draft ?? volume;

  // Which row's playhead is running, and a count that restarts it.
  const [playing, setPlaying] = useState<{ id: NotificationSoundId; run: number } | null>(null);
  const stopTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(stopTimer.current), []);

  const play = (id: NotificationSoundId, level = shown) => {
    previewNotificationSound(id, level);
    setPlaying((previous) => ({ id, run: (previous?.run ?? 0) + 1 }));
    window.clearTimeout(stopTimer.current);
    stopTimer.current = window.setTimeout(() => setPlaying(null), soundById(id).length * 1000 + 120);
  };

  const commitVolume = () => {
    if (draft === null) return;
    void setVolume(draft);
    play(soundId, draft);
    setDraft(null);
  };

  const VolumeIcon = shown === 0 ? VolumeX : shown < 50 ? Volume1 : Volume2;

  return (
    <>
      <div>
        <Toggle
          label={t("notifications.soundLabel")}
          hint={t("notifications.soundHint")}
          checked={enabled}
          onChange={(value) => {
            void setEnabled(value);
            // Turning it on plays it, as the bell's switch does — nobody should have to wait for a
            // background job to hear what they just agreed to.
            if (value) play(soundId);
          }}
        />

        {/* Usable with the sound off: choosing and trying one is how somebody decides to turn it on. */}
        <label className="flex items-center gap-2.5 py-2">
          <span className="w-[72px] shrink-0 text-[13px] text-[var(--cf-text)]">{t("notifications.volume")}</span>
          <VolumeIcon size={14} className="shrink-0 text-[var(--cf-text-muted)]" />
          <input
            type="range"
            min={0}
            max={100}
            step={1}
            value={shown}
            onChange={(event) => setDraft(Number(event.target.value))}
            onPointerUp={commitVolume}
            onKeyUp={commitVolume}
            onBlur={commitVolume}
            className="w-full max-w-[280px] accent-[var(--cf-accent)]"
          />
          <span className="w-10 shrink-0 text-right text-[12px] tabular-nums text-[var(--cf-text-muted)]">{shown}%</span>
        </label>
      </div>

      <PaneBlock title={t("notifications.toneHeading")}>
        {/* Two columns once the pane is wide enough for each name and its preview. */}
        <div className="@container">
          <div
            role="radiogroup"
            aria-label={t("notifications.toneHeading")}
            onKeyDown={onRadioKeys}
            className="grid grid-cols-1 gap-x-3 gap-y-0.5 @[560px]:grid-cols-2"
          >
            {NOTIFICATION_SOUNDS.map((sound) => {
              const selected = sound.id === soundId;
              return (
                <button
                  key={sound.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  // One tab stop for the group, on the chosen sound; the arrows do the rest.
                  tabIndex={selected ? 0 : -1}
                  onClick={() => {
                    if (!selected) void setSoundId(sound.id);
                    play(sound.id);
                  }}
                  className={rowClass(selected, "min-h-11 gap-3 py-1.5")}
                >
                  <span className={selected || playing?.id === sound.id ? "text-[var(--cf-accent)]" : "text-[var(--cf-text-faint)]"}>
                    <ScoreGlyph sound={sound} playing={playing?.id === sound.id ? playing.run : null} />
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="break-words text-[13px] leading-snug text-[var(--cf-text)]">{t(sound.labelKey)}</span>
                    <span className="break-words text-[11px] leading-snug text-[var(--cf-text-muted)]">{t(sound.hintKey)}</span>
                  </span>
                  {selected ? (
                    <Check size={14} className="shrink-0 text-[var(--cf-accent)]" />
                  ) : (
                    <span aria-hidden className="w-3.5 shrink-0" />
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </PaneBlock>
    </>
  );
}

/** Whether it reaches you when you are not looking: the system's own notifications, and the button
 *  that proves the whole chain — bell, sound and banner — works. */
function DeliveryPane() {
  const t = useT();
  const nativeEnabled = usePreferencesStore((s) => s.nativeNotificationsEnabled);
  const setNativeEnabled = usePreferencesStore((s) => s.setNativeNotificationsEnabled);
  const onlyBackground = usePreferencesStore((s) => s.nativeNotificationsOnlyBackground);
  const setOnlyBackground = usePreferencesStore((s) => s.setNativeNotificationsOnlyBackground);
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const focusAuto = usePreferencesStore((s) => s.notificationFocusAuto);
  const setFocusAuto = usePreferencesStore((s) => s.setNotificationFocusAuto);
  const focusManual = usePreferencesStore((s) => s.notificationFocusManual);
  const setFocusManual = usePreferencesStore((s) => s.setNotificationFocusManual);

  const [permission, setPermission] = useState<"granted" | "denied" | "default" | null>(null);

  useEffect(() => {
    void nativePermission().then(setPermission);
  }, []);

  /**
   * Turning it on is what asks the OS. Turning it off never does — revoking is ours to do, and
   * asking again on the way out would be a prompt for nothing.
   */
  const toggleNative = async (value: boolean) => {
    if (!value) {
      await setNativeEnabled(false);
      return;
    }
    const answer = permission === "granted" ? "granted" : await requestNativePermission();
    setPermission(answer);
    await setNativeEnabled(answer === "granted");
  };

  return (
    <>
      <Toggle
        label={t("notifications.systemLabel")}
        hint={t("notifications.systemHint")}
        checked={nativeEnabled}
        disabled={permission === "denied"}
        onChange={(value) => void toggleNative(value)}
      />

      {permission === "denied" && <Note tone="warning">{t("notifications.systemDenied")}</Note>}

      {/* Only meaningful once the system notifications are on — shown always but inert, rather
          than appearing and disappearing under the pointer as the switch above is flipped. */}
      <div className="pl-6">
        <Toggle
          label={t("notifications.onlyBackgroundLabel")}
          hint={t("notifications.onlyBackgroundHint")}
          checked={onlyBackground}
          disabled={!nativeEnabled}
          onChange={(value) => void setOnlyBackground(value)}
        />
      </div>

      {/* Focus mode: quiet while you talk or dictate, and on demand. What waits on you still
          gets through, without the voice. */}
      <Toggle
        label={t("notifications.focusAutoLabel")}
        hint={t("notifications.focusAutoHint")}
        checked={focusAuto}
        onChange={(value) => void setFocusAuto(value)}
      />
      <Toggle
        label={t("notifications.focusManualLabel")}
        hint={t("notifications.focusManualHint")}
        checked={focusManual}
        onChange={(value) => void setFocusManual(value)}
      />
      <QuietBlocks />

      <p className="py-2 text-[11px] leading-snug text-[var(--cf-text-muted)]">{t("notifications.historyHint")}</p>

      <button
        type="button"
        onClick={() =>
          notify({
            source: "chat",
            workspaceId,
            titleKey: "notifications.testTitle",
            detail: t("notifications.settingsTitle"),
            status: "success",
            test: true,
          })
        }
        className={buttonClass({ variant: "secondary", size: "sm", className: "mt-2" })}
      >
        <Volume2 size={13} />
        {t("notifications.testButton")}
      </button>
    </>
  );
}

/** «Restablecer» for one group of settings; inert while they already are the defaults. */
function ResetButton({ group }: { group: NoticeResetGroup }) {
  const appearance = useNoticeAppearanceStore();
  const keys = RESET_GROUPS[group] as readonly (keyof NoticeAppearance)[];
  const atDefault = keys.every((key) => {
    // The levels' pieces only matter while they are split off.
    if ((key === "important" || key === "waiting") && !appearance.byLevel) return true;
    return JSON.stringify(appearance[key]) === JSON.stringify(APPEARANCE_DEFAULTS[key]);
  });
  return <ResetLook disabled={atDefault} onClick={() => void appearance.reset(group)} />;
}

function ResetLook({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  const t = useT();
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      title={t("notifications.resetHint")}
      className={buttonClass({ variant: "ghost", size: "sm", className: "shrink-0 disabled:opacity-40" })}
    >
      <RotateCcw size={12} />
      {t("notifications.reset")}
    </button>
  );
}

const TONE_THEME_VAR: Record<NoticeToneKey, string> = {
  success: "var(--cf-success)",
  error: "var(--cf-danger)",
  warning: "var(--cf-warning)",
  info: "var(--cf-text-muted)",
  action: "var(--cf-accent)",
};

/** The pieces a picture about the built notices draws with: the cards', or a plain card when they are the goo one. */
function builtPieces(appearance: NoticeAppearance) {
  const candidates = [piecesFor(appearance, "cards"), piecesFor(appearance, "toasts"), ...(appearance.byLevel ? [appearance.important, appearance.waiting] : [])];
  return candidates.find((pieces) => pieces.shape !== "goo") ?? NOTICE_PRESETS.card;
}

function allGooOf(appearance: NoticeAppearance) {
  const candidates = [piecesFor(appearance, "cards"), piecesFor(appearance, "toasts"), ...(appearance.byLevel ? [appearance.important, appearance.waiting] : [])];
  return candidates.every((pieces) => pieces.shape === "goo");
}

/**
 * How the floating notices look (Ajustes › Notificaciones › Apariencia). Every option is chosen by
 * its picture, and the big preview on top shows every kind and level at once (user, 2026-12-12).
 * Three questions: what they look like, in which colours, and how big the text is.
 */
function AppearancePane() {
  const t = useT();
  const appearance = useNoticeAppearanceStore();
  const [target, setTarget] = useState<NoticeTarget>("cards");
  const allGoo = allGooOf(appearance);
  const built = builtPieces(appearance);
  const colors = toneColors(appearance);
  const themeColors = NOTICE_TONES.map((tone) => TONE_THEME_VAR[tone]);
  const paletteColors: Record<(typeof NOTICE_PALETTES)[number], string[]> = {
    standard: themeColors,
    colorblind: NOTICE_TONES.map((tone, i) => COLORBLIND_COLORS[tone] ?? themeColors[i]),
    custom: NOTICE_TONES.map((tone, i) => appearance.colors[tone] ?? themeColors[i]),
  };

  return (
    <>
      <NoticeStage mode="gallery" target={target} />

      <PaneBlock title={t("notifications.lookHeading")} hint={t("notifications.lookHint")} action={<ResetButton group="style" />}>
        <NoticeStyleBuilder target={target} onTarget={setTarget} />
      </PaneBlock>

      <PaneBlock title={t("notifications.colorsHeading")} hint={t("notifications.colorsHint")} action={<ResetButton group="colors" />}>
        <VisualChoice
          label={t("notifications.paletteLabel")}
          value={appearance.palette}
          onChange={(palette) => void appearance.setBehavior({ palette })}
          options={NOTICE_PALETTES.map((palette) => ({
            value: palette,
            label: t(`notifications.palette.${palette}` as TranslationKey),
            isDefault: APPEARANCE_DEFAULTS.palette === palette,
            visual: <PalettePicture colors={paletteColors[palette]} />,
          }))}
          hint={t(`notifications.palette.${appearance.palette}Hint` as TranslationKey)}
          min={150}
        />
        {appearance.palette === "custom" && (
          <div className="flex flex-wrap gap-1.5 pb-1">
            {NOTICE_TONES.map((tone) => (
              <ColorSwatchPicker
                key={tone}
                value={appearance.colors[tone] ?? ""}
                allowNone
                noneColor={TONE_THEME_VAR[tone]}
                noneTitle={t("notifications.palette.themeColor")}
                align="start"
                title={t("notifications.toneColorPick", { tone: t(`notifications.tone.${tone}` as TranslationKey) })}
                trigger={
                  <span className="inline-flex h-[30px] items-center gap-1.5 rounded-md border border-[var(--cf-border)] px-2.5 text-[12.5px] text-[var(--cf-text)] hover:bg-[var(--cf-hover)]">
                    <span aria-hidden className="h-3.5 w-3.5 rounded-full shadow-[inset_0_0_0_1px_rgb(0_0_0/0.15)]" style={{ background: colors[tone] ?? TONE_THEME_VAR[tone] }} />
                    {t(`notifications.tone.${tone}` as TranslationKey)}
                  </span>
                }
                onChange={(color) => {
                  const next = { ...appearance.colors };
                  if (color) next[tone] = color;
                  else delete next[tone];
                  void appearance.setBehavior({ colors: next });
                }}
              />
            ))}
          </div>
        )}
      </PaneBlock>

      <PaneBlock title={t("notifications.textHeading")} hint={t("notifications.textHint")} action={<ResetButton group="text" />}>
        <VisualChoice
          label={t("notifications.textSizeLabel")}
          value={appearance.textSize}
          onChange={(textSize) => void appearance.setBehavior({ textSize })}
          disabled={allGoo}
          note={allGoo ? t("notifications.styleNotForGoo") : undefined}
          min={150}
          options={NOTICE_TEXT_SIZES.map((size) => ({
            value: size,
            label: t(`notifications.textSize.${size}` as TranslationKey),
            isDefault: APPEARANCE_DEFAULTS.textSize === size,
            visual: <MiniNotice pieces={built} scale={0.5} style={{ "--cf-notice-scale": TEXT_SCALE[size] } as CSSProperties} />,
          }))}
        />
      </PaneBlock>
    </>
  );
}

/**
 * How the floating notices move and behave (Ajustes › Notificaciones › Comportamiento). Each option
 * is drawn — the motions loop in their tiles — and the big preview on top plays a stream of notices
 * with everything as chosen, starting over whenever something changes.
 */
function BehaviorPane() {
  const t = useT();
  const appearance = useNoticeAppearanceStore();
  const allGoo = allGooOf(appearance);
  const built = builtPieces(appearance);
  const seconds = (ms: number) => t("notifications.secondsShort", { n: Math.round(ms / 1000) });
  const longest = DURATION_MS.long.serious;

  return (
    <>
      <NoticeStage mode="live" />

      <PaneBlock title={t("notifications.motionHeading")} hint={t("notifications.motionHint")} action={<ResetButton group="motion" />}>
        <VisualChoice
          label={t("notifications.motionLabel")}
          value={appearance.motion}
          onChange={(motion) => void appearance.set({ motion })}
          hint={t(`notifications.motion.${appearance.motion}Hint` as TranslationKey)}
          options={NOTICE_MOTIONS.map((motion) => ({
            value: motion,
            label: t(`notifications.motion.${motion}` as TranslationKey),
            isDefault: APPEARANCE_DEFAULTS.motion === motion,
            visual: <MotionPicture motion={motion} speed={appearance.speed} />,
          }))}
        />
        <VisualChoice
          label={t("notifications.speedLabel")}
          value={appearance.speed}
          onChange={(speed) => void appearance.set({ speed })}
          min={150}
          options={NOTICE_SPEEDS.map((speed) => ({
            value: speed,
            label: t(`notifications.speed.${speed}` as TranslationKey),
            isDefault: APPEARANCE_DEFAULTS.speed === speed,
            visual: <MotionPicture motion={appearance.motion === "none" ? "slide" : appearance.motion} speed={speed} />,
          }))}
        />
      </PaneBlock>

      <PaneBlock title={t("notifications.timingHeading")} hint={t("notifications.timingHint")} action={<ResetButton group="timing" />}>
        <VisualChoice
          label={t("notifications.durationLabel")}
          value={appearance.duration}
          onChange={(duration) => void appearance.setBehavior({ duration })}
          min={150}
          hint={t("notifications.durationHint", {
            plain: seconds(DURATION_MS[appearance.duration].plain),
            serious: seconds(DURATION_MS[appearance.duration].serious),
          })}
          options={NOTICE_DURATIONS.map((duration) => ({
            value: duration,
            label: t(`notifications.duration.${duration}` as TranslationKey),
            sub: seconds(DURATION_MS[duration].plain),
            isDefault: APPEARANCE_DEFAULTS.duration === duration,
            visual: <DurationPicture ms={DURATION_MS[duration].plain} longest={longest} />,
          }))}
        />
        <VisualToggle
          label={t("notifications.errorsStickyLabel")}
          hint={t("notifications.errorsStickyHint")}
          checked={appearance.errorsSticky}
          onChange={(errorsSticky) => void appearance.setBehavior({ errorsSticky })}
          offLabel={t("notifications.errorsStickyOff")}
          onLabel={t("notifications.errorsStickyOn")}
          off={<StickyPicture sticky={false} />}
          on={<StickyPicture sticky />}
        />
        <VisualChoice
          label={t("notifications.maxVisibleLabel")}
          value={String(appearance.maxVisible)}
          onChange={(value) => void appearance.setBehavior({ maxVisible: Number(value) })}
          hint={t("notifications.maxVisibleHint")}
          min={84}
          options={Array.from({ length: MAX_VISIBLE_RANGE.max - MAX_VISIBLE_RANGE.min + 1 }, (_, i) => {
            const n = MAX_VISIBLE_RANGE.min + i;
            return { value: String(n), label: String(n), isDefault: n === APPEARANCE_DEFAULTS.maxVisible, visual: <CountPicture count={n} /> };
          })}
        />
      </PaneBlock>

      <PaneBlock title={t("notifications.stackingHeading")} hint={t("notifications.stackingHint")} action={<ResetButton group="stacking" />}>
        <VisualChoice
          label={t("notifications.groupingLabel")}
          value={appearance.grouping}
          onChange={(grouping) => void appearance.set({ grouping })}
          hint={t(`notifications.grouping.${appearance.grouping}Hint` as TranslationKey)}
          min={150}
          options={NOTICE_GROUPINGS.map((grouping) => ({
            value: grouping,
            label: t(`notifications.grouping.${grouping}` as TranslationKey),
            isDefault: APPEARANCE_DEFAULTS.grouping === grouping,
            visual: <GroupingPicture grouping={grouping} />,
          }))}
        />
        <VisualToggle
          label={t("notifications.groupRepeatsLabel")}
          hint={t("notifications.groupRepeatsHint")}
          checked={appearance.groupRepeats}
          onChange={(groupRepeats) => void appearance.setBehavior({ groupRepeats })}
          offLabel={t("notifications.groupRepeatsOff")}
          onLabel={t("notifications.groupRepeatsOn")}
          off={<RepeatsPicture grouped={false} />}
          on={<RepeatsPicture grouped />}
        />
      </PaneBlock>

      <PaneBlock title={t("notifications.handHeading")} hint={t("notifications.handHint")} action={<ResetButton group="hand" />}>
        <VisualChoice
          label={t("notifications.clickLabel")}
          value={appearance.clickAction}
          onChange={(clickAction) => void appearance.setBehavior({ clickAction })}
          hint={t(`notifications.click.${appearance.clickAction}Hint` as TranslationKey)}
          min={150}
          options={NOTICE_CLICKS.map((click) => ({
            value: click,
            label: t(`notifications.click.${click}` as TranslationKey),
            isDefault: APPEARANCE_DEFAULTS.clickAction === click,
            visual: <ClickPicture click={click} />,
          }))}
        />
        <VisualToggle
          label={t("notifications.swipeLabel")}
          hint={t("notifications.swipeHint")}
          checked={appearance.swipe}
          onChange={(swipe) => void appearance.setBehavior({ swipe })}
          offLabel={t("notifications.swipeOff")}
          onLabel={t("notifications.swipeOn")}
          off={<SwipePicture swipe={false} />}
          on={<SwipePicture swipe />}
        />
        <VisualToggle
          label={t("notifications.progressLabel")}
          hint={t(allGoo ? "notifications.progressHintClassic" : "notifications.progressHint")}
          checked={appearance.progress}
          disabled={allGoo}
          onChange={(progress) => void appearance.set({ progress })}
          offLabel={t("notifications.progressOff")}
          onLabel={t("notifications.progressOn")}
          off={<MiniNotice pieces={built} />}
          on={<MiniNotice pieces={built} progress />}
        />
      </PaneBlock>
    </>
  );
}

/**
 * Where the floating notices appear (Ajustes › Notificaciones › Posición, its own tab since the
 * user asked for it on 2026-12-12): a window for each kind to click a spot in, how far from the
 * edge and how far apart — all seen in the big preview above as it changes.
 */
function PositionPane() {
  const t = useT();
  const appearance = useNoticeAppearanceStore();
  const spots = useNoticePositionStore((s) => s.spots);
  const setSpot = useNoticePositionStore((s) => s.setSpot);
  const spotsAtDefault = spots.toasts === NOTICE_DEFAULTS.toasts && spots.popups === NOTICE_DEFAULTS.popups;

  return (
    <>
      <NoticeStage mode="live" />

      <PaneBlock
        title={t("notifications.positionLabel")}
        hint={t("notifications.positionSharedHint")}
        action={
          <ResetLook
            disabled={spotsAtDefault}
            onClick={() => {
              void setSpot("toasts", NOTICE_DEFAULTS.toasts);
              void setSpot("popups", NOTICE_DEFAULTS.popups);
            }}
          />
        }
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <SpotPicker kind="toasts" />
          <SpotPicker kind="popups" />
        </div>
      </PaneBlock>

      <PaneBlock title={t("notifications.placeHeading")} hint={t("notifications.placeHint")} action={<ResetButton group="place" />}>
        <VisualChoice
          label={t("notifications.offsetLabel")}
          value={appearance.offset}
          onChange={(offset) => void appearance.setBehavior({ offset })}
          min={150}
          options={NOTICE_OFFSETS.map((offset) => ({
            value: offset,
            label: t(`notifications.offset.${offset}` as TranslationKey),
            isDefault: APPEARANCE_DEFAULTS.offset === offset,
            visual: <OffsetPicture px={{ near: 2, normal: 12, far: 32 }[offset]} />,
          }))}
        />
        <VisualChoice
          label={t("notifications.gapLabel")}
          value={appearance.gap}
          onChange={(gap) => void appearance.setBehavior({ gap })}
          min={150}
          options={NOTICE_GAPS.map((gap) => ({
            value: gap,
            label: t(`notifications.gap.${gap}` as TranslationKey),
            isDefault: APPEARANCE_DEFAULTS.gap === gap,
            visual: <GapPicture px={{ tight: 6, normal: 12, loose: 20 }[gap]} />,
          }))}
        />
      </PaneBlock>
    </>
  );
}

/** Every half hour of the day, for the focus schedule. */
const HALF_HOURS = Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`);

/** Focus on a schedule, and presentation mode — the two quiet-on-purpose switches, under focus mode. */
function QuietBlocks() {
  const t = useT();
  const appearance = useNoticeAppearanceStore();
  const chord = useShortcutChord();
  const presentationKey = chord("notices.presentation");
  const schedule = appearance.focusSchedule;
  const setSchedule = (change: Partial<typeof schedule>) => void appearance.setBehavior({ focusSchedule: { ...schedule, ...change } });
  const times = HALF_HOURS.map((time) => ({ value: time, label: time }));
  const built = builtPieces(appearance);

  return (
    <>
      <div className="pl-6">
        <Toggle
          label={t("notifications.focusScheduleLabel")}
          hint={t("notifications.focusScheduleHint")}
          checked={schedule.on}
          onChange={(on) => setSchedule({ on })}
        />
        <div className={`flex flex-wrap items-center gap-2 pb-2 pl-[26px] text-[12.5px] text-[var(--cf-text-muted)] ${schedule.on ? "" : "pointer-events-none opacity-50"}`}>
          <span>{t("notifications.focusFrom")}</span>
          <Select size="sm" value={schedule.from} options={times} onChange={(from) => setSchedule({ from })} ariaLabel={t("notifications.focusFrom")} disabled={!schedule.on} />
          <span>{t("notifications.focusTo")}</span>
          <Select size="sm" value={schedule.to} options={times} onChange={(to) => setSchedule({ to })} ariaLabel={t("notifications.focusTo")} disabled={!schedule.on} />
          {schedule.from > schedule.to && <span className="text-[11px]">{t("notifications.focusOvernight")}</span>}
        </div>
      </div>

      <PaneBlock title={t("notifications.presentationHeading")} hint={t("notifications.presentationHint")} action={<ResetButton group="presenting" />}>
        <VisualToggle
          label={presentationKey ? `${t("notifications.presentationLabel")} (${presentationKey})` : t("notifications.presentationLabel")}
          hint={t("notifications.presentationToggleHint")}
          checked={appearance.presentation}
          onChange={(presentation) => void appearance.setBehavior({ presentation })}
          offLabel={t("notifications.presentationOff")}
          onLabel={t("notifications.presentationOn")}
          off={<MiniNotice pieces={built} />}
          on={<MiniNotice pieces={built} bare />}
        />
        <Toggle
          label={t("notifications.presentationWithFocusLabel")}
          hint={t("notifications.presentationWithFocusHint")}
          checked={appearance.presentationWithFocus}
          onChange={(presentationWithFocus) => void appearance.setBehavior({ presentationWithFocus })}
        />
      </PaneBlock>
    </>
  );
}

/**
 * Where one kind of floating notice appears: a window with its six spots, the chosen one holding a
 * notice of that kind's shape. The two kinds — the app's messages and errors, and the bell's
 * notifications — are placed apart (user, 2026-10-15).
 */
function SpotPicker({ kind }: { kind: NoticeKind }) {
  const t = useT();
  const spot = useNoticePositionStore((s) => s.spots[kind]);
  const setSpot = useNoticePositionStore((s) => s.setSpot);
  const label = t(kind === "toasts" ? "notifications.positionToasts" : "notifications.positionPopups");
  const shape = kind === "toasts" ? { width: "46%", height: 12, borderRadius: 999 } : { width: "52%", height: 26, borderRadius: 4 };

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span className="text-[13px] font-medium text-[var(--cf-text)]">{label}</span>
      <div
        role="radiogroup"
        aria-label={label}
        onKeyDown={onRadioKeys}
        className="relative grid h-[150px] grid-cols-3 grid-rows-2 overflow-hidden rounded-lg border border-[var(--cf-border)] bg-[var(--cf-bg)]"
      >
        <span aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-[14px] border-b border-[var(--cf-border)] bg-[var(--cf-surface)]" />
        <span aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-[10px] border-t border-[var(--cf-border)] bg-[var(--cf-surface)]" />
        {NOTICE_SPOTS.map((option) => {
          const [edge, align] = option.split("-");
          const selected = spot === option;
          return (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={selected}
              tabIndex={selected ? 0 : -1}
              title={t(`notifications.position.${option}` as TranslationKey)}
              aria-label={t(`notifications.position.${option}` as TranslationKey)}
              onClick={() => void setSpot(kind, option)}
              className={`group relative flex px-2 ${edge === "top" ? "items-start pt-[20px]" : "items-end pb-[16px]"} ${
                align === "left" ? "justify-start" : align === "right" ? "justify-end" : "justify-center"
              } hover:bg-[color-mix(in_oklab,var(--cf-accent)_6%,transparent)]`}
            >
              <span
                className={`block transition-colors ${
                  selected
                    ? "bg-[var(--cf-accent)] shadow-[0_4px_12px_-4px_var(--cf-accent)]"
                    : "border border-dashed border-[color-mix(in_oklab,var(--cf-text)_18%,transparent)] group-hover:border-[var(--cf-accent)] group-hover:bg-[color-mix(in_oklab,var(--cf-accent)_14%,transparent)]"
                }`}
                style={shape}
              />
            </button>
          );
        })}
      </div>
      <span className="text-[11px] leading-snug text-[var(--cf-text-muted)]">
        {t(kind === "toasts" ? "notifications.positionToastsHint" : "notifications.positionPopupsHint")}
        {" · "}
        {t(`notifications.position.${spot}` as TranslationKey)}
        {spot === NOTICE_DEFAULTS[kind] && ` (${t("notifications.position.default").toLowerCase()})`}
      </span>
    </div>
  );
}

/**
 * Each source, five ways it can reach you: a row in the bell, a card on screen, the system's own
 * notification, a tone, and the thinking mark saying it. A source turned off is not recorded at all,
 * so the rest go with it — except what waits on an answer, which no switch here can lose. «Voz» is off for every source until chosen — a voice nobody asked for is the
 * fastest way to have the feature switched off for good.
 */
function SourcesPane() {
  const t = useT();
  const muted = usePreferencesStore((s) => s.mutedNotificationSources);
  const silent = usePreferencesStore((s) => s.silentNotificationSources);
  const spoken = usePreferencesStore((s) => s.spokenNotificationSources);
  const setMuted = usePreferencesStore((s) => s.setNotificationSourceMuted);
  const setSilent = usePreferencesStore((s) => s.setNotificationSourceSilent);
  const setSpoken = usePreferencesStore((s) => s.setNotificationSourceSpoken);
  const cardless = usePreferencesStore((s) => s.cardlessNotificationSources);
  const nativeMuted = usePreferencesStore((s) => s.nativeMutedNotificationSources);
  const setCardless = usePreferencesStore((s) => s.setNotificationSourceCardless);
  const setNativeMuted = usePreferencesStore((s) => s.setNotificationSourceNativeMuted);
  const head = "px-2 py-1.5 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[var(--cf-text-faint)]";

  return (
    <div>
      <p className="mb-3 flex flex-wrap items-center gap-x-1.5 text-[12px] leading-snug text-[var(--cf-text-muted)]">
        <span>{t("notifications.voiceWhere")}</span>
        <button
          type="button"
          className="text-[var(--cf-accent)] hover:underline"
          onClick={() => useUiStore.getState().openSettingsAt("voice", "reading")}
        >
          {t("speech.title")}
        </button>
      </p>
      <div className="overflow-x-auto rounded-lg border border-[var(--cf-border)]">
        <table className="w-full border-collapse text-[13px]">
          <thead>
            <tr className="border-b border-[var(--cf-border)] text-left">
              <th className={head}>{t("notifications.sourceColumn")}</th>
              <th className={`${head} w-[68px] text-center`}>{t("notifications.columnShow")}</th>
              <th className={`${head} w-[68px] text-center`} title={t("notifications.columnCardHint")}>{t("notifications.columnCard")}</th>
              <th className={`${head} w-[68px] text-center`} title={t("notifications.columnNativeHint")}>{t("notifications.columnNative")}</th>
              <th className={`${head} w-[68px] text-center`}>{t("notifications.columnSound")}</th>
              <th className={`${head} w-[68px] text-center`}>{t("notifications.columnVoice")}</th>
              <th className={`${head} w-[44px]`}>
                <span className="sr-only">{t("notifications.columnHear")}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {SOURCES.map((source) => {
              const off = muted.includes(source);
              const label = t(NOTIFICATION_SOURCE_LABEL[source]);
              return (
                <tr key={source} className="border-b border-[var(--cf-border)] last:border-b-0">
                  <td className="px-2 py-1">
                    <span className={`flex items-center gap-2 break-words leading-snug ${off ? "text-[var(--cf-text-muted)]" : "text-[var(--cf-text)]"}`}>
                      {off ? <BellOff size={13} className="shrink-0 text-[var(--cf-text-faint)]" /> : <Bell size={13} className="shrink-0 text-[var(--cf-text-muted)]" />}
                      {label}
                    </span>
                  </td>
                  <td className="px-2 py-1 text-center">
                    <span className="inline-flex" title={t("notifications.columnShow")}>
                      <Checkbox checked={!off} onChange={(value) => void setMuted(source, !value)} />
                    </span>
                  </td>
                  <td className={`px-2 py-1 text-center ${off ? "opacity-40" : ""}`}>
                    <span className="inline-flex" title={t("notifications.columnCardHint")}>
                      <Checkbox checked={!off && !cardless.includes(source)} onChange={off ? () => {} : (value) => void setCardless(source, !value)} />
                    </span>
                  </td>
                  <td className={`px-2 py-1 text-center ${off ? "opacity-40" : ""}`}>
                    <span className="inline-flex" title={t("notifications.columnNativeHint")}>
                      <Checkbox checked={!off && !nativeMuted.includes(source)} onChange={off ? () => {} : (value) => void setNativeMuted(source, !value)} />
                    </span>
                  </td>
                  <td className={`px-2 py-1 text-center ${off ? "opacity-40" : ""}`}>
                    <span className="inline-flex" title={t("notifications.columnSound")}>
                      <Checkbox checked={!off && !silent.includes(source)} onChange={off ? () => {} : (value) => void setSilent(source, !value)} />
                    </span>
                  </td>
                  <td className={`px-2 py-1 text-center ${off ? "opacity-40" : ""}`}>
                    <span className="inline-flex" title={t("notifications.columnVoice")}>
                      <Checkbox checked={!off && spoken.includes(source)} onChange={off ? () => {} : (value) => void setSpoken(source, value)} />
                    </span>
                  </td>
                  <td className="px-1 py-1 text-center">
                    <button
                      type="button"
                      aria-label={t("notifications.hearSource", { source: label })}
                      title={t("notifications.hearSource", { source: label })}
                      className={iconButtonClass({ size: "xs" })}
                      onClick={() => useSpeechStore.getState().say(t("notifications.voiceSample", { source: label }), "test", { interrupt: true })}
                    >
                      <Play size={11} />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function NotificationSettings() {
  const t = useT();
  const tabs = tabsFor("notifications");
  const [tab, setTab] = useSectionTab("notifications", tabs, "sound");
  const active = tabs.find((entry) => entry.id === tab) ?? tabs[0];

  // The source list is much taller than the four switches, so arriving at one while scrolled
  // through the other would start it in the middle. Same fix as `EditorSettings`: land at the top
  // before the frame is painted rather than as a visible correction after it.
  const paneRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    paneRef.current?.scrollTo({ top: 0 });
  }, [tab]);

  return (
    <section className="flex h-full min-h-0 flex-col">
      <div className="shrink-0">
        <SettingsHeader title={t("notifications.settingsTitle")} hint={t("notifications.settingsHint")} />
      </div>

      <div className="flex min-h-0 flex-1 gap-4">
        <SettingsRail tabs={tabs} active={tab} onSelect={setTab} layoutId="cf-notifications-settings-pill" />

        <div ref={paneRef} className="min-w-0 flex-1 overflow-y-scroll pb-6">
          <Panel>
            {/* The rail names the pane, so no heading is repeated here — but the hint says what the
                label cannot, so it stays. Same call as the editor and AI sections. */}
            {active?.hintKey && (
              <p className="mb-3 text-[12px] leading-snug text-[var(--cf-text-muted)]">{t(active.hintKey)}</p>
            )}

            {tab === "sound" && <SoundPane />}
            {tab === "appearance" && <AppearancePane />}
            {tab === "behavior" && <BehaviorPane />}
            {tab === "position" && <PositionPane />}
            {tab === "delivery" && <DeliveryPane />}
            {tab === "sources" && <SourcesPane />}
          </Panel>
        </div>
      </div>
    </section>
  );
}
