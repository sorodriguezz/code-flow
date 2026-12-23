import { useEffect, useRef, useState } from "react";
import type { CallLine, CallSeat } from "../../../lib/tauri/teamCallCommands";
import { voiceSeconds } from "../../../lib/thinking/voice";
import type { FeelingName } from "../../../lib/visi/core/feelings.ts";
import { feelingOf, reactionTo, sentenceAt } from "../../../lib/visi/tone";

/** How often what is being said is looked at again. */
const LOOK_MS = 250;
/** How long the room goes on reacting to what the user said, or an agent to not having been able to answer. */
const LINGER_MS = 4500;

interface Tone {
  who: string;
  feeling: FeelingName;
}

/** The agent a note says could not answer (`team::call`, «… no pudo responder»). */
const failedSeat = (line: CallLine, seats: readonly CallSeat[]) =>
  line.kind === "note" ? seats.find((seat) => [" no pudo responder:", " could not answer:"].some((end) => line.text.startsWith(seat.name + end))) : undefined;

/**
 * What each face shows for what is said in the call: whoever speaks, the look of the sentence its
 * voice is on; the rest, how they take it. `null` leaves a face to what it is doing.
 */
export function useCallTone(on: boolean, seats: readonly CallSeat[], lines: readonly CallLine[]): (seat: CallSeat) => FeelingName | null {
  const speaker = seats.find((seat) => seat.state === "speaking");
  const [saying, setSaying] = useState<Tone | null>(null);
  const [after, setAfter] = useState<Tone | null>(null);

  const now = useRef({ text: "", rate: 1 });
  now.current = {
    text: on && speaker ? ([...lines].reverse().find((line) => line.who === speaker.memberId && line.kind === "say")?.text ?? "") : "",
    rate: speaker?.voice.rate || 1,
  };
  const speaking = on ? speaker?.memberId : undefined;
  useEffect(() => {
    if (!speaking) return setSaying(null);
    const look = () => {
      const feeling = feelingOf(sentenceAt(now.current.text, voiceSeconds(), now.current.rate));
      setSaying((held) => (held?.who === speaking && held.feeling === feeling ? held : { who: speaking, feeling }));
    };
    look();
    const timer = setInterval(look, LOOK_MS);
    return () => clearInterval(timer);
  }, [speaking]);

  // What was said before this window opened is not news.
  const last = lines[lines.length - 1];
  const seen = useRef(last?.id);
  useEffect(() => {
    if (!last || last.partial || last.id === seen.current) return;
    seen.current = last.id;
    const failed = failedSeat(last, seats);
    if (failed) setAfter({ who: failed.memberId, feeling: "deflated" });
    else if (last.who === "user" && last.kind === "say") setAfter({ who: "user", feeling: feelingOf(sentenceAt(last.text, Infinity)) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [last?.id, last?.partial]);
  useEffect(() => {
    if (!after) return;
    const timer = setTimeout(() => setAfter(null), LINGER_MS);
    return () => clearTimeout(timer);
  }, [after]);

  return (seat) => {
    if (saying?.who === seat.memberId) return saying.feeling;
    if (after?.who === seat.memberId) return after.feeling;
    const heard = saying ?? (after?.who === "user" ? after : null);
    return heard && reactionTo(heard.feeling);
  };
}
