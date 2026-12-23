import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Mic } from "lucide-react";
import { Tooltip } from "../common/Tooltip";
import { aiFieldOf, type DictationField } from "../../lib/dictation/insert";
import { BAR_ROOM, clippers, intersect, placeBar, placeMic, type Box } from "../../lib/dictation/place";
import { pressedShortcut } from "./pressedShortcut";
import { useT } from "../../state/languageStore";
import { dictationReady, useDictationStore } from "../../state/dictationStore";
import { DictationBar, MicChooser, useDictationChord } from "./DictationControls";

/**
 * «Dictar» for every AI field that has no microphone of its own — the Flows builder, the diagram,
 * note and docs assistants, the agents' and stories' instructions. Mounted once per window.
 *
 * A field takes part by carrying `data-ai-input`; one that draws the microphone and the bar itself
 * says `data-ai-input="inline"` and is left alone here. While such a field has the focus a small
 * microphone, with the choice of which one, sits in its bottom-right corner; while it records, the
 * bar sits inside it (`lib/dictation/place`). Nothing is drawn while focus is anywhere else — the
 * feature is global, but it only wakes up in a field whose text goes to a model.
 *
 * It also takes over for a field that draws its own bar but is no longer on screen: a microphone
 * that is open is never left without a visible way to close it.
 */

/** Where the field is and what of the window its scrollers leave it; `"away"` when it is not on
 *  screen at all (its tab is hidden, or it was taken down). */
type Spot = { field: Box; clip: Box } | "away" | null;

/**
 * Read every frame while there is something to draw, and only then. A field moves for many reasons
 * no event tells of — something above it grew, a panel was resized, a log streamed in — and a bar
 * placed once stayed where the field had been, over whatever was there by then.
 */
function useSpot(element: DictationField | null): Spot {
  const [spot, setSpot] = useState<Spot>(null);
  useLayoutEffect(() => {
    if (!element) {
      setSpot(null);
      return;
    }
    const around = clippers(element);
    let last = "";
    let frame = 0;
    const measure = () => {
      frame = requestAnimationFrame(measure);
      const field = element.getBoundingClientRect();
      const away = !element.isConnected || field.width === 0;
      const clip = around.reduce<Box>((box, node) => intersect(box, node.getBoundingClientRect()), {
        left: 0,
        top: 0,
        right: window.innerWidth,
        bottom: window.innerHeight,
      });
      const key = away
        ? `away ${window.innerWidth} ${window.innerHeight}`
        : [field.left, field.top, field.right, field.bottom, clip.left, clip.top, clip.right, clip.bottom].join(" ");
      if (key === last) return;
      last = key;
      setSpot(away ? "away" : { field: { left: field.left, top: field.top, right: field.right, bottom: field.bottom }, clip });
    };
    measure();
    return () => cancelAnimationFrame(frame);
  }, [element]);
  return spot;
}

const floating = (field: DictationField | null) => !!field && field.closest("[data-ai-input]")?.getAttribute("data-ai-input") !== "inline";

/**
 * `shortcut`: listen for the dictation chord here. The main window's shortcuts run it already
 * (`useGlobalShortcuts`); a detached window mounts none of them, so it asks this to.
 */
export function DictationOverlay({ shortcut = false }: { shortcut?: boolean }) {
  const t = useT();
  const ready = useDictationStore((s) => dictationReady(s));
  const phase = useDictationStore((s) => s.phase);
  const target = useDictationStore((s) => s.target);
  const inline = useDictationStore((s) => s.inline);
  const load = useDictationStore((s) => s.load);
  const start = useDictationStore((s) => s.start);
  const chord = useDictationChord();
  const [focused, setFocused] = useState<DictationField | null>(null);
  /** The microphone menu is open: pressing one of its rows takes the focus, and following it would
   *  take the menu down before the press became a choice. */
  const choosing = useRef(false);

  useEffect(() => {
    void load();
    const follow = (node: EventTarget | null) => {
      if (!choosing.current) setFocused(aiFieldOf(node));
    };
    const onIn = (event: FocusEvent) => follow(event.target);
    // After the move settles: focus going to the corner microphone is cancelled, so it stays put.
    const onOut = () => setTimeout(() => follow(document.activeElement), 0);
    document.addEventListener("focusin", onIn);
    document.addEventListener("focusout", onOut);
    return () => {
      document.removeEventListener("focusin", onIn);
      document.removeEventListener("focusout", onOut);
    };
  }, [load]);

  useEffect(() => {
    if (!shortcut) return;
    const onKey = (event: KeyboardEvent) => {
      // Every key the command has, read every way the keystroke can be (`pressedShortcut`) — not
      // only the first binding against the first reading.
      if (event.repeat || !pressedShortcut(event, "dictation.toggle")) return;
      event.preventDefault();
      useDictationStore.getState().toggle();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [shortcut]);

  const recording = phase !== "idle";
  const anchor = recording ? target : floating(focused) ? focused : null;
  const spot = useSpot(ready ? anchor : null);

  // Room for the bar inside a text area, for as long as it records — and the field brought into view.
  const roomy = recording && !inline && target instanceof HTMLTextAreaElement ? target : null;
  useLayoutEffect(() => {
    if (!roomy) return;
    const before = roomy.style.paddingBottom;
    roomy.style.paddingBottom = `${BAR_ROOM}px`;
    roomy.scrollIntoView({ block: "nearest" });
    return () => {
      roomy.style.paddingBottom = before;
    };
  }, [roomy]);

  if (!ready || !anchor || !spot) return null;

  if (!recording) {
    const at = spot === "away" ? null : placeMic(spot.field, spot.clip);
    if (!at) return null;
    return createPortal(
      <div
        className="fixed z-[70] flex h-6 items-center rounded-full border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] pr-1 shadow-[var(--cf-shadow)]"
        style={at}
      >
        <Tooltip label={t("dictation.dictate")} trailing={chord ? <span className="opacity-70">{chord}</span> : undefined}>
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => void start(anchor, false)}
            aria-label={t("dictation.dictate")}
            className="flex h-full w-6 items-center justify-center rounded-full text-[var(--cf-text-muted)] transition-colors hover:text-[var(--cf-text)]"
          >
            <Mic size={13} />
          </button>
        </Tooltip>
        <MicChooser
          onOpenChange={(open) => {
            choosing.current = open;
            if (!open) anchor.focus();
          }}
        />
      </div>,
      document.body,
    );
  }

  // A field that draws its own bar needs this one only when it cannot be seen.
  if (inline && spot !== "away") return null;
  const view = { width: window.innerWidth, height: window.innerHeight };
  const at = spot === "away" ? placeBar(null, { left: 0, top: 0, right: view.width, bottom: view.height }, view, false) : placeBar(spot.field, spot.clip, view, roomy !== null);
  return createPortal(
    <div
      className="fixed z-[70] flex items-center rounded-full border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] p-1.5 shadow-[var(--cf-shadow)]"
      style={at}
    >
      <DictationBar />
    </div>,
    document.body,
  );
}
