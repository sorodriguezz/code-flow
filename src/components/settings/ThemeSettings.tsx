import { useState } from "react";
import { Check, ChevronDown, ChevronRight, Laptop, Moon, Sun } from "lucide-react";
import { useThemeStore } from "../../state/themeStore";
import { useGlassStore } from "../../state/glassStore";
import { useMotionStore, type MotionLevel } from "../../state/motionStore";
import { findSyntax, findTheme, themesFor, OWN_SYNTAX, type CodeTheme, type CodeThemeUi } from "../../lib/codeThemes";
import { usePlatform } from "../../lib/platform";
import { ACCENT_OPTIONS, useAccentStore } from "../../state/accentStore";
import { buttonClass } from "../common/Button";
import { chipClass } from "../common/recipes";
import { Segmented } from "../common/Segmented";
import { Tooltip } from "../common/Tooltip";
import type { ThemePreference } from "../../types/domain";
import { useT } from "../../state/languageStore";
import type { TranslationKey } from "../../lib/i18n/translations";
import { PaneBlock, RailSection } from "./settingsNav";
import { NarrowWindowSetting } from "./NarrowWindowSetting";
import { RailSettings } from "./RailSettings";
import { ThinkingDesignSettings } from "./ThinkingDesignSettings";
import { FontSettings } from "./FontSettings";

const OPTIONS: { id: ThemePreference; labelKey: TranslationKey; icon: typeof Sun }[] = [
  { id: "light", labelKey: "settings.themeLight", icon: Sun },
  { id: "dark", labelKey: "settings.themeDark", icon: Moon },
  { id: "system", labelKey: "settings.themeSystem", icon: Laptop },
];

/**
 * One mode, drawn: its frame, and a sheet sitting on it with its hairline — the two surfaces the
 * whole window is made of — with a line of text and the accent's own shade for that mode.
 *
 * Painted from the schemes actually chosen for each mode rather than from two fixed palettes, so
 * the tile shows what picking it will do: someone on Dracula sees Dracula under "Dark".
 */
function ModeDrawing({ ui, accent }: { ui: CodeThemeUi; accent: string }) {
  return (
    <span className="absolute inset-0" style={{ background: ui.bg }}>
      {/* The navigation on the frame: three glyph-sized marks, quiet. */}
      <span className="absolute left-2 top-3 flex flex-col gap-1.5">
        {[0, 1, 2].map((i) => (
          <span
            key={i}
            className="block h-1.5 w-2.5 rounded-full"
            style={{ background: i === 0 ? accent : ui.textMuted, opacity: i === 0 ? 1 : 0.35 }}
          />
        ))}
      </span>
      {/* The sheet: the page where work happens, one step lighter (or darker) than the frame. */}
      <span
        className="absolute bottom-0 left-7 right-0 top-2.5 rounded-tl-[6px]"
        style={{ background: ui.surface, boxShadow: `0 0 0 1px ${ui.border}` }}
      >
        <span className="absolute left-2.5 top-2.5 block h-1 w-10 rounded-full" style={{ background: ui.text, opacity: 0.7 }} />
        <span
          className="absolute left-2.5 top-[18px] block h-1 w-16 rounded-full"
          style={{ background: ui.textMuted, opacity: 0.45 }}
        />
        <span className="absolute bottom-2.5 left-2.5 block h-2.5 w-9 rounded-[3px]" style={{ background: accent }} />
      </span>
    </span>
  );
}

/**
 * Light, dark or the system's choice, as three tiles that show the mode instead of naming it.
 *
 * Same setting and same three values as the row of buttons it replaces. "System" is both drawings
 * split on the diagonal, because that is what it means: whichever of the two the OS says.
 */
function ModeTiles() {
  const t = useT();
  const preference = useThemeStore((s) => s.preference);
  const setPreference = useThemeStore((s) => s.setPreference);
  const lightId = useThemeStore((s) => s.lightThemeId);
  const darkId = useThemeStore((s) => s.darkThemeId);
  const accentId = useAccentStore((s) => s.accentId);
  const accent = ACCENT_OPTIONS.find((option) => option.id === accentId) ?? ACCENT_OPTIONS[0];
  const light = findTheme(lightId, "light").ui;
  const dark = findTheme(darkId, "dark").ui;

  return (
    <div className="grid max-w-[480px] grid-cols-3 gap-2.5">
      {OPTIONS.map(({ id, labelKey, icon: Icon }) => {
        const selected = preference === id;
        return (
          <button
            key={id}
            type="button"
            onClick={() => setPreference(id)}
            aria-pressed={selected}
            // The ring is the selection; a box-shadow, so picking a tile moves nothing.
            className={`flex flex-col gap-2 rounded-lg p-2 text-left transition-[box-shadow,background-color] duration-100 ${
              selected
                ? "shadow-[0_0_0_2px_var(--cf-accent)]"
                : "shadow-[0_0_0_1px_var(--cf-border-strong)] hover:bg-[var(--cf-hover)]"
            }`}
          >
            <span aria-hidden className="relative block h-16 overflow-hidden rounded-md">
              {id === "dark" ? (
                <ModeDrawing ui={dark} accent={accent.dark} />
              ) : (
                <ModeDrawing ui={light} accent={accent.light} />
              )}
              {id === "system" && (
                <span className="absolute inset-0 [clip-path:polygon(100%_0,100%_100%,0_100%)]">
                  <ModeDrawing ui={dark} accent={accent.dark} />
                </span>
              )}
            </span>
            <span
              className={`flex items-center gap-1.5 px-0.5 text-[13px] font-medium ${
                selected ? "text-[var(--cf-text)]" : "text-[var(--cf-text-muted)]"
              }`}
            >
              <Icon size={14} className={`shrink-0 ${selected ? "text-[var(--cf-accent)]" : ""}`} />
              {t(labelKey)}
              {selected && <Check size={13} className="ml-auto shrink-0 text-[var(--cf-accent)]" />}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** Accent swatches plus a live preview of the places the accent actually lands: a solid button, a
 * soft-tinted selection, a link and a chip. Picking a color from a row of identical dots is
 * guesswork; seeing what it does to the UI isn't.
 *
 * Each swatch carries "Aa" in the text colour that will sit on it (`--cf-on-accent`), because every
 * accent is a contrast pair rather than a hue: white ink on the light shades, dark ink on the dark
 * ones. The swatch proves it can be written on. */
function AccentPicker() {
  const t = useT();
  const resolved = useThemeStore((s) => s.resolved);
  const accentId = useAccentStore((s) => s.accentId);
  const setAccent = useAccentStore((s) => s.setAccent);

  return (
    <div className="space-y-3">
      <p className="max-w-[62ch] text-[12px] leading-snug text-[var(--cf-text-muted)]">{t("settings.accentColorHint")}</p>
      <div className="flex flex-wrap gap-2.5">
        {ACCENT_OPTIONS.map((option) => {
          const selected = accentId === option.id;
          const swatch = resolved === "dark" ? option.dark : option.light;
          const name = t(`accent.${option.id}` as TranslationKey);
          return (
            <Tooltip key={option.id} label={name}>
              <button
                type="button"
                aria-label={name}
                aria-pressed={selected}
                onClick={() => setAccent(option.id, resolved)}
                className="flex h-8 w-8 items-center justify-center rounded-full text-[11px] font-semibold text-[var(--cf-on-accent)] transition-transform duration-100 hover:scale-110"
                style={{
                  background: swatch,
                  // Ring drawn with a shadow so it doesn't shift the layout when it appears: a gap in
                  // the sheet's own colour, then the swatch again.
                  boxShadow: selected
                    ? `0 0 0 2px var(--cf-surface), 0 0 0 4px ${swatch}`
                    : "inset 0 0 0 1px color-mix(in oklab, var(--cf-text) 12%, transparent)",
                }}
              >
                Aa
              </button>
            </Tooltip>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-3 rounded-lg bg-[var(--cf-sunken)] p-3">
        <span className={buttonClass({ variant: "primary", size: "sm", className: "pointer-events-none" })}>
          {t("settings.accentPreviewButton")}
        </span>
        {/* The selected-row fill (`rowClass`), shrunk to its label. */}
        <span className="inline-flex h-7 items-center rounded-md bg-[var(--cf-accent-soft)] px-2 text-[13px] text-[var(--cf-text)]">
          {t("settings.accentPreviewSelected")}
        </span>
        <span className="text-[13px] text-[var(--cf-accent)] underline underline-offset-2">
          {t("settings.accentPreviewLink")}
        </span>
        <span className={chipClass("accent", "ml-auto")}>{t(`accent.${accentId}` as TranslationKey)}</span>
      </div>
    </div>
  );
}

/**
 * Whether the window lets the desktop through, and how much — Sí/No, and the level once it is Sí.
 *
 * The slider repaints this window on every step (three CSS properties, see `glassStore.preview`)
 * and saves on release, which is when the other windows follow: a setting write per pixel would be
 * announced to all of them. Same shape as the notification volume.
 */
/** How much the app moves — see `motionStore`. Applies on the spot, so the next panel opened says it. */
function MotionControl() {
  const t = useT();
  const level = useMotionStore((s) => s.level);
  const setLevel = useMotionStore((s) => s.setLevel);
  return (
    <Segmented
      ariaLabel={t("settings.motion")}
      layoutId="cf-motion-level"
      value={level}
      onChange={(value) => void setLevel(value as MotionLevel)}
      options={[
        { value: "off", label: t("settings.motionOff") },
        { value: "medium", label: t("settings.motionMedium") },
        { value: "full", label: t("settings.motionFull") },
      ]}
    />
  );
}

function TransparencyControl() {
  const t = useT();
  const enabled = useGlassStore((s) => s.enabled);
  const level = useGlassStore((s) => s.level);
  const setEnabled = useGlassStore((s) => s.setEnabled);
  const setLevel = useGlassStore((s) => s.setLevel);
  const preview = useGlassStore((s) => s.preview);
  const [draft, setDraft] = useState<number | null>(null);
  const shown = draft ?? level;

  const commit = () => {
    if (draft === null) return;
    void setLevel(draft);
    setDraft(null);
  };

  return (
    <div className="space-y-3">
      <Segmented
        ariaLabel={t("settings.transparency")}
        layoutId="cf-glass-switch"
        value={enabled ? "on" : "off"}
        onChange={(value) => void setEnabled(value === "on")}
        options={[
          { value: "on", label: t("settings.transparencyOn") },
          { value: "off", label: t("settings.transparencyOff") },
        ]}
      />
      {enabled && (
        <label className="flex items-center gap-2.5">
          <span className="w-[72px] shrink-0 text-[13px] text-[var(--cf-text)]">{t("settings.transparencyLevel")}</span>
          <input
            type="range"
            min={0}
            max={100}
            step={1}
            value={shown}
            onChange={(event) => {
              const value = Number(event.target.value);
              setDraft(value);
              preview(value);
            }}
            onPointerUp={commit}
            onKeyUp={commit}
            onBlur={commit}
            className="w-full max-w-[280px] accent-[var(--cf-accent)]"
          />
          <span className="w-10 shrink-0 text-right text-[12px] tabular-nums text-[var(--cf-text-muted)]">{shown}%</span>
        </label>
      )}
    </div>
  );
}

/**
 * The neon glow on the accent (macOS only): Sí/No, and how bright once it is Sí. Painted only in
 * dark mode — the switch is kept in light mode and says so, rather than vanishing.
 *
 * Same draft-then-save slider as `TransparencyControl`: dragging repaints, releasing saves.
 */
function NeonControl() {
  const t = useT();
  const resolved = useThemeStore((s) => s.resolved);
  const enabled = useAccentStore((s) => s.neon);
  const level = useAccentStore((s) => s.neonLevel);
  const setNeon = useAccentStore((s) => s.setNeon);
  const setNeonLevel = useAccentStore((s) => s.setNeonLevel);
  const previewNeon = useAccentStore((s) => s.previewNeon);
  const [draft, setDraft] = useState<number | null>(null);
  const shown = draft ?? level;

  const commit = () => {
    if (draft === null) return;
    void setNeonLevel(draft);
    setDraft(null);
  };

  return (
    <div className="space-y-3 border-t border-[var(--cf-border)] pt-3">
      <div className="flex flex-wrap items-center gap-3">
        <span className="w-[72px] shrink-0 text-[13px] text-[var(--cf-text)]">{t("settings.accentNeon")}</span>
        <Segmented
          ariaLabel={t("settings.accentNeon")}
          layoutId="cf-neon-switch"
          value={enabled ? "on" : "off"}
          onChange={(value) => void setNeon(value === "on")}
          options={[
            { value: "on", label: t("settings.accentNeonOn") },
            { value: "off", label: t("settings.accentNeonOff") },
          ]}
        />
      </div>
      {enabled && (
        <label className="flex items-center gap-2.5">
          <span className="w-[72px] shrink-0 text-[13px] text-[var(--cf-text)]">{t("settings.accentNeonLevel")}</span>
          <input
            type="range"
            min={0}
            max={100}
            step={1}
            value={shown}
            onChange={(event) => {
              const value = Number(event.target.value);
              setDraft(value);
              previewNeon(value);
            }}
            onPointerUp={commit}
            onKeyUp={commit}
            onBlur={commit}
            className="w-full max-w-[280px] accent-[var(--cf-accent)]"
          />
          <span className="w-10 shrink-0 text-right text-[12px] tabular-nums text-[var(--cf-text-muted)]">{shown}%</span>
        </label>
      )}
      {enabled && resolved !== "dark" && (
        <p className="text-[12px] leading-snug text-[var(--cf-text-muted)]">{t("settings.accentNeonDarkOnly")}</p>
      )}
    </div>
  );
}

/** The selected scheme, shown in a collapsed header: its name next to a chip painted in its own
 * background and border, so the palette is recognizable before opening anything. */
function ThemeSummary({ mode }: { mode: "light" | "dark" }) {
  const t = useT();
  const id = useThemeStore((s) => (mode === "dark" ? s.darkThemeId : s.lightThemeId));
  const syntaxId = useThemeStore((s) => (mode === "dark" ? s.darkSyntaxId : s.lightSyntaxId));
  const theme = findTheme(id, mode);
  // Named only when it is not the scheme's own, so an untouched setting reads exactly as before.
  const syntax = syntaxId && syntaxId !== theme.id ? findSyntax(syntaxId, mode) : undefined;
  return (
    <>
      <span
        className="h-3.5 w-3.5 shrink-0 rounded-full border"
        style={{ background: theme.ui.bg, borderColor: theme.ui.border }}
      />
      <span className="truncate text-[12px] text-[var(--cf-text-muted)]">
        {theme.name}
        {syntax && ` · ${t("settings.syntaxOf", { name: syntax.name })}`}
      </span>
    </>
  );
}

/** The schemes available for one mode: each card is the scheme's ground with its name in its text
 * colour — the frame the app will wear. No code on these: what code looks like is the syntax grid
 * below, drawn on the ground picked here, so the two choices read apart (user, 2026-12-07). */
function ThemeGrid({ mode }: { mode: "light" | "dark" }) {
  const t = useT();
  const selectedId = useThemeStore((s) => (mode === "dark" ? s.darkThemeId : s.lightThemeId));
  const setThemeId = useThemeStore((s) => s.setThemeId);

  return (
    <div>
    <div className="mb-1 text-[12.5px] font-semibold text-[var(--cf-text)]">{t("settings.themeFrame")}</div>
    <p className="mb-2.5 text-[12px] text-[var(--cf-text-muted)]">{t("settings.themeFrameHint")}</p>
    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
      {themesFor(mode).map((theme) => {
        const selected = theme.id === selectedId;
        return (
          <button
            key={theme.id}
            type="button"
            onClick={() => void setThemeId(mode, theme.id)}
            aria-pressed={selected}
            // Idle, each card wears its own scheme's hairline; picked, the same 2px accent ring as
            // the mode tiles above, so "selected" reads one way across this section.
            style={{ background: theme.ui.bg, boxShadow: selected ? undefined : `inset 0 0 0 1px ${theme.ui.border}` }}
            className={`flex h-10 items-center gap-1 overflow-hidden rounded-lg px-2.5 text-left ${
              selected ? "shadow-[0_0_0_2px_var(--cf-accent)]" : ""
            }`}
          >
            <span className="min-w-0 flex-1 truncate text-[12px] font-medium" style={{ color: theme.ui.text }}>
              {theme.name}
            </span>
            {selected && <Check size={12} className="shrink-0 text-[var(--cf-accent)]" />}
          </button>
        );
      })}
    </div>
    </div>
  );
}

/** The four lines every preview card draws: a comment, then `const name = "…"` in the palette. */
function CodeSample({ tokens, word }: { tokens: CodeTheme["tokens"]; word: string }) {
  return (
    <span className="mt-1 block font-mono text-[10.5px] leading-[1.4]">
      <span style={{ color: tokens.comment }}>// preview</span>
      <br />
      <span style={{ color: tokens.keyword }}>const </span>
      <span style={{ color: tokens.variable }}>name</span>
      <span style={{ color: tokens.operator }}> = </span>
      <span style={{ color: tokens.string }}>"{word}"</span>
    </span>
  );
}

function SyntaxGrid({ mode }: { mode: "light" | "dark" }) {
  const t = useT();
  const themeId = useThemeStore((s) => (mode === "dark" ? s.darkThemeId : s.lightThemeId));
  const syntaxId = useThemeStore((s) => (mode === "dark" ? s.darkSyntaxId : s.lightSyntaxId));
  const setSyntaxId = useThemeStore((s) => s.setSyntaxId);
  const ground = findTheme(themeId, mode);
  // The scheme whose syntax is in force — the ground's own when nothing else is picked.
  const picked = syntaxId || ground.id;
  const themes = themesFor(mode);

  const card = (theme: CodeTheme) => {
    const selected = theme.id === picked;
    const own = theme.id === ground.id;
    return (
      <button
        key={theme.id}
        type="button"
        onClick={() => void setSyntaxId(mode, own ? OWN_SYNTAX : theme.id)}
        aria-pressed={selected}
        style={{ background: ground.ui.bg, boxShadow: selected ? undefined : `inset 0 0 0 1px ${ground.ui.border}` }}
        className={`overflow-hidden rounded-lg px-2.5 py-2 text-left ${selected ? "shadow-[0_0_0_2px_var(--cf-accent)]" : ""}`}
      >
        <span className="flex items-center gap-1.5" style={{ color: ground.ui.text }}>
          <span className="truncate text-[12px] font-medium">{theme.name}</span>
          {own && (
            <span
              className="shrink-0 rounded px-1 text-[10px] font-medium leading-[15px]"
              style={{ color: ground.ui.textMuted, boxShadow: `inset 0 0 0 1px ${ground.ui.border}` }}
            >
              {t("settings.syntaxOwn")}
            </span>
          )}
          {selected && <Check size={12} className="ml-auto shrink-0 text-[var(--cf-accent)]" />}
        </span>
        <CodeSample tokens={theme.tokens} word={theme.id.split("-")[0]} />
      </button>
    );
  };

  return (
    <div className="mt-5">
      <div className="mb-1 text-[12.5px] font-semibold text-[var(--cf-text)]">{t("settings.syntax")}</div>
      <p className="mb-2.5 text-[12px] text-[var(--cf-text-muted)]">{t("settings.syntaxHint")}</p>
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">{themes.map(card)}</div>
    </div>
  );
}

/** One mode's schemes under a heading that folds them away. The mode on screen is the one being
 * edited, so it opens unfolded and the other starts folded — its heading still names the scheme in
 * force beside it, so nothing has to be opened just to check it. */
function ModeThemes({ mode, defaultOpen }: { mode: "light" | "dark"; defaultOpen: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(defaultOpen);
  const Chevron = open ? ChevronDown : ChevronRight;

  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className={`flex w-full items-center gap-2 text-left text-[13px] font-semibold text-[var(--cf-text)] ${
          open ? "mb-2.5" : ""
        }`}
      >
        <Chevron size={13} className="shrink-0 text-[var(--cf-text-muted)]" />
        {mode === "dark" ? <Moon size={14} /> : <Sun size={14} />}
        {t(mode === "dark" ? "settings.forDarkMode" : "settings.forLightMode")}
        <span className="ml-auto flex min-w-0 items-center gap-1.5 font-normal">
          <ThemeSummary mode={mode} />
        </span>
      </button>
      {open && (
        <>
          <ThemeGrid mode={mode} />
          <SyntaxGrid mode={mode} />
        </>
      )}
    </div>
  );
}

export function ThemeSettings() {
  const t = useT();
  const resolved = useThemeStore((s) => s.resolved);
  // macOS only: the window server's blur is the one backdrop that never turns opaque. Windows had
  // the switch until 2.3.40 — DWM's blurs fall back to a solid colour (black, for the clear blur)
  // whenever it decides not to blur, with no way to know beforehand; see `glass.rs`.
  const platform = usePlatform();
  const glassAvailable = platform === "macos";
  // The mode you are looking at comes first — the other is a deliberate visit.
  const modes: ("light" | "dark")[] = resolved === "dark" ? ["dark", "light"] : ["light", "dark"];

  return (
    <RailSection section="appearance" title={t("settings.appearance")} hint={t("settings.chooseTheme")} fallback="look">
      {(tab) => (
        <>
          {tab === "look" && (
            <>
              <PaneBlock title={t("settings.tabThemeMode")}>
                <ModeTiles />
              </PaneBlock>

              {/* The picker says what an accent is for in its own first line. */}
              <PaneBlock title={t("settings.accentColor")}>
                <div className="space-y-3">
                  <AccentPicker />
                  {platform === "macos" && <NeonControl />}
                </div>
              </PaneBlock>

              {glassAvailable && (
                <PaneBlock title={t("settings.transparency")}>
                  <TransparencyControl />
                </PaneBlock>
              )}

              <PaneBlock title={t("settings.motion")} hint={t("settings.motionHint")}>
                <MotionControl />
              </PaneBlock>
            </>
          )}

          {tab === "fonts" && <FontSettings />}

          {tab === "rail" && (
            <>
              <RailSettings />
              <NarrowWindowSetting />
            </>
          )}

          {tab === "thinking" && <ThinkingDesignSettings />}

          {tab === "themes" && (
            <div className="space-y-5">
              {/* Keyed on the mode on screen as well, so the folds follow it when it flips while
                  this tab is open — the system switching at sunset. */}
              {modes.map((mode) => (
                <ModeThemes key={`${mode}-${resolved}`} mode={mode} defaultOpen={mode === resolved} />
              ))}
            </div>
          )}
        </>
      )}
    </RailSection>
  );
}
