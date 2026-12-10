/**
 * «Mensajería»: the third half of the API app. A broker's topics, queues or streams on the left;
 * the messages of the chosen one, read without taking them, and who consumes it on the right. A
 * Kafka cluster's explorer also lists its consumer groups, each with its members and its lag.
 *
 * It owns no state beyond what is on screen: a broker's contents change by the second, so every
 * list is read when asked for and again with «Actualizar», never kept.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Eraser, Loader2, Pencil, Plus, RadioTower, RefreshCw, Send, Skull, Trash2, Undo2, Users } from "lucide-react";
import { ConnectionDialog } from "./ConnectionDialog";
import { GroupChips, GroupDetail, GroupRows, GroupsOverview, TopicReaders } from "./ConsumerGroups";
import { useConsumerGroups } from "./useConsumerGroups";
import { PublishDialog } from "./PublishDialog";
import { Button, iconButtonClass } from "../common/Button";
import { EmptyState } from "../common/EmptyState";
import { Segmented } from "../common/Segmented";
import { Select } from "../common/Select";
import { Tooltip } from "../common/Tooltip";
import { chipClass, fieldClass, rowClass, sectionLabelClass, toolbarClass } from "../common/recipes";
import { useT } from "../../state/languageStore";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { useLayoutStore } from "../../state/layoutStore";
import { ResizeHandle } from "../common/ResizeHandle";
import { CollapsedPanelBar, useCollapsiblePanel } from "../common/CollapsedPanelBar";
import { confirmAction } from "../../state/confirmStore";
import { DataPartSwitch } from "../db/DataPartSwitch";
import { pushErrorToast, pushSuccessToast } from "../../state/toastStore";
import { narrowGroups } from "../../lib/messaging/lag";
import { CAPABILITIES, KIND_LABEL, addressOf, bytes, narrow, originOf, pretty, preview, resend, waitingDead } from "../../lib/messaging/model";
import {
  messagingDeleteConnection,
  messagingGetOverview,
  messagingListChannels,
  messagingListConnections,
  messagingListGroups,
  messagingListMessages,
  messagingPurgeChannel,
  type MessagingChannel,
  type MessagingConnection,
  type MessagingGroup,
  type MessagingMessage,
  type MessagingOutgoing,
  type MessagingOverview,
} from "../../lib/tauri/messagingCommands";

type Tab = "messages" | "consumers";
/** What a Kafka cluster's explorer lists: its topics or its consumer groups. */
type Part = "channels" | "groups";
type Dialog = { kind: "connection"; existing: MessagingConnection | null } | { kind: "publish"; initial: MessagingOutgoing; resend: boolean } | null;

const EXPLORER_WIDTH_MIN = 220;
const EXPLORER_WIDTH_MAX = 520;
const LIMITS = [20, 50, 100, 200];
const BLANK: MessagingOutgoing = { channel: "", exchange: "", partition: null, key: "", body: "", headers: [] };

function count(value: number | null): string {
  return value === null ? "—" : value.toLocaleString();
}

export function MessagingView() {
  const t = useT();
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const explorerWidth = useLayoutStore((s) => s.sizes.dbSidebarWidth);
  const fold = useCollapsiblePanel("dbSidebarWidth");
  const setSize = useLayoutStore((s) => s.setSize);
  const commitSize = useLayoutStore((s) => s.commitSize);
  const [connections, setConnections] = useState<MessagingConnection[]>([]);
  const [connectionId, setConnectionId] = useState("");
  const connection = connections.find((c) => c.id === connectionId) ?? null;
  const can = connection ? CAPABILITIES[connection.kind] : null;

  const [overview, setOverview] = useState<MessagingOverview | null>(null);
  const [channels, setChannels] = useState<MessagingChannel[] | null>(null);
  const [brokerError, setBrokerError] = useState("");
  const [query, setQuery] = useState("");
  const [onlyDead, setOnlyDead] = useState(false);
  const [channelName, setChannelName] = useState("");
  const channel = channels?.find((c) => c.name === channelName) ?? null;

  const [tab, setTab] = useState<Tab>("messages");
  const [from, setFrom] = useState("latest");
  const [partition, setPartition] = useState("");
  const [limit, setLimit] = useState(50);
  const [messages, setMessages] = useState<MessagingMessage[] | null>(null);
  const [messagesError, setMessagesError] = useState("");
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [picked, setPicked] = useState(0);
  const [groups, setGroups] = useState<MessagingGroup[] | null>(null);
  const [groupsError, setGroupsError] = useState("");
  const [dialog, setDialog] = useState<Dialog>(null);

  // ---- A Kafka cluster's consumer groups: read only while one of their views is on screen
  const [part, setPart] = useState<Part>("channels");
  const [groupName, setGroupName] = useState("");
  const [groupQuery, setGroupQuery] = useState("");
  const cluster = Boolean(can?.cluster);
  const showingGroups = cluster && part === "groups";
  const consumers = useConsumerGroups(cluster ? connectionId : "", showingGroups || (cluster && Boolean(channel) && tab === "consumers"), showingGroups ? groupName : "");
  const group = consumers.reading?.groups.find((candidate) => candidate.name === groupName) ?? null;
  const shownGroups = useMemo(() => narrowGroups(consumers.reading?.groups ?? [], groupQuery), [consumers.reading, groupQuery]);

  // ---- Connections
  const loadConnections = useCallback(async () => {
    if (!workspaceId) {
      setConnections([]);
      return;
    }
    const list = await messagingListConnections(workspaceId).catch(() => []);
    setConnections(list);
    setConnectionId((current) => (list.some((c) => c.id === current) ? current : (list[0]?.id ?? "")));
  }, [workspaceId]);
  useEffect(() => {
    void loadConnections();
  }, [loadConnections]);

  // ---- The broker: what it is and what it holds
  const loadBroker = useCallback(async (id: string) => {
    setOverview(null);
    setChannels(null);
    setBrokerError("");
    if (!id) return;
    const [about, list] = await Promise.allSettled([messagingGetOverview(id), messagingListChannels(id)]);
    if (about.status === "fulfilled") setOverview(about.value);
    if (list.status === "fulfilled") setChannels(list.value);
    else {
      setChannels([]);
      setBrokerError(String(list.reason));
    }
  }, []);
  useEffect(() => {
    setChannelName("");
    setQuery("");
    setOnlyDead(false);
    setPart("channels");
    setGroupName("");
    setGroupQuery("");
    void loadBroker(connectionId);
  }, [connectionId, loadBroker]);

  // ---- The channel: its messages and who consumes it
  const loadMessages = useCallback(async () => {
    if (!connectionId || !channelName) return;
    setLoadingMessages(true);
    setMessagesError("");
    try {
      const list = await messagingListMessages(connectionId, channelName, partition === "" ? null : Number(partition), from, limit);
      setMessages(list);
      setPicked(0);
    } catch (e) {
      setMessages([]);
      setMessagesError(String(e));
    } finally {
      setLoadingMessages(false);
    }
  }, [connectionId, channelName, partition, from, limit]);
  const loadGroups = useCallback(async () => {
    if (!connectionId || !channelName) return;
    setGroups(null);
    setGroupsError("");
    try {
      setGroups(await messagingListGroups(connectionId, channelName));
    } catch (e) {
      setGroups([]);
      setGroupsError(String(e));
    }
  }, [connectionId, channelName]);

  useEffect(() => {
    setMessages(null);
    setGroups(null);
    setPartition("");
    setTab("messages");
  }, [connectionId, channelName]);
  useEffect(() => {
    if (tab === "messages") void loadMessages();
    // A Kafka topic's consumers come from the cluster's groups, which read themselves.
    else if (!cluster) void loadGroups();
  }, [tab, cluster, loadMessages, loadGroups]);

  const shown = useMemo(() => narrow(channels ?? [], query, onlyDead), [channels, query, onlyDead]);
  const dead = useMemo(() => waitingDead(channels ?? []), [channels]);
  const message = messages?.[picked] ?? null;
  const body = useMemo(() => (message && !message.binary ? pretty(message.body) : null), [message]);

  const removeConnection = async (target: MessagingConnection) => {
    if (!(await confirmAction(t("messaging.conn.deleteConfirm", { name: target.name })))) return;
    try {
      await messagingDeleteConnection(target.id);
      await loadConnections();
    } catch (e) {
      pushErrorToast(String(e));
    }
  };
  const purge = async () => {
    if (!connection || !channel) return;
    if (!(await confirmAction(t("messaging.purgeConfirm", { name: channel.name, n: count(channel.messages) })))) return;
    try {
      await messagingPurgeChannel(connection.id, channel.name);
      pushSuccessToast(t("messaging.purged", { name: channel.name }));
      void loadBroker(connection.id);
      void loadMessages();
    } catch (e) {
      pushErrorToast(String(e));
    }
  };
  const openResend = () => {
    if (!message || !channel || !channels) return;
    // Out of a dead-letter channel, back to where it most likely came from; otherwise the same channel.
    const target = channel.deadLetter ? (originOf(channel.name, channels) ?? "") : channel.name;
    setDialog({ kind: "publish", initial: resend(message, target), resend: true });
  };

  if (!workspaceId) return <EmptyState icon={RadioTower} title={t("messaging.noWorkspace")} />;

  const explorerBar = fold.collapsed ? <CollapsedPanelBar label={t("db.explorer")} title={t("db.explorerExpand")} onExpand={fold.expand} /> : null;

  return (
    <div className="flex min-w-0 flex-1 overflow-hidden" data-tour="messaging">
      {/* ---------------------------------------------------------------- Explorer */}
      {explorerBar}
      <aside style={{ width: explorerWidth }} className={`${fold.collapsed ? "hidden" : "flex"} shrink-0 flex-col border-r border-[var(--cf-border)] bg-[var(--cf-surface)]`}>
        <DataPartSwitch />
        <div className={`${sectionLabelClass} justify-between pr-2`}>
          {t("messaging.connections")}
          <Tooltip label={t("messaging.conn.new")}>
            <button type="button" className={iconButtonClass({ size: "sm" })} aria-label={t("messaging.conn.new")} onClick={() => setDialog({ kind: "connection", existing: null })}>
              <Plus size={13} />
            </button>
          </Tooltip>
        </div>
        <div className="flex max-h-[32%] flex-col gap-px overflow-y-auto px-1.5">
          {connections.length === 0 && <p className="px-2 py-1 text-[12px] text-[var(--cf-text-muted)]">{t("messaging.noConnections")}</p>}
          {connections.map((c) => (
            <div key={c.id} className="group relative">
              <button type="button" className={rowClass(c.id === connectionId, "h-10 pr-14")} onClick={() => setConnectionId(c.id)}>
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-[12.5px]">{c.name}</span>
                  <span className="truncate font-mono text-[10.5px] text-[var(--cf-text-faint)]">
                    {KIND_LABEL[c.kind]} · {addressOf(c.kind, c.spec)}
                  </span>
                </span>
              </button>
              <span className="absolute right-1 top-1/2 hidden -translate-y-1/2 items-center group-focus-within:flex group-hover:flex">
                <button type="button" className={iconButtonClass({ size: "sm" })} aria-label={t("common.edit")} onClick={() => setDialog({ kind: "connection", existing: c })}>
                  <Pencil size={12} />
                </button>
                <button type="button" className={iconButtonClass({ size: "sm" })} aria-label={t("common.delete")} onClick={() => void removeConnection(c)}>
                  <Trash2 size={12} />
                </button>
              </span>
            </div>
          ))}
        </div>

        {connection && cluster && (
          <div className="shrink-0 px-2 pt-3">
            <Segmented<Part>
              full
              size="sm"
              layoutId="messaging-part"
              ariaLabel={t("messaging.groups.partLabel")}
              value={part}
              onChange={setPart}
              options={[
                { value: "channels", label: t("messaging.topics") },
                { value: "groups", label: t("messaging.groups.title"), icon: Users, title: t("messaging.groups.partHint") },
              ]}
            />
          </div>
        )}
        {connection && showingGroups && (
          <>
            <div className={`${sectionLabelClass} justify-between pr-2`}>
              <span>
                {t("messaging.groups.title")} {consumers.reading && <span className="font-normal normal-case tracking-normal">· {consumers.reading.groups.length}</span>}
              </span>
              <Tooltip label={t("messaging.refresh")}>
                <button type="button" className={iconButtonClass({ size: "sm" })} aria-label={t("messaging.refresh")} onClick={consumers.refresh}>
                  {consumers.loading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
                </button>
              </Tooltip>
            </div>
            <div className="flex items-center gap-1.5 px-2 pb-1.5">
              <input className={fieldClass({ size: "sm", className: "min-w-0 flex-1" })} value={groupQuery} onChange={(e) => setGroupQuery(e.target.value)} placeholder={t("messaging.filter")} aria-label={t("messaging.filter")} spellCheck={false} />
            </div>
            <div className="flex min-h-0 flex-1 flex-col gap-px overflow-y-auto px-1.5 pb-2" data-testid="messaging-groups">
              {consumers.reading === null && !consumers.error && (
                <p className="flex items-center gap-2 px-2 py-1 text-[12px] text-[var(--cf-text-muted)]">
                  <Loader2 size={12} className="animate-spin" />
                  {t("messaging.reading")}
                </p>
              )}
              {consumers.error && <p className="whitespace-pre-wrap px-2 py-1 text-[12px] text-[var(--cf-danger)]">{consumers.error}</p>}
              {consumers.reading !== null && shownGroups.length === 0 && <p className="px-2 py-1 text-[12px] text-[var(--cf-text-muted)]">{consumers.reading.groups.length === 0 ? t("messaging.groups.none") : t("messaging.noMatch")}</p>}
              <GroupRows groups={shownGroups} history={consumers.history} selected={groupName} onPick={setGroupName} />
            </div>
          </>
        )}

        {connection && can && !showingGroups && (
          <>
            <div className={`${sectionLabelClass} justify-between pr-2`}>
              <span>
                {t(can.channels)} {channels && <span className="font-normal normal-case tracking-normal">· {channels.length}</span>}
              </span>
              <Tooltip label={t("messaging.refresh")}>
                <button type="button" className={iconButtonClass({ size: "sm" })} aria-label={t("messaging.refresh")} onClick={() => void loadBroker(connection.id)}>
                  <RefreshCw size={12} />
                </button>
              </Tooltip>
            </div>
            <div className="flex items-center gap-1.5 px-2 pb-1.5">
              <input className={fieldClass({ size: "sm", className: "min-w-0 flex-1" })} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("messaging.filter")} spellCheck={false} />
              <Tooltip label={t("messaging.onlyDead")}>
                <button type="button" className={iconButtonClass({ size: "sm", active: onlyDead })} aria-pressed={onlyDead} aria-label={t("messaging.onlyDead")} onClick={() => setOnlyDead((v) => !v)}>
                  <Skull size={13} />
                </button>
              </Tooltip>
            </div>
            {dead.length > 0 && !onlyDead && (
              <button type="button" className="mx-2 mb-1.5 flex items-center gap-1.5 rounded-md border border-[color-mix(in_oklab,var(--cf-warning)_40%,transparent)] px-2 py-1 text-left text-[11.5px] text-[var(--cf-warning)]" onClick={() => setOnlyDead(true)}>
                <Skull size={11} className="shrink-0" />
                {t("messaging.deadWaiting", { n: dead.length })}
              </button>
            )}
            <div className="flex min-h-0 flex-1 flex-col gap-px overflow-y-auto px-1.5 pb-2">
              {channels === null && (
                <p className="flex items-center gap-2 px-2 py-1 text-[12px] text-[var(--cf-text-muted)]">
                  <Loader2 size={12} className="animate-spin" />
                  {t("messaging.connecting")}
                </p>
              )}
              {brokerError && <p className="whitespace-pre-wrap px-2 py-1 text-[12px] text-[var(--cf-danger)]">{brokerError}</p>}
              {channels !== null && !brokerError && shown.length === 0 && <p className="px-2 py-1 text-[12px] text-[var(--cf-text-muted)]">{channels.length === 0 ? (overview?.notes[0] ?? t("messaging.noChannels")) : t("messaging.noMatch")}</p>}
              {shown.map((c) => (
                <button key={c.name} type="button" className={rowClass(c.name === channelName, "h-[30px] shrink-0")} onClick={() => setChannelName(c.name)}>
                  {c.deadLetter && <Skull size={11} className={`shrink-0 ${(c.messages ?? 0) > 0 ? "text-[var(--cf-warning)]" : "text-[var(--cf-text-faint)]"}`} />}
                  <span className="min-w-0 flex-1 truncate font-mono text-[12px]">{c.name}</span>
                  <span className="shrink-0 font-mono text-[11px] text-[var(--cf-text-muted)]">{count(c.messages)}</span>
                </button>
              ))}
            </div>
          </>
        )}
      </aside>
      {!fold.collapsed && (
        <ResizeHandle
          axis="x"
          seamless
          value={explorerWidth}
          min={EXPLORER_WIDTH_MIN}
          max={EXPLORER_WIDTH_MAX}
          onChange={(value) => setSize("dbSidebarWidth", value)}
          onCommit={(value) => commitSize("dbSidebarWidth", value)}
          {...fold.handleProps}
        />
      )}

      {/* ---------------------------------------------------------------- Surface */}
      <div className="flex min-w-0 flex-1 flex-col bg-[var(--cf-surface)]">
        {!connection ? (
          <EmptyState
            icon={RadioTower}
            title={t("messaging.empty")}
            subtitle={t("messaging.emptyHint")}
            action={
              <Button variant="primary" size="sm" onClick={() => setDialog({ kind: "connection", existing: null })}>
                <Plus size={13} />
                {t("messaging.conn.new")}
              </Button>
            }
          />
        ) : showingGroups ? (
          <>
            <div className={toolbarClass}>
              {group ? (
                <>
                  <span className="min-w-0 truncate font-mono text-[13px] font-medium text-[var(--cf-text)]">{group.name}</span>
                  <GroupChips group={group} history={consumers.history} />
                </>
              ) : (
                <>
                  <span className="truncate text-[13px] font-medium text-[var(--cf-text)]">{connection.name}</span>
                  <span className={chipClass("neutral")}>{t("messaging.groups.title")}</span>
                </>
              )}
              <span className="flex-1" />
              <Tooltip label={t("messaging.refresh")}>
                <button type="button" className={iconButtonClass({ size: "md" })} aria-label={t("messaging.refresh")} onClick={consumers.refresh}>
                  {consumers.loading ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
                </button>
              </Tooltip>
            </div>
            {group ? (
              <GroupDetail
                group={group}
                state={consumers}
                onOpenTopic={(topic) => {
                  setPart("channels");
                  setChannelName(topic);
                }}
              />
            ) : (
              <GroupsOverview state={consumers} kind={connection.kind} />
            )}
          </>
        ) : !channel ? (
          <div className="flex flex-1 flex-col">
            <div className={toolbarClass}>
              <span className="truncate text-[13px] font-medium text-[var(--cf-text)]">{connection.name}</span>
              {overview && <span className={chipClass("neutral")}>{overview.product}</span>}
              <span className="flex-1" />
              <Button size="sm" onClick={() => setDialog({ kind: "publish", initial: BLANK, resend: false })}>
                <Send size={13} />
                {t("messaging.publish.title")}
              </Button>
            </div>
            <div className="flex flex-col gap-3 p-5">
              {overview && (
                <dl className="flex flex-wrap gap-x-6 gap-y-2 text-[12px]">
                  {overview.facts
                    .filter(([, value]) => value)
                    .map(([fact, value]) => (
                      <div key={fact}>
                        <dt className="text-[11px] uppercase tracking-[0.06em] text-[var(--cf-text-faint)]">{fact}</dt>
                        <dd className="font-mono text-[var(--cf-text)]">{value}</dd>
                      </div>
                    ))}
                </dl>
              )}
              {overview?.notes.map((note) => (
                <p key={note} className="max-w-2xl text-[12px] text-[var(--cf-text-muted)]">
                  {note}
                </p>
              ))}
              <p className="text-[12px] text-[var(--cf-text-muted)]">{t("messaging.pickChannel")}</p>
            </div>
          </div>
        ) : (
          <>
            <div className={toolbarClass}>
              {channel.deadLetter && <Skull size={13} className="shrink-0 text-[var(--cf-warning)]" />}
              <span className="min-w-0 truncate font-mono text-[13px] font-medium text-[var(--cf-text)]">{channel.name}</span>
              <span className={chipClass("neutral")}>
                {count(channel.messages)} {t("messaging.messagesWord")}
              </span>
              {channel.unacked !== null && channel.unacked > 0 && (
                <span className={chipClass("warn")}>
                  {count(channel.unacked)} {t("messaging.unacked")}
                </span>
              )}
              {channel.partitions !== null && (
                <span className={chipClass("neutral")}>
                  {channel.partitions} {t("messaging.partitions")}
                </span>
              )}
              {channel.consumers !== null && (
                <span className={chipClass(channel.consumers === 0 && (channel.messages ?? 0) > 0 ? "warn" : "neutral")}>
                  {channel.consumers} {t("messaging.consumersWord")}
                </span>
              )}
              {channel.deadLetterTo && (
                <Tooltip label={t("messaging.deadLetterTo")}>
                  <span className={chipClass("neutral")}>
                    <Skull size={10} />
                    {channel.deadLetterTo}
                  </span>
                </Tooltip>
              )}
              <span className="flex-1" />
              {can?.purge && (
                <Tooltip label={t("messaging.purge")}>
                  <button type="button" className={iconButtonClass({ size: "md" })} aria-label={t("messaging.purge")} onClick={() => void purge()}>
                    <Eraser size={14} />
                  </button>
                </Tooltip>
              )}
              <Button size="sm" onClick={() => setDialog({ kind: "publish", initial: { ...BLANK, channel: channel.kind === "stream" ? (channel.detail.split(",")[0]?.trim().replace(/[.>*]+$/, "") ?? "") : channel.name }, resend: false })}>
                <Send size={13} />
                {t("messaging.publish.title")}
              </Button>
            </div>

            <div className="flex h-10 shrink-0 items-center gap-2 border-b border-[var(--cf-border)] px-4">
              <Segmented<Tab>
                layoutId="messaging-tab"
                size="sm"
                value={tab}
                onChange={setTab}
                options={[
                  { value: "messages", label: t("messaging.tab.messages") },
                  { value: "consumers", label: t("messaging.tab.consumers"), icon: Users },
                ]}
              />
              <span className="flex-1" />
              {tab === "messages" && (
                <>
                  {can?.from && (
                    <div className="w-[150px]">
                      <Select
                        size="sm"
                        value={from}
                        onChange={setFrom}
                        options={[
                          { value: "latest", label: t("messaging.from.latest") },
                          { value: "earliest", label: t("messaging.from.earliest") },
                        ]}
                        ariaLabel={t("messaging.from.label")}
                      />
                    </div>
                  )}
                  {can?.partitions && (channel.partitions ?? 0) > 1 && (
                    <div className="w-[150px]">
                      <Select
                        size="sm"
                        value={partition}
                        onChange={setPartition}
                        options={[{ value: "", label: t("messaging.allPartitions") }, ...Array.from({ length: channel.partitions ?? 0 }, (_, n) => ({ value: String(n), label: t("messaging.partitionN", { n }) }))]}
                        ariaLabel={t("messaging.partitions")}
                      />
                    </div>
                  )}
                  <div className="w-[84px]">
                    <Select size="sm" value={String(limit)} onChange={(value) => setLimit(Number(value))} options={LIMITS.map((n) => ({ value: String(n), label: String(n) }))} ariaLabel={t("messaging.limit")} />
                  </div>
                </>
              )}
              <Tooltip label={t("messaging.refresh")}>
                <button type="button" className={iconButtonClass({ size: "md" })} aria-label={t("messaging.refresh")} onClick={() => (tab === "messages" ? void loadMessages() : cluster ? consumers.refresh() : void loadGroups())}>
                  {loadingMessages || (tab === "consumers" && cluster && consumers.loading) ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
                </button>
              </Tooltip>
            </div>

            {tab === "messages" ? (
              <div className="flex min-h-0 flex-1">
                <div className="flex w-[46%] min-w-[280px] flex-col border-r border-[var(--cf-border)]">
                  <div className="min-h-0 flex-1 overflow-y-auto" data-testid="messaging-messages">
                    {messagesError && <p className="whitespace-pre-wrap p-4 text-[12px] text-[var(--cf-danger)]">{messagesError}</p>}
                    {messages !== null && !messagesError && messages.length === 0 && <p className="p-4 text-[12px] text-[var(--cf-text-muted)]">{t("messaging.noMessages")}</p>}
                    {messages?.map((m, index) => (
                      <button
                        key={`${m.partition ?? ""}-${m.id}-${index}`}
                        type="button"
                        className={`flex w-full flex-col gap-0.5 border-b border-[var(--cf-border)] px-3 py-1.5 text-left ${index === picked ? "bg-[var(--cf-accent-soft)]" : "hover:bg-[var(--cf-hover)]"}`}
                        onClick={() => setPicked(index)}
                      >
                        <span className="flex items-center gap-2 font-mono text-[10.5px] text-[var(--cf-text-faint)]">
                          <span>
                            {m.partition !== null ? `${m.partition}/` : "#"}
                            {m.id}
                          </span>
                          {m.key && <span className="truncate text-[var(--cf-text-muted)]">{m.key}</span>}
                          {m.route && <span className="truncate">{m.route}</span>}
                          {m.redelivered && <span className="text-[var(--cf-warning)]">{t("messaging.redelivered")}</span>}
                          <span className="flex-1" />
                          {m.timestamp && <span>{new Date(m.timestamp).toLocaleTimeString()}</span>}
                        </span>
                        <span className="truncate font-mono text-[11.5px] text-[var(--cf-text)]">{m.binary ? t("messaging.binary", { size: bytes(m.size) }) : preview(m.body) || "∅"}</span>
                      </button>
                    ))}
                  </div>
                  {can && <p className="shrink-0 border-t border-[var(--cf-border)] px-3 py-1.5 text-[11px] text-[var(--cf-text-faint)]">{t(can.peekNote)}</p>}
                </div>
                <div className="flex min-w-0 flex-1 flex-col">
                  {!message ? (
                    <p className="p-4 text-[12px] text-[var(--cf-text-muted)]">{messages === null ? t("messaging.reading") : t("messaging.pickMessage")}</p>
                  ) : (
                    <>
                      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-[var(--cf-border)] px-3 text-[11.5px] text-[var(--cf-text-muted)]">
                        <span className="font-mono">{bytes(message.size)}</span>
                        {message.timestamp && <span>{new Date(message.timestamp).toLocaleString()}</span>}
                        {body?.json && <span className={chipClass("neutral")}>JSON</span>}
                        {message.truncated && <span className={chipClass("warn")}>{t("messaging.truncated")}</span>}
                        <span className="flex-1" />
                        <Button size="sm" variant="ghost" onClick={openResend} disabled={message.binary || message.truncated}>
                          <Undo2 size={13} />
                          {t("messaging.publish.resend")}
                        </Button>
                      </div>
                      <div className="min-h-0 flex-1 overflow-auto p-3">
                        {message.headers.length > 0 && (
                          <table className="mb-3 w-full border-collapse text-[11.5px]">
                            <tbody>
                              {message.headers.map(([name, value], index) => (
                                <tr key={`${name}-${index}`} className="border-b border-[var(--cf-border)]">
                                  <td className="w-[34%] py-1 pr-3 align-top font-mono text-[var(--cf-text-muted)]">{name}</td>
                                  <td className="break-all py-1 font-mono text-[var(--cf-text)]">{value}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        )}
                        <pre className="whitespace-pre-wrap break-all font-mono text-[12px] leading-[1.5] text-[var(--cf-text)]">{body ? body.text : message.body}</pre>
                      </div>
                    </>
                  )}
                </div>
              </div>
            ) : cluster ? (
              <TopicReaders
                topic={channel.name}
                state={consumers}
                kind={connection.kind}
                onOpenGroup={(name) => {
                  setPart("groups");
                  setGroupName(name);
                }}
              />
            ) : (
              <div className="min-h-0 flex-1 overflow-y-auto p-4" data-testid="messaging-consumers">
                {groups === null && (
                  <p className="flex items-center gap-2 text-[12px] text-[var(--cf-text-muted)]">
                    <Loader2 size={12} className="animate-spin" />
                    {t("messaging.reading")}
                  </p>
                )}
                {groupsError && <p className="max-w-2xl whitespace-pre-wrap text-[12px] text-[var(--cf-text-muted)]">{groupsError}</p>}
                {groups !== null && !groupsError && groups.length === 0 && <p className="text-[12px] text-[var(--cf-text-muted)]">{t("messaging.noConsumers")}</p>}
                {groups !== null && groups.length > 0 && (
                  <table className="w-full border-collapse text-[12px]">
                    <thead>
                      <tr className="border-b border-[var(--cf-border)] text-left text-[11px] uppercase tracking-[0.06em] text-[var(--cf-text-faint)]">
                        <th className="py-1.5 pr-3 font-semibold">{t("messaging.consumer")}</th>
                        <th className="py-1.5 pr-3 text-right font-semibold">{t("messaging.pending")}</th>
                        <th className="py-1.5 pr-3 text-right font-semibold">{t("messaging.unacked")}</th>
                        <th className="py-1.5 pr-3 text-right font-semibold">{t("messaging.redeliveredCount")}</th>
                        <th className="py-1.5 font-semibold">{t("messaging.detail")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {groups.map((group) => (
                        <tr key={group.name} className="border-b border-[var(--cf-border)]">
                          <td className="py-1.5 pr-3 font-mono text-[var(--cf-text)]">{group.name}</td>
                          <td className={`py-1.5 pr-3 text-right font-mono ${(group.pending ?? 0) > 0 ? "text-[var(--cf-warning)]" : "text-[var(--cf-text-muted)]"}`}>{count(group.pending)}</td>
                          <td className="py-1.5 pr-3 text-right font-mono text-[var(--cf-text-muted)]">{count(group.unacked)}</td>
                          <td className="py-1.5 pr-3 text-right font-mono text-[var(--cf-text-muted)]">{count(group.redelivered)}</td>
                          <td className="py-1.5 text-[var(--cf-text-muted)]">{group.detail}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {dialog?.kind === "connection" && (
        <ConnectionDialog
          workspaceId={workspaceId}
          existing={dialog.existing}
          onClose={() => setDialog(null)}
          onSaved={(saved) => {
            void loadConnections().then(() => {
              setConnectionId(saved.id);
              void loadBroker(saved.id);
            });
          }}
        />
      )}
      {dialog?.kind === "publish" && connection && (
        <PublishDialog
          connection={connection}
          initial={dialog.initial}
          resend={dialog.resend}
          onClose={() => setDialog(null)}
          onDone={(done) => {
            if (done.unrouted) pushErrorToast(t("messaging.publish.unrouted", { detail: done.detail }));
            else pushSuccessToast(t("messaging.publish.done", { detail: done.detail }));
            void loadBroker(connection.id);
            if (channel) void loadMessages();
          }}
        />
      )}
    </div>
  );
}
