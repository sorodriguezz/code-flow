/**
 * «Mensajería»: the saved connections to brokers and what each holds. Every type mirrors
 * `src-tauri/src/messaging/mod.rs` field for field. A connection's password is only ever sent
 * down (`messagingSetSecret`); nothing here reads it back.
 */
import { invoke } from "@tauri-apps/api/core";

export type MessagingKind = "kafka" | "eventhubs" | "rabbitmq" | "nats";
export type MessagingAiAccess = "" | "read" | "write";

export interface MessagingSpec {
  /** Kafka: `host:9092, host:9092`. Event Hubs: the namespace, or empty to read it off the connection string. */
  brokers: string;
  /** RabbitMQ: the management API. NATS: `nats://host:4222`. */
  url: string;
  tls: boolean;
  /** Kafka: `` (none), `plain`, `scramSha256`, `scramSha512`. */
  sasl: string;
  user: string;
  vhost: string;
  aiAccess: MessagingAiAccess;
}

export interface MessagingConnection {
  id: string;
  workspaceId: string;
  name: string;
  kind: MessagingKind;
  spec: MessagingSpec;
  createdAt?: string;
  updatedAt?: string;
}

export interface MessagingOverview {
  product: string;
  facts: [string, string][];
  notes: string[];
}

export interface MessagingChannel {
  name: string;
  kind: "topic" | "queue" | "stream";
  messages: number | null;
  unacked: number | null;
  consumers: number | null;
  partitions: number | null;
  deadLetter: boolean;
  deadLetterTo: string | null;
  detail: string;
}

export interface MessagingMessage {
  id: string;
  partition: number | null;
  key: string | null;
  route: string | null;
  body: string;
  binary: boolean;
  truncated: boolean;
  size: number;
  headers: [string, string][];
  timestamp: string | null;
  redelivered: boolean;
}

export interface MessagingGroup {
  name: string;
  pending: number | null;
  unacked: number | null;
  redelivered: number | null;
  detail: string;
}

/** One member of a Kafka consumer group. Mirrors `messaging/kafka_groups.rs`, as the rest below. */
export interface MessagingGroupMember {
  id: string;
  clientId: string;
  host: string;
  /** `group.instance.id` of a static member. */
  instanceId: string | null;
  assigned: { topic: string; partitions: number[] }[];
}

export interface MessagingPartitionLag {
  partition: number;
  /** `null`: assigned, with nothing committed yet. */
  committed: number | null;
  /** `null` when the partition's latest offset could not be read. */
  latest: number | null;
  lag: number | null;
  /** Who reads it now: `client id · host`. */
  member: string | null;
}

export interface MessagingTopicLag {
  name: string;
  partitions: MessagingPartitionLag[];
  lag: number | null;
}

export interface MessagingConsumerGroup {
  name: string;
  /** `Stable`, `Empty`, `Dead`, `PreparingRebalance`…; empty when the coordinator did not say. */
  state: string;
  protocolType: string;
  assignor: string;
  /** `null` when the members could not be read — which is not «no members». */
  members: MessagingGroupMember[] | null;
  topics: MessagingTopicLag[];
  lag: number | null;
  /** Some partition's lag is missing from `lag`. */
  lagPartial: boolean;
  /** Messages are waiting and no member reads them. */
  unread: boolean;
  problem: string | null;
}

export interface MessagingConsumerGroups {
  groups: MessagingConsumerGroup[];
  notes: string[];
  /** When it was read, in milliseconds. */
  readAt: number;
}

export interface MessagingOutgoing {
  channel: string;
  exchange: string;
  partition: number | null;
  key: string;
  body: string;
  headers: [string, string][];
}

export interface MessagingPublished {
  detail: string;
  unrouted: boolean;
}

export const messagingListConnections = (workspaceId: string) => invoke<MessagingConnection[]>("messaging_list_connections", { workspaceId });
export const messagingSaveConnection = (connection: MessagingConnection) => invoke<MessagingConnection>("messaging_save_connection", { connection });
export const messagingDeleteConnection = (connectionId: string) => invoke<void>("messaging_delete_connection", { connectionId });
export const messagingSetSecret = (connectionId: string, secret: string) => invoke<void>("messaging_set_secret", { connectionId, secret });
export const messagingHasSecret = (connectionId: string) => invoke<boolean>("messaging_has_secret", { connectionId });
export const messagingGetOverview = (connectionId: string) => invoke<MessagingOverview>("messaging_get_overview", { connectionId });
export const messagingListChannels = (connectionId: string) => invoke<MessagingChannel[]>("messaging_list_channels", { connectionId });
export const messagingListMessages = (connectionId: string, channel: string, partition: number | null, from: string, limit: number) =>
  invoke<MessagingMessage[]>("messaging_list_messages", { connectionId, channel, partition, from, limit });
export const messagingListGroups = (connectionId: string, channel: string) => invoke<MessagingGroup[]>("messaging_list_groups", { connectionId, channel });
export const messagingListConsumerGroups = (connectionId: string) => invoke<MessagingConsumerGroups>("messaging_list_consumer_groups", { connectionId });
export const messagingGetConsumerGroup = (connectionId: string, group: string) => invoke<MessagingConsumerGroups>("messaging_get_consumer_group", { connectionId, group });
export const messagingPublish = (connectionId: string, message: MessagingOutgoing) => invoke<MessagingPublished>("messaging_publish", { connectionId, message });
export const messagingPurgeChannel = (connectionId: string, channel: string) => invoke<void>("messaging_purge_channel", { connectionId, channel });
