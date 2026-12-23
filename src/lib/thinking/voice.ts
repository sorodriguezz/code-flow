/**
 * How loud the reading voice is right now — what the thinking mark moves by while it speaks.
 *
 * The backend sends the whole utterance's loudness envelope once, as it starts playing
 * (`speech:state`, phase `speaking`); the marks read it against the clock each frame. No event per
 * frame crosses the bridge, and every mark on screen moves with the same voice.
 */
let voice: { envelope: number[]; stepMs: number; startedAt: number } | null = null;

export function startVoice(envelope: number[], stepMs: number): void {
  voice = { envelope, stepMs: Math.max(1, stepMs), startedAt: performance.now() };
}

/**
 * The next sentence of the same utterance: a downloaded voice speaks a sentence at a time and sends
 * each one's loudness as it starts. It plays right after the last, so it goes on the end of the
 * envelope — the clock the marks read it by keeps running.
 */
export function appendVoice(envelope: number[]): void {
  if (!voice) return;
  voice = { ...voice, envelope: [...voice.envelope, ...envelope] };
}

export function endVoice(): void {
  voice = null;
}

/**
 * 0–1. Smoothed a little across two steps, so the mark does not flicker on every syllable. With no
 * voice playing — the moment before it starts, Settings' preview — a speech-like pattern instead:
 * syllables over a slower phrase, the shape the marks drew writing with.
 */
export function voiceLevel(now: number = performance.now()): number {
  if (!voice) {
    const t = now / 1000;
    return 0.3 + 0.7 * Math.abs(Math.sin(t * 9) * Math.sin(t * 2.7));
  }
  const at = (now - voice.startedAt) / voice.stepMs;
  const index = Math.floor(at);
  if (index < 0 || index >= voice.envelope.length) return 0;
  const here = voice.envelope[index] ?? 0;
  const next = voice.envelope[index + 1] ?? here;
  return here + (next - here) * (at - index);
}

/** How many seconds of the voice have been heard; 0 before it starts. */
export function voiceSeconds(now: number = performance.now()): number {
  return voice ? Math.min(now - voice.startedAt, voice.envelope.length * voice.stepMs) / 1000 : 0;
}

export function voiceActive(): boolean {
  return voice !== null;
}
