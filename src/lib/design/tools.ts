/**
 * The canvas's drawing tools: what each one makes, how big it is when placed with a click rather
 * than drawn, and the key that picks it (Figma's, where Figma has one).
 */
import type { DesignNode } from "../../types/design";
import type { DesignTool } from "../../state/designStore";
import { newNodeId } from "./tree";

export const TOOL_KEYS: Partial<Record<string, DesignTool>> = { v: "select", f: "frame", a: "frame", r: "rect", o: "ellipse", t: "text" };

/** The size a click places, when there was no drag to measure. */
export function defaultSize(tool: DesignTool): { w: number; h: number } {
  switch (tool) {
    case "text":
      return { w: 0, h: 0 };
    case "button":
      return { w: 160, h: 48 };
    case "input":
      return { w: 280, h: 0 };
    case "icon":
      return { w: 24, h: 24 };
    case "image":
      return { w: 240, h: 160 };
    case "frame":
      return { w: 320, h: 200 };
    default:
      return { w: 100, h: 100 };
  }
}

/** A new node of the tool's kind. Its size and place are set by whoever puts it on the canvas. */
export function makeNode(tool: DesignTool): DesignNode {
  const id = newNodeId();
  switch (tool) {
    case "frame":
      return { id, type: "frame", name: "Frame", style: { background: "{color.surface}", borderRadius: "{radius.md}" } };
    case "rect":
      return { id, type: "frame", name: "Rectángulo", style: { background: "#D9D9D9" } };
    case "ellipse":
      return { id, type: "frame", name: "Elipse", style: { background: "#D9D9D9", borderRadius: "9999px" } };
    case "text":
      return { id, type: "text", props: { text: "Texto" }, style: { fontSize: "{size.md}" } };
    case "button":
      return {
        id,
        type: "frame",
        name: "Botón",
        props: { as: "button", text: "Continuar" },
        layout: { display: "flex", direction: "row", justify: "center", align: "center", padding: "12px 20px" },
        style: { background: "{color.primary}", color: "{color.onPrimary}", borderRadius: "{radius.md}", fontWeight: 600 },
      };
    case "input":
      return { id, type: "input", props: { label: "Etiqueta", placeholder: "Escribe aquí" } };
    case "image":
      return { id, type: "image", props: { src: "", alt: "" }, style: { borderRadius: "{radius.md}", objectFit: "cover" } };
    case "icon":
      return { id, type: "icon", props: { icon: "star" } };
    default:
      return { id, type: "frame" };
  }
}

/** Whether a frame lays out its children itself (auto layout): what is drawn in it joins the flow. */
export function isAutoLayout(node: DesignNode | null | undefined): boolean {
  const d = node?.layout?.display;
  return d === "flex" || d === "grid";
}

/** Whether a node sits where it was put (x, y), outside its parent's flow. */
export function isFree(node: DesignNode | null | undefined): boolean {
  return node?.layout?.position === "absolute";
}

/** A number of the layout, or `fallback` when it holds a token or a word. */
export function numberOf(v: unknown, fallback = 0): number {
  if (typeof v === "number") return v;
  if (typeof v === "string" && /^-?\d+(\.\d+)?(px)?$/.test(v.trim())) return parseFloat(v);
  return fallback;
}
