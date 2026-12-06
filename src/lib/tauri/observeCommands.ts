/**
 * «Investigar»: the saved sources of telemetry and what each says about a service. Every type
 * mirrors `src-tauri/src/observe/mod.rs` field for field. A source's token is only ever sent
 * down (`observeSetSecret`); nothing here reads it back. Everything else only reads the source.
 */
import { invoke } from "@tauri-apps/api/core";

export type ObserveKind = "prometheus" | "loki" | "tempo" | "jaeger";

export interface ObserveSpec {
  /** `http://localhost:9090`: where the source's API answers. */
  url: string;
  /** `` (none), `basic` or `bearer`. */
  auth: string;
  user: string;
  /** Sent as `X-Scope-OrgID`, for a Mimir, a Loki or a Tempo shared by several tenants. */
  tenant: string;
  /** `` (closed to models) or `read`. */
  aiAccess: string;
}

export interface ObserveSource {
  id: string;
  workspaceId: string;
  name: string;
  kind: ObserveKind;
  spec: ObserveSpec;
  createdAt?: string;
  updatedAt?: string;
}

export interface ObserveSeries {
  labels: Record<string, string>;
  /** `[seconds since 1970, value]`, in order. */
  points: [number, number][];
}

export type ObserveUnit = "rps" | "ratio" | "ms" | "";

export interface ObservePanel {
  expr: string;
  unit: ObserveUnit;
  series: ObserveSeries[];
  error: string | null;
}

export interface ObserveRed {
  recipe: string;
  selector: string;
  rate: ObservePanel;
  errors: ObservePanel;
  duration: ObservePanel;
}

export type ObserveLevel = "error" | "warn" | "info" | "debug" | "";

export interface ObserveLogLine {
  /** Nanoseconds since 1970, as text: too long for a number. */
  at: string;
  line: string;
  level: ObserveLevel;
  labels: [string, string][];
}

export interface ObserveLogs {
  query: string;
  lines: ObserveLogLine[];
}

export interface ObserveTraceSummary {
  id: string;
  root: string;
  service: string;
  startedMs: number;
  durationMs: number;
  spans: number | null;
  error: boolean;
}

export interface ObserveSpan {
  id: string;
  parent: string | null;
  service: string;
  name: string;
  depth: number;
  offsetMs: number;
  durationMs: number;
  error: boolean;
  attributes: [string, string][];
}

export interface ObserveTrace {
  id: string;
  startedMs: number;
  durationMs: number;
  spans: ObserveSpan[];
  /** There were more spans than are shown. */
  cut: boolean;
}

export const observeListSources = (workspaceId: string) => invoke<ObserveSource[]>("observe_list_sources", { workspaceId });
export const observeSaveSource = (source: ObserveSource) => invoke<ObserveSource>("observe_save_source", { source });
export const observeDeleteSource = (sourceId: string) => invoke<void>("observe_delete_source", { sourceId });
export const observeSetSecret = (sourceId: string, secret: string) => invoke<void>("observe_set_secret", { sourceId, secret });
export const observeHasSecret = (sourceId: string) => invoke<boolean>("observe_has_secret", { sourceId });
export const observeGetStatus = (sourceId: string) => invoke<string>("observe_get_status", { sourceId });
export const observeListServices = (sourceId: string) => invoke<string[]>("observe_list_services", { sourceId });
export const observeGetRed = (sourceId: string, service: string, minutes: number) => invoke<ObserveRed>("observe_get_red", { sourceId, service, minutes });
export const observeGetMetrics = (sourceId: string, expr: string, minutes: number) => invoke<ObserveSeries[]>("observe_get_metrics", { sourceId, expr, minutes });
export const observeGetLogs = (sourceId: string, args: { service?: string; query?: string; contains?: string; minutes: number; limit?: number }) => invoke<ObserveLogs>("observe_get_logs", { sourceId, ...args });
export const observeSearchTraces = (sourceId: string, service: string, minutes: number, errorsOnly: boolean, limit = 30) => invoke<ObserveTraceSummary[]>("observe_search_traces", { sourceId, service, minutes, limit, errorsOnly });
export const observeGetTrace = (sourceId: string, traceId: string) => invoke<ObserveTrace>("observe_get_trace", { sourceId, traceId });
