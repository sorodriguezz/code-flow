/**
 * Draws a design node as real DOM: flex and grid as they are, tokens as CSS variables. The canvas,
 * the prototype and the flow map all draw through this, so what a person sees is what the export
 * writes. On the canvas every node carries `data-node-id`; an instance's inner nodes belong to the
 * instance, so a click on them picks the instance.
 */
import { createElement, memo, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import { icons, type LucideIcon } from "lucide-react";
import type { DesignComponent, DesignDoc, DesignNode, StyleMap } from "../../types/design";
import { asInstanceRoot, iconName, nodeCss, splitInputCss } from "../../lib/design/tree";

export interface RenderContext {
  doc: DesignDoc;
  /** The width the screen is drawn at, and its base width, for breakpoint overrides. */
  width: number;
  base: number;
  wireframe?: boolean;
  /** Canvas: nodes are picked, not used. */
  editing?: boolean;
  /** Prototype: what a click does. */
  onInteract?: (node: DesignNode, on: "click" | "hover" | "submit") => boolean;
  /** Prototype: nodes a toggle hid. */
  hidden?: Set<string>;
}

const TAGS = new Set([
  "div", "section", "header", "footer", "main", "nav", "aside", "article", "ul", "ol", "li", "button", "a", "form", "label",
  "h1", "h2", "h3", "h4", "h5", "h6", "p", "span", "strong", "em", "small", "figure", "figcaption",
]);

const DEFAULT_TEXT: Record<string, CSSProperties> = {
  h1: { margin: 0, fontSize: "2em", fontWeight: 700 },
  h2: { margin: 0, fontSize: "1.5em", fontWeight: 700 },
  h3: { margin: 0, fontSize: "1.17em", fontWeight: 600 },
  p: { margin: 0 },
};

const RESET: CSSProperties = { boxSizing: "border-box", minWidth: 0 };
const BUTTON_RESET: CSSProperties = { border: "none", background: "transparent", font: "inherit", color: "inherit", cursor: "pointer", textAlign: "inherit", padding: 0 };

function tagOf(node: DesignNode, fallback: string): string {
  const as = node.props?.as;
  return typeof as === "string" && TAGS.has(as) ? as : fallback;
}

function wire(css: CSSProperties, node: DesignNode): CSSProperties {
  const out: CSSProperties = { ...css };
  if (node.type === "text") return { ...out, color: "#555", fontFamily: "inherit" };
  delete out.boxShadow;
  delete out.backgroundImage;
  return { ...out, background: node.type === "image" ? "#d9d9d9" : out.background ? "#f2f2f2" : undefined, color: "#555", borderColor: "#bbb" };
}

interface NodeProps {
  node: DesignNode;
  ctx: RenderContext;
  parentFlex: boolean;
  /** The parent lays its children in a row: «fill» shares the row instead of stretching. */
  parentRow?: boolean;
  /** Inside an instance: its component, the variant's style by node, and the instance's props. */
  within?: { component: DesignComponent; variant: Record<string, StyleMap> | null; props: Record<string, unknown>; instanceId: string } | null;
}

export const DesignNodeView = memo(function DesignNodeView({ node, ctx, parentFlex, parentRow, within }: NodeProps): ReactNode {
  if (ctx.hidden?.has(node.id)) return null;
  const variantStyle = within?.variant?.[node.id] ?? null;
  let css = nodeCss(node, { width: ctx.width, base: ctx.base, parentFlex, parentRow, variant: variantStyle });
  if (ctx.wireframe) css = wire(css, node);
  const isFlex = css.display === "flex";
  const dataId = within ? within.instanceId : node.id;
  const interactive = !ctx.editing && (node.interactions?.length ?? 0) > 0;
  const handlers: Record<string, unknown> = {};
  if (interactive && ctx.onInteract) {
    handlers.onClick = (e: MouseEvent) => {
      if (ctx.onInteract!(node, "click")) e.stopPropagation();
    };
    if (node.interactions!.some((i) => i.on === "hover")) handlers.onMouseEnter = () => ctx.onInteract!(node, "hover");
    css = { ...css, cursor: "pointer" };
  }
  const attrs: Record<string, unknown> = { "data-node-id": dataId, style: { ...RESET, ...css }, ...handlers };

  const text = (): string => {
    const bind = node.props?.bind;
    if (within && typeof bind === "string" && bind in within.props) return String(within.props[bind] ?? "");
    return String(node.props?.text ?? "");
  };

  switch (node.type) {
    case "text": {
      const tag = tagOf(node, "p");
      // A text that is a button or a link drops the browser's own chrome, as a frame does.
      const reset = tag === "button" || tag === "a" ? BUTTON_RESET : null;
      return createElement(tag, { ...attrs, style: { ...reset, ...DEFAULT_TEXT[tag], ...RESET, ...css, whiteSpace: "pre-wrap" } }, text());
    }
    case "image": {
      const src = String(node.props?.src ?? "");
      if (!src || ctx.wireframe)
        return (
          <div {...attrs} style={{ ...RESET, background: "repeating-linear-gradient(45deg,#e4e4e4 0 8px,#ececec 8px 16px)", minHeight: 40, ...css }} aria-label={String(node.props?.alt ?? "")} />
        );
      return <img {...attrs} src={src} alt={String(node.props?.alt ?? "")} draggable={false} style={{ ...RESET, display: "block", maxWidth: "100%", ...css }} />;
    }
    case "icon": {
      const Icon = (icons as Record<string, LucideIcon>)[iconName(node.props?.icon)] ?? icons.Circle;
      const size = typeof node.props?.size === "number" ? node.props.size : 20;
      return (
        <span {...attrs} style={{ ...RESET, display: "inline-flex", ...css }}>
          <Icon size={size} strokeWidth={1.75} aria-hidden />
        </span>
      );
    }
    case "input": {
      const label = String(node.props?.label ?? "");
      // Fill, border, radius and padding paint the field; place, size and type stay on the block.
      const { block, field } = splitInputCss(css);
      const input = (
        <input
          type={String(node.props?.inputType ?? "text")}
          placeholder={String(node.props?.placeholder ?? "")}
          readOnly={ctx.editing}
          tabIndex={ctx.editing ? -1 : 0}
          style={{
            boxSizing: "border-box",
            width: "100%",
            font: "inherit",
            padding: "10px 12px",
            borderRadius: "var(--radius-sm, 6px)",
            border: "1px solid var(--color-border, #d0d4da)",
            background: "var(--color-background, #fff)",
            color: "inherit",
            ...field,
          }}
        />
      );
      if (!label) return <span {...attrs} style={{ ...RESET, display: "block", ...block }}>{input}</span>;
      return (
        <label {...attrs} style={{ ...RESET, display: "flex", flexDirection: "column", gap: 6, fontSize: "0.9em", ...block }}>
          <span>{label}</span>
          {input}
        </label>
      );
    }
    case "vector": {
      const d = String(node.props?.path ?? "");
      return (
        <svg {...(attrs as object)} viewBox={String(node.props?.viewBox ?? "0 0 24 24")} style={{ ...RESET, width: 24, height: 24, ...css }} aria-hidden>
          <path d={d} fill="currentColor" />
        </svg>
      );
    }
    case "instance": {
      const component = ctx.doc.components.find((c) => c.id === node.component);
      if (!component)
        return (
          <div {...attrs} style={{ ...RESET, padding: 8, border: "1px dashed #e5484d", color: "#e5484d", fontSize: 12, ...css }}>
            {node.name ?? "?"}
          </div>
        );
      const variant = node.variant ? (component.variants?.[node.variant] ?? null) : null;
      const variantStyles = variant ? Object.fromEntries(Object.entries(variant).map(([id, o]) => [id, { ...(o.style ?? {}) } as StyleMap])) : null;
      const props = { ...(component.props ?? {}), ...(node.props ?? {}) };
      // The instance's own box (its place in this layout) wraps the component's root.
      return (
        <div {...attrs} style={{ ...RESET, display: "flex", flexDirection: "column", ...css }}>
          <DesignNodeView
            node={asInstanceRoot(component.root)}
            ctx={ctx}
            parentFlex
            within={{ component, variant: variantStyles, props, instanceId: within?.instanceId ?? node.id }}
          />
        </div>
      );
    }
    default: {
      const tag = tagOf(node, "div");
      // Children placed freely (drawn or moved on the canvas) are placed in this frame — the export does the same.
      const freeKids = !css.position && (node.children ?? []).some((c) => c.layout?.position === "absolute");
      if (freeKids) css = { ...css, position: "relative" };
      const style = tag === "button" || tag === "a" ? { ...BUTTON_RESET, ...RESET, ...css } : { ...RESET, ...css };
      const children = (node.children ?? []).map((c) => <DesignNodeView key={c.id} node={c} ctx={ctx} parentFlex={isFlex} parentRow={isFlex && css.flexDirection === "row"} within={within} />);
      const content = node.props?.text ? [text(), ...children] : children;
      return createElement(tag, { ...attrs, style, ...(tag === "a" ? { href: undefined } : {}), ...(tag === "form" ? { onSubmit: (e: Event) => e.preventDefault() } : {}) }, ...content);
    }
  }
});
