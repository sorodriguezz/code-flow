/**
 * The toolbox's landing page — what is on screen when no tool is: a box that takes the data and
 * says which tool opens it, and every tool as a card with its description, by category.
 *
 * It exists for the two moments the list on the left does not serve: not knowing which tool a
 * pasted value needs (the detection was a small icon over the list, found by few), and not knowing
 * what the sixty names in that list are (a name like «Punycode» explains nothing until it is read
 * beside its description).
 */
import { useMemo } from "react";
import { ClipboardPaste, ScanSearch } from "lucide-react";
import { useT } from "../../state/languageStore";
import { useToolboxStore, useToolField } from "../../state/toolboxStore";
import { CATEGORY_ICON, CATEGORY_LABEL_KEY, TOOL_CATEGORIES, toolById, TOOLS } from "../../lib/toolbox/catalog";
import { detectTools } from "../../lib/toolbox/detect";
import { clipboardReadText } from "../../lib/tauri/commands";
import { buttonClass } from "../common/Button";
import type { TranslationKey } from "../../lib/i18n/translations";

export function ToolboxHome() {
  const t = useT();
  const open = useToolboxStore((s) => s.open);
  const sendTo = useToolboxStore((s) => s.sendTo);
  // Kept for the session like a tool's fields, and like them never written down: this is exactly
  // where a production token gets pasted.
  const [text, setText] = useToolField("_view", "detect", "");
  const detections = useMemo(() => detectTools(text).slice(0, 3), [text]);
  const openIn = (index: number) => {
    const detection = detections[index];
    if (detection) sendTo(detection.tool, text, detection.extra, detection.field);
  };
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <div className="flex flex-col gap-5 p-5">
        <header>
          <h1 className="text-[18px] font-semibold text-[var(--cf-text)]">{t("tabbar.toolbox")}</h1>
          <p className="mt-1 max-w-[72ch] text-[13px] leading-snug text-[var(--cf-text-muted)]">{t("toolbox.home.intro", { n: TOOLS.length })}</p>
        </header>

        <section className="flex flex-col gap-2 rounded-xl border border-dashed border-[var(--cf-accent-line)] bg-[color-mix(in_oklab,var(--cf-accent)_5%,var(--cf-surface))] p-3.5">
          <div className="flex items-center gap-2">
            <label htmlFor="toolbox-detect" className="min-w-0 flex-1 text-[13px] font-semibold text-[var(--cf-text)]">
              {t("toolbox.home.detectLabel")}
            </label>
            {/* The native read, for the reason `kit`'s paste button gives: WebKit's own asks twice. */}
            <button type="button" className={buttonClass({ variant: "ghost", size: "sm" })} onClick={() => void clipboardReadText().then(setText).catch(() => {})}>
              <ClipboardPaste size={13} />
              {t("toolbox.home.paste")}
            </button>
          </div>
          {/* A text area, not a field: a field drops the line breaks of what is pasted into it, and
              a certificate or a `.env` without its line breaks is no longer one. */}
          <textarea
            id="toolbox-detect"
            rows={2}
            value={text}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            placeholder={t("toolbox.home.detectPlaceholder")}
            className="max-h-40 min-h-[3.25rem] w-full resize-none rounded-md border border-[var(--cf-field-border)] bg-[var(--cf-surface)] px-3 py-2 font-mono text-[12.5px] leading-[1.55] text-[var(--cf-text)] outline-none placeholder:text-[var(--cf-text-faint)] focus:border-[var(--cf-accent)]"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              // Enter opens the best guess; Shift+Enter is still a line break.
              if (e.key === "Enter" && !e.shiftKey && detections.length) {
                e.preventDefault();
                openIn(0);
              }
            }}
          />
          <div role="status" className="flex min-h-6 flex-wrap items-center gap-x-2 gap-y-1.5 text-[12.5px] text-[var(--cf-text-muted)]">
            {!text.trim() ? (
              t("toolbox.home.detectIdle")
            ) : detections.length === 0 ? (
              t("toolbox.home.detectNone")
            ) : (
              <>
                <span className="inline-flex items-center gap-1.5 text-[var(--cf-text)]">
                  <ScanSearch size={13} className="text-[var(--cf-accent)]" aria-hidden />
                  {t("toolbox.detected", { kind: t(`toolbox.kind.${detections[0].kind}` as TranslationKey) })}
                </span>
                {detections.map((detection, i) => {
                  const tool = toolById(detection.tool);
                  if (!tool) return null;
                  const Icon = tool.icon;
                  return (
                    <button key={detection.tool} type="button" className={buttonClass({ variant: i === 0 ? "primary" : "secondary", size: "sm" })} onClick={() => openIn(i)}>
                      <Icon size={13} />
                      {t("toolbox.openIn", { tool: t(tool.titleKey) })}
                    </button>
                  );
                })}
              </>
            )}
          </div>
        </section>

        {TOOL_CATEGORIES.map((category) => {
          const tools = TOOLS.filter((tool) => tool.category === category);
          const CategoryIcon = CATEGORY_ICON[category];
          const heading = `toolbox-home-${category}`;
          return (
            <section key={category} aria-labelledby={heading}>
              <div className="mb-2 flex items-center gap-2">
                <CategoryIcon size={14} className="shrink-0 text-[var(--cf-text-muted)]" aria-hidden />
                <h2 id={heading} className="text-[13px] font-semibold text-[var(--cf-text)]">
                  {t(CATEGORY_LABEL_KEY[category])}
                </h2>
                <span className="text-[12px] tabular-nums text-[var(--cf-text-faint)]">{tools.length}</span>
              </div>
              <div className="grid grid-cols-[repeat(auto-fill,minmax(210px,1fr))] gap-2">
                {tools.map((tool) => {
                  const Icon = tool.icon;
                  return (
                    <button
                      key={tool.id}
                      type="button"
                      className="flex items-start gap-2.5 rounded-lg border border-[var(--cf-border)] bg-[var(--cf-surface)] px-3 py-2.5 text-left transition-colors duration-100 hover:border-[var(--cf-accent-line)] hover:bg-[var(--cf-surface-raised)]"
                      onClick={() => open(tool.id)}
                    >
                      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-[7px] bg-[var(--cf-sunken)] text-[var(--cf-text-muted)]">
                        <Icon size={14} aria-hidden />
                      </span>
                      <span className="min-w-0">
                        <span className="block text-[13px] font-semibold text-[var(--cf-text)]">{t(tool.titleKey)}</span>
                        <span className="block text-[12px] leading-snug text-[var(--cf-text-muted)]">{t(tool.descriptionKey)}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
