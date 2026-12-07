/** Notification cues inspired by https://www.typeui.sh/ui-sounds/notifications.
 * Generated scores use Web Audio; recordings ship locally for offline playback.
 * See public/sounds/typeui/SOURCE.md for provenance and the publisher's licence.
 */
import type { TranslationKey } from "./i18n/translations";
import { NOTIFICATION_SOUND_ASSETS } from "./notificationSoundAssets";
import { reportError } from "./diagnostics";
import { audioPlay } from "./tauri/speechCommands";

export type NotificationSoundId =
  | "double-ping" | "ping" | "mellow-chime" | "soft-bell" | "activity-beacon"
  | "signal-arrival" | "short-beep" | "high-chime" | "popup" | "prism"
  | "pixel" | "checkpoint" | "stardust" | "music-box" | "orbit" | "silk-strings";

export const DEFAULT_NOTIFICATION_SOUND: NotificationSoundId = "double-ping";
export const DEFAULT_NOTIFICATION_VOLUME = 70;
const MIN_GAP_MS = 900;
const CLIP_FADE_IN = 0.008;
const CLIP_FADE_OUT = 0.12;

export interface ScoreNote {
  at: number;
  hz: number;
  dur: number;
  peak: number;
  voice: "sine" | "triangle";
  attack?: number;
}

interface RecordingClip {
  offset: number;
  duration: number;
  rate: number;
}

export interface NotificationSoundDef {
  id: NotificationSoundId;
  labelKey: TranslationKey;
  hintKey: TranslationKey;
  score: readonly ScoreNote[];
  file?: string;
  clip?: RecordingClip;
  waveform?: readonly number[];
  level: number;
  length: number;
}

function recording(
  id: keyof typeof NOTIFICATION_SOUND_ASSETS,
  labelKey: TranslationKey,
  hintKey: TranslationKey,
  variant?: { id: NotificationSoundId; clip: RecordingClip; gain?: number },
): NotificationSoundDef {
  const asset = NOTIFICATION_SOUND_ASSETS[id];
  const source: NotificationSoundDef = {
    id, labelKey, hintKey, score: [],
    file: `${import.meta.env.BASE_URL}sounds/typeui/${id}.mp3`,
    ...asset,
  };
  if (!variant) return source;

  const { offset, duration, rate } = variant.clip;
  const length = duration / rate;
  const bins = asset.waveform.length;
  const waveform = Array.from({ length: bins }, (_, index) => {
    const fraction = (index + 0.5) / bins;
    const sourceBin = Math.floor((offset + fraction * duration) * bins / asset.length);
    const fade = Math.min(1, (1 - fraction) * length / CLIP_FADE_OUT);
    return asset.waveform[sourceBin] * fade;
  });
  return { ...source, id: variant.id, clip: variant.clip, level: source.level * (variant.gain ?? 1), waveform, length };
}

function prismPlucks(pitches: readonly number[]): ScoreNote[] {
  return pitches.flatMap((hz, index): ScoreNote[] => {
    const at = index * 0.1;
    const dur = index === 2 ? 0.46 : 0.28;
    return [
      { at, hz, dur, attack: 0.009, peak: 0.026 - index * 0.003, voice: "sine" },
      { at, hz: hz * 2, dur: dur * 0.55, attack: 0.008, peak: 0.0035, voice: "sine" },
      { at: at + 0.12, hz, dur: dur * 0.85, attack: 0.016, peak: 0.004, voice: "sine" },
    ];
  });
}

export const NOTIFICATION_SOUNDS: readonly NotificationSoundDef[] = [
  recording("popup", "notifications.soundDoublePing", "notifications.soundDoublePingHint", {
    id: "double-ping", clip: { offset: 0.127, duration: 0.44, rate: 1.12 },
  }),
  recording("activity-beacon", "notifications.soundPing", "notifications.soundPingHint", {
    id: "ping", clip: { offset: 0.291, duration: 0.41, rate: 1.08 },
  }),
  recording("mellow-chime", "notifications.soundMellowChime", "notifications.soundMellowChimeHint"),
  {
    id: "soft-bell", labelKey: "notifications.soundSoftBell", hintKey: "notifications.soundSoftBellHint",
    score: [
      { at: 0, hz: 987.77, dur: 0.34, attack: 0.004, peak: 0.0325, voice: "sine" },
      { at: 0, hz: 1975.53, dur: 0.24, attack: 0.004, peak: 0.011, voice: "sine" },
      { at: 0.045, hz: 493.88, dur: 0.3, attack: 0.03, peak: 0.0175, voice: "triangle" },
    ],
    level: 1, length: 0.375,
  },
  recording("activity-beacon", "notifications.soundActivityBeacon", "notifications.soundActivityBeaconHint"),
  recording("signal-arrival", "notifications.soundSignalArrival", "notifications.soundSignalArrivalHint"),
  recording("short-beep", "notifications.soundShortBeep", "notifications.soundShortBeepHint"),
  recording("high-chime", "notifications.soundHighChime", "notifications.soundHighChimeHint"),
  recording("popup", "notifications.soundPopup", "notifications.soundPopupHint"),
  {
    // Original cue: E5 → A5 → D6, with a quiet fifth under the landing and a short echo.
    // Rounded attacks and a faint octave add a modern, glassy pluck without a sharp click.
    id: "prism", labelKey: "notifications.soundPrism", hintKey: "notifications.soundPrismHint",
    score: [
      ...prismPlucks([659.25, 880, 1174.66]),
      { at: 0.2, hz: 587.33, dur: 0.38, attack: 0.025, peak: 0.009, voice: "triangle" },
      { at: 0.2, hz: 440, dur: 0.32, attack: 0.03, peak: 0.006, voice: "sine" },
    ],
    level: 1, length: 0.741,
  },
  recording("short-beep", "notifications.soundPixel", "notifications.soundPixelHint", {
    id: "pixel", clip: { offset: 0.083, duration: 0.32, rate: 1.19 }, gain: 0.6,
  }),
  recording("popup", "notifications.soundCheckpoint", "notifications.soundCheckpointHint", {
    id: "checkpoint", clip: { offset: 0.125, duration: 1.1, rate: 0.86 },
  }),
  {
    id: "stardust", labelKey: "notifications.soundStardust", hintKey: "notifications.soundStardustHint",
    score: [
      ...prismPlucks([587.33, 783.99, 987.77]),
      { at: 0.2, hz: 392, dur: 0.38, attack: 0.025, peak: 0.01, voice: "triangle" },
      { at: 0.2, hz: 493.88, dur: 0.32, attack: 0.03, peak: 0.006, voice: "sine" },
    ],
    level: 1, length: 0.741,
  },
  recording("high-chime", "notifications.soundMusicBox", "notifications.soundMusicBoxHint", {
    id: "music-box", clip: { offset: 0.02, duration: 1.03, rate: 1.12 }, gain: 0.43,
  }),
  recording("signal-arrival", "notifications.soundOrbit", "notifications.soundOrbitHint", {
    id: "orbit", clip: { offset: 0.018, duration: 1.32, rate: 0.81 }, gain: 0.91,
  }),
  recording("mellow-chime", "notifications.soundSilkStrings", "notifications.soundSilkStringsHint", {
    id: "silk-strings", clip: { offset: 0.02, duration: 0.84, rate: 0.88 },
  }),
];

/** Retired selections and unrecognised settings use the new default. */
export function soundById(id: string | null | undefined): NotificationSoundDef {
  return NOTIFICATION_SOUNDS.find((sound) => sound.id === id) ?? NOTIFICATION_SOUNDS[0];
}

export function isNotificationSoundId(value: unknown): value is NotificationSoundId {
  return NOTIFICATION_SOUNDS.some((sound) => sound.id === value);
}

/** 70 is the tuned level, 100 adds approximately 6 dB, and 0 is silence. */
export function volumeGain(volume: number): number {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(volume) ? volume : DEFAULT_NOTIFICATION_VOLUME));
  return (clamped / DEFAULT_NOTIFICATION_VOLUME) ** 2;
}

// Cache decoding per context, including concurrent requests. Failed loads can be retried.
const buffers = new WeakMap<BaseAudioContext, Map<string, Promise<AudioBuffer>>>();

async function loadRecording(ctx: BaseAudioContext, file: string): Promise<AudioBuffer> {
  let cache = buffers.get(ctx);
  if (!cache) {
    cache = new Map();
    buffers.set(ctx, cache);
  }
  const cached = cache.get(file);
  if (cached) return cached;
  const pending = fetch(file).then(async (response) => {
    if (!response.ok) throw new Error(`Unable to load notification sound: ${response.status}`);
    return ctx.decodeAudioData(await response.arrayBuffer());
  });
  cache.set(file, pending);
  try {
    return await pending;
  } catch (error) {
    cache.delete(file);
    throw error;
  }
}

/** TypeUI's compressor and makeup gain, with a final limiter after the user's volume.
 * The slider can boost above the tuned level, so the limiter must cover that boost too.
 */
function output(ctx: BaseAudioContext, volume: number, dest: AudioNode): { input: AudioNode; master: GainNode } {
  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = -34;
  compressor.knee.value = 20;
  compressor.ratio.value = 6;
  compressor.attack.value = 0.003;
  compressor.release.value = 0.18;
  const makeup = ctx.createGain();
  makeup.gain.value = 1.6;
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -2;
  limiter.knee.value = 0;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.001;
  limiter.release.value = 0.08;
  const master = ctx.createGain();
  master.gain.value = volumeGain(volume);
  compressor.connect(makeup).connect(master).connect(limiter).connect(dest);
  return { input: compressor, master };
}

/** Decodes first, then schedules ahead of currentTime so the attack is never clipped.
 * The returned volume gain controls the entire sound and can be faded or disconnected.
 */
export async function renderNotificationSound(
  ctx: BaseAudioContext,
  id: string,
  volume: number,
  dest: AudioNode = ctx.destination,
): Promise<GainNode> {
  const sound = soundById(id);
  const buffer = sound.file ? await loadRecording(ctx, sound.file) : null;
  const at = ctx.currentTime + 0.02;
  const { input, master } = output(ctx, volume, dest);
  if (buffer) {
    const source = ctx.createBufferSource();
    const gain = ctx.createGain();
    source.buffer = buffer;
    source.connect(gain).connect(input);
    if (sound.clip) {
      const end = at + sound.length;
      source.playbackRate.setValueAtTime(sound.clip.rate, at);
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(sound.level, at + CLIP_FADE_IN);
      gain.gain.setValueAtTime(sound.level, end - CLIP_FADE_OUT);
      gain.gain.linearRampToValueAtTime(0, end);
      source.start(at, sound.clip.offset);
      source.stop(end);
    } else {
      gain.gain.value = sound.level;
      source.start(at);
      source.stop(at + buffer.duration);
    }
  } else {
    for (const note of sound.score) {
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      const start = at + note.at;
      oscillator.type = note.voice;
      oscillator.frequency.setValueAtTime(note.hz, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(note.peak, start + (note.attack ?? 0.005));
      gain.gain.exponentialRampToValueAtTime(0.0001, start + note.dur);
      oscillator.connect(gain).connect(input);
      oscillator.start(start);
      oscillator.stop(start + note.dur + 0.03);
    }
  }
  return master;
}

let context: AudioContext | null = null;
let lastPlayedAt = -Infinity;
let previewing: GainNode | null = null;
let previewRequest = 0;
type AudioContextCtor = new () => AudioContext;

/** Created on a click to unlock audio in WebKit, reused for the life of the window. */
function audioContext(): AudioContext | null {
  if (context) return context;
  const ctor = window.AudioContext ??
    (window as unknown as { webkitAudioContext?: AudioContextCtor }).webkitAudioContext;
  if (!ctor) return null;
  context = new ctor();
  return context;
}

/** How long a suspended context may take to resume before the attempt is called failed. */
const RESUME_MS = 3000;

/**
 * Silent for the user, but not for the log: a sound that does not play is reported to the app log
 * with why (no context, a resume that never settled, a fetch or a decode that failed), since a
 * release build has no console to read it in.
 */
function whenAudible(play: (ctx: AudioContext) => Promise<void>): void {
  try {
    const ctx = audioContext();
    if (!ctx) {
      reportError("sound", "no AudioContext in this webview");
      return;
    }
    const ready =
      ctx.state === "suspended"
        ? Promise.race([
            ctx.resume(),
            new Promise<void>((_, fail) => setTimeout(() => fail(new Error(`resume did not settle in ${RESUME_MS} ms`)), RESUME_MS)),
          ])
        : Promise.resolve();
    void ready.then(() => play(ctx)).catch((error: unknown) => reportError("sound", error, `context ${ctx.state}`));
  } catch (error) {
    // Missing audio devices, refused resumes and failed decoding stay silent on screen.
    reportError("sound", error);
  }
}

/** Set while a meeting records (`meetingsStore`): a chime would be recorded into the call's channel. */
let suppressed = false;

export function setNotificationSoundsSuppressed(on: boolean): void {
  suppressed = on;
}

/**
 * The speaker chosen in «Voz y sonido › Dispositivos», `""` for the system's default. WebKit can only
 * play on the default, so a chosen one gets the sound rendered here and played by the backend
 * (`audio_play`). Set by `speechStore`, which owns the setting.
 */
let speaker = "";

export function setNotificationOutput(device: string): void {
  speaker = device;
}

/** The sound rendered to samples — what goes to a speaker the webview cannot reach. */
async function renderOffline(id: string, volume: number): Promise<{ samples: number[]; rate: number }> {
  const rate = 24_000;
  const sound = soundById(id);
  const seconds = Math.max(0.3, sound.length + 0.3);
  const ctor = window.OfflineAudioContext ??
    (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext;
  if (!ctor) throw new Error("no OfflineAudioContext in this webview");
  const ctx = new ctor(1, Math.ceil(rate * seconds), rate);
  await renderNotificationSound(ctx, id, volume);
  const buffer = await ctx.startRendering();
  return { samples: Array.from(buffer.getChannelData(0)), rate };
}

function playOnOutput(id: string, volume: number): void {
  void renderOffline(id, volume)
    .then(({ samples, rate }) => audioPlay(samples, rate, 1))
    .catch((error: unknown) => reportError("sound", error, `speaker ${speaker}`));
}

/** Collapse a burst of arrivals while still displaying every notification. */
export function playNotificationSound(id: string, volume: number): void {
  const now = Date.now();
  if (suppressed || now - lastPlayedAt < MIN_GAP_MS || volumeGain(volume) === 0) return;
  lastPlayedAt = now;
  if (speaker) {
    playOnOutput(id, volume);
    return;
  }
  whenAudible(async (ctx) => { await renderNotificationSound(ctx, id, volume); });
}

/** Preview clicks bypass the arrival throttle; only the latest click may remain audible. */
export function previewNotificationSound(id: string, volume: number): void {
  if (speaker) {
    if (volumeGain(volume) > 0) playOnOutput(id, volume);
    return;
  }
  const request = ++previewRequest;
  whenAudible(async (ctx) => {
    if (request !== previewRequest) return;
    const previous = previewing;
    previewing = null;
    if (previous) {
      const now = ctx.currentTime;
      previous.gain.cancelScheduledValues(now);
      previous.gain.setValueAtTime(previous.gain.value, now);
      previous.gain.linearRampToValueAtTime(0, now + 0.04);
      setTimeout(() => previous.disconnect(), 80);
    }
    if (volumeGain(volume) === 0) return;
    const next = await renderNotificationSound(ctx, id, volume);
    if (request !== previewRequest) next.disconnect();
    else previewing = next;
  });
}
