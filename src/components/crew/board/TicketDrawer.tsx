/**
 * A ticket of the board's «Entrada» column, opened: what it says, before deciding to take it.
 *
 * The inbox only showed a ticket's type, number and title, and could only be dragged — so whether a
 * ticket was worth taking had to be read in Azure or Jira (2026-11-30). And a ticket taken came in
 * as a title alone, so the card, and the agents reading the board, never had its description.
 * `importTicket` here brings the description and the acceptance criteria along.
 */
import { useEffect, useState } from "react";
import { ArrowRight, ExternalLink, Loader2, X } from "lucide-react";
import { LoadingDots } from "../../common/BouncingDots";
import { Markdown } from "../../common/Markdown";
import { openExternalUrl } from "../../../lib/tauri/commands";
import { ticketsDetail, type Ticket, type TicketDetail } from "../../../lib/tauri/ticketCommands";
import { ticketUid } from "../../../lib/tickets/ticketKeys";
import { htmlToText, splitCriteriaHtml } from "../../../lib/workItemHtml";
import { useBacklogStore } from "../../../state/backlogStore";
import { useTicketStore } from "../../../state/ticketStore";
import type { BacklogKind, BacklogStatus } from "../../../types/crew";
import { Btn, Chip, Drawer, IconBtn } from "../kit/ui";
import { useCrewStore, useL } from "../state";
import { RelatedChips } from "../../links/RelatedChips";

/** Details already read, so opening a ticket twice, or taking it after reading it, asks once. */
const details = new Map<string, TicketDetail>();

async function detailOf(ticket: Ticket): Promise<TicketDetail | null> {
  const uid = ticketUid(ticket);
  const known = details.get(uid);
  if (known) return known;
  try {
    const read = await ticketsDetail(ticket);
    details.set(uid, read);
    return read;
  } catch {
    return null;
  }
}

/**
 * Takes ticket `uid` onto the board in column `status`, with its description and acceptance
 * criteria. A ticket whose detail cannot be read still comes in, by its title — as it always did.
 */
export async function importTicket(uid: string, status: BacklogStatus): Promise<void> {
  const ticket = useTicketStore.getState().tickets.find((t) => ticketUid(t) === uid);
  if (!ticket) return;
  const kind: BacklogKind = /bug|defect|incid/i.test(ticket.work_item_type) ? "bug" : /story|historia|feature|epic/i.test(ticket.work_item_type) ? "story" : "task";
  const detail = await detailOf(ticket);
  const body = detail ? htmlToText(detail.description_html).trim() : "";
  const [card] = await useBacklogStore.getState().importTickets([
    { provider: ticket.provider, uid, key: ticket.key || `#${ticket.id}`, url: ticket.url, title: ticket.title, kind, body },
  ]);
  if (!card) return;
  const criteria = detail ? splitCriteriaHtml(detail.acceptance_criteria_html).map((text) => text.trim()).filter(Boolean) : [];
  if (criteria.length > 0 && card.criteria.length === 0) {
    await useBacklogStore.getState().save({ ...card, criteria: criteria.map((text) => ({ id: crypto.randomUUID(), text, done: false })) });
  }
  if (status !== "backlog") await useBacklogStore.getState().move(card.id, status, card.rank);
}

export function TicketDrawer({ uid }: { uid: string }) {
  const l = useL();
  const crew = useCrewStore();
  const ticket = useTicketStore((s) => s.tickets.find((t) => ticketUid(t) === uid));
  const taken = useBacklogStore((s) => s.items.some((item) => item.ticket?.uid === uid));
  const [detail, setDetail] = useState<TicketDetail | null | undefined>(undefined);
  const [taking, setTaking] = useState(false);

  useEffect(() => {
    if (!ticket) return;
    let live = true;
    setDetail(undefined);
    void detailOf(ticket).then((read) => {
      if (live) setDetail(read);
    });
    return () => {
      live = false;
    };
  }, [ticket]);

  if (!ticket) return null;
  const close = () => crew.close();
  const description = detail ? htmlToText(detail.description_html).trim() : "";
  const criteria = detail ? htmlToText(detail.acceptance_criteria_html).trim() : "";
  const facts = [
    ticket.state && [l("Estado", "State"), ticket.state],
    ticket.sprint && [l("Sprint", "Sprint"), ticket.sprint],
    ticket.priority && [l("Prioridad", "Priority"), ticket.priority],
    ticket.assigned_to && [l("Asignado a", "Assigned to"), ticket.assigned_to],
    ticket.project && [l("Proyecto", "Project"), ticket.project],
  ].filter(Boolean) as [string, string][];

  const take = async () => {
    setTaking(true);
    await importTicket(uid, "backlog");
    setTaking(false);
    close();
  };

  return (
    <Drawer onClose={close} width={520} label="ticket">
      <header className="flex flex-col gap-3 border-b border-[var(--cf-border)] px-5 pb-4 pt-4">
        <div className="flex items-center gap-2">
          <Chip tone={/bug/i.test(ticket.work_item_type) ? "bad" : "violet"}>{ticket.work_item_type || "Ticket"}</Chip>
          <span className="font-mono text-[11.5px] text-[var(--cf-text-muted)]">{ticket.key || `#${ticket.id}`}</span>
          <span className="flex-1" />
          {ticket.url && <IconBtn title={l("Abrir en el tablero original", "Open in the original board")} icon={ExternalLink} onClick={() => void openExternalUrl(ticket.url)} />}
          <IconBtn title={l("Cerrar (Esc)", "Close (Esc)")} icon={X} onClick={close} />
        </div>
        <h2 className="m-0 select-text text-[17px] font-semibold leading-snug">{ticket.title}</h2>
        {facts.length > 0 && (
          <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12px]">
            {facts.map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-[var(--cf-text-muted)]">{label}</dt>
                <dd className="m-0 min-w-0 select-text truncate">{value}</dd>
              </div>
            ))}
          </dl>
        )}
        <div className="flex items-center gap-2">
          {taken ? (
            <span className="text-[12px] text-[var(--cf-text-muted)]">{l("Ya está en el tablero.", "It is on the board already.")}</span>
          ) : (
            <Btn small kind="primary" icon={taking ? Loader2 : ArrowRight} disabled={taking} onClick={() => void take()} title={l("Lo agrega a Pendientes con su descripción y criterios", "Adds it to the backlog with its description and criteria")}>
              {l("Pasar a Pendientes", "Move to backlog")}
            </Btn>
          )}
        </div>
        {/* «Hilo»: its branch and pull request, the story it was published from, what was linked. */}
        <RelatedChips target={`ticket:${uid}`} hint={{ title: [ticket.key, ticket.title].filter(Boolean).join(" · "), url: ticket.url ?? "" }} />
      </header>
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
        {detail === undefined ? (
          <p className="flex items-center gap-2 text-[12.5px] text-[var(--cf-text-muted)]">
            <LoadingDots />
            {l("Leyendo el ticket…", "Reading the ticket…")}
          </p>
        ) : detail === null ? (
          <p className="text-[12.5px] text-[var(--cf-text-muted)]">{l("No se pudo leer el contenido del ticket. Ábrelo en el tablero original.", "The ticket's content could not be read. Open it in the original board.")}</p>
        ) : (
          <>
            <section>
              <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--cf-text-muted)]">{l("Descripción", "Description")}</h3>
              {description ? <Markdown source={description} className="cf-markdown-preview select-text text-[13px]" /> : <p className="text-[12.5px] text-[var(--cf-text-faint)]">{l("Sin descripción.", "No description.")}</p>}
            </section>
            {criteria && (
              <section>
                <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--cf-text-muted)]">{l("Criterios de aceptación", "Acceptance criteria")}</h3>
                <Markdown source={criteria} className="cf-markdown-preview select-text text-[13px]" />
              </section>
            )}
            {detail.comments.length > 0 && (
              <section>
                <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--cf-text-muted)]">{l(`Comentarios (${detail.comments.length})`, `Comments (${detail.comments.length})`)}</h3>
                <ul className="m-0 list-none space-y-3 p-0">
                  {detail.comments.map((comment, index) => (
                    <li key={index} className="rounded-[10px] border border-[var(--cf-border)] p-2.5">
                      <p className="m-0 mb-1 text-[11.5px] text-[var(--cf-text-muted)]">
                        {comment.author}
                        {comment.created_at && ` · ${new Date(comment.created_at).toLocaleString()}`}
                      </p>
                      <Markdown source={htmlToText(comment.body_html)} className="cf-markdown-preview select-text text-[12.5px]" />
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </div>
    </Drawer>
  );
}
