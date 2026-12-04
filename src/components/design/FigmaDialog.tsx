/**
 * Import from Figma: a file's or a frame's link, read with the person's own access token (kept in
 * CodeFlow's secret store). It arrives as a new page; what came in approximately is listed.
 */
import { useEffect, useRef, useState } from "react";
import { Frame, KeyRound, X } from "lucide-react";
import { useDesignStore } from "../../state/designStore";
import { useT } from "../../state/languageStore";
import { useDialog } from "../../lib/useFocusTrap";
import { designFigmaImport, designFigmaSetToken, designFigmaTokenStatus } from "../../lib/tauri/designCommands";
import { pushErrorToast, pushSuccessToast } from "../../state/toastStore";
import { Button } from "../common/Button";
import { fieldClass } from "../common/recipes";

export function FigmaDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const panel = useRef<HTMLDivElement>(null);
  useDialog(panel, true, onClose);
  const current = useDesignStore((s) => s.current);
  const replace = useDesignStore((s) => s.replace);
  const [hasToken, setHasToken] = useState<boolean | null>(null);
  const [token, setToken] = useState("");
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [notes, setNotes] = useState<string[] | null>(null);

  useEffect(() => {
    designFigmaTokenStatus().then(setHasToken).catch(() => setHasToken(false));
  }, []);

  if (!current) return null;

  const saveToken = async () => {
    try {
      await designFigmaSetToken(token);
      setToken("");
      setHasToken(true);
    } catch (e) {
      pushErrorToast(String(e));
    }
  };

  const run = async () => {
    setBusy(true);
    try {
      const r = await designFigmaImport(current.id, url.trim());
      replace(r.design);
      pushSuccessToast(t("design.figmaImported", { screens: r.screens, components: r.components, tokens: r.tokens }));
      if (r.notes.length) setNotes(r.notes);
      else onClose();
    } catch (e) {
      pushErrorToast(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/30 p-4" onClick={onClose}>
      <div ref={panel} role="dialog" aria-modal="true" tabIndex={-1} onClick={(e) => e.stopPropagation()} className="cf-fade-in w-[460px] max-w-[92vw] rounded-[14px] border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] p-5 shadow-[var(--cf-shadow-modal)]">
        <div className="mb-3 flex items-center gap-2">
          <Frame size={16} className="text-[var(--cf-accent)]" />
          <span className="text-[14px] font-medium text-[var(--cf-text)]">{t("design.figmaTitle")}</span>
          <button type="button" className="ml-auto text-[var(--cf-text-muted)]" onClick={onClose} aria-label={t("design.close")}>
            <X size={15} />
          </button>
        </div>
        {notes ? (
          <div className="grid gap-2">
            <ul className="list-disc pl-5 text-[12.5px] text-[var(--cf-text)]">
              {notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
            <div className="flex justify-end">
              <Button variant="primary" onClick={onClose}>
                {t("design.done")}
              </Button>
            </div>
          </div>
        ) : hasToken === false ? (
          <div className="grid gap-2">
            <p className="text-[12.5px] leading-relaxed text-[var(--cf-text-muted)]">{t("design.figmaTokenHelp")}</p>
            <input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="figd_…" className={fieldClass()} autoFocus />
            <div className="flex justify-end">
              <Button variant="primary" disabled={!token.trim()} onClick={() => void saveToken()}>
                <KeyRound size={13} /> {t("design.saveToken")}
              </Button>
            </div>
          </div>
        ) : (
          <div className="grid gap-2">
            <p className="text-[12.5px] leading-relaxed text-[var(--cf-text-muted)]">{t("design.figmaHelp")}</p>
            <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://www.figma.com/design/…?node-id=…" className={fieldClass()} autoFocus />
            <div className="flex items-center justify-between">
              <button type="button" className="text-[11.5px] text-[var(--cf-text-muted)] hover:underline" onClick={() => setHasToken(false)}>
                {t("design.changeToken")}
              </button>
              <Button variant="primary" disabled={busy || !url.trim()} onClick={() => void run()}>
                {busy ? t("design.importing") : t("design.import")}
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
