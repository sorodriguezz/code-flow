import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronRight, Copy, X } from "lucide-react";
import { copyErrorDetail } from "../../lib/errorDetail";
import { useToastStore, type Toast } from "../../state/toastStore";
import { useT } from "../../state/languageStore";
import type { TranslationKey } from "../../lib/i18n/translations";
import { MorphToast, MORPH_WIDTH, useMorphStack } from "./MorphToast";
import { NoticeCard, NoticeMotionBox, NoticePeek, noticeWidth, SwipeBox, useDeckOpen, useDeckSelection, type NoticeProgress } from "./NoticeCard";
import { NoticeStack, useNoticePlacement } from "./NoticeDock";
import type { NoticeAlign, NoticeEdge } from "../../state/noticePositionStore";
import { noticeDuration, piecesFor, useNoticeAppearanceStore, type NoticeAppearance, type NoticePieces } from "../../state/noticeAppearanceStore";
import { usePresentationActive } from "../../lib/noticePresentation";

/*
 * How long a toast stays is the user's «Duración» (`noticeDuration`): by default Sileo's six seconds,
 * and eight for an error — the one kind you may need to read twice — or until closed when errors are
 * kept. On the goo card the body folds back into the pill two seconds before the end.
 */

const LABEL: Record<Toast["type"], TranslationKey> = {
  error: "toast.error",
  success: "toast.success",
  info: "toast.info",
  warning: "toast.warning",
};

/**
 * The widest message that is still the pill itself (at 13px, weight 500). Past this — or with a line
 * break in it — the pill says only what kind of toast it is and the message opens below. Leaves room
 * for the × that unfolds on hover without the text having to give way to it.
 */
const PILL_TEXT_MAX = 260;

let ruler: CanvasRenderingContext2D | null | undefined;
/** Measured once per message; bounded, since a session raises an open-ended set of them. */
const fitCache = new Map<string, boolean>();

function fitsInPill(text: string): boolean {
  let fits = fitCache.get(text);
  if (fits === undefined) {
    if (fitCache.size > 256) fitCache.clear();
    fits = measureFits(text);
    fitCache.set(text, fits);
  }
  return fits;
}

function measureFits(text: string): boolean {
  if (text.includes("\n")) return false;
  if (ruler === undefined) {
    ruler = null;
    try {
      // jsdom has no canvas and complains on every attempt; the length guess below is enough there.
      if (!/jsdom/i.test(navigator.userAgent)) ruler = document.createElement("canvas").getContext("2d");
    } catch {
      ruler = null;
    }
  }
  if (!ruler) return text.length <= 36;
  ruler.font = `500 13px ${getComputedStyle(document.body).fontFamily}`;
  return ruler.measureText(text).width <= PILL_TEXT_MAX;
}

/**
 * Identical toasts raised while one is still up — the same failure from a retry loop, the same
 * confirmation from a double click — are drawn as one card raised again rather than a column of
 * twins. The store keeps every entry (its tests count them, and so may callers); this is a view.
 */
interface ToastGroup {
  /** The first toast's id — stable for as long as the card is up. */
  key: string;
  ids: string[];
  message: string;
  type: Toast["type"];
  /** The message *is* the pill. */
  fits: boolean;
  /** The raw text the message rewrote, behind «Ver detalle». A card with one always has a body. */
  detail?: string;
  raise: number;
  /** Where the most recent raise sits in the store: the newest card is the one that opens. */
  order: number;
  action?: Toast["action"];
  lifetimeMs?: number;
}

export function groupToasts(
  toasts: readonly Pick<Toast, "id" | "message" | "type" | "action" | "lifetimeMs" | "detail">[],
  { repeats = true }: { repeats?: boolean } = {},
): ToastGroup[] {
  const byText = new Map<string, ToastGroup>();
  toasts.forEach((toast, order) => {
    // `type` is one of four plain words, so `type|message` can't collide across types. A toast with an
    // action is its own group: each one undoes a different thing. With «Agrupar repetidos» off,
    // every toast is.
    const text = toast.action || !repeats ? `own|${toast.id}` : `${toast.type}|${toast.message}`;
    const group = byText.get(text);
    if (group) {
      group.ids.push(toast.id);
      group.raise += 1;
      group.order = order;
    } else {
      byText.set(text, {
        key: toast.id,
        ids: [toast.id],
        message: toast.message,
        type: toast.type,
        fits: fitsInPill(toast.message),
        detail: toast.detail,
        raise: 0,
        order,
        action: toast.action,
        lifetimeMs: toast.lifetimeMs,
      });
    }
  });
  return [...byText.values()];
}

const durationFor = (appearance: Pick<NoticeAppearance, "duration" | "errorsSticky">) => (group: ToastGroup) =>
  group.lifetimeMs ?? noticeDuration(appearance, group.type);

/** Whether the card has anything to open below the pill: a message too long for it, or a detail. */
const opensOf = (group: ToastGroup) => !group.fits || (group.detail !== undefined && !group.action);

/**
 * «Ver detalle»: the tool's own words, folded under the plain sentence. Selectable, since it is what
 * gets pasted into an issue.
 */
function DetailDisclosure({ detail }: { detail: string }) {
  const t = useT();
  const [shown, setShown] = useState(false);
  return (
    <span className="mt-1.5 block">
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setShown((v) => !v);
        }}
        aria-expanded={shown}
        className="inline-flex items-center gap-1 text-[12px] opacity-70 hover:opacity-100"
      >
        <ChevronRight size={12} strokeWidth={2.5} className={shown ? "rotate-90 transition-transform" : "transition-transform"} />
        {shown ? t("toast.hideDetail") : t("toast.showDetail")}
      </button>
      {shown && (
        <span className="mt-1 block max-h-32 select-text overflow-y-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-4 opacity-80">
          {detail}
        </span>
      )}
    </span>
  );
}

/**
 * «Copiar detalle» on an error card: classifies and copies on click only. A separate button from the
 * card's own action (stopPropagation), so it can never trigger an undo-style `toast.action`.
 */
function CopyDetailButton({ message, className = "cf-morph-close" }: { message: string; className?: string }) {
  const t = useT();
  const [done, setDone] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const label = done ? t("common.copied") : t("toast.copyDetail");
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        void copyErrorDetail(message)
          .then(() => {
            setDone(true);
            clearTimeout(timer.current);
            timer.current = setTimeout(() => setDone(false), 1500);
          })
          .catch(() => {});
      }}
      aria-label={label}
      title={label}
      className={className}
    >
      {done ? <Check size={12} strokeWidth={2.5} /> : <Copy size={12} strokeWidth={2.5} />}
    </button>
  );
}

function ToastCard({
  group,
  leaving,
  open,
  onHoverChange,
  onDismiss,
  align,
  edge,
  externalMotion,
  plainTitle,
  closeAlways,
  duration,
  bare,
}: {
  align: NoticeAlign;
  edge: NoticeEdge;
  group: ToastGroup;
  duration: number;
  /** Presentation mode: no raw detail under the message. */
  bare?: boolean;
  leaving: boolean;
  open: boolean;
  onHoverChange: (hovering: boolean) => void;
  onDismiss: () => void;
  externalMotion?: boolean;
  plainTitle?: boolean;
  closeAlways?: boolean;
}) {
  const t = useT();
  const { fits } = group;
  const detail = group.action || bare ? undefined : group.detail;

  return (
    <MorphToast
      tone={group.type}
      title={group.action ? `${group.message} · ${group.action.label}` : fits ? group.message : t(LABEL[group.type])}
      titleKey={group.action ? `${group.message}|${group.action.label}` : fits ? group.message : group.type}
      body={
        fits && !detail ? undefined : (
          <>
            {!fits && (
              // Selectable: an error is often something to paste somewhere.
              <span className="block max-h-40 select-text overflow-y-auto whitespace-pre-wrap break-words">
                {group.message}
              </span>
            )}
            {detail && <DetailDisclosure detail={detail} />}
          </>
        )
      }
      align={align}
      edge={edge}
      duration={duration}
      raise={group.raise}
      canExpand={open}
      leaving={leaving}
      urgent={group.type === "error"}
      onHoverChange={onHoverChange}
      // A card with an action *is* the button: pressing it runs the action and closes the card.
      onActivate={
        group.action
          ? () => {
              group.action?.run();
              onDismiss();
            }
          : undefined
      }
      activateLabel={group.action?.label}
      externalMotion={externalMotion}
      plainTitle={plainTitle}
      closeAlways={closeAlways}
      trailing={
        <>
          {(group.type === "error" || group.type === "warning") && <CopyDetailButton message={group.detail ?? group.message} />}
          <button
            type="button"
            onClick={onDismiss}
            aria-label={t("common.close")}
            title={t("common.close")}
            className="cf-morph-close"
          >
            <X size={12} strokeWidth={2.5} />
          </button>
        </>
      }
    />
  );
}

/**
 * A toast drawn from the user's pieces (any shape but the goo card): one row, as wide as its words. A message too long for a row
 * wraps under the icon instead of hiding behind a label; the raw detail and the undo stay one click
 * away, and nothing folds while it is up.
 */
function PlainToast({
  group,
  pieces,
  progress,
  onHoverChange,
  onDismiss,
  bare,
}: {
  group: ToastGroup;
  pieces: NoticePieces;
  progress: NoticeProgress | null;
  onHoverChange: (hovering: boolean) => void;
  onDismiss: () => void;
  bare?: boolean;
}) {
  const t = useT();
  const repeats = group.ids.length;
  const detail = group.action || bare ? undefined : group.detail;
  return (
    <NoticeCard
      kind="toast"
      pieces={pieces}
      tone={group.type}
      title={
        <span data-notice-select className="select-text whitespace-pre-wrap">
          {repeats > 1 ? `${group.message} ×${repeats}` : group.message}
        </span>
      }
      body={detail ? <DetailDisclosure detail={detail} /> : undefined}
      actions={
        group.action ? (
          <button
            type="button"
            className="cf-notice-link"
            onClick={() => {
              group.action?.run();
              onDismiss();
            }}
          >
            {group.action.label}
          </button>
        ) : undefined
      }
      extra={
        group.type === "error" || group.type === "warning" ? (
          <CopyDetailButton message={group.detail ?? group.message} className="cf-notice-close" />
        ) : undefined
      }
      onDismiss={onDismiss}
      closeLabel={t("common.close")}
      urgent={group.type === "error"}
      progress={progress}
      onHoverChange={onHoverChange}
    />
  );
}

export function ToastContainer() {
  const toasts = useToastStore((s) => s.toasts);
  const dismiss = useToastStore((s) => s.dismissToast);
  const appearance = useNoticeAppearanceStore();
  const { motion, speed, grouping, progress, groupRepeats, maxVisible, swipe } = appearance;
  const groups = useMemo(() => groupToasts(toasts, { repeats: groupRepeats }), [toasts, groupRepeats]);
  const placement = useNoticePlacement("toasts");
  const bare = usePresentationActive();
  const durationOf = durationFor(appearance);
  const pieces = piecesFor(appearance, "toasts");

  // «Cuántos a la vez»: past it, the oldest leaves early — one that undoes something last, since
  // its undo goes with it.
  useEffect(() => {
    if (groups.length <= maxVisible) return;
    const overflow = groups.length - maxVisible;
    const order = [...groups.filter((group) => !group.action), ...groups.filter((group) => group.action)];
    order.slice(0, overflow).forEach((group) => group.ids.forEach(dismiss));
  }, [groups, maxVisible, dismiss]);

  const stack = useMorphStack(groups, {
    keyOf: (group) => group.key,
    orderOf: (group) => group.order,
    opensOf,
    durationOf,
    raiseOf: (group) => group.raise,
    onExpire: (group) => group.ids.forEach(dismiss),
  });
  const [peekHovered, setPeekHovered] = useState(false);
  const deckOpen = useDeckOpen(stack.paused || peekHovered);
  const deck = useDeckSelection(stack.entries, grouping === "deck" && !deckOpen, () => false);

  if (stack.entries.length === 0) return null;

  // Newest nearest the edge (the status bar, by default); the ones before it are pushed away and
  // fold to pills. In «Mazo» the older ones only peek out behind the newest.
  return (
    <NoticeStack kind="toasts" placement={placement}>
      {Array.from({ length: Math.min(2, deck.behind) }, (_, i) => (
        <NoticePeek
          key={`peek-${i}`}
          pieces={pieces}
          depth={(Math.min(2, deck.behind) - i) as 1 | 2}
          edge={placement.edge}
          width={noticeWidth(pieces, "toast", MORPH_WIDTH)}
          onHoverChange={setPeekHovered}
        />
      ))}
      {deck.shown.map(({ key, item, leaving }) => {
        const onDismiss = () => item.ids.forEach(dismiss);
        const onSwipe = swipe ? onDismiss : undefined;
        // By importance, an error or a warning may wear pieces of its own.
        const own = piecesFor(appearance, "toasts", item.type);
        const duration = durationOf(item);
        if (own.shape === "goo") {
          const card = (
            <ToastCard
              key={key}
              align={placement.align}
              edge={placement.edge}
              group={item}
              leaving={leaving}
              open={stack.openKey === key}
              onHoverChange={stack.hoverChange(key)}
              onDismiss={onDismiss}
              externalMotion={motion !== "unfold"}
              plainTitle={!own.titleTone}
              closeAlways={own.close === "always"}
              duration={duration}
              bare={bare}
            />
          );
          if (motion === "unfold") {
            return onSwipe ? (
              <SwipeBox key={key} onSwipe={leaving ? undefined : onSwipe}>
                {card}
              </SwipeBox>
            ) : (
              card
            );
          }
          return (
            <NoticeMotionBox key={key} motion={motion} speed={speed} edge={placement.edge} align={placement.align} leaving={leaving} collapse={false} onSwipe={onSwipe}>
              {card}
            </NoticeMotionBox>
          );
        }
        return (
          <NoticeMotionBox key={key} motion={motion} speed={speed} edge={placement.edge} align={placement.align} leaving={leaving} collapse onSwipe={onSwipe}>
            <PlainToast
              group={item}
              pieces={own}
              progress={progress ? { duration, paused: stack.paused, cycle: `${stack.cycle}:${item.raise}` } : null}
              onHoverChange={stack.hoverChange(key)}
              onDismiss={onDismiss}
              bare={bare}
            />
          </NoticeMotionBox>
        );
      })}
    </NoticeStack>
  );
}
