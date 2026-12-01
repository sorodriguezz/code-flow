import type { RowScope } from "../types/domain";

/** What a row's scope becomes, for an optimistic update: what `scope_shares::write` decides too. */
export function scopeAfter(global: boolean, workspaces: string[] | null | undefined, home: string): RowScope {
  if (!global) return "workspace";
  if (!workspaces) return "global";
  return workspaces.some((workspace) => workspace !== home) ? "shared" : "workspace";
}
