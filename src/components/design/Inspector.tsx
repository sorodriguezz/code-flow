/**
 * The right side: what the selected node is and how it is laid out and styled. A field takes a
 * value or a token (`{color.primary}`, offered as you type). With a breakpoint chosen in the
 * toolbar, an edit goes to that width's override and the field shows it; the base stays.
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Component as ComponentIcon,
  Trash2,
  Copy,
  ArrowUp,
  ArrowDown,
  ArrowRight,
  Ban,
  LayoutGrid,
  Move,
  Rows3,
  AlignStartVertical,
  AlignCenterVertical,
  AlignEndVertical,
  StretchHorizontal,
  AlignStartHorizontal,
  AlignCenterHorizontal,
  AlignEndHorizontal,
  AlignHorizontalSpaceBetween,
} from "lucide-react";
import type { DesignDoc, DesignInteraction, DesignNode, DesignOp, StyleMap } from "../../types/design";
import type { TranslationKey } from "../../lib/i18n/translations";
import { useDesignStore, useShownDoc } from "../../state/designStore";
import { useT } from "../../state/languageStore";
import { allScreens, findInDoc, parentOf, resolveToken } from "../../lib/design/tree";
import { Button } from "../common/Button";
import { ImageGenerator } from "./ImageGenerator";

const TAGS = ["", "button", "a", "h1", "h2", "h3", "p", "span", "label", "header", "nav", "main", "section", "footer", "form", "ul", "li"];

function display(v: unknown): string {
  return v === undefined || v === null ? "" : String(v);
}

/** `{spacing.md}` → `spacing.md`; anything else → null. */
function tokenOf(v: unknown): string | null {
  const m = typeof v === "string" ? /^\{([A-Za-z]+\.[A-Za-z0-9_-]+)\}$/.exec(v.trim()) : null;
  return m ? m[1] : null;
}

/**
 * A token shown as what it is — its name and the value it stands for — instead of the `{…}` it is
 * written as. A click edits the field as text again.
 */
function TokenChip({ token, value, onEdit, swatch }: { token: string; value: unknown; onEdit: () => void; swatch?: boolean }) {
  const shown = value === undefined || value === null ? "—" : String(value);
  return (
    <button type="button" onClick={onEdit} className="flex h-full min-w-0 flex-1 items-center gap-1 px-1 text-left text-[12px]" title={swatch ? `{${token}} · ${shown}` : `{${token}}`}>
      <span className="flex min-w-0 items-center gap-1 truncate rounded bg-[var(--cf-accent-soft)] px-1 leading-[18px] text-[var(--cf-accent)]">
        {!swatch && <span aria-hidden className="text-[9px]">◆</span>}
        <span className="truncate">{token.split(".").slice(1).join(".")}</span>
      </span>
      {!swatch && <span className="truncate text-[var(--cf-text-muted)]">{shown}</span>}
    </button>
  );
}

/** What a typed value means: a number stays a number, empty removes the key. */
function parse(v: string): string | number | null {
  const s = v.trim();
  if (s === "") return null;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  return s;
}

function Field({ label, value, onCommit, list, placeholder, wide, numeric }: { label: string; value: unknown; onCommit: (v: string | number | null) => void; list?: string; placeholder?: string; wide?: boolean; numeric?: boolean }) {
  const [text, setText] = useState(display(value));
  useEffect(() => setText(display(value)), [value]);
  const doc = useShownDoc();
  const dark = useDesignStore((s) => s.dark);
  const [editing, setEditing] = useState(false);
  const token = editing ? null : tokenOf(value);
  const commit = () => {
    if (text !== display(value)) onCommit(parse(text));
  };
  // A number is changed by dragging its label sideways, as in Figma (⇧: ten at a time).
  const scrubbable = typeof value === "number" || (numeric && (value === undefined || value === null || value === ""));
  const scrub = (e: React.PointerEvent) => {
    if (!scrubbable || e.button !== 0) return;
    e.preventDefault();
    const start = e.clientX;
    const from = typeof value === "number" ? value : 0;
    let last = from;
    const move = (ev: PointerEvent) => {
      const step = ev.shiftKey ? 10 : 1;
      last = Math.round(from + Math.round((ev.clientX - start) / 2) * step);
      setText(String(last));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      if (last !== from) onCommit(last);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  return (
    <label className={`grid min-w-0 gap-0.5 ${wide ? "col-span-2" : ""}`}>
      <span className={`text-[10.5px] text-[var(--cf-text-muted)] ${scrubbable ? "cursor-ew-resize select-none" : ""}`} onPointerDown={scrub}>
        {label}
      </span>
      {token && doc ? (
        <span className="flex h-[26px] min-w-0 rounded-md border border-[var(--cf-field-border)] bg-[var(--cf-field)]">
          <TokenChip token={token} value={resolveToken(doc, value, dark)} onEdit={() => setEditing(true)} />
        </span>
      ) : (
      <input
        value={text}
        list={list}
        placeholder={placeholder}
        autoFocus={editing}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          setEditing(false);
          commit();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          if (e.key === "Escape") setText(display(value));
          // ↑/↓ step a number, ⇧ by ten.
          if ((e.key === "ArrowUp" || e.key === "ArrowDown") && /^-?\d+(\.\d+)?$/.test(text.trim())) {
            e.preventDefault();
            const n = Number(text) + (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 10 : 1);
            setText(String(n));
            onCommit(n);
          }
        }}
        className="h-[26px] w-full rounded-md border border-[var(--cf-field-border)] bg-[var(--cf-field)] px-1.5 text-[12px] text-[var(--cf-text)] outline-none focus:border-[var(--cf-accent)]"
      />
      )}
    </label>
  );
}

/** A colour: a swatch that opens the system's picker, and the value — a hex or a token. */
function ColorField({ label, value, doc, dark, onCommit }: { label: string; value: unknown; doc: DesignDoc; dark: boolean; onCommit: (v: string | null) => void }) {
  const resolved = String(resolveToken(doc, value, dark) ?? "");
  const hex = /^#[0-9a-f]{6}$/i.test(resolved) ? resolved : /^#[0-9a-f]{3}$/i.test(resolved) ? `#${resolved.slice(1).replace(/./g, "$&$&")}` : "#000000";
  const [text, setText] = useState(display(value));
  useEffect(() => setText(display(value)), [value]);
  const [editing, setEditing] = useState(false);
  const token = editing ? null : tokenOf(value);
  return (
    <label className="grid min-w-0 gap-0.5">
      <span className="text-[10.5px] text-[var(--cf-text-muted)]">{label}</span>
      <span className="flex h-[26px] min-w-0 items-center gap-1 rounded-md border border-[var(--cf-field-border)] bg-[var(--cf-field)] pl-1 focus-within:border-[var(--cf-accent)]">
        <span className="relative h-[18px] w-[18px] shrink-0 overflow-hidden rounded border border-[var(--cf-border)]" style={{ background: value ? resolved : "repeating-conic-gradient(#ccc 0 25%, #fff 0 50%) 0 0 / 8px 8px" }}>
          <input type="color" value={hex} aria-label={label} onChange={(e) => onCommit(e.target.value)} className="absolute inset-0 h-full w-full cursor-pointer opacity-0" />
        </span>
        {token ? (
          <TokenChip token={token} value={resolved} swatch onEdit={() => setEditing(true)} />
        ) : (
        <input
          value={text}
          list="design-tokens-color"
          autoFocus={editing}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => {
            setEditing(false);
            if (text !== display(value)) onCommit(text.trim() || null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            if (e.key === "Escape") setText(display(value));
          }}
          className="h-full min-w-0 flex-1 bg-transparent pr-1 text-[12px] text-[var(--cf-text)] outline-none"
        />
        )}
      </span>
    </label>
  );
}

/** A row of icon buttons for one choice (auto layout, alignment), as Figma's. */
function Buttons<T extends string>({ label, value, options, onCommit, wide }: { label: string; value: T | undefined; options: Array<{ value: T; title: string; icon: typeof ArrowUp }>; onCommit: (v: T) => void; wide?: boolean }) {
  return (
    <div className={`grid gap-0.5 ${wide ? "col-span-2" : ""}`}>
      <span className="text-[10.5px] text-[var(--cf-text-muted)]">{label}</span>
      <div className="flex h-[26px] rounded-md border border-[var(--cf-field-border)] bg-[var(--cf-field)] p-[2px]">
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            title={o.title}
            aria-label={o.title}
            aria-pressed={value === o.value}
            onClick={() => onCommit(o.value)}
            className={`grid flex-1 place-items-center rounded-[4px] ${value === o.value ? "bg-[var(--cf-accent-soft)] text-[var(--cf-accent)]" : "text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]"}`}
          >
            <o.icon size={13} />
          </button>
        ))}
      </div>
    </div>
  );
}

function Choice({ label, value, options, onCommit }: { label: string; value: unknown; options: Array<[string, string]>; onCommit: (v: string | null) => void }) {
  return (
    <label className="grid gap-0.5">
      <span className="text-[10.5px] text-[var(--cf-text-muted)]">{label}</span>
      <select
        value={display(value)}
        onChange={(e) => onCommit(e.target.value === "" ? null : e.target.value)}
        className="h-[26px] w-full rounded-md border border-[var(--cf-field-border)] bg-[var(--cf-field)] px-1 text-[12px] text-[var(--cf-text)]"
      >
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </label>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="border-b border-[var(--cf-border)] px-3 py-2.5">
      <div className="mb-2 text-[11px] font-medium uppercase tracking-wide text-[var(--cf-text-muted)]">{title}</div>
      <div className="grid grid-cols-2 gap-2">{children}</div>
    </div>
  );
}

/** Every token as `{group.name}`, for the fields' suggestions. */
function tokenOptions(doc: DesignDoc, groups: string[]): string[] {
  return groups.flatMap((g) => Object.keys(doc.tokens?.[g] ?? {}).map((n) => `{${g}.${n}}`));
}

export function Inspector() {
  const t = useT();
  const doc = useShownDoc();
  const selection = useDesignStore((s) => s.selection);
  const activeScreen = useDesignStore((s) => s.activeScreen);
  const breakpoint = useDesignStore((s) => s.breakpoint);
  const apply = useDesignStore((s) => s.apply);
  const readOnly = useDesignStore((s) => !!s.preview);
  const dark = useDesignStore((s) => s.dark);
  const lists = useMemo(
    () =>
      doc
        ? {
            color: tokenOptions(doc, ["color"]),
            size: tokenOptions(doc, ["size"]),
            spacing: tokenOptions(doc, ["spacing"]),
            radius: tokenOptions(doc, ["radius"]),
            shadow: tokenOptions(doc, ["shadow"]),
            font: tokenOptions(doc, ["font"]),
          }
        : null,
    [doc],
  );
  if (!doc || !lists) return null;
  const found = selection.length === 1 ? findInDoc(doc, selection[0]) : null;

  const datalists = (
    <>
      {Object.entries(lists).map(([k, v]) => (
        <datalist key={k} id={`design-tokens-${k}`}>
          {v.map((o) => (
            <option key={o} value={o} />
          ))}
        </datalist>
      ))}
    </>
  );

  if (selection.length > 1) {
    return (
      <div className="p-3 text-[12px] text-[var(--cf-text-muted)]">
        {t("design.multiSelected", { count: selection.length })}
        <div className="mt-2">
          <Button size="sm" variant="danger-ghost" disabled={readOnly} onClick={() => void apply(selection.map((id) => ({ op: "remove_node", id }) as DesignOp))}>
            <Trash2 size={13} /> {t("design.delete")}
          </Button>
        </div>
      </div>
    );
  }

  if (!found) {
    const screen = activeScreen ? allScreens(doc).find((s) => s.id === activeScreen) : null;
    if (!screen) return <div className="p-3 text-[12px] text-[var(--cf-text-muted)]">{t("design.nothingSelected")}</div>;
    const up = (patch: Partial<{ name: string; width: number; height: number | null; breakpoints: number[] }>) => void apply([{ op: "update_screen", id: screen.id, ...patch }]);
    return (
      <div className="min-h-0 overflow-y-auto">
        <Section title={t("design.screen")}>
          <Field wide label={t("design.name")} value={screen.name} onCommit={(v) => v && up({ name: String(v) })} />
          <Field label={t("design.width")} value={screen.width} onCommit={(v) => typeof v === "number" && up({ width: v })} />
          <Field label={t("design.height")} value={screen.height} onCommit={(v) => up({ height: typeof v === "number" ? v : null })} />
          <Field wide label={t("design.breakpoints")} value={screen.breakpoints.join(", ")} placeholder="768, 1440" onCommit={(v) => up({ breakpoints: String(v ?? "").split(/[,\s]+/).map(Number).filter((n) => n > 0) })} />
        </Section>
      </div>
    );
  }

  const node = found.node;
  const screen = found.screen;
  const isRoot = screen?.root.id === node.id || found.component?.root.id === node.id;
  const atBreakpoint = breakpoint && screen && breakpoint !== screen.width ? breakpoint : undefined;
  const override = atBreakpoint ? node.overrides?.[String(atBreakpoint)] : undefined;
  const layout: StyleMap = { ...(node.layout ?? {}), ...(override?.layout ?? {}) };
  const style: StyleMap = { ...(node.style ?? {}), ...(override?.style ?? {}) };
  const setLayout = (k: string, v: unknown) => void apply([{ op: "update_node", id: node.id, breakpoint: atBreakpoint, layout: { [k]: v as never } }]);
  const setStyle = (k: string, v: unknown) => void apply([{ op: "update_node", id: node.id, breakpoint: atBreakpoint, style: { [k]: v as never } }]);
  const setProp = (k: string, v: unknown) => void apply([{ op: "update_node", id: node.id, props: { [k]: v } }]);
  const component = node.type === "instance" ? doc.components.find((c) => c.id === node.component) : null;
  const parent = screen ? parentOf(screen.root, node.id) : found.component ? parentOf(found.component.root, node.id) : null;
  const index = parent ? (parent.children ?? []).findIndex((c) => c.id === node.id) : -1;

  return (
    <fieldset disabled={readOnly} className="min-h-0 overflow-y-auto">
      {datalists}
      <div className="flex items-center gap-1 border-b border-[var(--cf-border)] px-3 py-2">
        <span className="text-[12px] font-medium text-[var(--cf-text)]">{t(`design.kind.${node.type}` as TranslationKey)}</span>
        {atBreakpoint && <span className="rounded bg-[var(--cf-accent-soft)] px-1.5 text-[10.5px] text-[var(--cf-accent)]">{t("design.editingAt", { width: atBreakpoint })}</span>}
        <span className="ml-auto flex gap-0.5">
          {parent && (
            <>
              <IconAction label={t("design.moveUp")} disabled={index <= 0} onClick={() => void apply([{ op: "move_node", id: node.id, parent: parent.id, index: index - 1 }])}>
                <ArrowUp size={13} />
              </IconAction>
              <IconAction label={t("design.moveDown")} disabled={index >= (parent.children?.length ?? 0) - 1} onClick={() => void apply([{ op: "move_node", id: node.id, parent: parent.id, index: index + 2 }])}>
                <ArrowDown size={13} />
              </IconAction>
              <IconAction label={t("design.duplicate")} onClick={() => void apply([{ op: "add_node", parent: parent.id, index: index + 1, node: structuredClone(node) }])}>
                <Copy size={13} />
              </IconAction>
            </>
          )}
          {!isRoot && node.type !== "instance" && screen && (
            <IconAction label={t("design.makeComponent")} onClick={() => void apply([{ op: "make_component", node: node.id, name: node.name ?? t("design.component") }])}>
              <ComponentIcon size={13} />
            </IconAction>
          )}
          {!isRoot && (
            <IconAction label={t("design.delete")} onClick={() => void apply([{ op: "remove_node", id: node.id }])}>
              <Trash2 size={13} />
            </IconAction>
          )}
        </span>
      </div>

      <Section title={t("design.content")}>
        <Field wide label={t("design.name")} value={node.name} onCommit={(v) => void apply([{ op: "update_node", id: node.id, name: v === null ? "" : String(v) }])} />
        {(node.type === "text" || (node.type === "frame" && node.props?.text !== undefined)) && <Field wide label={t("design.text")} value={node.props?.text} onCommit={(v) => setProp("text", v === null ? "" : String(v))} />}
        {node.type === "text" && found.component && <Field wide label={t("design.bind")} value={node.props?.bind} onCommit={(v) => setProp("bind", v)} />}
        {(node.type === "frame" || node.type === "text") && (
          <Choice label={t("design.tag")} value={node.props?.as} options={TAGS.map((tag) => [tag, tag || "—"])} onCommit={(v) => setProp("as", v)} />
        )}
        {node.type === "image" && (
          <>
            {String(node.props?.src ?? "").startsWith("data:") ? (
              // A picture held inside the design (a generated one): its bytes are no field to edit.
              <div className="col-span-2 flex items-center gap-2 text-[11.5px] text-[var(--cf-text-muted)]">
                {t("design.imageEmbedded", { kb: Math.round((String(node.props?.src).length * 3) / 4 / 1024) })}
                <Button size="sm" variant="ghost" className="ml-auto" disabled={readOnly} onClick={() => setProp("src", null)}>
                  {t("design.imageRemove")}
                </Button>
              </div>
            ) : (
              <Field wide label={t("design.src")} value={node.props?.src} onCommit={(v) => setProp("src", v)} />
            )}
            <Field wide label={t("design.alt")} value={node.props?.alt} onCommit={(v) => setProp("alt", v === null ? "" : v)} />
            {!readOnly && <ImageGenerator node={node} />}
          </>
        )}
        {node.type === "icon" && <Field wide label={t("design.icon")} value={node.props?.icon} placeholder="search, chevron-right…" onCommit={(v) => setProp("icon", v)} />}
        {node.type === "input" && (
          <>
            <Field wide label={t("design.label")} value={node.props?.label} onCommit={(v) => setProp("label", v)} />
            <Field label={t("design.placeholder")} value={node.props?.placeholder} onCommit={(v) => setProp("placeholder", v)} />
            <Choice label={t("design.inputType")} value={node.props?.inputType ?? "text"} options={["text", "email", "password", "number", "search", "tel", "date"].map((x) => [x, x])} onCommit={(v) => setProp("inputType", v)} />
          </>
        )}
        {component && (
          <>
            <Choice
              label={t("design.variant")}
              value={node.variant ?? ""}
              options={[["", t("design.defaultVariant")], ...Object.keys(component.variants ?? {}).map((v) => [v, v] as [string, string])]}
              onCommit={(v) => void apply([{ op: "update_node", id: node.id, variant: v ?? "" }])}
            />
            {Object.entries(component.props ?? {}).map(([k, def]) => (
              <Field key={k} label={k} value={node.props?.[k] ?? def} onCommit={(v) => setProp(k, v)} />
            ))}
          </>
        )}
      </Section>

      {!isRoot && screen && (
        <Section title={t("design.position")}>
          <Buttons
            wide
            label={t("design.placement")}
            value={layout.position === "absolute" ? "free" : "flow"}
            options={[
              { value: "flow", title: t("design.placementFlow"), icon: Rows3 },
              { value: "free", title: t("design.placementFree"), icon: Move },
            ]}
            onCommit={(v) => {
              if ((v === "free") === (layout.position === "absolute")) return;
              if (v === "flow") return void apply([{ op: "update_node", id: node.id, breakpoint: atBreakpoint, layout: { position: null, x: null, y: null } as never }]);
              // Where it is now on the canvas becomes its x and y, so making it free does not move it.
              const el = document.querySelector(`[data-node-id="${CSS.escape(node.id)}"]`) as HTMLElement | null;
              const parentEl = parent ? (document.querySelector(`[data-node-id="${CSS.escape(parent.id)}"]`) as HTMLElement | null) : null;
              const z = useDesignStore.getState().zoom;
              const r = el?.getBoundingClientRect();
              const pr = parentEl?.getBoundingClientRect();
              const x = r && pr ? Math.round((r.left - pr.left) / z - (parentEl?.clientLeft ?? 0)) : 0;
              const y = r && pr ? Math.round((r.top - pr.top) / z - (parentEl?.clientTop ?? 0)) : 0;
              const size: StyleMap = r ? { width: Math.round(r.width / z), height: Math.round(r.height / z) } : {};
              void apply([{ op: "update_node", id: node.id, breakpoint: atBreakpoint, layout: { position: "absolute", x, y, ...(typeof layout.width === "number" ? {} : size) } }]);
            }}
          />
          {layout.position === "absolute" && (
            <>
              <Field label="X" value={layout.x} numeric onCommit={(v) => setLayout("x", v ?? 0)} />
              <Field label="Y" value={layout.y} numeric onCommit={(v) => setLayout("y", v ?? 0)} />
            </>
          )}
        </Section>
      )}

      <Section title={t("design.layout")}>
          {node.type === "frame" && (
            <>
              <Buttons
                wide
                label={t("design.autoLayout")}
                value={(layout.display === "flex" ? (layout.direction === "row" ? "row" : "column") : layout.display === "grid" ? "grid" : "none") as "none" | "column" | "row" | "grid"}
                options={[
                  { value: "none", title: t("design.autoLayoutNone"), icon: Ban },
                  { value: "column", title: t("design.autoLayoutColumn"), icon: ArrowDown },
                  { value: "row", title: t("design.autoLayoutRow"), icon: ArrowRight },
                  { value: "grid", title: t("design.autoLayoutGrid"), icon: LayoutGrid },
                ]}
                onCommit={(v) =>
                  void apply([
                    {
                      op: "update_node",
                      id: node.id,
                      breakpoint: atBreakpoint,
                      layout: (v === "none" ? { display: null, direction: null } : v === "grid" ? { display: "grid", columns: layout.columns ?? 2, gap: layout.gap ?? "{spacing.sm}" } : { display: "flex", direction: v, gap: layout.gap ?? "{spacing.sm}" }) as never,
                    },
                  ])
                }
              />
              {layout.display === "grid" && <Field label={t("design.columns")} value={layout.columns} numeric onCommit={(v) => setLayout("columns", v)} />}
              {(layout.display === "flex" || layout.display === "grid") && (
                <>
                  <Field label={t("design.gap")} value={layout.gap} numeric list="design-tokens-spacing" onCommit={(v) => setLayout("gap", v)} />
                  <Buttons
                    label={t("design.align")}
                    value={layout.align as string | undefined}
                    options={(layout.direction === "row"
                      ? [
                          { value: "start", title: "start", icon: AlignStartHorizontal },
                          { value: "center", title: "center", icon: AlignCenterHorizontal },
                          { value: "end", title: "end", icon: AlignEndHorizontal },
                        ]
                      : [
                          { value: "start", title: "start", icon: AlignStartVertical },
                          { value: "center", title: "center", icon: AlignCenterVertical },
                          { value: "end", title: "end", icon: AlignEndVertical },
                        ]
                    ).concat([{ value: "stretch", title: "stretch", icon: StretchHorizontal }])}
                    onCommit={(v) => setLayout("align", layout.align === v ? null : v)}
                  />
                  <Buttons
                    label={t("design.justify")}
                    value={layout.justify as string | undefined}
                    options={[
                      { value: "start", title: "start", icon: layout.direction === "row" ? AlignStartVertical : AlignStartHorizontal },
                      { value: "center", title: "center", icon: layout.direction === "row" ? AlignCenterVertical : AlignCenterHorizontal },
                      { value: "end", title: "end", icon: layout.direction === "row" ? AlignEndVertical : AlignEndHorizontal },
                      { value: "between", title: "between", icon: AlignHorizontalSpaceBetween },
                    ]}
                    onCommit={(v) => setLayout("justify", layout.justify === v ? null : v)}
                  />
                </>
              )}
              <Field label={t("design.padding")} value={layout.padding} numeric list="design-tokens-spacing" onCommit={(v) => setLayout("padding", v)} />
            </>
          )}
          <Field label={t("design.width")} value={layout.width} numeric placeholder="fill · hug · 320" onCommit={(v) => setLayout("width", v)} />
          <Field label={t("design.height")} value={layout.height} numeric placeholder="fill · hug · 48" onCommit={(v) => setLayout("height", v)} />
          <Field label={t("design.maxWidth")} value={layout.maxWidth} numeric onCommit={(v) => setLayout("maxWidth", v)} />
          <Field label={t("design.grow")} value={layout.grow} numeric onCommit={(v) => setLayout("grow", v)} />
          {atBreakpoint && (
            <label className="col-span-2 flex items-center gap-2 text-[12px] text-[var(--cf-text)]">
              <input type="checkbox" checked={!!override?.hidden} onChange={(e) => void apply([{ op: "update_node", id: node.id, breakpoint: atBreakpoint, hidden: e.target.checked }])} />
              {t("design.hiddenHere")}
            </label>
          )}
      </Section>

      <Section title={t("design.style")}>
        {node.type !== "image" && <ColorField label={t("design.background")} value={style.background} doc={doc} dark={dark} onCommit={(v) => setStyle("background", v)} />}
        <ColorField label={t("design.color")} value={style.color} doc={doc} dark={dark} onCommit={(v) => setStyle("color", v)} />
        <Field label={t("design.fontSize")} value={style.fontSize} numeric list="design-tokens-size" onCommit={(v) => setStyle("fontSize", v)} />
        <Field label={t("design.fontWeight")} value={style.fontWeight} placeholder="400 · 600 · 700" onCommit={(v) => setStyle("fontWeight", v)} />
        <Field label={t("design.radius")} value={style.borderRadius} numeric list="design-tokens-radius" onCommit={(v) => setStyle("borderRadius", v)} />
        <Field label={t("design.border")} value={style.border} placeholder="1px solid {color.border}" onCommit={(v) => setStyle("border", v)} />
        <Field wide label={t("design.shadow")} value={style.boxShadow} list="design-tokens-shadow" onCommit={(v) => setStyle("boxShadow", v)} />
        <Field label={t("design.opacity")} value={style.opacity} placeholder="0–1" onCommit={(v) => setStyle("opacity", v)} />
        <Choice label={t("design.textAlign")} value={style.textAlign} options={[["", "—"], ["left", "left"], ["center", "center"], ["right", "right"]]} onCommit={(v) => setStyle("textAlign", v)} />
        <Field wide label={t("design.font")} value={style.fontFamily} list="design-tokens-font" onCommit={(v) => setStyle("fontFamily", v)} />
      </Section>

      {screen && !isRoot && <Interactions doc={doc} node={node} onSet={(interactions) => void apply([{ op: "set_interactions", id: node.id, interactions }])} />}
    </fieldset>
  );
}

function IconAction({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <button type="button" title={label} aria-label={label} disabled={disabled} onClick={onClick} className="grid h-6 w-6 place-items-center rounded-md text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)] disabled:opacity-35">
      {children}
    </button>
  );
}

/** What a click on this node does in the prototype: go to a screen, back, show or hide a node. */
function Interactions({ doc, node, onSet }: { doc: DesignDoc; node: DesignNode; onSet: (i: DesignInteraction[]) => void }) {
  const t = useT();
  const list = node.interactions ?? [];
  const screens = allScreens(doc);
  const update = (i: number, patch: Partial<DesignInteraction>) => onSet(list.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  return (
    <div className="px-3 py-2.5">
      <div className="mb-2 flex items-center justify-between text-[11px] font-medium uppercase tracking-wide text-[var(--cf-text-muted)]">
        {t("design.interactions")}
        <button type="button" className="text-[var(--cf-accent)] hover:underline" onClick={() => onSet([...list, { on: "click", action: "navigate", target: screens[0]?.id }])}>
          + {t("design.add")}
        </button>
      </div>
      {list.map((i, idx) => (
        <div key={idx} className="mb-2 grid grid-cols-[1fr_1fr_auto] items-end gap-1.5">
          <Choice label={t("design.when")} value={i.on} options={[["click", t("design.on.click")], ["hover", t("design.on.hover")], ["submit", t("design.on.submit")]]} onCommit={(v) => update(idx, { on: (v ?? "click") as DesignInteraction["on"] })} />
          <Choice
            label={t("design.then")}
            value={i.action}
            options={[["navigate", t("design.action.navigate")], ["overlay", t("design.action.overlay")], ["back", t("design.action.back")], ["toggle", t("design.action.toggle")], ["url", t("design.action.url")]]}
            onCommit={(v) => update(idx, { action: (v ?? "navigate") as DesignInteraction["action"], target: v === "navigate" || v === "overlay" ? screens[0]?.id : undefined })}
          />
          <button type="button" className="mb-1 text-[var(--cf-text-muted)] hover:text-[var(--cf-danger)]" aria-label={t("design.delete")} onClick={() => onSet(list.filter((_, j) => j !== idx))}>
            <Trash2 size={13} />
          </button>
          {(i.action === "navigate" || i.action === "overlay") && (
            <div className="col-span-3">
              <Choice label={t("design.target")} value={i.target} options={screens.map((s) => [s.id, s.name])} onCommit={(v) => update(idx, { target: v ?? undefined })} />
            </div>
          )}
          {i.action === "toggle" && (
            <div className="col-span-3">
              <Field label={t("design.toggleTarget")} value={i.target} onCommit={(v) => update(idx, { target: v === null ? undefined : String(v) })} />
            </div>
          )}
          {i.action === "url" && (
            <div className="col-span-3">
              <Field label="URL" value={i.target} onCommit={(v) => update(idx, { target: v === null ? undefined : String(v) })} />
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
