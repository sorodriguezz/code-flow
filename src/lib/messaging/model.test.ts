import { describe, expect, it } from "vitest";
import { CAPABILITIES, KINDS, addressOf, blankSpec, bytes, narrow, originOf, pretty, preview, resend, waitingDead } from "./model";
import type { MessagingChannel, MessagingMessage } from "../tauri/messagingCommands";

const channel = (name: string, over: Partial<MessagingChannel> = {}): MessagingChannel => ({ name, kind: "queue", messages: 0, unacked: null, consumers: null, partitions: null, deadLetter: false, deadLetterTo: null, detail: "", ...over });
const message = (over: Partial<MessagingMessage> = {}): MessagingMessage => ({ id: "1", partition: null, key: null, route: null, body: "", binary: false, truncated: false, size: 0, headers: [], timestamp: null, redelivered: false, ...over });

describe("messaging", () => {
  it("knows what each broker can be asked", () => {
    expect(KINDS.every((kind) => CAPABILITIES[kind] !== undefined)).toBe(true);
    // Every broker says who consumes a channel; only Kafka's have groups of the whole cluster.
    expect(KINDS.every((kind) => CAPABILITIES[kind].groups)).toBe(true);
    expect([CAPABILITIES.kafka.cluster, CAPABILITIES.eventhubs.cluster, CAPABILITIES.rabbitmq.cluster, CAPABILITIES.nats.cluster]).toEqual([true, true, false, false]);
    // A queue has no partitions and is read from its head.
    expect([CAPABILITIES.rabbitmq.partitions, CAPABILITIES.rabbitmq.from, CAPABILITIES.kafka.purge]).toEqual([false, false, false]);
  });

  it("starts a connection where a local broker listens", () => {
    expect(blankSpec("kafka").brokers).toBe("localhost:9092");
    expect(blankSpec("rabbitmq")).toMatchObject({ url: "http://localhost:15672", user: "guest", vhost: "/" });
    expect(blankSpec("nats").url).toBe("nats://localhost:4222");
    // Event Hubs is always TLS and reads its namespace off the connection string.
    expect(blankSpec("eventhubs")).toMatchObject({ tls: true, brokers: "" });
    // Closed to models until the person opens it.
    expect(KINDS.every((kind) => blankSpec(kind).aiAccess === "")).toBe(true);
    expect(addressOf("kafka", { ...blankSpec("kafka"), brokers: "a:9092, b:9092" })).toBe("a:9092");
    expect(addressOf("rabbitmq", blankSpec("rabbitmq"))).toBe("localhost:15672");
  });

  it("narrows the channels by name and to the dead letters", () => {
    const channels = [channel("orders"), channel("orders.dlq", { deadLetter: true, messages: 3 }), channel("payments.dlq", { deadLetter: true })];
    expect(narrow(channels, " ORD ", false).map((c) => c.name)).toEqual(["orders", "orders.dlq"]);
    expect(narrow(channels, "", true).map((c) => c.name)).toEqual(["orders.dlq", "payments.dlq"]);
    expect(waitingDead(channels).map((c) => c.name)).toEqual(["orders.dlq"]);
  });

  it("lays JSON out and leaves the rest as it came", () => {
    expect(pretty('{"a":1,"b":[2]}')).toEqual({ text: '{\n  "a": 1,\n  "b": [\n    2\n  ]\n}', json: true });
    expect(pretty("[2026-12-05] not json")).toEqual({ text: "[2026-12-05] not json", json: false });
    expect(pretty("plain")).toEqual({ text: "plain", json: false });
    expect(preview("a\n  b\tc")).toBe("a b c");
    expect(preview("x".repeat(200)).length).toBe(141);
    expect([bytes(12), bytes(2048), bytes(3 * 1024 * 1024)]).toEqual(["12 B", "2.0 KB", "3.0 MB"]);
  });

  it("resends what was published, not what the broker wrote on it", () => {
    const dead = message({ key: "42", body: '{"id":42}', headers: [["tenant", "acme"], ["x-death", "[…]"], ["x-first-death-queue", "orders"], ["content-type", "application/json"], ["Nats-Msg-Id", "7"]] });
    expect(resend(dead, "orders")).toEqual({ channel: "orders", exchange: "", partition: null, key: "42", body: '{"id":42}', headers: [["tenant", "acme"]] });
  });

  it("guesses where a dead letter came from only when that channel exists", () => {
    const channels = [channel("orders"), channel("orders.dlq", { deadLetter: true }), channel("payments-dead-letter", { deadLetter: true }), channel("dlq.invoices", { deadLetter: true }), channel("invoices")];
    expect(originOf("orders.dlq", channels)).toBe("orders");
    expect(originOf("dlq.invoices", channels)).toBe("invoices");
    // No `payments` here: nothing to suggest.
    expect(originOf("payments-dead-letter", channels)).toBeNull();
    expect(originOf("orders", channels)).toBeNull();
  });
});
