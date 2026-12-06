/**
 * What the window makes of a broker: what each kind can be asked, the fields its connection has,
 * how a list of channels is narrowed, how a body is shown, and what resending a message sends.
 * Pure, so it is tested without a window or a broker.
 */
import type { TranslationKey } from "../i18n/translations";
import type { MessagingChannel, MessagingKind, MessagingMessage, MessagingOutgoing, MessagingSpec } from "../tauri/messagingCommands";

export const KINDS: MessagingKind[] = ["kafka", "rabbitmq", "nats", "eventhubs"];

export const KIND_LABEL: Record<MessagingKind, string> = {
  kafka: "Kafka",
  rabbitmq: "RabbitMQ",
  nats: "NATS",
  eventhubs: "Azure Event Hubs",
};

export interface Capabilities {
  /** Who consumes and how far behind can be read. */
  groups: boolean;
  /** It has consumer groups of its own, listed for the whole cluster with their lag per partition. */
  cluster: boolean;
  /** A channel can be emptied. */
  purge: boolean;
  /** A channel has partitions to narrow a read to, and offsets to start from. */
  partitions: boolean;
  /** Where to start reading can be chosen (a queue is only read from its head). */
  from: boolean;
  /** A message can go through a named exchange. */
  exchange: boolean;
  /** A message carries a key. */
  key: boolean;
  /** What its channels are called. */
  channels: TranslationKey;
  /** What is said under the message list about what looking does. */
  peekNote: TranslationKey;
}

export const CAPABILITIES: Record<MessagingKind, Capabilities> = {
  kafka: { groups: true, cluster: true, purge: false, partitions: true, from: true, exchange: false, key: true, channels: "messaging.topics", peekNote: "messaging.peek.kafka" },
  eventhubs: { groups: true, cluster: true, purge: false, partitions: true, from: true, exchange: false, key: true, channels: "messaging.topics", peekNote: "messaging.peek.kafka" },
  rabbitmq: { groups: true, cluster: false, purge: true, partitions: false, from: false, exchange: true, key: false, channels: "messaging.queues", peekNote: "messaging.peek.rabbitmq" },
  nats: { groups: true, cluster: false, purge: true, partitions: false, from: true, exchange: false, key: false, channels: "messaging.streams", peekNote: "messaging.peek.nats" },
};

/** A connection's fields as a new one of `kind` starts: the address a local broker listens on. */
export function blankSpec(kind: MessagingKind): MessagingSpec {
  const base: MessagingSpec = { brokers: "", url: "", tls: false, sasl: "", user: "", vhost: "", aiAccess: "" };
  switch (kind) {
    case "kafka":
      return { ...base, brokers: "localhost:9092" };
    case "eventhubs":
      return { ...base, tls: true };
    case "rabbitmq":
      return { ...base, url: "http://localhost:15672", user: "guest", vhost: "/" };
    case "nats":
      return { ...base, url: "nats://localhost:4222" };
  }
}

/** Where a connection points, in one line, for its row. */
export function addressOf(kind: MessagingKind, spec: MessagingSpec): string {
  if (kind === "kafka" || kind === "eventhubs") return spec.brokers.split(/[\s,]+/).filter(Boolean)[0] ?? "";
  return spec.url.replace(/^[a-z]+:\/\//, "").replace(/\/$/, "");
}

/** The channels that match what was typed, and only the dead-letter ones when asked. */
export function narrow(channels: MessagingChannel[], query: string, onlyDead: boolean): MessagingChannel[] {
  const needle = query.trim().toLowerCase();
  return channels.filter((channel) => (!onlyDead || channel.deadLetter) && (!needle || channel.name.toLowerCase().includes(needle)));
}

/** The dead-letter channels that hold something: what needs looking at. */
export function waitingDead(channels: MessagingChannel[]): MessagingChannel[] {
  return channels.filter((channel) => channel.deadLetter && (channel.messages ?? 0) > 0);
}

/** A body as it is read: JSON laid out when it is JSON, as it came otherwise. */
export function pretty(body: string): { text: string; json: boolean } {
  const trimmed = body.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      return { text: JSON.stringify(JSON.parse(trimmed), null, 2), json: true };
    } catch {
      // Not JSON after all: a log line that starts with a bracket.
    }
  }
  return { text: body, json: false };
}

/** The first line of a body, for its row. */
export function preview(body: string, max = 140): string {
  const line = body.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

/** Headers a broker writes itself when a message dies or is read back; they are not part of what
 * was published, and sending them again would lie about the copy. */
const BROKER_HEADERS = /^(x-death|x-first-death-.*|x-last-death-.*|x-delivery-count|content-type|message-id|correlation-id|reply-to|type|app-id|expiration|nats-.*)$/i;

/** What resending `message` to `channel` publishes: the same body, key and headers of its own. */
export function resend(message: MessagingMessage, channel: string): MessagingOutgoing {
  return {
    channel,
    exchange: "",
    partition: null,
    key: message.key ?? "",
    body: message.body,
    headers: message.headers.filter(([name]) => !BROKER_HEADERS.test(name)),
  };
}

/** Where a dead-letter channel's messages most likely came from: its name without the dead-letter
 * words, when a channel of that name exists. */
export function originOf(dead: string, channels: MessagingChannel[]): string | null {
  const stripped = dead.replace(/[._-]?(dlq|dlt|dlx|dead[._-]?letter(s)?|dead|poison|failed|errors?)$/i, "").replace(/^(dlq|dlt|dead[._-]?letter)[._-]?/i, "");
  if (!stripped || stripped === dead) return null;
  return channels.find((channel) => channel.name === stripped && !channel.deadLetter)?.name ?? null;
}

export function bytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}
