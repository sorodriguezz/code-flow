/**
 * Choosing the face an agent has in calls: visi's seven characters, or a head and a body of one's own.
 * Left on «Automático», it is given one from its id that nobody else on the call has.
 *
 * Two doors to the same field of the agent: its editor (`FaceField`) and its tile in a call (`FaceDialog`).
 */
import { useEffect, useRef, useState } from "react";
import { ChevronDown, Shuffle } from "lucide-react";
import type { CallSeat } from "../../../lib/tauri/teamCallCommands";
import type { AgentDraft } from "../../../types/domain";
import { setAgentFace } from "../../../lib/tauri/crewCommands";
import { agentColorVar } from "../../../lib/agents/agentColors";
import { NAMED, SHAPES, castFaces, faceColours, faceKey, faceOfKey, type FaceShape } from "../../../lib/visi/cast";
import { BODY_NAMES, type BodyName } from "../../../lib/visi/core/parts/bodies.ts";
import { figureName, type FigureName } from "../../../lib/visi/core/parts/figure.ts";
import { HEAD_NAMES, type HeadName } from "../../../lib/visi/core/parts/heads.ts";
import { mount, type MountOptions, type Mounted } from "../../../lib/visi/core/render.ts";
import { createVisi } from "../../../lib/visi/core/state.ts";
import { useAgentsStore } from "../../../state/agentsStore";
import { useCallFacesStore } from "../../../state/callFacesStore";
import { useTeamCallStore } from "../../../state/teamCallStore";
import { pushErrorToast } from "../../../state/toastStore";
import { Btn, Label, Modal } from "../kit/ui";
import { useL } from "../state";
import { hexOf } from "./AgentFace";

type Words = [es: string, en: string];
const FIGURE_LABEL: Record<FigureName, Words> = {
  keeper: ["Guardián", "Keeper"], visitor: ["Visitante", "Visitor"], sprout: ["Brote", "Sprout"], sentinel: ["Centinela", "Sentinel"],
  lantern: ["Farol", "Lantern"], flame: ["Llama", "Flame"], warden: ["Vigía", "Warden"],
};
const HEAD_LABEL: Record<HeadName, Words> = {
  small: ["Pequeña", "Small"], capsule: ["Cápsula", "Capsule"], big: ["Grande", "Big"], block: ["Bloque", "Block"],
  pebble: ["Guijarro", "Pebble"], drop: ["Gota", "Drop"], dome: ["Cúpula", "Dome"], loaf: ["Ancha", "Loaf"],
};
const BODY_LABEL: Record<BodyName, Words> = {
  mountain: ["Montaña", "Mountain"], column: ["Columna", "Column"], square: ["Cuadrado", "Square"], longneck: ["Cuello largo", "Long neck"],
  slight: ["Delgado", "Slight"], shrug: ["Encogido", "Shrug"], taper: ["Fino", "Taper"],
};

/** Somebody else who may have the same face. */
interface Other {
  name: string;
  face?: string;
}

/** A face at rest; it comes alive while `alive`. */
function FacePicture({ shape, color, alive }: { shape: FaceShape; color: string; alive: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const mounted = useRef<Mounted | null>(null);
  // Still, a frame now and then is enough: one after the theme or its size changes.
  const options = (): MountOptions => ({ framing: "auto", still: !alive, fps: alive ? 30 : 4 });
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    try {
      mounted.current = mount(element, createVisi({ ...shape, followPointer: false, restingMood: "calm", colours: faceColours(hexOf(element)) }), options());
    } catch (error) {
      console.error(error);
      useCallFacesStore.setState({ unavailable: true });
      return;
    }
    return () => {
      mounted.current?.destroy();
      mounted.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shape.head, shape.body, color]);
  useEffect(() => mounted.current?.update(options()));
  return <canvas ref={canvas} aria-hidden className="absolute inset-0 block h-full w-full" style={{ color }} />;
}

/** One option: the face, or the mark of the automatic one, and its name. */
function FaceOption({ shape, label, title, color, on, onPick }: { shape: FaceShape | null; label: string; title?: string; color: string; on: boolean; onPick: () => void }) {
  const [over, setOver] = useState(false);
  return (
    <button
      type="button"
      aria-pressed={on}
      title={title ?? label}
      onClick={onPick}
      onMouseEnter={() => setOver(true)}
      onMouseLeave={() => setOver(false)}
      className={`flex min-w-0 flex-col overflow-hidden rounded-lg border text-left outline-none transition-[border-color,box-shadow] focus-visible:shadow-[0_0_0_3px_var(--cf-accent-line)] ${on ? "border-[var(--cf-accent)] shadow-[0_0_0_1px_var(--cf-accent)]" : "border-[var(--cf-border)] hover:border-[var(--cf-border-strong)]"}`}
    >
      <span className="relative grid h-[68px] w-full place-items-center" style={{ background: `color-mix(in oklab, ${color} 9%, var(--cf-sunken))` }}>
        {shape ? <FacePicture shape={shape} color={color} alive={over || on} /> : <Shuffle className="h-5 w-5 text-[var(--cf-text-muted)]" />}
      </span>
      <span className={`block w-full truncate px-1.5 py-1 text-center text-[11px] ${on ? "font-medium text-[var(--cf-accent)]" : "text-[var(--cf-text-muted)]"}`}>{label}</span>
    </button>
  );
}

const GRID = "grid grid-cols-[repeat(auto-fill,minmax(76px,1fr))] gap-2";

/**
 * The faces to choose from. `value` is the one chosen (`""`, «Automático»); `worn`, the one it is
 * drawn with now, which «Personalizar» starts from.
 */
function FacePicker({ value, worn, color, others, onChange }: { value: string; worn: string; color: string; others: Other[]; onChange: (face: string) => void }) {
  const l = useL();
  const chosen = faceOfKey(value);
  const now = chosen ?? faceOfKey(worn) ?? NAMED[0];
  const [custom, setCustom] = useState(chosen !== null && figureName(chosen) === null);
  const same = chosen ? others.filter((other) => other.face === value).map((other) => other.name) : [];
  const pick = (shape: FaceShape) => onChange(faceKey(shape));
  /** `head` on the body it has now, or on the first it can sit on. */
  const withHead = (head: HeadName) => SHAPES.find((shape) => shape.head === head && shape.body === now.body) ?? SHAPES.find((shape) => shape.head === head)!;
  return (
    <div className="flex flex-col gap-2.5">
      <div className={GRID}>
        <FaceOption shape={null} label={l("Automático", "Automatic")} title={l("CodeFlow le da uno que nadie más tenga en la llamada", "CodeFlow gives it one nobody else has on the call")} color={color} on={!chosen} onPick={() => onChange("")} />
        {NAMED.map((shape) => (
          <FaceOption key={faceKey(shape)} shape={shape} label={l(...FIGURE_LABEL[figureName(shape)!])} color={color} on={value === faceKey(shape)} onPick={() => pick(shape)} />
        ))}
      </div>
      <span>
        <Btn small kind="ghost" title={l("Elegir la cabeza y el cuerpo por separado", "Choose the head and the body separately")} onClick={() => setCustom(!custom)}>
          <ChevronDown className={`h-3.5 w-3.5 transition-transform ${custom ? "rotate-180" : ""}`} />
          {l("Personalizar", "Customise")}
        </Btn>
      </span>
      {custom && (
        <>
          <Label>{l("Cabeza", "Head")}</Label>
          <div className={GRID}>
            {HEAD_NAMES.map((head) => (
              <FaceOption key={head} shape={withHead(head)} label={l(...HEAD_LABEL[head])} color={color} on={chosen?.head === head} onPick={() => pick(withHead(head))} />
            ))}
          </div>
          <Label>{l("Cuerpo", "Body")}</Label>
          <div className={GRID}>
            {BODY_NAMES.flatMap((body) => SHAPES.filter((shape) => shape.head === now.head && shape.body === body)).map((shape) => (
              <FaceOption key={shape.body} shape={shape} label={l(...BODY_LABEL[shape.body])} color={color} on={chosen?.body === shape.body} onPick={() => pick(shape)} />
            ))}
          </div>
        </>
      )}
      {same.length > 0 && <span role="status" className="text-[11.5px] text-[var(--cf-warning)]">{l(`También lo tiene ${same.join(", ")}.`, `${same.join(", ")} has it too.`)}</span>}
    </div>
  );
}

/** The face in the agent's editor, saved with the rest of it. */
export function FaceField({ agent, onChange }: { agent: AgentDraft; onChange: (face: string) => void }) {
  const l = useL();
  const roster = useAgentsStore((s) => s.roster);
  const { on, unavailable } = useCallFacesStore();
  useEffect(() => useCallFacesStore.getState().load(), []);
  const seed = agent.id ?? (agent.name || "new");
  const worn = castFaces([{ memberId: seed, agentId: seed }]).get(seed)!;
  return (
    <div className="flex flex-col gap-1.5">
      <Label>{l("Rostro en las llamadas", "Face on calls")}</Label>
      {unavailable
        ? <span className="text-[11.5px] text-[var(--cf-text-muted)]">{l("Este equipo no puede dibujar los rostros.", "This computer cannot draw the faces.")}</span>
        : <FacePicker value={agent.face ?? ""} worn={faceKey(worn)} color={agentColorVar(agent.color, seed)} others={roster.filter((other) => other.id !== agent.id)} onChange={onChange} />}
      {!on && !unavailable && <span className="text-[11.5px] text-[var(--cf-text-muted)]">{l("Los rostros están desactivados en Ajustes › Voz y sonido › Llamadas: se verá cuando los actives.", "Faces are off in Settings › Voice and sound › Calls: it shows once you turn them on.")}</span>}
    </div>
  );
}

/** The face of a participant, changed from its tile: each choice is saved to the agent and seen at once. */
export function FaceDialog({ seat, worn, onClose }: { seat: CallSeat; worn: string; onClose: () => void }) {
  const l = useL();
  const seats = useTeamCallStore((s) => s.call?.seats);
  // Shown as chosen before the call comes back with it.
  const [face, setFace] = useState(seat.face);
  useEffect(() => setFace(seat.face), [seat.face]);
  const choose = (next: string) => {
    setFace(next);
    void setAgentFace(seat.agentId, next).catch((error) => {
      setFace(seat.face);
      pushErrorToast(String(error));
    });
  };
  return (
    <Modal
      title={l(`Rostro de ${seat.name}`, `${seat.name}'s face`)}
      subtitle={l("Se guarda en el agente: lo tendrá también en las próximas llamadas.", "Saved to the agent: it has it on the next calls too.")}
      onClose={onClose}
    >
      <FacePicker value={face} worn={worn} color={agentColorVar(seat.color, seat.agentId)} others={(seats ?? []).filter((other) => other.agentId !== seat.agentId)} onChange={choose} />
    </Modal>
  );
}
