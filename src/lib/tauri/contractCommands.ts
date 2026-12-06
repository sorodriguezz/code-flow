/**
 * Contracts of an API: which files of a repository are one, what changed between two versions,
 * and who in the workspace still uses what went away. The rules are in Rust (`api::contract`);
 * every type here mirrors `commands/contract_cmd.rs` field for field.
 */
import { invoke } from "@tauri-apps/api/core";
import type { QualityRun } from "../../types/quality";

export type ContractFormat = "openapi" | "graphql" | "proto";
/** What a change does to a client written against the old contract. */
export type ContractLevel = "breaking" | "info" | "safe";

export interface ContractFile {
  path: string;
  format: ContractFormat;
}

export interface ContractChange {
  level: ContractLevel;
  /** Stable across languages: `operation.removed`, `field.type`. */
  rule: string;
  /** Where in the contract: `GET /orders/{id}`, `Order.total`. */
  at: string;
  message: string;
}

export interface ContractTally {
  breaking: number;
  info: number;
  safe: number;
}

export interface ContractHit {
  path: string;
  line: number;
  text: string;
}

/** A repository of the workspace that still writes the name of something that was removed. */
export interface ContractConsumer {
  projectId: string;
  projectName: string;
  at: string;
  term: string;
  hits: ContractHit[];
}

/**
 * A request of a collection as the client would send it: variables resolved, auth applied, the
 * query string built. A variable nobody defines is still `{{name}}`. Built by
 * `lib/contract/collection.ts`.
 */
export interface SentRequest {
  id: string;
  name: string;
  protocol: string;
  method: string;
  url: string;
  headers: [string, string][];
  body: { kind: "none" | "text" | "urlencoded" | "formdata" | "file"; text: string; contentType: string; fields: [string, string][] };
  graphql: { query: string; operationName: string } | null;
  grpc: { service: string; method: string; message: string } | null;
  /** Why the client could not build it, when it could not. */
  error: string | null;
}

/** What the contract makes of one request. */
export type UsageState = "unsatisfied" | "undescribed" | "satisfied" | "skipped";

export interface UsageProblem {
  /** Stable across languages: `parameter.missing`, `enum.value`. */
  rule: string;
  /** Where: `POST /orders · body · customer`. */
  at: string;
  message: string;
}

export interface UsageVerdict {
  id: string;
  name: string;
  /** What it sends, without its host or its values: `GET /orders/42`. */
  sent: string;
  /** The operation of the contract it is: `GET /orders/{id}`. */
  operation: string | null;
  state: UsageState;
  /** Undescribed, but its path or its service is in the contract: a drift, not another service. */
  near: boolean;
  problems: UsageProblem[];
}

export interface ContractUsage {
  operations: number;
  exercised: number;
  /** The operations no request exercises. */
  unused: string[];
  requests: UsageVerdict[];
}

/** A request a breaking change reaches. */
export interface ContractReached {
  id: string;
  name: string;
  sent: string;
  /** It satisfied the old contract and does not satisfy the new one. */
  fails: boolean;
}

export interface ContractAffected {
  at: string;
  rule: string;
  requests: ContractReached[];
}

/** Where the contract a collection is checked against comes from. */
export type ContractSource =
  | { kind: "file"; projectId: string; path: string; revision: string | null }
  | { kind: "url"; url: string; projectId: string | null }
  | { kind: "text"; text: string; name: string };

export interface ContractCollectionCheck {
  path: string;
  format: ContractFormat;
  /** A revision, an address, or empty for the working copy or a paste. */
  from: string;
  usage: ContractUsage;
  run: QualityRun | null;
}

export interface ContractComparison {
  path: string;
  format: ContractFormat | null;
  base: string;
  /** Empty is the working copy. */
  head: string;
  changes: ContractChange[];
  tally: ContractTally;
  consumers: ContractConsumer[];
  /** The requests of a collection each breaking change reaches, when the comparison was handed one. */
  affected: ContractAffected[];
  error: string | null;
  run: QualityRun | null;
}

export interface ContractBranchCheck {
  base: string;
  head: string;
  files: ContractComparison[];
  run: QualityRun | null;
}

export const apiContractListFiles = (projectId: string) => invoke<ContractFile[]>("api_contract_list_files", { projectId });

export const apiContractCompare = (projectId: string, path: string, base: string, head: string | null, requests: SentRequest[] | null = null) =>
  invoke<ContractComparison>("api_contract_compare", { projectId, path, base, head, requests });

export const apiContractCompareText = (old: string, next: string, name: string, requests: SentRequest[] | null = null) =>
  invoke<ContractComparison>("api_contract_compare_text", { old, new: next, name, requests });

export const apiContractCompareUrl = (projectId: string, path: string, url: string, head: string | null, requests: SentRequest[] | null = null) =>
  invoke<ContractComparison>("api_contract_compare_url", { projectId, path, url, head, requests });

/** A collection's requests against a contract. The window's alone: a model reads the run it keeps. */
export const apiContractCheckCollection = (collection: string, source: ContractSource, requests: SentRequest[]) =>
  invoke<ContractCollectionCheck>("api_contract_check_collection", { collection, source, requests });

export const apiContractCheckBranch = (projectId: string, base: string, head: string | null) =>
  invoke<ContractBranchCheck>("api_contract_check_branch", { projectId, base, head });
