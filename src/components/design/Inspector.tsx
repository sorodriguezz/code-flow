/**
 * The right side: what the selected node is and how it is laid out and styled. A field takes a
 * value or a token (`{color.primary}`, offered as you type). With a breakpoint chosen in the
 * toolbar, an edit goes to that width's override and the field shows it; the base stays.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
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
  Check,
  ChevronDown,
  Pencil,
} from "lucide-react";
import type { DesignDoc, DesignInteraction, DesignNode, DesignOp, StyleMap } from "../../types/design";
import type { TranslationKey } from "../../lib/i18n/translations";
import { useDesignStore, useShownDoc } from "../../state/designStore";
import { useT } from "../../state/languageStore";
import { allScreens, findInDoc, parentOf, resolveToken } from "../../lib/design/tree";
import { Button } from "../common/Button";
import { Select } from "../common/Select";
import { fieldMenus, namedOption, readable, tokenChoices, tokenOf, type FieldOption } from "./inspectorOptions";
import { ImageGenerator } from "./ImageGenerator";
import { IconField } from "./IconField";

const TAGS = ["", "button", "a", "h1", "h2", "h3", "p", "span", "label", "header", "nav", "main", "section", "footer", "form", "ul", "li"];

/** Opacity is written 0–1; «50» or «50%» typed means half. */
function opacityOf(v: string | number | null): string | number | null {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v.replace("%", "").trim()) : NaN;
  if (v === null || Number.isNaN(n)) return v;
  return n > 1 ? Math.min(100, n) / 100 : n;
}

function display(v: unknown): string {
  return v === undefined || v === null ? "" : String(v);
}

/** What a typed value means: a number stays a number, empty removes the key. */
function parse(v: string): string | number | null {
  const s = v.trim();
  if (s === "") return null;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  return s;
}

/**
 * A field's menu, in the app's own look (not the system's suggestion list): its options by name,
 * each with what it stands for, and a last row to type a value of one's own.
 */
function OptionMenu({ anchor, options, value, onPick, onCustom, onClose }: { anchor: HTMLElement; options: FieldOption[]; value: unknown; onPick: (o: FieldOption) => void; onCustom: () => void; onClose: () => void }) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(() => Math.max(0, options.findIndex((o) => o.value !== null && String(o.value) === String(value))));
  const r = anchor.getBoundingClientRect();
  const below = window.innerHeight - r.bottom >= 220 || window.innerHeight - r.bottom >= r.top;
  const rows = options.length + 1;
  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node) && !anchor.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setActive((a) => (a + (e.key === "ArrowDown" ? 1 : -1) + rows) % rows);
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (active < options.length) onPick(options[active]);
        else onCustom();
      }
    };
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("mousedown", down);
      document.removeEventListener("keydown", key, true);
    };
  }, [anchor, onClose, onPick, onCustom, options, active, rows]);
  const row = (i: number) =>
    `flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12px] ${i === active ? "bg-[color-mix(in_oklab,var(--cf-accent)_16%,transparent)]" : ""}`;
  return createPortal(
    <div
      ref={ref}
      role="listbox"
      style={{ position: "fixed", left: Math.min(r.left, window.innerWidth - 8 - Math.max(r.width, 220)), minWidth: Math.max(r.width, 220), maxWidth: 320, top: below ? r.bottom + 4 : undefined, bottom: below ? undefined : window.innerHeight - r.top + 4, maxHeight: Math.min(300, (below ? window.innerHeight - r.bottom : r.top) - 12) }}
      className="z-[9999] overflow-auto rounded-lg border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] p-[5px] shadow-[var(--cf-shadow)]"
    >
      {options.map((o, i) => {
        const selected = o.value === null ? value === undefined || value === null || value === "" : String(o.value) === String(value);
        return (
          <button key={`${o.value}-${i}`} type="button" role="option" aria-selected={selected} onMouseEnter={() => setActive(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => onPick(o)} className={row(i)}>
            {o.swatch !== undefined && <span className="h-3.5 w-3.5 shrink-0 rounded border border-[var(--cf-border)]" style={{ background: o.swatch }} />}
            {o.token && o.swatch === undefined && <span aria-hidden className="text-[9px] text-[var(--cf-accent)]">◆</span>}
            <span className={`truncate ${selected ? "font-medium text-[var(--cf-accent)]" : o.value === null ? "text-[var(--cf-text-muted)]" : "text-[var(--cf-text)]"}`}>{o.label}</span>
            {o.detail && <span className="ml-auto truncate pl-2 text-[11px] text-[var(--cf-text-muted)]">{o.detail}</span>}
            {selected && <Check size={12} className={`shrink-0 text-[var(--cf-accent)] ${o.detail ? "" : "ml-auto"}`} />}
          </button>
        );
      })}
      <div className="my-1 h-px bg-[var(--cf-border)]" />
      <button type="button" onMouseEnter={() => setActive(options.length)} onMouseDown={(e) => e.preventDefault()} onClick={onCustom} className={`${row(options.length)} text-[var(--cf-text-muted)]`}>
        <Pencil size={12} />
        {t("design.customValue")}
      </button>
    </div>,
    document.body,
  );
}

/**
 * What a field holds when it is a token or a named option: its name and what it stands for,
 * instead of `{spacing.md}` or `600`. A click opens the menu.
 */
function NamedChip({ option, onClick }: { option: FieldOption; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex h-full min-w-0 flex-1 items-center gap-1 px-1 text-left text-[12px]" title={option.detail ? `${option.label} · ${option.detail}` : option.label}>
      {option.token ? (
        <span className="flex min-w-0 items-center gap-1 truncate rounded bg-[var(--cf-accent-soft)] px-1 leading-[18px] text-[var(--cf-accent)]">
          {option.swatch === undefined && <span aria-hidden className="text-[9px]">◆</span>}
          <span className="truncate">{option.label}</span>
        </span>
      ) : (
        <span className="truncate text-[var(--cf-text)]">{option.label}</span>
      )}
      {option.detail && option.swatch === undefined && <span className="truncate text-[var(--cf-text-muted)]">{option.detail}</span>}
    </button>
  );
}

/** A token the field's menu does not list (from another group, or deleted): still shown by name. */
function looseToken(doc: DesignDoc | null, v: unknown, dark: boolean): FieldOption | null {
  const token = tokenOf(v);
  if (!token) return null;
  const resolved = doc ? resolveToken(doc, v, dark) : undefined;
  return { value: String(v), label: token.split(".").slice(1).join("."), detail: resolved === undefined ? "—" : typeof resolved === "number" ? `${resolved}px` : String(resolved), token: true };
}

function Field({ label, value, onCommit, options, placeholder, wide, numeric, hint }: { label: string; value: unknown; onCommit: (v: string | number | null) => void; options?: FieldOption[]; placeholder?: string; wide?: boolean; numeric?: boolean; hint?: string }) {
  const doc = useShownDoc();
  const dark = useDesignStore((s) => s.dark);
  const [editing, setEditing] = useState(false);
  const [menu, setMenu] = useState(false);
  const boxRef = useRef<HTMLSpanElement>(null);
  // A value with tokens inside (`1px solid {color.border}`) reads with their names.
  const named = editing
    ? null
    : namedOption(options, value) ?? looseToken(doc, value, dark) ?? (typeof value === "string" && /\{[A-Za-z]+\./.test(value) ? { value, label: readable(value) } : null);
  // Typing over a token starts from the value it stands for, never from its braces.
  const startText = () => {
    if (tokenOf(value) && doc) {
      const r = resolveToken(doc, value, dark);
      return r === undefined || r === null ? "" : String(r);
    }
    return display(value);
  };
  const [text, setText] = useState(display(value));
  useEffect(() => setText(display(value)), [value]);
  const commit = () => {
    if (text !== display(value)) onCommit(parse(text));
  };
  // The menu's first row empties the field, named by what empty means.
  const emptyRow = !!placeholder && value !== undefined && value !== null && value !== "" && !options?.some((o) => o.label === placeholder);
  const menuOptions = options && options.length ? (emptyRow ? [{ value: null, label: placeholder! }, ...options] : options) : null;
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
    <div className={`grid min-w-0 gap-0.5 ${wide ? "col-span-2" : ""}`}>
      <span className={`text-[10.5px] text-[var(--cf-text-muted)] ${scrubbable ? "cursor-ew-resize select-none" : ""}`} title={hint} onPointerDown={scrub}>
        {label}
      </span>
      <span ref={boxRef} className={`flex h-[26px] min-w-0 items-center rounded-md border bg-[var(--cf-field)] focus-within:border-[var(--cf-accent)] ${menu ? "border-[var(--cf-accent)]" : "border-[var(--cf-field-border)]"}`}>
        {named ? (
          <NamedChip option={named} onClick={() => (menuOptions ? setMenu(true) : (setText(startText()), setEditing(true)))} />
        ) : (
          <input
            value={text}
            aria-label={label}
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
            className="h-full w-full min-w-0 bg-transparent px-1.5 text-[12px] text-[var(--cf-text)] outline-none placeholder:text-[var(--cf-text-faint)]"
          />
        )}
        {menuOptions && (
          <button type="button" aria-label={label} aria-haspopup="listbox" aria-expanded={menu} onMouseDown={(e) => e.preventDefault()} onClick={() => setMenu((m) => !m)} className="grid h-full w-5 shrink-0 place-items-center text-[var(--cf-text-faint)] hover:text-[var(--cf-text)]">
            <ChevronDown size={12} className={menu ? "rotate-180" : ""} />
          </button>
        )}
      </span>
      {menu && menuOptions && boxRef.current && (
        <OptionMenu
          anchor={boxRef.current}
          options={menuOptions}
          value={value}
          onClose={() => setMenu(false)}
          onPick={(o) => {
            setMenu(false);
            setEditing(false);
            if (String(o.value) !== String(value ?? null)) onCommit(o.value);
          }}
          onCustom={() => {
            setMenu(false);
            setText(startText());
            setEditing(true);
          }}
        />
      )}
    </div>
  );
}

/** A colour: a swatch that opens the system's picker, and the value — a hex or a token from the menu. */
function ColorField({ label, value, doc, dark, onCommit }: { label: string; value: unknown; doc: DesignDoc; dark: boolean; onCommit: (v: string | null) => void }) {
  const t = useT();
  const resolved = String(resolveToken(doc, value, dark) ?? "");
  const hex = /^#[0-9a-f]{6}$/i.test(resolved) ? resolved : /^#[0-9a-f]{3}$/i.test(resolved) ? `#${resolved.slice(1).replace(/./g, "$&$&")}` : "#000000";
  const [text, setText] = useState(display(value));
  useEffect(() => setText(display(value)), [value]);
  const [editing, setEditing] = useState(false);
  const [menu, setMenu] = useState(false);
  const boxRef = useRef<HTMLSpanElement>(null);
  const options = useMemo(() => tokenChoices(doc, "color", dark), [doc, dark]);
  const named = editing ? null : namedOption(options, value) ?? looseToken(doc, value, dark);
  const none = t("design.empty.color");
  const menuOptions = value ? [{ value: null, label: none }, ...options] : options;
  return (
    <div className="grid min-w-0 gap-0.5">
      <span className="text-[10.5px] text-[var(--cf-text-muted)]">{label}</span>
      <span ref={boxRef} className={`flex h-[26px] min-w-0 items-center gap-1 rounded-md border bg-[var(--cf-field)] pl-1 focus-within:border-[var(--cf-accent)] ${menu ? "border-[var(--cf-accent)]" : "border-[var(--cf-field-border)]"}`}>
        <span className="relative h-[18px] w-[18px] shrink-0 overflow-hidden rounded border border-[var(--cf-border)]" style={{ background: value ? resolved : "repeating-conic-gradient(#ccc 0 25%, #fff 0 50%) 0 0 / 8px 8px" }}>
          <input type="color" value={hex} aria-label={label} onChange={(e) => onCommit(e.target.value)} className="absolute inset-0 h-full w-full cursor-pointer opacity-0" />
        </span>
        {named ? (
          <NamedChip option={{ ...named, swatch: resolved }} onClick={() => setMenu(true)} />
        ) : (
          <input
            value={text}
            aria-label={label}
            placeholder={none}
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
            className="h-full min-w-0 flex-1 bg-transparent pr-1 text-[12px] text-[var(--cf-text)] outline-none placeholder:text-[var(--cf-text-faint)]"
          />
        )}
        <button type="button" aria-label={label} aria-haspopup="listbox" aria-expanded={menu} onMouseDown={(e) => e.preventDefault()} onClick={() => setMenu((m) => !m)} className="grid h-full w-5 shrink-0 place-items-center text-[var(--cf-text-faint)] hover:text-[var(--cf-text)]">
          <ChevronDown size={12} className={menu ? "rotate-180" : ""} />
        </button>
      </span>
      {menu && boxRef.current && (
        <OptionMenu
          anchor={boxRef.current}
          options={menuOptions}
          value={value}
          onClose={() => setMenu(false)}
          onPick={(o) => {
            setMenu(false);
            setEditing(false);
            if (String(o.value) !== String(value ?? null)) onCommit(o.value === null ? null : String(o.value));
          }}
          onCustom={() => {
            setMenu(false);
            setText(resolved);
            setEditing(true);
          }}
        />
      )}
    </div>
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
    <div className="grid min-w-0 gap-0.5">
      <span className="text-[10.5px] text-[var(--cf-text-muted)]">{label}</span>
      <Select size="compact" ariaLabel={label} value={display(value)} options={options.map(([v, l]) => ({ value: v, label: l }))} onChange={(v) => onCommit(v === "" ? null : v)} />
    </div>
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

export function Inspector() {
  const t = useT();
  const doc = useShownDoc();
  const selection = useDesignStore((s) => s.selection);
  const activeScreen = useDesignStore((s) => s.activeScreen);
  const breakpoint = useDesignStore((s) => s.breakpoint);
  const apply = useDesignStore((s) => s.apply);
  const readOnly = useDesignStore((s) => !!s.preview);
  const dark = useDesignStore((s) => s.dark);
  const tr = t as unknown as (k: string) => string;
  const menus = useMemo(() => (doc ? fieldMenus(doc, dark, tr) : null), [doc, dark, tr]);
  if (!doc || !menus) return null;
  const found = selection.length === 1 ? findInDoc(doc, selection[0]) : null;

  if (selection.length > 1) {
    return (
      <>
        <MultiInspector doc={doc} ids={selection} />
      </>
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
          <Choice label={t("design.tag")} value={node.props?.as} options={TAGS.map((tag) => [tag, tag ? `<${tag}>` : t("design.tagNone")])} onCommit={(v) => setProp("as", v)} />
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
        {node.type === "icon" && <IconField label={t("design.icon")} value={node.props?.icon} onPick={(name) => setProp("icon", name)} />}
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
              {layout.display === "grid" && <Field label={t("design.columns")} value={layout.columns} numeric {...menus.columns} onCommit={(v) => setLayout("columns", v)} />}
              {(layout.display === "flex" || layout.display === "grid") && (
                <>
                  <Field label={t("design.gap")} value={layout.gap} numeric {...menus.gap} hint={t("design.hint.gap")} onCommit={(v) => setLayout("gap", v)} />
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
              <Field label={t("design.padding")} value={layout.padding} numeric {...menus.padding} hint={t("design.hint.padding")} onCommit={(v) => setLayout("padding", v)} />
            </>
          )}
          <Field label={t("design.width")} value={layout.width} numeric {...menus.width} onCommit={(v) => setLayout("width", v)} />
          <Field label={t("design.height")} value={layout.height} numeric {...menus.height} onCommit={(v) => setLayout("height", v)} />
          <Field label={t("design.maxWidth")} value={layout.maxWidth} numeric {...menus.maxWidth} onCommit={(v) => setLayout("maxWidth", v)} />
          <Field label={t("design.grow")} value={layout.grow} numeric {...menus.grow} hint={t("design.hint.grow")} onCommit={(v) => setLayout("grow", v)} />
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
        <Field label={t("design.fontSize")} value={style.fontSize} numeric {...menus.fontSize} onCommit={(v) => setStyle("fontSize", v)} />
        <Field label={t("design.fontWeight")} value={style.fontWeight} {...menus.fontWeight} onCommit={(v) => setStyle("fontWeight", v)} />
        <Field label={t("design.radius")} value={style.borderRadius} numeric {...menus.borderRadius} onCommit={(v) => setStyle("borderRadius", v)} />
        <Field label={t("design.border")} value={style.border} {...menus.border} onCommit={(v) => setStyle("border", v)} />
        <Field wide label={t("design.shadow")} value={style.boxShadow} {...menus.boxShadow} onCommit={(v) => setStyle("boxShadow", v)} />
        <Field label={t("design.opacity")} value={style.opacity} {...menus.opacity} onCommit={(v) => setStyle("opacity", opacityOf(v))} />
        <Choice label={t("design.textAlign")} value={style.textAlign} options={[["", t("design.empty.inherited")], ["left", t("design.textAlign.left")], ["center", t("design.textAlign.center")], ["right", t("design.textAlign.right")]]} onCommit={(v) => setStyle("textAlign", v)} />
        <Field wide label={t("design.font")} value={style.fontFamily} {...menus.fontFamily} onCommit={(v) => setStyle("fontFamily", v)} />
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

/**
 * Several nodes selected: the properties they can share, edited for all of them at once, as in
 * Figma. A field shows the value when every node has the same one and «Mixto» when they differ;
 * whatever is typed goes to each node (at the chosen breakpoint, for nodes on that screen).
 */
function MultiInspector({ doc, ids }: { doc: DesignDoc; ids: string[] }) {
  const t = useT();
  const apply = useDesignStore((s) => s.apply);
  const readOnly = useDesignStore((s) => !!s.preview);
  const breakpoint = useDesignStore((s) => s.breakpoint);
  const dark = useDesignStore((s) => s.dark);
  const items = ids.flatMap((id) => {
    const found = findInDoc(doc, id);
    if (!found) return [];
    const bp = breakpoint && found.screen && breakpoint !== found.screen.width ? breakpoint : undefined;
    const override = bp ? found.node.overrides?.[String(bp)] : undefined;
    return [{
      node: found.node,
      bp,
      layout: { ...(found.node.layout ?? {}), ...(override?.layout ?? {}) } as StyleMap,
      style: { ...(found.node.style ?? {}), ...(override?.style ?? {}) } as StyleMap,
      root: found.screen?.root.id === id || found.component?.root.id === id,
    }];
  });
  if (!items.length) return null;
  const mixed = t("design.mixed");
  /** The value all share, or `undefined` (shown as «Mixto») when they differ. */
  const shared = (pick: (i: (typeof items)[number]) => unknown) => {
    const first = pick(items[0]);
    return items.every((i) => JSON.stringify(pick(i)) === JSON.stringify(first)) ? first : undefined;
  };
  const differs = (pick: (i: (typeof items)[number]) => unknown) => shared(pick) === undefined && items.some((i) => pick(i) !== undefined);
  const set = (kind: "layout" | "style", k: string, v: unknown, only?: (i: (typeof items)[number]) => boolean) =>
    void apply(items.filter((i) => !only || only(i)).map((i) => ({ op: "update_node" as const, id: i.node.id, breakpoint: i.bp, [kind]: { [k]: v } })));
  const tr = t as unknown as (k: string) => string;
  const menus = fieldMenus(doc, dark, tr);
  const field = (kind: "layout" | "style", k: keyof typeof menus & string, label: string, extra: { numeric?: boolean; wide?: boolean } = {}) => {
    const pick = (i: (typeof items)[number]) => i[kind][k];
    const menu = menus[k] as { options: FieldOption[]; placeholder?: string };
    return (
      <Field
        key={k}
        label={label}
        value={shared(pick)}
        options={menu.options}
        numeric={extra.numeric}
        wide={extra.wide}
        placeholder={differs(pick) ? mixed : menu.placeholder}
        onCommit={(v) => set(kind, k, k === "opacity" ? opacityOf(v) : v)}
      />
    );
  };
  const allFrames = items.every((i) => i.node.type === "frame");
  const allText = items.every((i) => i.node.type === "text");
  const removable = items.filter((i) => !i.root);
  return (
    <fieldset disabled={readOnly} className="min-h-0 overflow-y-auto">
      <div className="flex items-center gap-1 border-b border-[var(--cf-border)] px-3 py-2">
        <span className="text-[12px] font-medium text-[var(--cf-text)]">{t("design.multiSelected", { count: items.length })}</span>
        {breakpoint && <span className="rounded bg-[var(--cf-accent-soft)] px-1.5 text-[10.5px] text-[var(--cf-accent)]">{t("design.editingAt", { width: breakpoint })}</span>}
        <span className="ml-auto flex gap-0.5">
          {removable.length > 0 && (
            <IconAction label={t("design.delete")} onClick={() => void apply(removable.map((i) => ({ op: "remove_node", id: i.node.id }) as DesignOp))}>
              <Trash2 size={13} />
            </IconAction>
          )}
        </span>
      </div>
      <div className="px-3 pt-2 text-[11.5px] leading-snug text-[var(--cf-text-muted)]">{t("design.multiHint")}</div>
      {allText && (
        <Section title={t("design.content")}>
          <Field
            wide
            label={t("design.text")}
            value={shared((i) => i.node.props?.text)}
            placeholder={differs((i) => i.node.props?.text) ? mixed : undefined}
            onCommit={(v) => void apply(items.map((i) => ({ op: "update_node" as const, id: i.node.id, props: { text: v === null ? "" : String(v) } })))}
          />
        </Section>
      )}
      <Section title={t("design.layout")}>
        {field("layout", "width", t("design.width"), { numeric: true })}
        {field("layout", "height", t("design.height"), { numeric: true })}
        {allFrames && field("layout", "padding", t("design.padding"), { numeric: true })}
        {allFrames && field("layout", "gap", t("design.gap"), { numeric: true })}
        {field("layout", "maxWidth", t("design.maxWidth"), { numeric: true })}
        {field("layout", "grow", t("design.grow"), { numeric: true })}
      </Section>
      <Section title={t("design.style")}>
        <ColorField label={t("design.background")} value={shared((i) => i.style.background)} doc={doc} dark={dark} onCommit={(v) => set("style", "background", v, (i) => i.node.type !== "image")} />
        <ColorField label={t("design.color")} value={shared((i) => i.style.color)} doc={doc} dark={dark} onCommit={(v) => set("style", "color", v)} />
        {field("style", "fontSize", t("design.fontSize"), { numeric: true })}
        {field("style", "fontWeight", t("design.fontWeight"))}
        {field("style", "borderRadius", t("design.radius"), { numeric: true })}
        {field("style", "border", t("design.border"))}
        {field("style", "boxShadow", t("design.shadow"), { wide: true })}
        {field("style", "opacity", t("design.opacity"))}
        <Choice label={t("design.textAlign")} value={shared((i) => i.style.textAlign)} options={[["", differs((i) => i.style.textAlign) ? mixed : t("design.empty.inherited")], ["left", t("design.textAlign.left")], ["center", t("design.textAlign.center")], ["right", t("design.textAlign.right")]]} onCommit={(v) => set("style", "textAlign", v)} />
        {field("style", "fontFamily", t("design.font"), { wide: true })}
      </Section>
    </fieldset>
  );
}
