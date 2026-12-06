/**
 * What the window makes of a contract comparison: the order its changes are read in, the words
 * and the tone of each level, and the consumers that belong to one change. Pure, so it is tested
 * without a window.
 */
import type { ChipTone } from "../../components/common/recipes";
import type { TranslationKey } from "../i18n/translations";
import type {
  ContractAffected,
  ContractChange,
  ContractComparison,
  ContractConsumer,
  ContractFormat,
  ContractLevel,
  ContractReached,
  ContractTally,
  UsageState,
  UsageVerdict,
} from "../tauri/contractCommands";

export const LEVELS: ContractLevel[] = ["breaking", "info", "safe"];

export const LEVEL_LABEL: Record<ContractLevel, TranslationKey> = {
  breaking: "contract.level.breaking",
  info: "contract.level.info",
  safe: "contract.level.safe",
};

export const LEVEL_TONE: Record<ContractLevel, ChipTone> = {
  breaking: "bad",
  info: "warn",
  safe: "ok",
};

export const FORMAT_LABEL: Record<ContractFormat, string> = {
  openapi: "OpenAPI",
  graphql: "GraphQL",
  proto: "Protobuf",
};

/** The file names a pasted contract is read as, by format. */
export const PASTE_NAME: Record<ContractFormat, string> = {
  openapi: "openapi.yaml",
  graphql: "schema.graphql",
  proto: "contract.proto",
};

/** The changes of each level, in the order they are read: what breaks first. Empty levels are left out. */
export function byLevel(changes: ContractChange[]): { level: ContractLevel; changes: ContractChange[] }[] {
  return LEVELS.map((level) => ({ level, changes: changes.filter((change) => change.level === level) })).filter((group) => group.changes.length > 0);
}

/** The repositories that still use what `change` removed. */
export function consumersOf(change: ContractChange, consumers: ContractConsumer[]): ContractConsumer[] {
  return consumers.filter((consumer) => consumer.at === change.at);
}

export function tallyOf(files: ContractComparison[]): ContractTally {
  return files.reduce((sum, file) => ({ breaking: sum.breaking + file.tally.breaking, info: sum.info + file.tally.info, safe: sum.safe + file.tally.safe }), { breaking: 0, info: 0, safe: 0 });
}

/** The distinct repositories a set of comparisons reaches. */
export function reached(files: ContractComparison[]): string[] {
  return [...new Set(files.flatMap((file) => file.consumers.map((consumer) => consumer.projectName)))];
}

/** The requests of a collection that `change` reaches. */
export function reachedBy(change: ContractChange, affected: ContractAffected[] | undefined): ContractReached[] {
  return (affected ?? []).find((entry) => entry.at === change.at && entry.rule === change.rule)?.requests ?? [];
}

/** The order a collection's requests are read in: what stands in the way first. */
export const USAGE_STATES: UsageState[] = ["unsatisfied", "undescribed", "satisfied", "skipped"];

export const USAGE_LABEL: Record<UsageState, TranslationKey> = {
  unsatisfied: "contract.usage.state.unsatisfied",
  undescribed: "contract.usage.state.undescribed",
  satisfied: "contract.usage.state.satisfied",
  skipped: "contract.usage.state.skipped",
};

export const USAGE_TONE: Record<UsageState, ChipTone> = {
  unsatisfied: "bad",
  undescribed: "warn",
  satisfied: "ok",
  skipped: "neutral",
};

/** A collection's requests by what the contract makes of them. Empty groups are left out. */
export function byState(requests: UsageVerdict[]): { state: UsageState; requests: UsageVerdict[] }[] {
  return USAGE_STATES.map((state) => ({ state, requests: requests.filter((request) => request.state === state) })).filter((group) => group.requests.length > 0);
}

/** A commit shown short; a branch or an address as it is. */
export function shortRev(revision: string): string {
  return /^[0-9a-f]{40}$/.test(revision) ? revision.slice(0, 7) : revision;
}
