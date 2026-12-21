import { useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";
import {
  followNotification,
  NOTIFICATION_SOURCE_LABEL,
  onNotificationAnnounced,
  runNotificationAction,
  useNotificationStore,
  type AppNotification,
} from "../../state/notificationStore";
import { useLanguageStore, useT } from "../../state/languageStore";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { pushErrorToast } from "../../state/toastStore";
import { MorphToast, MORPH_WIDTH, useMorphStack } from "../common/MorphToast";
import { NoticeCard, NoticeMotionBox, NoticePeek, noticeWidth, SwipeBox, useDeckOpen, useDeckSelection, type NoticeProgress } from "../common/NoticeCard";
import { NoticeStack, useNoticePlacement } from "../common/NoticeDock";
import type { NoticeAlign, NoticeEdge } from "../../state/noticePositionStore";
import { noticeDuration, piecesFor, useNoticeAppearanceStore, type NoticeAppearance, type NoticeClick, type NoticePieces } from "../../state/noticeAppearanceStore";
import { usePresentationActive } from "../../lib/noticePresentation";
import { onNoticeCommand } from "../../lib/noticeCommands";

/**
 * The card that rises when something happens while the user is elsewhere in the window.
 *
 * Which arrivals get one is not decided here: the notification centre's policy (`decideDelivery`)
 * says so per arrival — not when the user is already looking at the thing, not in focus mode, not
 * while the bell's panel is open, not with the window hidden (that is the system's notification) —
 * and this listens for those verdicts (`onNotificationAnnounced`). It used to diff the list instead,
 * which re-raised the three newest old rows whenever the newest one was removed.
 *
 * Cards are views of live rows, by id: a row regrouped, resolved or removed updates or takes its
 * card with it. A row waiting on the user (`action`) keeps its card until it is settled, and carries
 * its buttons; anything else leaves on its own.
 */

/** "Until settled": far longer than anyone leaves an approval on screen. */
const DWELL_PINNED_MS = 24 * 60 * 60 * 1000;

/**
 * How long a card stays is the user's «Duración» (`noticeDuration`); how many at once, «Cuántos a la
 * vez» — over it, the oldest that is not waiting on the user leaves early.
 */
const dwellFor = (appearance: Pick<NoticeAppearance, "duration" | "errorsSticky">) => (item: AppNotification) =>
  item.status === "action" && item.resolvedAt === undefined ? DWELL_PINNED_MS : noticeDuration(appearance, item.status);

/** Waiting on the user: stays until settled, and is never tucked behind the pile in «Mazo». */
const pinnedOf = (item: AppNotification) => item.status === "action" && item.resolvedAt === undefined;

function Popup({
  item,
  workspace,
  foreign,
  leaving,
  open,
  onHoverChange,
  onDismiss,
  align,
  edge,
  pieces,
  externalMotion,
  progress,
  locale,
  duration,
  bare,
  clickAction,
}: {
  align: NoticeAlign;
  edge: NoticeEdge;
  item: AppNotification;
  workspace: { name: string; color: string } | null;
  foreign: boolean;
  leaving: boolean;
  open: boolean;
  onHoverChange: (hovering: boolean) => void;
  onDismiss: () => void;
  pieces: NoticePieces;
  externalMotion: boolean;
  progress: NoticeProgress | null;
  locale: string;
  duration: number;
  /** Presentation mode: the title only — no detail, no source or workspace. */
  bare: boolean;
  /** What pressing a card without buttons does. */
  clickAction: NoticeClick;
}) {
  const t = useT();
  const title = item.count > 1 ? `${t(item.titleKey, item.params)} ×${item.count}` : t(item.titleKey, item.params);
  const followable = Boolean(item.target) && !(foreign && workspace === null);
  const actions = item.resolvedAt === undefined ? (item.actions ?? []) : [];
  const goLabel = followable
    ? foreign && workspace
      ? t("notifications.goOtherWorkspace", { name: workspace.name })
      : undefined
    : item.target
      ? t("notifications.workspaceGone")
      : undefined;

  const follow = () => {
    if (followable) void followNotification(item).catch((e: unknown) => pushErrorToast(String(e)));
    onDismiss();
  };
  const activate = actions.length > 0 || clickAction === "nothing" ? undefined : clickAction === "dismiss" ? onDismiss : follow;
  const activateTitle = clickAction === "dismiss" ? t("common.close") : goLabel;

  if (pieces.shape !== "goo") {
    // Lowercase and quieter than the detail: where it came from is context, not the message.
    const meta = (
      <>
        <span className="shrink-0">{t(NOTIFICATION_SOURCE_LABEL[item.source])}</span>
        {workspace && (
          <>
            <span aria-hidden>·</span>
            <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: workspace.color }} />
            <span className="min-w-0 truncate" title={workspace.name}>
              {workspace.name}
            </span>
            {foreign && (
              <span className="shrink-0 rounded-full bg-[color-mix(in_oklab,var(--cf-notice-title)_12%,transparent)] px-1.5 text-[10.5px] font-medium">
                {t("agents.liveElsewhere")}
              </span>
            )}
          </>
        )}
      </>
    );
    return (
      <NoticeCard
        kind="card"
        pieces={pieces}
        tone={item.status}
        title={title}
        body={bare ? undefined : item.detail}
        meta={bare ? undefined : meta}
        when={new Date(item.finishedAt).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })}
        actions={
          actions.length > 0 ? (
            <>
              {actions.map((action) => (
                <button
                  key={action.id}
                  type="button"
                  data-primary={action.primary ? "true" : undefined}
                  className="cf-notice-btn"
                  title={t(action.labelKey, action.params)}
                  onClick={() => {
                    void runNotificationAction(item, action).catch((e: unknown) => pushErrorToast(String(e)));
                    if (item.status !== "action") onDismiss();
                  }}
                >
                  {t(action.labelKey, action.params)}
                </button>
              ))}
              {followable && (
                <button type="button" className="cf-notice-btn" onClick={follow} title={goLabel}>
                  {t("notifications.go")}
                </button>
              )}
            </>
          ) : undefined
        }
        onDismiss={onDismiss}
        closeLabel={t("common.close")}
        onActivate={activate}
        activateLabel={activateTitle}
        urgent={item.status === "error" || item.status === "action"}
        progress={progress}
        onHoverChange={onHoverChange}
      />
    );
  }

  return (
    <MorphToast
      tone={item.status}
      title={title}
      titleKey={`${item.id}|${title}`}
      align={align}
      edge={edge}
      duration={duration}
      canExpand={open && (!bare || actions.length > 0)}
      leaving={leaving}
      urgent={item.status === "error" || item.status === "action"}
      onHoverChange={onHoverChange}
      activateLabel={activateTitle}
      externalMotion={externalMotion}
      plainTitle={!pieces.titleTone}
      closeAlways={pieces.close === "always"}
      // A card with buttons cannot itself be one button: the buttons go in the body, and the card
      // offers "Ir" among them when it has somewhere to go.
      onActivate={activate}
      trailing={
        actions.length > 0 ? (
          <button type="button" onClick={onDismiss} aria-label={t("common.close")} title={t("common.close")} className="cf-morph-close">
            <X size={12} strokeWidth={2.5} />
          </button>
        ) : undefined
      }
      body={
        <>
          {item.detail && !bare && <span className="block line-clamp-2 break-words">{item.detail}</span>}
          {!bare && <span className={`flex items-center gap-1 text-[10.5px] leading-4 text-[var(--cf-toast-faint)] ${item.detail ? "mt-1" : ""}`}>
            <span className="shrink-0 font-semibold uppercase tracking-wide">{t(NOTIFICATION_SOURCE_LABEL[item.source])}</span>
            {workspace && (
              <>
                <span aria-hidden className="ml-1 h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: workspace.color }} />
                <span className="min-w-0 truncate" title={workspace.name}>
                  {workspace.name}
                </span>
                {foreign && (
                  <span className="shrink-0 rounded-full bg-[color-mix(in_oklab,var(--cf-toast-ink)_16%,transparent)] px-1.5 font-semibold uppercase tracking-wide text-[var(--cf-toast-ink)]">
                    {t("agents.liveElsewhere")}
                  </span>
                )}
              </>
            )}
          </span>}
          {actions.length > 0 && (
            <span className={`${bare ? "" : "mt-2 "}flex flex-wrap gap-1.5`}>
              {actions.map((action) => (
                <button
                  key={action.id}
                  type="button"
                  onClick={() => {
                    void runNotificationAction(item, action).catch((e: unknown) => pushErrorToast(String(e)));
                    if (item.status !== "action") onDismiss();
                  }}
                  className={`h-[24px] rounded-md px-2.5 text-[12px] font-medium ${
                    action.primary
                      ? "bg-[var(--cf-accent-fill)] text-[var(--cf-on-accent)] hover:opacity-90"
                      : "border border-[var(--cf-toast-edge)] text-[var(--cf-text)] hover:bg-[var(--cf-hover)]"
                  }`}
                >
                  {t(action.labelKey, action.params)}
                </button>
              ))}
              {followable && (
                <button
                  type="button"
                  onClick={follow}
                  title={goLabel}
                  className="h-[24px] rounded-md border border-[var(--cf-toast-edge)] px-2.5 text-[12px] font-medium text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)]"
                >
                  {t("notifications.go")}
                </button>
              )}
            </span>
          )}
        </>
      }
    />
  );
}

export function NotificationPopups() {
  const items = useNotificationStore((s) => s.items);
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const projectsByWorkspace = useWorkspaceStore((s) => s.projectsByWorkspace);

  /**
   * Where a notification lives, resolved exactly the way following it will resolve it: a project
   * knows its workspace, and that outranks the stamp (see `enterWorkspace`).
   */
  const homeOf = useMemo(() => {
    const byId = new Map(workspaces.map((w) => [w.id, w] as const));
    const workspaceOfProject = (projectId: string): string | null => {
      for (const [workspaceId, projects] of Object.entries(projectsByWorkspace)) {
        if (projects.some((p) => p.id === projectId)) return workspaceId;
      }
      return null;
    };
    return (item: AppNotification) => {
      const projectId = item.target?.projectId;
      const home = (projectId ? workspaceOfProject(projectId) : null) ?? item.workspaceId;
      return { workspace: home ? (byId.get(home) ?? null) : null, foreign: home !== null && home !== activeWorkspaceId };
    };
  }, [workspaces, projectsByWorkspace, activeWorkspaceId]);

  /** The ids on screen, oldest first. */
  const [visibleIds, setVisibleIds] = useState<string[]>([]);
  const maxVisible = useNoticeAppearanceStore((s) => s.maxVisible);

  useEffect(
    () =>
      onNotificationAnnounced(({ item, delivery }) => {
        if (!delivery.card) return;
        setVisibleIds((current) => {
          const state = useNotificationStore.getState().items;
          const byId = new Map(state.map((n) => [n.id, n]));
          // A regrouped row replaces its earlier card instead of stacking a copy.
          const kept = current.filter((id) => {
            const row = byId.get(id);
            return row !== undefined && !(item.key && row.key === item.key);
          });
          const next = [...kept, item.id];
          // Over the limit, the oldest card that is not waiting on the user leaves first.
          const limit = useNoticeAppearanceStore.getState().maxVisible;
          while (next.length > limit) {
            const drop = next.findIndex((id) => byId.get(id)?.status !== "action");
            next.splice(drop === -1 ? 0 : drop, 1);
          }
          return next;
        });
      }),
    [],
  );

  // The limit lowered in Settings: the cards over it leave now, waits last.
  useEffect(() => {
    setVisibleIds((current) => {
      if (current.length <= maxVisible) return current;
      const byId = new Map(useNotificationStore.getState().items.map((n) => [n.id, n]));
      const next = [...current];
      while (next.length > maxVisible) {
        const drop = next.findIndex((id) => byId.get(id)?.status !== "action");
        next.splice(drop === -1 ? 0 : drop, 1);
      }
      return next;
    });
  }, [maxVisible]);

  // «Cerrar todos» (its shortcut): every card goes, but not what waits on the user — that stays
  // until it is answered, as it always has.
  useEffect(
    () =>
      onNoticeCommand((command) => {
        if (command !== "dismissAll") return;
        setVisibleIds((current) => {
          const byId = new Map(useNotificationStore.getState().items.map((n) => [n.id, n]));
          return current.filter((id) => {
            const row = byId.get(id);
            return row?.status === "action" && row.resolvedAt === undefined;
          });
        });
      }),
    [],
  );

  // A card follows its row: gone when the row is removed, resolved (for a wait) or read elsewhere.
  const visible = useMemo(() => {
    const byId = new Map(items.map((n) => [n.id, n]));
    return visibleIds.flatMap((id) => {
      const row = byId.get(id);
      if (!row) return [];
      if (row.status === "action" && row.resolvedAt !== undefined) return [];
      return [row];
    });
  }, [items, visibleIds]);

  const retire = (id: string) => setVisibleIds((current) => current.filter((entry) => entry !== id));
  const placement = useNoticePlacement("popups");
  const appearance = useNoticeAppearanceStore();
  const { motion, speed, grouping, progress, swipe, clickAction } = appearance;
  const pieces = piecesFor(appearance, "cards");
  const dwellOf = dwellFor(appearance);
  const bare = usePresentationActive();
  const locale = useLanguageStore((s) => (s.language === "es" ? "es-ES" : "en-US"));
  const stack = useMorphStack(visible, {
    keyOf: (item) => item.id,
    orderOf: (item) => visible.indexOf(item),
    durationOf: dwellOf,
    onExpire: (item) => retire(item.id),
  });
  const [peekHovered, setPeekHovered] = useState(false);
  const deckOpen = useDeckOpen(stack.paused || peekHovered);
  const deck = useDeckSelection(stack.entries, grouping === "deck" && !deckOpen, pinnedOf);

  if (stack.entries.length === 0) return null;

  const behind = Math.min(2, deck.behind);
  return (
    <NoticeStack kind="popups" placement={placement}>
      {Array.from({ length: behind }, (_, i) => (
        <NoticePeek
          key={`peek-${i}`}
          pieces={pieces}
          depth={(behind - i) as 1 | 2}
          edge={placement.edge}
          width={noticeWidth(pieces, "card", MORPH_WIDTH)}
          onHoverChange={setPeekHovered}
        />
      ))}
      {deck.shown.map(({ key, item, leaving }) => {
        const { workspace, foreign } = homeOf(item);
        // By importance, an error or what waits on the user may wear pieces of its own.
        const own = piecesFor(appearance, "cards", item.status);
        const goo = own.shape === "goo";
        // A wait cannot be thrown away: it stays until it is answered.
        const onSwipe = swipe && !pinnedOf(item) ? () => retire(item.id) : undefined;
        const duration = dwellOf(item);
        const popup = (
          <Popup
            key={key}
            item={item}
            workspace={workspace}
            foreign={foreign}
            leaving={leaving}
            open={stack.openKey === key}
            onHoverChange={stack.hoverChange(key)}
            onDismiss={() => retire(item.id)}
            align={placement.align}
            edge={placement.edge}
            pieces={own}
            externalMotion={goo && motion !== "unfold"}
            progress={progress && !pinnedOf(item) ? { duration, paused: stack.paused, cycle: String(stack.cycle) } : null}
            locale={locale}
            duration={duration}
            bare={bare}
            clickAction={clickAction}
          />
        );
        if (goo && motion === "unfold") {
          return onSwipe ? (
            <SwipeBox key={key} onSwipe={leaving ? undefined : onSwipe}>
              {popup}
            </SwipeBox>
          ) : (
            popup
          );
        }
        return (
          <NoticeMotionBox
            key={key}
            motion={motion}
            speed={speed}
            edge={placement.edge}
            align={placement.align}
            leaving={leaving}
            collapse={!goo}
            onSwipe={onSwipe}
          >
            {popup}
          </NoticeMotionBox>
        );
      })}
    </NoticeStack>
  );
}
