/**
 * What each inspector field offers in its menu, and what an empty one means (user, 2026-12-04:
 * fields came out as `{spacing.md}` and others gave no clue what to put in them — «fill · hug ·
 * 320», «0–1», «400 · 600 · 700»). A token is offered by its name and the value it stands for, a
 * keyword (`fill`, `600`, `0.5`) by what it does; the braces are only how the document writes them.
 *
 * Pure: the inspector draws these.
 */
import type { DesignDoc } from "../../types/design";
import { resolveToken } from "../../lib/design/tree";

export interface FieldOption {
  /** What the field gets; `null` empties it. */
  value: string | number | null;
  label: string;
  /** Shown muted beside the label: a token's value, what a keyword does. */
  detail?: string;
  /** A colour to show as a swatch. */
  swatch?: string;
  token?: boolean;
}

/** `{spacing.md}` → `spacing.md`; anything else → null. */
export function tokenOf(v: unknown): string | null {
  const m = typeof v === "string" ? /^\{([A-Za-z]+\.[A-Za-z0-9_-]+)\}$/.exec(v.trim()) : null;
  return m ? m[1] : null;
}

function shown(v: unknown): string {
  if (v === undefined || v === null || v === "") return "—";
  return typeof v === "number" ? `${v}px` : String(v);
}

/** The tokens of one group, by name, with the value each stands for (in the mode being shown). */
export function tokenChoices(doc: DesignDoc, group: string, dark: boolean): FieldOption[] {
  return Object.keys(doc.tokens?.[group] ?? {}).map((name) => {
    const value = `{${group}.${name}}`;
    const resolved = resolveToken(doc, value, dark);
    return {
      value,
      label: name,
      detail: group === "font" ? String(resolved ?? "—") : shown(resolved),
      swatch: group === "color" && typeof resolved === "string" ? resolved : undefined,
      token: true,
    };
  });
}

/**
 * A value written with tokens inside it (`1px solid {color.border}`) as it reads: the token by its
 * name. Only for showing; the field still writes what was there.
 */
export function readable(v: unknown): string {
  return typeof v === "string" ? v.replace(/\{[A-Za-z]+\.([A-Za-z0-9_-]+)\}/g, "$1") : v === undefined || v === null ? "" : String(v);
}

/** The option `v` is, when it has a name of its own to show instead of the value. */
export function namedOption(options: FieldOption[] | undefined, v: unknown): FieldOption | null {
  if (v === undefined || v === null || v === "" || !options) return null;
  const hit = options.find((o) => o.value !== null && (o.value === v || String(o.value) === String(v)));
  return hit && (hit.token || hit.label !== String(v)) ? hit : null;
}

export type Labels = (key: string) => string;

/** The menus and empty-field texts of the inspector, by property. */
export function fieldMenus(doc: DesignDoc, dark: boolean, l: Labels) {
  const spacing = tokenChoices(doc, "spacing", dark);
  const px = (n: number): FieldOption => ({ value: n, label: `${n} px` });
  const hasBorder = !!doc.tokens?.color?.border;
  const line = hasBorder ? "{color.border}" : "#d4d4d8";
  return {
    gap: { options: spacing, placeholder: l("design.empty.gap") },
    padding: { options: spacing, placeholder: l("design.empty.padding") },
    columns: { options: [1, 2, 3, 4, 6].map((n) => ({ value: n, label: String(n) })), placeholder: "2" },
    width: {
      options: [
        { value: "fill", label: l("design.size.fill"), detail: l("design.size.fillHint") },
        { value: "hug", label: l("design.size.hug"), detail: l("design.size.hugHint") },
      ],
      placeholder: l("design.empty.size"),
    },
    height: {
      options: [
        { value: "fill", label: l("design.size.fill"), detail: l("design.size.fillHint") },
        { value: "hug", label: l("design.size.hug"), detail: l("design.size.hugHint") },
      ],
      placeholder: l("design.empty.size"),
    },
    maxWidth: { options: [480, 640, 960, 1200].map(px), placeholder: l("design.empty.maxWidth") },
    grow: {
      options: [
        { value: 0, label: l("design.grow.no") },
        { value: 1, label: l("design.grow.yes") },
      ],
      placeholder: l("design.grow.no"),
    },
    fontSize: { options: tokenChoices(doc, "size", dark), placeholder: l("design.empty.inherited") },
    fontWeight: {
      options: [400, 500, 600, 700].map((n) => ({ value: n, label: l(`design.weight.${n}`), detail: String(n) })),
      placeholder: l("design.empty.inherited"),
    },
    borderRadius: { options: tokenChoices(doc, "radius", dark), placeholder: l("design.empty.radius") },
    border: {
      options: [
        { value: `1px solid ${line}`, label: l("design.border.thin"), detail: `1px · ${readable(line)}` },
        { value: `2px solid ${line}`, label: l("design.border.thick"), detail: `2px · ${readable(line)}` },
        { value: `1px dashed ${line}`, label: l("design.border.dashed"), detail: `1px · ${readable(line)}` },
      ],
      placeholder: l("design.empty.border"),
    },
    boxShadow: { options: tokenChoices(doc, "shadow", dark), placeholder: l("design.empty.shadow") },
    opacity: {
      options: [1, 0.75, 0.5, 0.25].map((n) => ({ value: n, label: `${Math.round(n * 100)} %` })),
      placeholder: "100 %",
    },
    fontFamily: { options: tokenChoices(doc, "font", dark), placeholder: l("design.empty.inherited") },
    color: { options: tokenChoices(doc, "color", dark) },
  };
}
