import { BookOpen, ListChecks, Pencil, type LucideIcon } from "lucide-react";
import { Tooltip } from "../common/Tooltip";
import { Kbd } from "../common/Button";
import { nextChatMode, type ChatMode } from "../../lib/chatMode";
import type { TranslationKey } from "../../lib/i18n/translations";
import { useT } from "../../state/languageStore";
import { bindingFor, useShortcutsStore } from "../../state/shortcutsStore";
import { chordLabel } from "../../lib/keys";
import { COMPOSER_CHIP_LABEL, COMPOSER_ICON } from "./composerChip";

export const CHAT_MODE_ICON: Record<ChatMode, LucideIcon> = { edit: Pencil, plan: ListChecks, guide: BookOpen };

export const CHAT_MODE_LABEL: Record<ChatMode, TranslationKey> = {
  edit: "assistant.mode.edit",
  plan: "assistant.planMode",
  guide: "assistant.mode.guide",
};

export const CHAT_MODE_HINT: Record<ChatMode, TranslationKey> = {
  edit: "assistant.mode.editHint",
  plan: "assistant.planModeHint",
  guide: "assistant.mode.guideHint",
};

/**
 * Each mode's own tone (the user's pick, 2026-12-16): Editar green, Plan the accent it always had,
 * Guía pink. Literal class strings, so Tailwind sees each one. `badge` is the tinted pill the chat's
 * header shows while a read-only mode is on.
 */
export const CHAT_MODE_TONE: Record<ChatMode, { chip: string; badge: string }> = {
  edit: {
    chip: "bg-[color-mix(in_oklab,var(--cf-success)_14%,transparent)] text-[var(--cf-success)]",
    badge: "bg-[color-mix(in_oklab,var(--cf-success)_13%,transparent)] text-[var(--cf-success)]",
  },
  plan: {
    chip: "bg-[var(--cf-accent-soft)] text-[var(--cf-accent)]",
    badge: "bg-[color-mix(in_oklab,var(--cf-accent)_13%,transparent)] text-[var(--cf-accent)]",
  },
  guide: {
    chip: "bg-[color-mix(in_oklab,var(--cf-guide)_14%,transparent)] text-[var(--cf-guide)]",
    badge: "bg-[color-mix(in_oklab,var(--cf-guide)_13%,transparent)] text-[var(--cf-guide)]",
  },
};

const TRIGGER = "flex shrink-0 items-center gap-1 rounded-md transition-colors h-6 px-1.5 text-[11px] hover:brightness-110";

/**
 * The composer's mode — Editar, Plan or Guía (`lib/chatMode`) — as one chip that a click moves to
 * the next, with no menu: the user's pick over a picker like «Restringido»'s. Hovering it says what
 * the current mode does and which one the next click gives, with the ⇧Tab that does the same from
 * the text box.
 */
export function ChatModeChip({ mode, onMode }: { mode: ChatMode; onMode: (mode: ChatMode) => void }) {
  const t = useT();
  const overrides = useShortcutsStore((s) => s.overrides);
  const chord = bindingFor("chat.planModeComposer", overrides);
  const next = nextChatMode(mode);
  const Icon = CHAT_MODE_ICON[mode];
  const label = t(CHAT_MODE_LABEL[mode]);
  return (
    <Tooltip
      label={t("assistant.mode.title", { mode: label })}
      description={
        <>
          <span className="block">{t(CHAT_MODE_HINT[mode])}</span>
          <span className="mt-1 block opacity-80">{t("assistant.mode.next", { mode: t(CHAT_MODE_LABEL[next]) })}</span>
        </>
      }
      trailing={chord ? <Kbd>{chordLabel(chord)}</Kbd> : undefined}
    >
      <button
        type="button"
        onClick={() => onMode(next)}
        aria-label={`${t("assistant.mode.title", { mode: label })}. ${t("assistant.mode.next", { mode: t(CHAT_MODE_LABEL[next]) })}`}
        className={`${TRIGGER} ${CHAT_MODE_TONE[mode].chip}`}
      >
        <Icon {...COMPOSER_ICON} />
        <span className={COMPOSER_CHIP_LABEL}>{label}</span>
      </button>
    </Tooltip>
  );
}

const BADGE_LABEL: Record<Exclude<ChatMode, "edit">, TranslationKey> = {
  plan: "assistant.planModeBadge",
  guide: "assistant.mode.guideBadge",
};

/** The pill in a chat's header while a read-only mode is on — «Plan · solo lectura» or «Guía · solo
 *  lectura» — in that mode's tone. Nothing in Editar. */
export function ChatModeBadge({ mode }: { mode: ChatMode }) {
  const t = useT();
  if (mode === "edit") return null;
  const Icon = CHAT_MODE_ICON[mode];
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-[3px] text-[10.5px] font-semibold @[36rem]:py-px ${CHAT_MODE_TONE[mode].badge}`}
      title={t(CHAT_MODE_HINT[mode])}
    >
      <Icon size={9} className="shrink-0" />
      <span className="sr-only @[36rem]:not-sr-only">{t(BADGE_LABEL[mode])}</span>
    </span>
  );
}
