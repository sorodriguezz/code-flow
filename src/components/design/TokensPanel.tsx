/**
 * The design system's tokens, by group, in the light and the dark mode. «Extraer del repo» reads a
 * repository's CSS variables, Tailwind theme and config (no model), shows what it found and where,
 * and imports the ones the person keeps.
 */
import { useState } from "react";
import { Download, Plus, Trash2 } from "lucide-react";
import { TOKEN_GROUPS, type FoundToken } from "../../types/design";
import type { TranslationKey } from "../../lib/i18n/translations";
import { useDesignStore, useShownDoc } from "../../state/designStore";
import { useActiveProjects } from "../../state/workspaceStore";
import { useT } from "../../state/languageStore";
import { designExtractTokens, designImportTokens } from "../../lib/tauri/designCommands";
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

export function TokensPanel() {
  const t = useT();
  const doc = useShownDoc();
  const current = useDesignStore((s) => s.current);
  const apply = useDesignStore((s) => s.apply);
  const replace = useDesignStore((s) => s.replace);
  const projects = useActiveProjects();
  const [extract, setExtract] = useState<{ projectId: string; tokens: FoundToken[]; files: string[]; skipped: string[]; chosen: Set<string> } | null>(null);
  const [project, setProject] = useState<string>("");
  const [loading, setLoading] = useState(false);
  if (!doc || !current) return null;

  const read = async () => {
    const pid = project || current.originProjectId || projects[0]?.id;
    if (!pid) return;
    setLoading(true);
    try {
      const r = await designExtractTokens(pid);
      setExtract({ projectId: pid, ...r, chosen: new Set(r.tokens.map((x) => `${x.group}.${x.name}`)) });
    } catch (e) {
      pushErrorToast(String(e));
    } finally {
      setLoading(false);
    }
  };

  const importChosen = async () => {
    if (!extract) return;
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
      <div className="border-b border-[var(--cf-border)] p-3">
        <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-[var(--cf-text-muted)]">{t("design.fromRepo")}</div>
        <div className="flex gap-1.5">
          <select value={project || current.originProjectId || projects[0]?.id || ""} onChange={(e) => setProject(e.target.value)} className="h-[26px] min-w-0 flex-1 rounded-md border border-[var(--cf-field-border)] bg-[var(--cf-field)] px-1 text-[12px]">
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <Button size="sm" variant="secondary" disabled={loading || projects.length === 0} onClick={() => void read()}>
            <Download size={13} /> {t("design.extract")}
          </Button>
        </div>
        {extract && (
          <div className="mt-2 rounded-md border border-[var(--cf-border)] p-2">
            <div className="mb-1 text-[11.5px] text-[var(--cf-text-muted)]">
              {extract.tokens.length === 0 ? t("design.noTokensFound") : t("design.tokensFound", { count: extract.tokens.length, files: extract.files.join(", ") })}
            </div>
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
              <div className="grid grid-cols-[16px_1fr_1fr_1fr_16px] gap-x-1.5 pb-0.5 text-[10px] text-[var(--cf-text-faint)]">
                <span />
                <span>{t("design.name")}</span>
                <span>{t("design.light")}</span>
                <span>{t("design.dark")}</span>
                <span />
              </div>
            )}
            {tokens.map(([name, tok]) => (
              <div key={name} className={`group grid items-center gap-x-1.5 ${group === "color" ? "grid-cols-[16px_1fr_1fr_1fr_16px]" : "grid-cols-[1fr_1fr_16px]"}`}>
                {group === "color" && <Swatch value={resolveToken(doc, tok.value)} />}
                <span className="truncate text-[11.5px] text-[var(--cf-text)]" title={`{${group}.${name}}`}>
                  {name}
                </span>
                <Cell value={tok.value} onCommit={(v) => void apply([{ op: "set_token", group, name, value: v, dark: tok.dark ?? null }])} />
                {group === "color" && <Cell value={tok.dark} placeholder="—" onCommit={(v) => void apply([{ op: "set_token", group, name, value: tok.value, dark: v.trim() ? v : null }])} />}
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
