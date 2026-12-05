/**
 * The design system's tokens, by group, in the light and the dark mode. «Extraer del repo» reads a
 * repository's CSS variables, Tailwind theme and config (no model), shows what it found and where,
 * and imports the ones the person keeps. «Desde archivo» does the same with the JSON a designer
 * exports: Figma's Variables (W3C/DTCG, one file per mode) or Tokens Studio.
 */
import { useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { Download, FileJson, Folder, Plus, Trash2 } from "lucide-react";
import { TOKEN_GROUPS, type FoundToken } from "../../types/design";
import type { TranslationKey } from "../../lib/i18n/translations";
import { useDesignStore, useShownDoc } from "../../state/designStore";
import { useActiveProjects } from "../../state/workspaceStore";
import { useT } from "../../state/languageStore";
import { designExtractTokens, designImportTokens, designReadTokenFiles } from "../../lib/tauri/designCommands";
import { Select } from "../common/Select";
import { resolveToken } from "../../lib/design/tree";
import { Button } from "../common/Button";
import { pushErrorToast, pushSuccessToast } from "../../state/toastStore";
import { promptAction } from "../../state/promptStore";

function Swatch({ value }: { value: unknown }) {
  return <span className="inline-block h-4 w-4 shrink-0 rounded border border-[var(--cf-border)]" style={{ background: String(value ?? "transparent") }} />;
}

function Cell({ value, onCommit, placeholder }: { value: unknown; onCommit: (v: string) => void; placeholder?: string }) {
  const [text, setText] = useState<string | null>(null);
  const shown = text ?? (value === undefined || value === null ? "" : String(value));
  return (
    <input
      value={shown}
      placeholder={placeholder}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        if (text !== null && text !== String(value ?? "")) onCommit(text);
        setText(null);
      }}
      onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
      className="h-[24px] min-w-0 rounded border border-transparent bg-transparent px-1 text-[11.5px] text-[var(--cf-text)] outline-none hover:border-[var(--cf-border)] focus:border-[var(--cf-accent)]"
    />
  );
}

/**
 * The art direction the AI wrote for this design (personality, palette, type, what to avoid) and
 * keeps to on every request. Editable: a change is one undoable `set_direction`.
 */
function DirectionBox({ value, onCommit }: { value: string; onCommit: (v: string) => void }) {
  const t = useT();
  const [text, setText] = useState<string | null>(null);
  const shown = text ?? value;
  return (
    <div className="border-b border-[var(--cf-border)] p-3">
      <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-[var(--cf-text-muted)]">{t("design.artDirection")}</div>
      <div className="mb-1.5 text-[10.5px] text-[var(--cf-text-faint)]">{t("design.directionHint")}</div>
      <textarea
        value={shown}
        rows={shown ? Math.min(14, Math.max(4, shown.split("\n").length + 1)) : 3}
        placeholder={t("design.directionEmpty")}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          if (text !== null && text.trim() !== value.trim()) onCommit(text);
          setText(null);
        }}
        className="w-full resize-y rounded-md border border-[var(--cf-border)] bg-transparent px-2 py-1.5 font-mono text-[11px] leading-[1.5] text-[var(--cf-text)] outline-none placeholder:text-[var(--cf-text-faint)] focus:border-[var(--cf-accent)]"
      />
    </div>
  );
}

/** A token's value in one mode written as a 6-digit hex for the colour picker, or null when it is not one. */
function hexOf(v: unknown): string | null {
  const s = String(v ?? "").trim();
  if (/^#[0-9a-f]{6}$/i.test(s)) return s;
  if (/^#[0-9a-f]{3}$/i.test(s)) return `#${s.slice(1).replace(/./g, "$&$&")}`;
  return null;
}

/**
 * A colour in one mode: its own swatch, which opens the picker, beside the value (user,
 * 2026-12-04: the dark column was bare hex with no colour to see). An empty dark value shows the
 * light one faded: the mode uses the same colour.
 */
function ColorCell({ value, shown, fallback, onCommit, placeholder, label }: { value: unknown; shown: unknown; fallback?: unknown; onCommit: (v: string) => void; placeholder?: string; label: string }) {
  const empty = value === undefined || value === null || value === "";
  const paint = empty ? fallback : shown;
  return (
    <span className="flex min-w-0 items-center gap-1">
      <span
        className={`relative h-4 w-4 shrink-0 overflow-hidden rounded border border-[var(--cf-border)] ${empty ? "opacity-40" : ""}`}
        style={{ background: paint ? String(paint) : "repeating-conic-gradient(#ccc 0 25%, #fff 0 50%) 0 0 / 6px 6px" }}
      >
        <input type="color" aria-label={label} value={hexOf(paint) ?? "#000000"} onChange={(e) => onCommit(e.target.value)} className="absolute inset-0 h-full w-full cursor-pointer opacity-0" />
      </span>
      <Cell value={value} placeholder={placeholder} onCommit={onCommit} />
    </span>
  );
}

export function TokensPanel() {
  const t = useT();
  const doc = useShownDoc();
  const current = useDesignStore((s) => s.current);
  const apply = useDesignStore((s) => s.apply);
  const replace = useDesignStore((s) => s.replace);
  const projects = useActiveProjects();
  /** What was read, for review: from a repository (`projectId`) or from files (`projectId` null). */
  const [extract, setExtract] = useState<{ projectId: string | null; tokens: FoundToken[]; files: string[]; skipped: string[]; notes: string[]; chosen: Set<string> } | null>(null);
  const [project, setProject] = useState<string>("");
  const [loading, setLoading] = useState(false);
  if (!doc || !current) return null;

  const read = async () => {
    const pid = project || current.originProjectId || projects[0]?.id;
    if (!pid) return;
    setLoading(true);
    try {
      const r = await designExtractTokens(pid);
      setExtract({ projectId: pid, ...r, notes: [], chosen: new Set(r.tokens.map((x) => `${x.group}.${x.name}`)) });
    } catch (e) {
      pushErrorToast(String(e));
    } finally {
      setLoading(false);
    }
  };

  const readFiles = async () => {
    const picked = await openDialog({ multiple: true, filters: [{ name: "Tokens (JSON)", extensions: ["json"] }] });
    if (!picked) return;
    setLoading(true);
    try {
      const r = await designReadTokenFiles(Array.isArray(picked) ? picked : [picked]);
      setExtract({ projectId: null, ...r, skipped: [], chosen: new Set(r.tokens.map((x) => `${x.group}.${x.name}`)) });
    } catch (e) {
      pushErrorToast(String(e));
    } finally {
      setLoading(false);
    }
  };

  const importChosen = async () => {
    if (!extract) return;
    // From files: applied here, as one undoable step.
    if (extract.projectId === null) {
      const ops = extract.tokens
        .filter((tok) => extract.chosen.has(`${tok.group}.${tok.name}`))
        .map((tok) => ({ op: "set_token" as const, group: tok.group, name: tok.name, value: tok.value, dark: tok.dark ?? null }));
      const outcomes = await apply(ops);
      if (outcomes.length) pushSuccessToast(t("design.tokensImported", { count: outcomes.filter((o) => o.ok).length }));
      setExtract(null);
      return;
    }
    try {
      const applied = await designImportTokens(current.id, extract.projectId, [...extract.chosen]);
      replace(applied.design);
      pushSuccessToast(t("design.tokensImported", { count: applied.outcomes.filter((o) => o.ok).length }));
      setExtract(null);
    } catch (e) {
      pushErrorToast(String(e));
    }
  };

  return (
    <div className="min-h-0 overflow-y-auto">
      <DirectionBox value={doc.direction ?? ""} onCommit={(direction) => void apply([{ op: "set_direction", direction }])} />
      <div className="border-b border-[var(--cf-border)] p-3">
        <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-[var(--cf-text-muted)]">{t("design.fromRepo")}</div>
        <div className="flex gap-1.5">
          <Select
            value={project || current.originProjectId || projects[0]?.id || ""}
            onChange={setProject}
            size="compact"
            className="min-w-0 flex-1"
            ariaLabel={t("design.fromRepo")}
            options={projects.map((p) => ({ value: p.id, label: p.name, icon: Folder }))}
          />
          <Button size="sm" variant="secondary" disabled={loading || projects.length === 0} onClick={() => void read()}>
            <Download size={13} /> {t("design.extract")}
          </Button>
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={() => void readFiles()}
          title={t("design.fromFileHint")}
          className="mt-2 flex w-full items-center gap-1.5 rounded-md border border-dashed border-[var(--cf-border)] px-2 py-1.5 text-left text-[11.5px] text-[var(--cf-text-muted)] hover:border-[var(--cf-accent)] hover:text-[var(--cf-text)] disabled:opacity-50"
        >
          <FileJson size={13} className="shrink-0" />
          <span className="min-w-0">
            <span className="block text-[var(--cf-text)]">{t("design.fromFile")}</span>
            <span className="block text-[10.5px] text-[var(--cf-text-faint)]">{t("design.fromFileHint")}</span>
          </span>
        </button>
        {extract && (
          <div className="mt-2 rounded-md border border-[var(--cf-border)] p-2">
            <div className="mb-1 text-[11.5px] text-[var(--cf-text-muted)]">
              {extract.tokens.length === 0
                ? t(extract.projectId === null ? "design.noTokensInFile" : "design.noTokensFound")
                : t("design.tokensFound", { count: extract.tokens.length, files: extract.files.join(", ") })}
            </div>
            {extract.notes.map((note) => (
              <div key={note} className="mb-1 text-[11px] text-[var(--cf-warning)]">
                {note}
              </div>
            ))}
            {extract.skipped.length > 0 && <div className="mb-1 text-[11px] text-[var(--cf-warning)]">{t("design.tokensSkipped", { files: extract.skipped.join(", ") })}</div>}
            <div className="max-h-[220px] overflow-y-auto">
              {extract.tokens.map((tok) => {
                const key = `${tok.group}.${tok.name}`;
                return (
                  <label key={key} className="flex items-center gap-1.5 py-0.5 text-[11.5px]">
                    <input
                      type="checkbox"
                      checked={extract.chosen.has(key)}
                      onChange={(e) => {
                        const next = new Set(extract.chosen);
                        if (e.target.checked) next.add(key);
                        else next.delete(key);
                        setExtract({ ...extract, chosen: next });
                      }}
                    />
                    {tok.group === "color" && <Swatch value={tok.value} />}
                    <span className="truncate text-[var(--cf-text)]">{key}</span>
                    <span className="ml-auto truncate text-[var(--cf-text-muted)]" title={tok.source}>
                      {tok.value}
                    </span>
                    {tok.dark && (
                      <span className="flex shrink-0 items-center gap-1 text-[var(--cf-text-faint)]" title={t("design.dark")}>
                        /{tok.group === "color" && <Swatch value={tok.dark} />}
                        {tok.group !== "color" && <span className="truncate">{tok.dark}</span>}
                      </span>
                    )}
                  </label>
                );
              })}
            </div>
            <div className="mt-2 flex justify-end gap-1.5">
              <Button size="sm" variant="ghost" onClick={() => setExtract(null)}>
                {t("design.cancel")}
              </Button>
              <Button size="sm" variant="primary" disabled={extract.chosen.size === 0} onClick={() => void importChosen()}>
                {t("design.importChosen", { count: extract.chosen.size })}
              </Button>
            </div>
          </div>
        )}
      </div>
      {TOKEN_GROUPS.map((group) => {
        const tokens = Object.entries(doc.tokens?.[group] ?? {});
        return (
          <div key={group} className="border-b border-[var(--cf-border)] px-3 py-2">
            <div className="mb-1 flex items-center justify-between text-[11px] font-medium uppercase tracking-wide text-[var(--cf-text-muted)]">
              {t(`design.group.${group}` as TranslationKey)}
              <button
                type="button"
                aria-label={t("design.addToken")}
                className="text-[var(--cf-text-muted)] hover:text-[var(--cf-accent)]"
                onClick={async () => {
                  const name = await promptAction(t("design.tokenName"), {
                    placeholder: "primary",
                    validate: (v) => (/^[A-Za-z][A-Za-z0-9_-]*$/.test(v.trim()) ? null : t("design.tokenNameRule")),
                  });
                  if (name) void apply([{ op: "set_token", group, name: name.trim(), value: group === "color" ? "#888888" : "16px" }]);
                }}
              >
                <Plus size={13} />
              </button>
            </div>
            {group === "color" && tokens.length > 0 && (
              <div className="grid grid-cols-[minmax(0,0.9fr)_minmax(0,1fr)_minmax(0,1fr)_16px] gap-x-1.5 pb-0.5 text-[10px] text-[var(--cf-text-faint)]">
                <span>{t("design.name")}</span>
                <span>{t("design.light")}</span>
                <span>{t("design.dark")}</span>
                <span />
              </div>
            )}
            {tokens.map(([name, tok]) => (
              <div key={name} className={`group grid items-center gap-x-1.5 ${group === "color" ? "grid-cols-[minmax(0,0.9fr)_minmax(0,1fr)_minmax(0,1fr)_16px]" : "grid-cols-[1fr_1fr_16px]"}`}>
                <span className="truncate text-[11.5px] text-[var(--cf-text)]" title={`{${group}.${name}}`}>
                  {name}
                </span>
                {group === "color" ? (
                  <>
                    <ColorCell label={`${name} · ${t("design.light")}`} value={tok.value} shown={resolveToken(doc, tok.value)} onCommit={(v) => void apply([{ op: "set_token", group, name, value: v, dark: tok.dark ?? null }])} />
                    <ColorCell
                      label={`${name} · ${t("design.dark")}`}
                      value={tok.dark}
                      shown={resolveToken(doc, `{color.${name}}`, true)}
                      fallback={resolveToken(doc, tok.value)}
                      placeholder={t("design.sameAsLight")}
                      onCommit={(v) => void apply([{ op: "set_token", group, name, value: tok.value, dark: v.trim() ? v : null }])}
                    />
                  </>
                ) : (
                  <Cell value={tok.value} onCommit={(v) => void apply([{ op: "set_token", group, name, value: v, dark: tok.dark ?? null }])} />
                )}
                <button type="button" className="hidden text-[var(--cf-text-muted)] hover:text-[var(--cf-danger)] group-hover:block" aria-label={t("design.delete")} onClick={() => void apply([{ op: "set_token", group, name, value: null }])}>
                  <Trash2 size={12} />
                </button>
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}
