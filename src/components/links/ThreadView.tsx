import { useEffect, useMemo, useState } from "react";
import { Link, Waypoints } from "lucide-react";
import { listen } from "@tauri-apps/api/event";
import { useT } from "../../state/languageStore";
import { pushErrorToast } from "../../state/toastStore";
import { linksThread } from "../../lib/tauri/linksCommands";
import { KIND_ICON, KIND_LABEL, STAGE_LABEL, howKey, titleOf } from "../../lib/links/labels";
import { openCard } from "../../lib/links/openRef";
import { LINK_STAGES, type LinkCard, type LinkStage, type LinkThread, type LinkThreadNode } from "../../types/links";
import { ApiModal, GhostButton, PrimaryButton } from "../api/ApiModal";
import { Skeleton } from "../common/Skeleton";
import { copyLink } from "./RelatedPanel";
import { useThreadViewStore, type ThreadAsk } from "./threadViewStore";

/**
 * «Hilo», walked: from the thing on screen out to everything it leads to, laid out by where each
 * sits on the way from an idea to shipped code — Origen, Requisito, Diseño, Código, Verificación,
 * Documentación. A stage with nothing in it is drawn empty on purpose: a story with no design, or
 * code with nothing that verified it, is what this view is for.
 *
 * Chats are listed apart and the walk does not go through them — a chat that cited ten things
 * would tie all ten to each other.
 */

/** The stages drawn as columns; conversations go under them. */
const COLUMNS: LinkStage[] = LINK_STAGES.filter((stage) => stage !== "talk");

/** The references from the start to `picked`, in order. */
export function pathTo(thread: LinkThread, picked: string): string[] {
  const from = new Map(thread.nodes.map((node) => [node.card.ref, node.from]));
  const path: string[] = [];
  const seen = new Set<string>();
  for (let at: string | undefined = picked; at && !seen.has(at); at = from.get(at)) {
    seen.add(at);
    path.unshift(at);
    if (at === thread.root.ref) break;
  }
  return path;
}

export function ThreadView({ ask }: { ask: ThreadAsk }) {
  const t = useT();
  const close = useThreadViewStore((s) => s.close);
  const [thread, setThread] = useState<LinkThread | null | undefined>(undefined);
  const [picked, setPicked] = useState<string | null>(null);

  useEffect(() => {
    let stale = false;
    setThread(undefined);
    setPicked(null);
    const read = () =>
      linksThread(ask.ref, ask.workspaceId)
        .then((found) => !stale && setThread(found))
        .catch(() => !stale && setThread(null));
    void read();
    // A link made or taken away while this is open redraws it.
    const stop = listen("links:changed", () => void read());
    return () => {
      stale = true;
      void stop.then((off) => off());
    };
  }, [ask.ref, ask.workspaceId]);

  const cards = useMemo(() => {
    const byRef = new Map<string, LinkCard>();
    if (thread) {
      byRef.set(thread.root.ref, thread.root);
      thread.nodes.forEach((node) => byRef.set(node.card.ref, node.card));
    }
    return byRef;
  }, [thread]);
  const path = useMemo(() => (thread && picked ? pathTo(thread, picked) : []), [thread, picked]);
  const onPath = useMemo(() => new Set(path), [path]);
  const talk = thread?.nodes.filter((node) => node.card.stage === "talk") ?? [];
  const stagesUsed = thread ? new Set([thread.root.stage, ...thread.nodes.map((node) => node.card.stage)]).size : 0;

  const open = (card: LinkCard) => {
    close();
    void openCard(card).catch((error) => pushErrorToast(String(error)));
  };
  const pickedCard = picked ? cards.get(picked) : undefined;

  return (
    <ApiModal
      icon={Waypoints}
      title={thread ? t("links.threadOf", { title: thread.root.title }) : t("links.title")}
      subtitle={
        thread
          ? thread.nodes.length === 0
            ? t("links.threadAlone")
            : t("links.threadSummary", { n: thread.nodes.length + 1, stages: stagesUsed })
          : undefined
      }
      width="max-w-6xl"
      onClose={close}
      toolbar={
        <button
          type="button"
          onClick={() => void copyLink(ask.ref, t("links.copied"))}
          title={t("links.copy")}
          aria-label={t("links.copy")}
          className="grid h-7 w-7 place-items-center rounded-md text-[var(--cf-text-muted)] outline-none hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)] focus-visible:shadow-[0_0_0_2px_var(--cf-accent-line)]"
        >
          <Link size={14} />
        </button>
      }
      footer={
        thread ? (
          <div className="flex w-full flex-wrap items-center gap-3">
            <span className="shrink-0 text-[11px] font-semibold text-[var(--cf-text-muted)]">{t("links.threadPath")}</span>
            <span className="min-w-0 flex-1 text-[12px] text-[var(--cf-text)]">
              {path.length > 1 ? path.map((ref) => cards.get(ref)?.title ?? ref).join("  →  ") : t("links.threadPick")}
            </span>
            {pickedCard && picked !== thread.root.ref && (
              <>
                <GhostButton onClick={() => useThreadViewStore.getState().show({ ref: pickedCard.ref, workspaceId: ask.workspaceId })}>{t("links.fromHere")}</GhostButton>
                <PrimaryButton onClick={() => open(pickedCard)}>{t("links.open")}</PrimaryButton>
              </>
            )}
          </div>
        ) : undefined
      }
    >
      {thread === undefined ? (
        <div className="grid grid-cols-6 gap-3" aria-hidden>
          {COLUMNS.map((stage) => (
            <Skeleton key={stage} className="h-24 w-full" />
          ))}
        </div>
      ) : thread === null ? (
        <p className="py-8 text-center text-[13px] text-[var(--cf-text-muted)]">{t("links.threadGone")}</p>
      ) : (
        <div className="flex flex-col gap-4">
          <div className="overflow-x-auto pb-1">
            <div className="grid min-w-[980px] grid-cols-6 gap-3">
              {COLUMNS.map((stage) => {
                const here: { card: LinkCard; node?: LinkThreadNode }[] = [
                  ...(thread.root.stage === stage ? [{ card: thread.root }] : []),
                  ...thread.nodes.filter((node) => node.card.stage === stage).map((node) => ({ card: node.card, node })),
                ];
                const lit = here.some(({ card }) => onPath.has(card.ref));
                return (
                  <section key={stage} aria-label={t(STAGE_LABEL[stage])} className="flex min-w-0 flex-col gap-2">
                    <div className={`flex items-center gap-1.5 border-b-2 px-0.5 pb-1 ${lit ? "border-[var(--cf-accent-line)]" : "border-[var(--cf-border)]"}`}>
                      <span className="flex-1 text-[11px] font-semibold text-[var(--cf-text)]">{t(STAGE_LABEL[stage])}</span>
                      <span className="text-[11px] tabular-nums text-[var(--cf-text-muted)]">{here.length}</span>
                    </div>
                    {here.map(({ card, node }) => (
                      <ThreadCard
                        key={card.ref}
                        card={card}
                        node={node}
                        root={card.ref === thread.root.ref}
                        picked={picked === card.ref}
                        onPath={onPath.has(card.ref)}
                        onPick={() => setPicked(picked === card.ref ? null : card.ref)}
                        onOpen={() => open(card)}
                      />
                    ))}
                    {here.length === 0 && (
                      <p className="rounded-lg border border-dashed border-[var(--cf-border-strong)] px-2.5 py-3 text-[11.5px] leading-snug text-[var(--cf-text-muted)]">{t("links.threadEmptyStage")}</p>
                    )}
                  </section>
                );
              })}
            </div>
          </div>
          {talk.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-semibold text-[var(--cf-text)]">{t(STAGE_LABEL.talk)}</span>
              {talk.map((node) => {
                const Icon = KIND_ICON[node.card.kind];
                return (
                  <button
                    key={node.card.ref}
                    type="button"
                    onClick={() => open(node.card)}
                    title={t(howKey({ rel: node.rel, via: node.via, origin: "auto", outgoing: false }))}
                    className="inline-flex h-[24px] max-w-[260px] items-center gap-1.5 rounded-full border border-[var(--cf-border)] bg-[var(--cf-surface)] pl-2 pr-2.5 text-[11.5px] text-[var(--cf-text)] outline-none hover:border-[var(--cf-accent-line)] hover:bg-[var(--cf-hover)] focus-visible:shadow-[0_0_0_2px_var(--cf-accent-line)]"
                  >
                    <Icon size={11} className="shrink-0 text-[var(--cf-text-muted)]" aria-hidden />
                    <span className="min-w-0 truncate">{titleOf(node.card, t)}</span>
                  </button>
                );
              })}
              <span className="text-[11px] text-[var(--cf-text-muted)]">{t("links.threadTalkNote")}</span>
            </div>
          )}
          {thread.truncated && <p className="text-[11.5px] text-[var(--cf-warning)]">{t("links.threadTruncated")}</p>}
        </div>
      )}
    </ApiModal>
  );
}

function ThreadCard({
  card,
  node,
  root,
  picked,
  onPath,
  onPick,
  onOpen,
}: {
  card: LinkCard;
  node?: LinkThreadNode;
  root: boolean;
  picked: boolean;
  onPath: boolean;
  onPick: () => void;
  onOpen: () => void;
}) {
  const t = useT();
  const Icon = KIND_ICON[card.kind];
  return (
    <button
      type="button"
      aria-pressed={picked}
      onClick={onPick}
      onDoubleClick={onOpen}
      className={`flex flex-col gap-1 rounded-lg border p-2.5 text-left outline-none transition-colors focus-visible:shadow-[0_0_0_2px_var(--cf-accent-line)] ${
        picked || root
          ? "border-[var(--cf-accent)] bg-[var(--cf-accent-soft)]"
          : onPath
            ? "border-[var(--cf-accent-line)] bg-[color-mix(in_oklab,var(--cf-accent)_6%,var(--cf-surface-raised))]"
            : "border-[var(--cf-border)] bg-[var(--cf-surface-raised)] hover:border-[var(--cf-accent-line)]"
      }`}
    >
      <span className="flex items-center gap-1.5 text-[10.5px] text-[var(--cf-text-muted)]">
        <Icon size={12} className="shrink-0" aria-hidden />
        <span className="min-w-0 flex-1 truncate">{t(KIND_LABEL[card.kind])}</span>
        {root && <span className="shrink-0 rounded-full bg-[var(--cf-accent)] px-1.5 text-[10px] leading-[16px] text-[var(--cf-on-accent)]">{t("links.here")}</span>}
      </span>
      <span className="break-words text-[12.5px] font-medium leading-snug text-[var(--cf-text)]">{titleOf(card, t)}</span>
      {card.state && <span className="self-start rounded-full bg-[var(--cf-hover)] px-1.5 text-[10px] leading-[16px] text-[var(--cf-text-muted)]">{card.state}</span>}
      {node && <span className="text-[11px] leading-snug text-[var(--cf-text-muted)]">{t(howKey({ rel: node.rel, via: node.via, origin: "manual", outgoing: false }))}</span>}
    </button>
  );
}
