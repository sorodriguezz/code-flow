/**
 * The consumer groups of a Kafka cluster (or of Event Hubs' Kafka endpoint): the list in the
 * explorer, one group with its members and its lag per partition, and the groups that read one
 * topic. All of it is reading — nothing here moves an offset or removes a group.
 *
 * What the broker did not say is shown as a dash and said in words, never as a zero: a lag of 0
 * means «caught up», and a consumer that cannot be seen is not one that is up to date.
 */
import { useState } from "react";
import { ChevronRight, Loader2, TrendingUp, UserX } from "lucide-react";
import { Tooltip } from "../common/Tooltip";
import { chipClass, rowClass } from "../common/recipes";
import { useT } from "../../state/languageStore";
import { GROUP_POLL_MS, LIST_POLL_MS, growthOf, isGrowing, lagText, ranges, readersOf, stateOf, totalLag, type Growth, type LagHistory } from "../../lib/messaging/lag";
import type { ConsumerGroupsState } from "./useConsumerGroups";
import type { MessagingConsumerGroup, MessagingKind, MessagingPartitionLag } from "../../lib/tauri/messagingCommands";

const headClass = "border-b border-[var(--cf-border)] text-left text-[11px] uppercase tracking-[0.06em] text-[var(--cf-text-faint)]";
const linkClass = "min-w-0 truncate rounded-[4px] text-left font-mono text-[var(--cf-text)] underline decoration-[var(--cf-border)] underline-offset-2 outline-none hover:text-[var(--cf-accent)] focus-visible:shadow-[0_0_0_2px_var(--cf-accent)]";

function StateChip({ state }: { state: string }) {
  const t = useT();
  const said = stateOf(state);
  return <span className={chipClass(said.tone)}>{said.label ? t(said.label) : said.raw}</span>;
}

function membersText(t: ReturnType<typeof useT>, group: MessagingConsumerGroup): string {
  return group.members === null ? t("messaging.groups.membersUnknown") : t("messaging.groups.membersN", { n: group.members.length });
}

/** «Creciendo»: the lag was bigger in this reading than in the one before. */
function GrowingMark({ growth, compact = false }: { growth: Growth; compact?: boolean }) {
  const t = useT();
  const hint = t("messaging.groups.growingHint", { n: growth.by.toLocaleString(), s: growth.seconds });
  return (
    <Tooltip label={hint}>
      {compact ? (
        <span className="inline-flex shrink-0 text-[var(--cf-warning)]" role="img" aria-label={`${t("messaging.groups.growing")}. ${hint}`}>
          <TrendingUp size={12} />
        </span>
      ) : (
        <span className={chipClass("warn")}>
          <TrendingUp size={11} />
          {t("messaging.groups.growing")}
        </span>
      )}
    </Tooltip>
  );
}

function UnreadMark() {
  const t = useT();
  return (
    <Tooltip label={t("messaging.groups.unreadHint")}>
      <span className="inline-flex shrink-0 text-[var(--cf-danger)]" role="img" aria-label={t("messaging.groups.unread")}>
        <UserX size={12} />
      </span>
    </Tooltip>
  );
}

function Notes({ state, kind }: { state: ConsumerGroupsState; kind: MessagingKind }) {
  const t = useT();
  return (
    <>
      {kind === "eventhubs" && <p className="max-w-2xl text-[12px] text-[var(--cf-text-muted)]">{t("messaging.groups.eventHubsNote")}</p>}
      {state.reading?.notes.map((note) => (
        <p key={note} className="max-w-2xl text-[12px] text-[var(--cf-warning)]">
          {note}
        </p>
      ))}
    </>
  );
}

function Reading({ state }: { state: ConsumerGroupsState }) {
  const t = useT();
  if (state.reading !== null || state.error) return null;
  return (
    <p className="flex items-center gap-2 text-[12px] text-[var(--cf-text-muted)]">
      <Loader2 size={12} className="animate-spin" />
      {t("messaging.reading")}
    </p>
  );
}

function Footer({ state, every }: { state: ConsumerGroupsState; every: number }) {
  const t = useT();
  return (
    <p className="shrink-0 border-t border-[var(--cf-border)] px-4 py-1.5 text-[11px] text-[var(--cf-text-faint)]">
      {t("messaging.groups.readOnly")} {t("messaging.groups.auto", { s: every / 1000 })}
      {state.reading && ` ${t("messaging.groups.readAt", { time: new Date(state.reading.readAt).toLocaleTimeString() })}`}
    </p>
  );
}

// ------------------------------------------------------------------------------------- Explorer

/** The groups, as rows of the explorer: the ones nobody reads first, as the backend sorts them. */
export function GroupRows({ groups, history, selected, onPick }: { groups: MessagingConsumerGroup[]; history: LagHistory; selected: string; onPick: (name: string) => void }) {
  return (
    <>
      {groups.map((group) => {
        const growth = growthOf(history, group.name);
        return (
          <button key={group.name} type="button" className={rowClass(group.name === selected, "h-[30px] shrink-0")} onClick={() => onPick(group.name)}>
            {group.unread && <UnreadMark />}
            <span className="min-w-0 flex-1 truncate font-mono text-[12px]">{group.name}</span>
            {growth && isGrowing(growth) && <GrowingMark growth={growth} compact />}
            <span className={`shrink-0 font-mono text-[11px] ${group.unread ? "text-[var(--cf-danger)]" : (group.lag ?? 0) > 0 ? "text-[var(--cf-warning)]" : "text-[var(--cf-text-muted)]"}`}>{lagText(group.lag)}</span>
          </button>
        );
      })}
    </>
  );
}

// ------------------------------------------------------------------------------------- Overview

/** The cluster's groups in a few numbers, with what could not be read, before one is picked. */
export function GroupsOverview({ state, kind }: { state: ConsumerGroupsState; kind: MessagingKind }) {
  const t = useT();
  const groups = state.reading?.groups ?? [];
  const total = totalLag(groups);
  const unread = groups.filter((group) => group.unread).length;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-5" data-testid="messaging-groups-overview">
        <Reading state={state} />
        {state.error && <p className="max-w-2xl whitespace-pre-wrap text-[12px] text-[var(--cf-danger)]">{state.error}</p>}
        {state.reading && (
          <dl className="flex flex-wrap gap-x-6 gap-y-2 text-[12px]">
            <div>
              <dt className="text-[11px] uppercase tracking-[0.06em] text-[var(--cf-text-faint)]">{t("messaging.groups.title")}</dt>
              <dd className="font-mono text-[var(--cf-text)]">{groups.length.toLocaleString()}</dd>
            </div>
            <div>
              <dt className="text-[11px] uppercase tracking-[0.06em] text-[var(--cf-text-faint)]">{t("messaging.groups.totalLag")}</dt>
              <dd className="font-mono text-[var(--cf-text)]">
                {lagText(total.lag)}
                {total.partial && total.lag !== null && " +"}
              </dd>
            </div>
            <div>
              <dt className="text-[11px] uppercase tracking-[0.06em] text-[var(--cf-text-faint)]">{t("messaging.groups.unread")}</dt>
              <dd className={`font-mono ${unread > 0 ? "text-[var(--cf-danger)]" : "text-[var(--cf-text)]"}`}>{unread}</dd>
            </div>
          </dl>
        )}
        {state.reading && total.partial && groups.length > 0 && <p className="max-w-2xl text-[12px] text-[var(--cf-text-muted)]">{t("messaging.groups.lagPartial")}</p>}
        <Notes state={state} kind={kind} />
        {state.reading && <p className="text-[12px] text-[var(--cf-text-muted)]">{groups.length === 0 ? t("messaging.groups.none") : t("messaging.groups.pick")}</p>}
      </div>
      <Footer state={state} every={LIST_POLL_MS} />
    </div>
  );
}

// ------------------------------------------------------------------------------------ One group

function PartitionRows({ topic, partitions, growth }: { topic: string; partitions: MessagingPartitionLag[]; growth: Growth | null }) {
  const t = useT();
  return (
    <>
      {partitions.map((row) => (
        <tr key={row.partition} className="border-b border-[var(--cf-border)]">
          <td className="py-1 pr-3 font-mono text-[var(--cf-text)]">{row.partition}</td>
          <td className="py-1 pr-3 text-right font-mono text-[var(--cf-text-muted)]">{row.committed === null ? <span className="font-sans text-[var(--cf-text-faint)]">{t("messaging.groups.notCommitted")}</span> : row.committed.toLocaleString()}</td>
          <td className="py-1 pr-3 text-right font-mono text-[var(--cf-text-muted)]">{row.latest === null ? <span className="font-sans text-[var(--cf-text-faint)]">{t("messaging.groups.latestUnknown")}</span> : row.latest.toLocaleString()}</td>
          <td className={`py-1 pr-3 text-right font-mono ${(row.lag ?? 0) > 0 ? "text-[var(--cf-warning)]" : "text-[var(--cf-text-muted)]"}`}>
            <span className="inline-flex items-center justify-end gap-1.5">
              {growth && isGrowing(growth, topic, row.partition) && <GrowingMark growth={growth} compact />}
              {lagText(row.lag)}
            </span>
          </td>
          <td className="py-1 font-mono text-[var(--cf-text-muted)]">{row.member ?? <span className="font-sans text-[var(--cf-text-faint)]">{t("messaging.groups.noReader")}</span>}</td>
        </tr>
      ))}
    </>
  );
}

function PartitionHead() {
  const t = useT();
  return (
    <thead>
      <tr className={headClass}>
        <th className="py-1.5 pr-3 font-semibold">{t("messaging.groups.partition")}</th>
        <th className="py-1.5 pr-3 text-right font-semibold">{t("messaging.groups.committed")}</th>
        <th className="py-1.5 pr-3 text-right font-semibold">{t("messaging.groups.latest")}</th>
        <th className="py-1.5 pr-3 text-right font-semibold">{t("messaging.groups.lag")}</th>
        <th className="py-1.5 font-semibold">{t("messaging.groups.reader")}</th>
      </tr>
    </thead>
  );
}

/** One group: who forms it, and per topic and partition how far behind it is. */
export function GroupDetail({ group, state, onOpenTopic }: { group: MessagingConsumerGroup; state: ConsumerGroupsState; onOpenTopic: (topic: string) => void }) {
  const t = useT();
  const growth = growthOf(state.history, group.name);
  const gone = group.state === "Dead" && group.topics.length === 0 && (group.members?.length ?? 0) === 0;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-4" data-testid="messaging-group">
        {group.unread && (
          <p className="flex max-w-2xl items-start gap-2 rounded-md border border-[color-mix(in_oklab,var(--cf-danger)_40%,transparent)] px-2.5 py-1.5 text-[12px] text-[var(--cf-danger)]" role="status">
            <UserX size={13} className="mt-0.5 shrink-0" />
            {t("messaging.groups.unreadHint")}
          </p>
        )}
        {gone && <p className="max-w-2xl text-[12px] text-[var(--cf-text-muted)]">{t("messaging.groups.gone")}</p>}
        {group.problem && <p className="max-w-2xl whitespace-pre-wrap text-[12px] text-[var(--cf-warning)]">{group.problem}</p>}
        {group.lagPartial && group.topics.length > 0 && <p className="max-w-2xl text-[12px] text-[var(--cf-text-muted)]">{t("messaging.groups.lagPartial")}</p>}

        <section className="flex flex-col gap-3" aria-label={t("messaging.topics")}>
          <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--cf-text-faint)]">{t("messaging.topics")}</h3>
          {group.topics.length === 0 && !gone && <p className="text-[12px] text-[var(--cf-text-muted)]">{t("messaging.groups.noOffsets")}</p>}
          {group.topics.map((topic) => (
            <div key={topic.name} className="flex flex-col gap-1">
              <div className="flex items-center gap-2 text-[12px]">
                <Tooltip label={t("messaging.groups.openTopic")}>
                  <button type="button" className={linkClass} onClick={() => onOpenTopic(topic.name)}>
                    {topic.name}
                  </button>
                </Tooltip>
                <span className={chipClass((topic.lag ?? 0) > 0 ? "warn" : "neutral")}>
                  {t("messaging.groups.lag")} {lagText(topic.lag)}
                </span>
                {growth && isGrowing(growth, topic.name) && <GrowingMark growth={growth} compact />}
              </div>
              <table className="w-full border-collapse text-[12px]">
                <PartitionHead />
                <tbody>
                  <PartitionRows topic={topic.name} partitions={topic.partitions} growth={growth} />
                </tbody>
              </table>
            </div>
          ))}
        </section>

        <section className="flex flex-col gap-2" aria-label={t("messaging.groups.members")}>
          <h3 className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--cf-text-faint)]">
            {t("messaging.groups.members")}
            {group.assignor && <span className="ml-2 font-normal normal-case tracking-normal">· {t("messaging.groups.assignor", { name: group.assignor })}</span>}
          </h3>
          {group.members === null && <p className="text-[12px] text-[var(--cf-text-muted)]">{t("messaging.groups.membersUnknownHint")}</p>}
          {group.members?.length === 0 && <p className="text-[12px] text-[var(--cf-text-muted)]">{t("messaging.groups.noMembers")}</p>}
          {group.members !== null && group.members.length > 0 && (
            <table className="w-full border-collapse text-[12px]">
              <thead>
                <tr className={headClass}>
                  <th className="py-1.5 pr-3 font-semibold">{t("messaging.groups.clientId")}</th>
                  <th className="py-1.5 pr-3 font-semibold">{t("messaging.groups.host")}</th>
                  <th className="py-1.5 pr-3 font-semibold">{t("messaging.groups.memberId")}</th>
                  <th className="py-1.5 font-semibold">{t("messaging.groups.assigned")}</th>
                </tr>
              </thead>
              <tbody>
                {group.members.map((member) => (
                  <tr key={member.id} className="border-b border-[var(--cf-border)] align-top">
                    <td className="py-1 pr-3 font-mono text-[var(--cf-text)]">{member.clientId || "—"}</td>
                    <td className="py-1 pr-3 font-mono text-[var(--cf-text-muted)]">{member.host || "—"}</td>
                    <td className="break-all py-1 pr-3 font-mono text-[11px] text-[var(--cf-text-faint)]">{member.instanceId ? `${member.instanceId} · ${member.id}` : member.id}</td>
                    <td className="py-1 font-mono text-[var(--cf-text-muted)]">
                      {member.assigned.length === 0 ? (
                        <span className="font-sans text-[var(--cf-text-faint)]">{group.protocolType === "consumer" ? t("messaging.groups.nothingAssigned") : t("messaging.groups.assignmentUnread")}</span>
                      ) : (
                        member.assigned.map((assigned) => (
                          <div key={assigned.topic}>
                            {assigned.topic} [{ranges(assigned.partitions)}]
                          </div>
                        ))
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
      <Footer state={state} every={GROUP_POLL_MS} />
    </div>
  );
}

/** The chips of a group's toolbar: its state, its members, its lag and what stands out. */
export function GroupChips({ group, history }: { group: MessagingConsumerGroup; history: LagHistory }) {
  const t = useT();
  const growth = growthOf(history, group.name);
  return (
    <>
      <StateChip state={group.state} />
      <span className={chipClass("neutral")}>{membersText(t, group)}</span>
      <span className={chipClass((group.lag ?? 0) > 0 ? "warn" : "neutral")}>
        {t("messaging.groups.lag")} {lagText(group.lag)}
        {group.lagPartial && group.lag !== null && " +"}
      </span>
      {group.unread && (
        <span className={chipClass("bad")}>
          <UserX size={11} />
          {t("messaging.groups.unread")}
        </span>
      )}
      {growth && isGrowing(growth) && <GrowingMark growth={growth} />}
    </>
  );
}

// ---------------------------------------------------------------------------- A topic's readers

/** The groups that read one topic, each with its lag on it; a row opens to its partitions. */
export function TopicReaders({ topic, state, kind, onOpenGroup }: { topic: string; state: ConsumerGroupsState; kind: MessagingKind; onOpenGroup: (name: string) => void }) {
  const t = useT();
  const [open, setOpen] = useState<Set<string>>(new Set());
  const readers = readersOf(state.reading?.groups ?? [], topic);
  const toggle = (name: string) =>
    setOpen((had) => {
      const next = new Set(had);
      if (!next.delete(name)) next.add(name);
      return next;
    });
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4" data-testid="messaging-consumers">
        <Reading state={state} />
        {state.error && <p className="max-w-2xl whitespace-pre-wrap text-[12px] text-[var(--cf-danger)]">{state.error}</p>}
        {state.reading && readers.length === 0 && <p className="text-[12px] text-[var(--cf-text-muted)]">{t("messaging.groups.readersNone")}</p>}
        {readers.length > 0 && (
          <table className="w-full border-collapse text-[12px]">
            <thead>
              <tr className={headClass}>
                <th className="py-1.5 pr-3 font-semibold">{t("messaging.groups.group")}</th>
                <th className="py-1.5 pr-3 font-semibold">{t("messaging.groups.state")}</th>
                <th className="py-1.5 pr-3 font-semibold">{t("messaging.groups.members")}</th>
                <th className="py-1.5 text-right font-semibold">{t("messaging.groups.lagHere")}</th>
              </tr>
            </thead>
            <tbody>
              {readers.map(({ group, lag, partitions }) => {
                const growth = growthOf(state.history, group.name);
                const shown = open.has(group.name);
                return [
                  <tr key={group.name} className="border-b border-[var(--cf-border)]">
                    <td className="py-1.5 pr-3">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <button
                          type="button"
                          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-[4px] text-[var(--cf-text-muted)] outline-none hover:bg-[var(--cf-hover)] focus-visible:shadow-[0_0_0_2px_var(--cf-accent)]"
                          aria-expanded={shown}
                          aria-label={t("messaging.groups.showPartitions", { name: group.name })}
                          onClick={() => toggle(group.name)}
                        >
                          <ChevronRight size={13} className={`transition-transform duration-100 ${shown ? "rotate-90" : ""}`} />
                        </button>
                        {group.unread && <UnreadMark />}
                        <Tooltip label={t("messaging.groups.openGroup")}>
                          <button type="button" className={linkClass} onClick={() => onOpenGroup(group.name)}>
                            {group.name}
                          </button>
                        </Tooltip>
                      </span>
                    </td>
                    <td className="py-1.5 pr-3">
                      <StateChip state={group.state} />
                    </td>
                    <td className="py-1.5 pr-3 text-[var(--cf-text-muted)]">{membersText(t, group)}</td>
                    <td className={`py-1.5 text-right font-mono ${group.unread ? "text-[var(--cf-danger)]" : (lag ?? 0) > 0 ? "text-[var(--cf-warning)]" : "text-[var(--cf-text-muted)]"}`}>
                      <span className="inline-flex items-center justify-end gap-1.5">
                        {growth && isGrowing(growth, topic) && <GrowingMark growth={growth} compact />}
                        {lagText(lag)}
                      </span>
                    </td>
                  </tr>,
                  shown && (
                    <tr key={`${group.name}-partitions`}>
                      <td colSpan={4} className="pb-3 pl-7 pt-1">
                        <table className="w-full border-collapse text-[12px]">
                          <PartitionHead />
                          <tbody>
                            <PartitionRows topic={topic} partitions={partitions} growth={growth} />
                          </tbody>
                        </table>
                      </td>
                    </tr>
                  ),
                ];
              })}
            </tbody>
          </table>
        )}
        <Notes state={state} kind={kind} />
      </div>
      <Footer state={state} every={LIST_POLL_MS} />
    </div>
  );
}
