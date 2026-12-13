/**
 * Ajustes › Notificaciones › Apariencia › Estilo: the notices built piece by piece.
 *
 * The user asked for this outright (2026-12-12: «la gracia es que el usuario arme las tarjetas como
 * él quiera»): the seven looks of the first mockup are only starting points, every piece is chosen
 * apart, any combination can be saved under a name, and the toasts can take pieces of their own.
 * A live preview draws the real components with the pieces as they stand, on both kinds at once,
 * so nothing has to be imagined — and says so when a title in the tone's colour would not read.
 */

import { useState } from "react";
import { Check, ChevronDown, ClipboardPaste, Copy, X } from "lucide-react";
import {
  matchStyle,
  NOTICE_PRESET_IDS,
  NOTICE_PRESETS,
  PIECE_OPTIONS,
  piecesOfTarget,
  useNoticeAppearanceStore,
  type NoticePieceKey,
  type NoticePieces,
  type NoticeTarget,
} from "../../state/noticeAppearanceStore";
import { writeClipboardText } from "../../lib/clipboard";
import { pushErrorToast, pushSuccessToast } from "../../state/toastStore";
import { useT } from "../../state/languageStore";
import type { TranslationKey } from "../../lib/i18n/translations";
import { Block, MiniNotice, TONE_VAR, VisualChoice, VisualToggle } from "./notices/NoticeVisuals";
import { Segmented } from "../common/Segmented";
import { buttonClass } from "../common/Button";
import "../common/NoticeCard.css";

/**
 * The pieces in three plain groups, so thirteen rows read as three questions: what shape and colour,
 * what size, and what it shows. `shape` leads: the goo card takes almost none.
 */
const PIECE_GROUPS: { title: TranslationKey; keys: NoticePieceKey[] }[] = [
  { title: "notifications.pieceGroup.look", keys: ["shape", "surface", "accent", "icon", "titleTone", "border"] },
  { title: "notifications.pieceGroup.size", keys: ["radius", "density", "width", "shadow"] },
  { title: "notifications.pieceGroup.content", keys: ["detail", "time", "close"] },
];

/** What the goo card does take from the pieces. */
const GOO_PIECES = new Set<NoticePieceKey>(["shape", "titleTone", "close"]);
/** What a toast has no use for: it is as wide as its words, its whole message shows, and it has no time. */
const CARD_ONLY = new Set<NoticePieceKey>(["width", "detail", "time"]);

const optionKey = (key: NoticePieceKey, value: NoticePieces[NoticePieceKey]) =>
  `notifications.piece.${key}.${String(value)}` as TranslationKey;

export function NoticeStyleBuilder({ target: wanted, onTarget }: { target: NoticeTarget; onTarget: (target: NoticeTarget) => void }) {
  const t = useT();
  const appearance = useNoticeAppearanceStore();
  // What can be edited right now: the kinds (one while they share pieces), and the levels when split.
  const targets: NoticeTarget[] = [
    ...(appearance.linked ? (["cards"] as const) : (["cards", "toasts"] as const)),
    ...(appearance.byLevel ? (["important", "waiting"] as const) : []),
  ];
  const target: NoticeTarget = targets.includes(wanted) ? wanted : "cards";
  const pieces = piecesOfTarget(appearance, target);
  const matched = matchStyle(pieces, appearance.saved);
  const level = target === "important" || target === "waiting";
  const kind = target === "toasts" ? "toast" : "card";
  const tone = target === "important" ? "error" : target === "waiting" ? "action" : "success";
  const nameOf = (id: string) =>
    (NOTICE_PRESET_IDS as string[]).includes(id)
      ? t(`notifications.look.${id}` as TranslationKey)
      : (appearance.saved.find((style) => style.id === id)?.name ?? t("notifications.look.card"));
  const [naming, setNaming] = useState<string | null>(null);

  const setPiece = <K extends NoticePieceKey>(key: K, value: NoticePieces[K]) =>
    void appearance.setPieces(target, { ...pieces, [key]: value });

  const save = async () => {
    const name = (naming ?? "").trim();
    if (!name) return;
    await appearance.saveStyle(name, pieces);
    setNaming(null);
  };

  const goo = pieces.shape === "goo";
  const targetLabel: Record<NoticeTarget, string> = {
    cards: appearance.linked ? t("notifications.styleEditAll") : t("notifications.styleEditCards"),
    toasts: t("notifications.styleEditToasts"),
    important: t("notifications.styleEditImportant"),
    waiting: t("notifications.styleEditWaiting"),
  };
  // A piece that does nothing here is not shown at all; one line says why.
  const shown = (key: NoticePieceKey) => !(goo && !GOO_PIECES.has(key)) && !(target === "toasts" && CARD_ONLY.has(key));
  const hiddenNote = goo ? t("notifications.styleGooNote") : target === "toasts" ? t("notifications.styleToastsNote") : null;

  const presetTile = (id: string, label: string, preset: NoticePieces, onDelete?: () => void) => {
    const selected = matched === id;
    return (
      <span key={id} className="relative">
        <button
          type="button"
          role="radio"
          aria-checked={selected}
          onClick={() => void appearance.setPieces(target, { ...preset }, id)}
          className={`flex w-full min-w-0 flex-col gap-1.5 rounded-lg border p-1.5 text-left ${
            selected
              ? "border-[var(--cf-accent)] bg-[color-mix(in_oklab,var(--cf-accent)_8%,transparent)] shadow-[0_0_0_1px_var(--cf-accent)]"
              : "border-[var(--cf-border)] hover:border-[var(--cf-text-faint)] hover:bg-[var(--cf-hover)]"
          }`}
        >
          <span aria-hidden className="cf-vis-frame block">
            <MiniNotice pieces={preset} kind={kind} tone={tone} />
          </span>
          <span className="flex min-w-0 items-center gap-1 px-0.5">
            <span className={`min-w-0 truncate text-[12px] ${selected ? "font-medium text-[var(--cf-text)]" : "text-[var(--cf-text-muted)]"}`}>{label}</span>
            {selected && <Check size={12} className="ml-auto shrink-0 text-[var(--cf-accent)]" />}
          </span>
        </button>
        {onDelete && (
          <button
            type="button"
            aria-label={t("notifications.styleDelete", { name: label })}
            title={t("notifications.styleDelete", { name: label })}
            onClick={onDelete}
            className="absolute right-2.5 top-2.5 rounded-full bg-[var(--cf-surface-raised)] p-0.5 text-[var(--cf-text-muted)] shadow-[0_0_0_1px_var(--cf-border)] hover:text-[var(--cf-text)]"
          >
            <X size={11} />
          </button>
        )}
      </span>
    );
  };

  return (
    <div className="flex flex-col gap-3">
      {/* Step 1 — what is being styled. */}
      <VisualToggle
        label={t("notifications.styleLinked")}
        hint={t("notifications.styleLinkedHint")}
        checked={appearance.linked}
        onChange={(linked) => {
          void appearance.setLinked(linked);
          if (linked && wanted === "toasts") onTarget("cards");
        }}
        offLabel={t("notifications.styleLinkedOff")}
        onLabel={t("notifications.styleLinkedOn")}
        off={
          <>
            <Block style={{ left: 10, top: 18, width: "40%", height: 12, borderRadius: 999 }} />
            <Block tone="action" style={{ right: 10, top: 14, width: "40%", height: 34, borderRadius: 2 }} />
          </>
        }
        on={
          <>
            <Block style={{ left: 10, top: 18, width: "40%", height: 12 }} />
            <Block style={{ right: 10, top: 14, width: "40%", height: 34 }} />
          </>
        }
      />
      <VisualToggle
        label={t("notifications.styleByLevel")}
        hint={t("notifications.styleByLevelHint")}
        checked={appearance.byLevel}
        onChange={(byLevel) => {
          void appearance.setByLevel(byLevel);
          // Turning it on shows what it did: the errors' pieces are the ones open.
          onTarget(byLevel ? "important" : "cards");
        }}
        offLabel={t("notifications.styleByLevelOff")}
        onLabel={t("notifications.styleByLevelOn")}
        off={
          <>
            <Block style={{ left: "15%", right: "15%", top: 10, height: 14 }} />
            <Block tone="error" style={{ left: "15%", right: "15%", top: 30, height: 14 }} />
            <Block tone="action" style={{ left: "15%", right: "15%", top: 50, height: 14 }} />
          </>
        }
        on={
          <>
            <Block style={{ left: "15%", right: "15%", top: 10, height: 14 }} />
            <Block tone="error" style={{ left: "15%", right: "15%", top: 30, height: 14, boxShadow: `inset 3px 0 0 ${TONE_VAR.error}, 0 0 0 1px ${TONE_VAR.error}` }} />
            <Block tone="action" style={{ left: "15%", right: "15%", top: 50, height: 14, boxShadow: `0 0 0 1px ${TONE_VAR.action}, 0 0 10px ${TONE_VAR.action}` }} />
          </>
        }
      />
      {targets.length > 1 && (
        <div className="flex flex-col gap-1.5 rounded-lg border border-[var(--cf-accent-line,var(--cf-border))] bg-[color-mix(in_oklab,var(--cf-accent)_6%,transparent)] px-3 py-2">
          <span className="text-[12px] text-[var(--cf-text-muted)]">{t("notifications.styleEditing")}</span>
          <Segmented
            layoutId="cf-notice-style-target"
            size="sm"
            ariaLabel={t("notifications.styleEditing")}
            value={target}
            onChange={onTarget}
            options={targets.map((value) => ({ value, label: targetLabel[value] }))}
          />
        </div>
      )}

      {/* Step 2 — a starting point, each drawn as it looks. */}
      <div className="flex flex-col gap-1.5 py-2">
        <span className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[13px] font-medium text-[var(--cf-text)]">{t("notifications.styleStart")}</span>
          <span className="flex flex-wrap items-center gap-2">
            <span
              className={`rounded-full px-2 py-0.5 text-[11.5px] ${
                matched
                  ? "bg-[color-mix(in_oklab,var(--cf-success)_14%,transparent)] text-[var(--cf-success)]"
                  : "bg-[color-mix(in_oklab,var(--cf-accent)_14%,transparent)] text-[var(--cf-accent)]"
              }`}
            >
              {matched
                ? t("notifications.styleCurrent", { name: nameOf(matched) })
                : level
                  ? t("notifications.styleCustomPlain")
                  : t("notifications.styleCustom", { name: nameOf(appearance.basedOn) })}
            </span>
            {!matched && naming === null && (
              <button type="button" className={buttonClass({ variant: "secondary", size: "sm" })} onClick={() => setNaming("")}>
                {t("notifications.styleSave")}
              </button>
            )}
          </span>
        </span>
        {naming !== null && (
          <form
            className="flex items-center gap-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <input
              autoFocus
              value={naming}
              maxLength={40}
              onChange={(event) => setNaming(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") setNaming(null);
              }}
              placeholder={t("notifications.styleNamePlaceholder")}
              aria-label={t("notifications.styleNamePlaceholder")}
              className="h-[26px] w-44 rounded-md border border-[var(--cf-border)] bg-[var(--cf-sunken)] px-2 text-[12.5px] text-[var(--cf-text)] outline-none focus:border-[var(--cf-accent)]"
            />
            <button type="submit" disabled={!naming.trim()} className={buttonClass({ variant: "primary", size: "sm" })}>
              {t("common.save")}
            </button>
            <button type="button" className={buttonClass({ variant: "ghost", size: "sm" })} onClick={() => setNaming(null)}>
              {t("common.cancel")}
            </button>
          </form>
        )}
        <div role="radiogroup" aria-label={t("notifications.styleStart")} className="grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(128px, 1fr))" }}>
          {NOTICE_PRESET_IDS.map((id) => presetTile(id, t(`notifications.look.${id}` as TranslationKey), NOTICE_PRESETS[id]))}
          {appearance.saved.map((style) => presetTile(style.id, style.name, style.pieces, () => void appearance.deleteStyle(style.id)))}
        </div>
      </div>

      {/* Step 3 — piece by piece, each option drawn. */}
      <details className="group rounded-lg border border-[var(--cf-border)]" open>
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2 text-[12.5px] font-medium text-[var(--cf-text)] [&::-webkit-details-marker]:hidden">
          <span>{t("notifications.stylePieces", { target: targetLabel[target] })}</span>
          <ChevronDown size={14} className="text-[var(--cf-text-muted)] transition-transform group-open:rotate-180" />
        </summary>
        <div className="flex flex-col gap-2 border-t border-[var(--cf-border)] px-3 py-3">
          {hiddenNote && <p className="text-[12px] leading-snug text-[var(--cf-text-muted)]">{hiddenNote}</p>}
          {PIECE_GROUPS.map((group) => {
            const keys = group.keys.filter(shown);
            if (keys.length === 0) return null;
            return (
              <div key={group.title} className="flex flex-col">
                <span className="pt-1 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-[var(--cf-text-faint)]">{t(group.title)}</span>
                {keys.map((key) => {
                  const options = PIECE_OPTIONS[key] as readonly NoticePieces[NoticePieceKey][];
                  const inert = key === "border" && pieces.accent === "border";
                  return (
                    <VisualChoice
                      key={key}
                      label={t(`notifications.piece.${key}` as TranslationKey)}
                      value={String(pieces[key])}
                      disabled={inert}
                      note={inert ? t("notifications.styleBorderByAccent") : undefined}
                      min={options.length > 4 ? 104 : 120}
                      onChange={(value) => {
                        const picked = options.find((option) => String(option) === value);
                        if (picked !== undefined) setPiece(key, picked);
                      }}
                      options={options.map((option) => ({
                        value: String(option),
                        label: t(optionKey(key, option)),
                        visual: <MiniNotice pieces={{ ...pieces, [key]: option }} kind={kind} tone={tone} />,
                      }))}
                    />
                  );
                })}
              </div>
            );
          })}
        </div>
      </details>

      <ShareStyles />
    </div>
  );
}

/**
 * «Compartir estilo»: the whole look (and the saved styles) as one line to paste into another
 * CodeFlow, and the way back. Plain text so it travels by chat or mail.
 */
function ShareStyles() {
  const t = useT();
  const exportCode = useNoticeAppearanceStore((s) => s.exportCode);
  const importCode = useNoticeAppearanceStore((s) => s.importCode);
  const [pasting, setPasting] = useState<string | null>(null);
  const [error, setError] = useState(false);

  const copy = async () => {
    try {
      await writeClipboardText(exportCode());
      pushSuccessToast(t("notifications.styleCodeCopied"));
    } catch (e) {
      pushErrorToast(String(e));
    }
  };
  const apply = async () => {
    const result = await importCode(pasting ?? "");
    if (!result.ok) {
      setError(true);
      return;
    }
    pushSuccessToast(t("notifications.styleCodeApplied", { count: result.added }));
    setPasting(null);
    setError(false);
  };

  return (
    <div className="flex flex-col gap-2">
      <span className="flex flex-wrap items-center gap-2">
        <span className="text-[12px] text-[var(--cf-text-muted)]">{t("notifications.styleShare")}</span>
        <button type="button" className={buttonClass({ variant: "ghost", size: "sm" })} onClick={() => void copy()}>
          <Copy size={12} />
          {t("notifications.styleCodeCopy")}
        </button>
        {pasting === null && (
          <button type="button" className={buttonClass({ variant: "ghost", size: "sm" })} onClick={() => setPasting("")}>
            <ClipboardPaste size={12} />
            {t("notifications.styleCodePaste")}
          </button>
        )}
      </span>
      {pasting !== null && (
        <form
          className="flex flex-wrap items-center gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            void apply();
          }}
        >
          <input
            autoFocus
            value={pasting}
            onChange={(event) => {
              setPasting(event.target.value);
              setError(false);
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") setPasting(null);
            }}
            placeholder={t("notifications.styleCodePlaceholder")}
            aria-label={t("notifications.styleCodePlaceholder")}
            aria-invalid={error}
            className={`h-[26px] min-w-0 flex-1 rounded-md border bg-[var(--cf-sunken)] px-2 font-mono text-[11.5px] text-[var(--cf-text)] outline-none focus:border-[var(--cf-accent)] ${
              error ? "border-[var(--cf-danger)]" : "border-[var(--cf-border)]"
            }`}
          />
          <button type="submit" disabled={!pasting.trim()} className={buttonClass({ variant: "primary", size: "sm" })}>
            {t("notifications.styleCodeApply")}
          </button>
          <button type="button" className={buttonClass({ variant: "ghost", size: "sm" })} onClick={() => setPasting(null)}>
            {t("common.cancel")}
          </button>
          {error && <span className="w-full text-[11.5px] text-[var(--cf-danger)]">{t("notifications.styleCodeInvalid")}</span>}
        </form>
      )}
    </div>
  );
}

/* --------------------------------- Contrast --------------------------------- */

let swatch: CanvasRenderingContext2D | null | undefined;

/** Any CSS colour the engine computed (rgb, color(srgb …), oklab …) as 0–255 RGBA, via a 1×1 canvas. */
function rgbaOf(color: string): [number, number, number, number] | null {
  if (swatch === undefined) {
    try {
      swatch = /jsdom/i.test(navigator.userAgent) ? null : document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    } catch {
      swatch = null;
    }
  }
  if (!swatch) return null;
  swatch.clearRect(0, 0, 1, 1);
  swatch.fillStyle = "#000";
  swatch.fillStyle = color;
  swatch.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = swatch.getImageData(0, 0, 1, 1).data;
  return [r, g, b, a];
}

const channel = (v: number) => {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const luminance = ([r, g, b]: [number, number, number, number]) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);

/** WCAG contrast of text on a surface, or null when the surface is see-through (it depends on what is behind). */
export function contrastOf(text: string, surface: string): number | null {
  const fg = rgbaOf(text);
  const bg = rgbaOf(surface);
  if (!fg || !bg || bg[3] < 250) return null;
  const [hi, lo] = [luminance(fg), luminance(bg)].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
}
