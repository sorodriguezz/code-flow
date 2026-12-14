import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useShortcutHandlers } from "../../lib/shortcutHandlers";
import { useShortcutHint } from "../../lib/useShortcutHint";
import { createPortal } from "react-dom";
import { motion, useReducedMotionConfig } from "framer-motion";
import { ArrowRight, Bell, BellRing, Check, FolderDot, Globe, Moon, SlidersHorizontal, Trash2, Volume2, VolumeX, X } from "lucide-react";
import { iconButtonClass } from "../common/Button";
import { ScrollMore } from "../common/ScrollMore";
import { ToneBadge } from "../common/MorphToast";
import { chipClass } from "../common/recipes";
import {
  followNotification,
  NOTIFICATION_SOURCE_LABEL,
  onNotificationAnnounced,
  pendingActions,
  runNotificationAction,
  useNotificationStore,
  type AppNotification,
  type NotificationAction,
} from "../../state/notificationStore";
import { useLanguageStore, useT } from "../../state/languageStore";
import { usePreferencesStore } from "../../state/preferencesStore";
import { useUiStore } from "../../state/uiStore";
import { playNotificationSound, previewNotificationSound } from "../../lib/notificationSound";
import { useDismissOnOutside, type DismissReason } from "../../lib/useDismissOnOutside";
import { pushErrorToast, useToastStore } from "../../state/toastStore";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { riseDelay } from "../../lib/rise";
import { timeGroupOf, type TimeGroup } from "../../lib/notificationPolicy";
import { toggleFocusManual, useFocusMode, type FocusReason } from "../../lib/notificationFocus";
import type { TranslationKey } from "../../lib/i18n/translations";

const PANEL_WIDTH = 380;

/** How long the arrival burst runs before the dot settles into its resting pulse. */
const BURST_MS = 2400;

/** The tallest the panel grows, however much room the window has. */
const PANEL_MAX_HEIGHT = 560;

type Tab = "all" | "needs" | "errors";

const GROUP_LABEL: Record<TimeGroup, TranslationKey> = {
  now: "notifications.groupNow",
  today: "notifications.groupToday",
  yesterday: "notifications.groupYesterday",
  earlier: "notifications.groupEarlier",
};

const FOCUS_REASON: Record<FocusReason, TranslationKey> = {
  call: "notifications.focusCall",
  meeting: "notifications.focusMeeting",
  dictation: "notifications.focusDictation",
  schedule: "notifications.focusSchedule",
};

const isPending = (item: AppNotification) => item.status === "action" && item.resolvedAt === undefined;
const isProblem = (item: AppNotification) => item.status === "error" || item.status === "warning";

/**
 * The unread dot, and the small performance it puts on when something lands: the bell swings, the
 * dot springs in and two rings ripple out; afterwards a slow breath for as long as anything is
 * unread (CSS, `cf-bell-halo` / `cf-bell-breath`, so the resting loop costs no frames).
 */
function UnreadDot({ burst }: { burst: number }) {
  return (
    <span className="pointer-events-none absolute right-0.5 top-0.5 h-[6px] w-[6px]">
      {[0, 1].map((index) => (
        <motion.span
          key={`${burst}-${index}`}
          className="absolute inset-0 rounded-full bg-[var(--cf-accent-fill)]"
          initial={{ scale: 1, opacity: 0.5 }}
          animate={{ scale: 3, opacity: 0 }}
          transition={{ duration: 1.05, delay: index * 0.4, ease: "easeOut" }}
        />
      ))}
      <span className="cf-bell-halo absolute -inset-[3px] rounded-full bg-[radial-gradient(circle,var(--cf-accent)_0%,var(--cf-accent)_35%,transparent_72%)]" />
      <span className="cf-bell-breath absolute inset-0">
        <motion.span
          key={burst}
          className="block h-full w-full rounded-full bg-[var(--cf-accent-fill)] ring-2 ring-[var(--cf-bg)]"
          initial={{ scale: 0.2 }}
          animate={{ scale: 1 }}
          transition={{ type: "spring", stiffness: 700, damping: 14 }}
        />
      </span>
    </span>
  );
}

/**
 * The notification centre, hung off the end of the status bar.
 *
 * Two questions, in that order: **what is waiting on me** — approvals, gates, questions, pinned at
 * the top under «Te necesitan» until they are settled — and **what happened while I was elsewhere**,
 * grouped by when (the last quarter of an hour, today, yesterday, earlier), with a tab for problems
 * and a switch between every workspace and the one on screen.
 *
 * The bell carries a number while something waits on the user (the same number the Dock shows), and
 * a dot while anything is unread. Rows are read when followed, when one of their buttons is pressed,
 * or when the panel closes. «Limpiar» never touches what is waiting, and can be undone.
 *
 * The panel opens upward: this lives in a footer pinned to the bottom of the window.
 */
export function NotificationBell() {
  const t = useT();
  const locale = useLanguageStore((s) => (s.language === "es" ? "es-ES" : "en-US"));
  const items = useNotificationStore((s) => s.items);
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const workspaceNames = useMemo(() => new Map(workspaces.map((w) => [w.id, w.name])), [workspaces]);
  const remove = useNotificationStore((s) => s.remove);
  const markAllSeen = useNotificationStore((s) => s.markAllSeen);
  const setPanelOpen = useNotificationStore((s) => s.setPanelOpen);
  const soundEnabled = usePreferencesStore((s) => s.notificationSoundEnabled);
  const setSoundEnabled = usePreferencesStore((s) => s.setNotificationSoundEnabled);
  const nativeEnabled = usePreferencesStore((s) => s.nativeNotificationsEnabled);
  const focus = useFocusMode();

  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const reduceMotion = useReducedMotionConfig();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>("all");
  const [onlyHere, setOnlyHere] = useState(false);
  const shortcutHint = useShortcutHint();
  const [pos, setPos] = useState<{ bottom: number; right: number; maxHeight: number } | null>(null);

  const pending = useMemo(() => pendingActions(items), [items]);
  const unseen = items.reduce((n, item) => n + (item.seen || isPending(item) ? 0 : 1), 0);
  const label =
    pending.length > 0
      ? `${t("notifications.title")} — ${t("notifications.waitingCount", { n: pending.length })}`
      : unseen > 0
        ? `${t("notifications.title")} — ${t("notifications.unseen", { n: unseen })}`
        : t("notifications.title");

  // The panel tells the store it is open, so arrivals land in it, highlighted, instead of as cards.
  useEffect(() => {
    setPanelOpen(open);
  }, [open, setPanelOpen]);

  /**
   * The arrival: a burst (the swing, the ripple) and the sound — driven by what the central policy
   * decided for each arrival rather than by the unread count growing, which went silent once the
   * list was full (an arrival pushing out an unread row left the count where it was).
   */
  const [burst, setBurst] = useState(0);
  const [bursting, setBursting] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = onNotificationAnnounced(({ delivery }) => {
      if (delivery.sound) {
        const { notificationSoundId, notificationSoundVolume } = usePreferencesStore.getState();
        playNotificationSound(notificationSoundId, notificationSoundVolume);
      }
      if (delivery.seen || reduceMotion) return;
      setBurst((n) => n + 1);
      setBursting(true);
      clearTimeout(timer);
      timer = setTimeout(() => setBursting(false), BURST_MS);
    });
    return () => {
      stop();
      clearTimeout(timer);
    };
  }, [reduceMotion]);

  // Closing is what marks the list read, so every path out of the panel goes through here.
  const close = useCallback(() => {
    setOpen(false);
    markAllSeen();
  }, [markAllSeen]);

  const reposition = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    setPos({
      bottom: window.innerHeight - rect.top + 6,
      right: Math.max(8, window.innerWidth - rect.right),
      maxHeight: Math.max(240, Math.min(PANEL_MAX_HEIGHT, rect.top - 24)),
    });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    reposition();
    const onScroll = () => reposition();
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
    };
  }, [open, reposition]);

  const dismiss = useCallback(
    (reason: DismissReason) => {
      close();
      if (reason === "escape") triggerRef.current?.focus();
    },
    [close],
  );
  useDismissOnOutside(open, dismiss, [triggerRef, panelRef]);

  // ⌥⌘N (Ctrl+Alt+N): the bell from the keyboard. Focus mode has its own command.
  useShortcutHandlers({
    "shell.notifications": () => {
      if (open) close();
      else setOpen(true);
    },
    "shell.notificationsFocus": () => toggleFocusManual(),
  });

  const clearAll = () => {
    const removed = useNotificationStore.getState().clear();
    if (removed.length === 0) return;
    useToastStore.getState().pushToast(t("notifications.cleared", { n: removed.length }), "info", {
      action: { label: t("notifications.undo"), run: () => useNotificationStore.getState().restore(removed) },
      lifetimeMs: 6000,
    });
  };

  const inScope = (item: AppNotification) => !onlyHere || item.workspaceId === null || item.workspaceId === activeWorkspaceId;
  const scoped = items.filter(inScope);
  const scopedPending = scoped.filter(isPending);
  const history = scoped.filter((item) => !isPending(item));
  const shownHistory = tab === "errors" ? history.filter(isProblem) : tab === "needs" ? [] : history;
  const now = Date.now();
  const groups = (["now", "today", "yesterday", "earlier"] as TimeGroup[]).flatMap((group) => {
    const rows = shownHistory.filter((item) => timeGroupOf(item.finishedAt, now) === group);
    return rows.length > 0 ? [{ group, rows }] : [];
  });

  const counts: Record<Tab, number> = {
    all: scopedPending.length + history.filter((item) => !item.seen).length,
    needs: scopedPending.length,
    errors: history.filter((item) => isProblem(item) && !item.seen).length,
  };
  const showNeeds = tab !== "errors" && scopedPending.length > 0;
  const empty = !showNeeds && groups.length === 0;

  const rowProps = (item: AppNotification) => {
    const workspaceName = item.workspaceId ? (workspaceNames.get(item.workspaceId) ?? null) : null;
    const foreign = item.workspaceId !== null && item.workspaceId !== activeWorkspaceId;
    return { item, locale, workspaceName, foreign, onRemove: () => remove(item.id), onLeave: () => setOpen(false) };
  };

  return (
    <>
      <button
        type="button"
        ref={triggerRef}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={label}
        data-tour="notification-bell"
        title={shortcutHint("shell.notifications", label)}
        onClick={() => (open ? close() : setOpen(true))}
        className={`relative flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-md hover:bg-[var(--cf-hover)] ${
          open ? "text-[var(--cf-accent)]" : "text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]"
        }`}
      >
        <motion.span
          key={burst}
          className="flex items-center justify-center"
          style={{ transformOrigin: "50% 15%" }}
          animate={bursting ? { rotate: [0, -16, 12, -8, 5, -2, 0] } : { rotate: 0 }}
          transition={bursting ? { duration: 0.8, ease: "easeInOut" } : { duration: 0 }}
        >
          {pending.length > 0 ? <BellRing size={14} /> : <Bell size={14} />}
        </motion.span>
        {/* Waiting on the user: a number, the same one on the Dock. Otherwise the unread dot. */}
        {pending.length > 0 ? (
          <span className="pointer-events-none absolute -right-1.5 -top-1.5 flex h-[15px] min-w-[15px] items-center justify-center rounded-full bg-[var(--cf-accent-fill)] px-1 text-[9.5px] font-bold leading-none text-[var(--cf-on-accent)] ring-2 ring-[var(--cf-bg)]">
            {pending.length > 9 ? "9+" : pending.length}
          </span>
        ) : (
          unseen > 0 &&
          (reduceMotion ? (
            <span className="absolute right-0.5 top-0.5 h-[6px] w-[6px] rounded-full bg-[var(--cf-accent-fill)] ring-2 ring-[var(--cf-bg)]" />
          ) : (
            <UnreadDot burst={burst} />
          ))
        )}
        {focus.active && (
          <span className="pointer-events-none absolute -bottom-0.5 -left-0.5 flex h-[10px] w-[10px] items-center justify-center rounded-full bg-[var(--cf-bg)] text-[var(--cf-accent)]">
            <Moon size={8} strokeWidth={3} />
          </span>
        )}
      </button>

      {open &&
        pos &&
        createPortal(
          <motion.div
            ref={panelRef}
            role="dialog"
            aria-label={t("notifications.title")}
            initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 6, scale: 0.97 }}
            animate={
              reduceMotion
                ? { opacity: 1, transition: { duration: 0.1 } }
                : { opacity: 1, y: 0, scale: 1, transition: { duration: 0.14, ease: "easeOut" } }
            }
            style={{
              position: "fixed",
              bottom: pos.bottom,
              right: pos.right,
              width: PANEL_WIDTH,
              maxWidth: "calc(100vw - 16px)",
              maxHeight: pos.maxHeight,
              transformOrigin: "bottom right",
            }}
            className="z-[9999] flex flex-col overflow-hidden rounded-xl border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] shadow-[var(--cf-shadow)]"
          >
            <div className="shrink-0 border-b border-[var(--cf-border)] px-3 pb-2.5 pt-2.5">
              <div className="flex items-center gap-2">
                <span className="flex min-w-0 items-baseline gap-1.5">
                  <span className="shrink-0 text-[14px] font-semibold text-[var(--cf-text)]">{t("notifications.title")}</span>
                  {onlyHere && <span className="truncate text-[11.5px] text-[var(--cf-text-muted)]">{t("notifications.scopeHere")}</span>}
                </span>
                <div className="ml-auto flex items-center gap-0.5">
                  <button
                    type="button"
                    aria-pressed={focus.manual}
                    onClick={toggleFocusManual}
                    title={shortcutHint("shell.notificationsFocus", focus.manual ? t("notifications.focusOff") : t("notifications.focusOn"))}
                    aria-label={focus.manual ? t("notifications.focusOff") : t("notifications.focusOn")}
                    className={iconButtonClass({ size: "xs", active: focus.active })}
                  >
                    <Moon size={14} />
                  </button>
                  <button
                    type="button"
                    aria-pressed={soundEnabled}
                    onClick={() => {
                      const next = !soundEnabled;
                      void setSoundEnabled(next);
                      // Turning it on plays it — the click is also the gesture an AudioContext needs.
                      if (next) {
                        const { notificationSoundId, notificationSoundVolume } = usePreferencesStore.getState();
                        previewNotificationSound(notificationSoundId, notificationSoundVolume);
                      }
                    }}
                    title={soundEnabled ? t("notifications.soundDisable") : t("notifications.soundEnable")}
                    aria-label={soundEnabled ? t("notifications.soundDisable") : t("notifications.soundEnable")}
                    className={iconButtonClass({ size: "xs", active: soundEnabled })}
                  >
                    {soundEnabled ? <Volume2 size={14} /> : <VolumeX size={14} />}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      close();
                      useUiStore.getState().openSettingsAt("notifications", "delivery");
                    }}
                    title={t("notifications.openSettings")}
                    aria-label={t("notifications.openSettings")}
                    className={iconButtonClass({ size: "xs" })}
                  >
                    <SlidersHorizontal size={14} />
                  </button>
                </div>
              </div>

              {/* One line whatever the language: the tabs never wrap (a two-line tab spilled out of its
                  box), and the scope is an icon — its words were the widest thing in the row. */}
              <div className="mt-2 flex min-w-0 items-center gap-1" role="tablist" aria-label={t("notifications.filter")}>
                {(["all", "needs", "errors"] as Tab[]).map((id) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={tab === id}
                    onClick={() => setTab(id)}
                    className={`flex h-[26px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-[12px] font-medium transition-colors ${
                      tab === id
                        ? "bg-[var(--cf-accent-soft)] text-[var(--cf-text)] shadow-[inset_0_0_0_1px_var(--cf-accent-line)]"
                        : "text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
                    }`}
                  >
                    {t(id === "all" ? "notifications.tabAll" : id === "needs" ? "notifications.tabNeeds" : "notifications.tabErrors")}
                    {counts[id] > 0 && (
                      <span
                        className={`flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-bold ${
                          id === "needs" ? "bg-[var(--cf-accent-fill)] text-[var(--cf-on-accent)]" : "bg-[var(--cf-press)] text-[var(--cf-text)]"
                        }`}
                      >
                        {counts[id]}
                      </span>
                    )}
                  </button>
                ))}
                <button
                  type="button"
                  aria-pressed={onlyHere}
                  onClick={() => setOnlyHere((v) => !v)}
                  title={onlyHere ? t("notifications.scopeHere") : t("notifications.scopeAll")}
                  aria-label={onlyHere ? t("notifications.scopeHere") : t("notifications.scopeAll")}
                  className={iconButtonClass({ size: "xs", active: onlyHere, className: "ml-auto shrink-0" })}
                >
                  {onlyHere ? <FolderDot size={14} /> : <Globe size={14} />}
                </button>
              </div>

              {focus.active && (
                <p className="mt-2 rounded-lg bg-[var(--cf-accent-soft)] px-2.5 py-1.5 text-[12px] leading-[17px] text-[var(--cf-text)] shadow-[inset_0_0_0_1px_var(--cf-accent-line)]">
                  {focus.manual
                    ? t("notifications.focusActive")
                    : t("notifications.focusAuto", { reason: t(FOCUS_REASON[focus.reasons[0] ?? "call"]) })}
                </p>
              )}
              {pending.length > 0 && !nativeEnabled && (
                <button
                  type="button"
                  onClick={() => {
                    close();
                    useUiStore.getState().openSettingsAt("notifications", "delivery");
                  }}
                  className="mt-2 block w-full rounded-lg border border-dashed border-[var(--cf-border-strong)] px-2.5 py-1.5 text-left text-[12px] leading-[17px] text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]"
                >
                  {t("notifications.nativeHint")}
                </button>
              )}
            </div>

            {empty ? (
              <p className="px-4 py-8 text-center text-[12px] leading-[18px] text-[var(--cf-text-faint)]">
                {tab === "needs" ? t("notifications.emptyNeeds") : tab === "errors" ? t("notifications.emptyErrors") : t("notifications.empty")}
                {tab === "all" && <span className="mt-1 block">{t("notifications.emptyHint")}</span>}
              </p>
            ) : (
              // No scrollbar: one appearing took its width from the rows and bent the panel. A fade and
              // a button at the bottom say there is more instead (`ScrollMore`).
              <ScrollMore className="pb-1">
                {showNeeds && (
                  <section aria-label={t("notifications.tabNeeds")}>
                    <h3 className="px-3 pb-1 pt-2.5 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--cf-accent)]">
                      {t("notifications.tabNeeds")}
                    </h3>
                    {scopedPending.map((item) => (
                      <NeedRow key={item.id} {...rowProps(item)} />
                    ))}
                  </section>
                )}
                {groups.map(({ group, rows }) => (
                  <section key={group} aria-label={t(GROUP_LABEL[group])}>
                    <h3 className="px-3 pb-1 pt-2.5 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--cf-text-faint)]">
                      {t(GROUP_LABEL[group])}
                    </h3>
                    {rows.map((item, at) => (
                      <Row key={item.id} at={at} {...rowProps(item)} />
                    ))}
                  </section>
                ))}
              </ScrollMore>
            )}

            {items.length > 0 && (
              <div className="flex shrink-0 items-center gap-1 border-t border-[var(--cf-border)] px-2 py-1.5">
                <button
                  type="button"
                  onClick={markAllSeen}
                  disabled={unseen === 0}
                  className="flex h-[24px] items-center gap-1.5 rounded-md px-2 text-[12px] text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)] disabled:opacity-40"
                >
                  <Check size={13} />
                  {t("notifications.markAllRead")}
                </button>
                <button
                  type="button"
                  onClick={clearAll}
                  disabled={history.length === 0}
                  className="ml-auto flex h-[24px] items-center gap-1.5 rounded-md px-2 text-[12px] text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-danger)] disabled:opacity-40"
                >
                  <Trash2 size={13} />
                  {t("notifications.clearAll")}
                </button>
              </div>
            )}
          </motion.div>,
          document.body,
        )}
    </>
  );
}

interface RowProps {
  item: AppNotification;
  locale: string;
  workspaceName: string | null;
  foreign: boolean;
  onRemove: () => void;
  /** Closes the panel: following or acting means going somewhere. */
  onLeave: () => void;
}

function timeOf(at: number, locale: string): string {
  const date = new Date(at);
  const today = new Date();
  const sameDay = date.toDateString() === today.toDateString();
  const time = date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  return sameDay ? time : `${date.toLocaleDateString(locale, { day: "2-digit", month: "short" })} · ${time}`;
}

function ActionButtons({ item, onLeave }: { item: AppNotification; onLeave: () => void }) {
  const t = useT();
  const actions = item.actions ?? [];
  if (actions.length === 0) return null;
  const run = (action: NotificationAction) => {
    onLeave();
    void runNotificationAction(item, action).catch((e: unknown) => pushErrorToast(String(e)));
  };
  return (
    <div className="mt-1.5 flex flex-wrap gap-1.5">
      {actions.map((action) => (
        <button
          key={action.id}
          type="button"
          onClick={() => run(action)}
          className={`h-[24px] rounded-md px-2.5 text-[12px] font-medium transition-colors ${
            action.primary
              ? "bg-[var(--cf-accent-fill)] text-[var(--cf-on-accent)] hover:opacity-90"
              : action.danger
                ? "border border-[var(--cf-border)] text-[var(--cf-danger)] hover:bg-[var(--cf-hover)]"
                : "border border-[var(--cf-border)] text-[var(--cf-text)] hover:bg-[var(--cf-hover)]"
          }`}
        >
          {t(action.labelKey, action.params)}
        </button>
      ))}
    </div>
  );
}

function GoButton({ item, workspaceName, foreign, onLeave }: Pick<RowProps, "item" | "workspaceName" | "foreign" | "onLeave">) {
  const t = useT();
  // A deleted workspace is nowhere to go, so the button goes rather than fails on click.
  if (!item.target || (foreign && workspaceName === null)) return null;
  const goLabel = foreign && workspaceName ? t("notifications.goOtherWorkspace", { name: workspaceName }) : t("notifications.go");
  return (
    <button
      type="button"
      onClick={() => {
        onLeave();
        void followNotification(item).catch((e: unknown) => pushErrorToast(String(e)));
      }}
      title={goLabel}
      aria-label={goLabel}
      className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-md text-[var(--cf-text-muted)] transition-colors hover:bg-[var(--cf-hover)] hover:text-[var(--cf-accent)]"
    >
      <ArrowRight size={14} />
    </button>
  );
}

/** A row waiting on the user: a card of its own, with its buttons always showing. */
function NeedRow({ item, locale, workspaceName, foreign, onLeave }: RowProps) {
  const t = useT();
  const deadline = item.deadline ? Math.max(0, Math.round((item.deadline - Date.now()) / 60000)) : null;
  return (
    <div className="mx-2 mb-1.5 flex gap-2.5 rounded-lg bg-[var(--cf-accent-soft)] px-2.5 py-2 shadow-[inset_0_0_0_1px_var(--cf-accent-line)]">
      <ToneBadge tone="action" onSheet className="mt-px" />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className="min-w-0 flex-1 text-[13px] font-semibold leading-[17px] text-[var(--cf-text)]">{t(item.titleKey, item.params)}</span>
          <span className="shrink-0 text-[11px] tabular-nums text-[var(--cf-text-faint)]">{timeOf(item.finishedAt, locale)}</span>
        </div>
        {item.detail && (
          <p className="mt-0.5 line-clamp-2 break-words text-[12px] leading-[17px] text-[var(--cf-text-muted)]" title={item.detail}>
            {item.detail}
          </p>
        )}
        <p className="mt-0.5 truncate text-[11px] text-[var(--cf-text-faint)]">
          {t(NOTIFICATION_SOURCE_LABEL[item.source])}
          {workspaceName ? ` · ${workspaceName}` : ""}
          {deadline !== null ? ` · ${t("notifications.expiresIn", { n: deadline })}` : ""}
        </p>
        <div className="flex items-end gap-1">
          <div className="min-w-0 flex-1">
            <ActionButtons item={item} onLeave={onLeave} />
          </div>
          <GoButton item={item} workspaceName={workspaceName} foreign={foreign} onLeave={onLeave} />
        </div>
      </div>
    </div>
  );
}

/**
 * One entry of the history: what happened, how many times, when, where — and its buttons.
 */
function Row({ item, at, locale, workspaceName, foreign, onRemove, onLeave }: RowProps & { at: number }) {
  const t = useT();
  const resolved = item.status === "action" && item.resolvedAt !== undefined;
  return (
    <div
      style={riseDelay(at)}
      className={`cf-rise group relative flex items-start gap-2.5 py-2 pl-3 pr-2 ${
        item.seen ? "" : "bg-[color-mix(in_oklab,var(--cf-accent)_6%,transparent)]"
      } ${resolved ? "opacity-70" : ""}`}
    >
      {!item.seen && <span className="absolute inset-y-1.5 left-0 w-[2.5px] rounded-r-full bg-[var(--cf-accent-fill)]" />}
      <ToneBadge tone={resolved ? "info" : item.status} onSheet className="mt-px" />

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="min-w-0 truncate text-[13px] font-medium text-[var(--cf-text)]">{t(item.titleKey, item.params)}</span>
          {item.count > 1 && (
            <span className={chipClass("neutral", "h-[17px] rounded-full px-1.5 text-[10.5px] font-semibold")}>×{item.count}</span>
          )}
          {resolved && (
            <span className={chipClass("neutral", "h-[17px] px-1.5 text-[10.5px]")}>
              {item.outcome === "expired" ? t("notifications.expired") : t("notifications.resolved")}
            </span>
          )}
          <span className="ml-auto shrink-0 pl-1 text-[11px] tabular-nums text-[var(--cf-text-faint)]">{timeOf(item.finishedAt, locale)}</span>
        </div>
        {item.detail && (
          <p className="mt-0.5 truncate text-[12px] text-[var(--cf-text-muted)]" title={item.detail}>
            {item.detail}
          </p>
        )}
        <p className="mt-0.5 flex items-baseline gap-1 text-[11px] text-[var(--cf-text-faint)]">
          <span className="shrink-0">{t(NOTIFICATION_SOURCE_LABEL[item.source])}</span>
          {workspaceName && (
            <>
              <span className="shrink-0">·</span>
              <span className="min-w-0 truncate" title={workspaceName}>
                {workspaceName}
              </span>
            </>
          )}
        </p>
        {!resolved && <ActionButtons item={item} onLeave={onLeave} />}
      </div>

      <div className="flex shrink-0 items-center gap-0.5">
        <GoButton item={item} workspaceName={workspaceName} foreign={foreign} onLeave={onLeave} />
        <button
          type="button"
          onClick={onRemove}
          title={t("notifications.remove")}
          aria-label={t("notifications.remove")}
          className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-md text-[var(--cf-text-faint)] opacity-40 transition-opacity hover:bg-[var(--cf-hover)] hover:text-[var(--cf-danger)] focus-visible:opacity-100 group-hover:opacity-100"
        >
          <X size={14} />
        </button>
      </div>
    </div>
  );
}
