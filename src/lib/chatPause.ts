import type { ProviderQuota } from "../types/domain";
import { RESUME_GRACE_MS } from "./chainPause";

/**
 * When a paused chat may carry on by itself: the reset of the limit that is stopping its engine
 * (`chat_pause.rs`), plus the same slack a parked plan waits (`RESUME_GRACE_MS`), so a clock a few
 * seconds off does not carry on into a refusal.
 *
 * "The limit that is stopping it" is the fullest one of that provider's account — the 5 h session at
 * 90 % or the week at 98 %, whichever is closer to the end — since that is the one whose reset gives
 * the turn room again. The rows of the conversation's own account first; with none read for it, the
 * provider's. `null` when no reset is known, and then the banner does not offer to carry on alone:
 * the time is never guessed.
 */
export function pauseResumeAt(
  providers: readonly ProviderQuota[],
  provider: string,
  accountId: string | null | undefined,
  now: number = Date.now(),
): number | null {
  const ofProvider = providers.filter((row) => row.provider === provider && !row.error);
  const own = ofProvider.filter((row) => row.account_id === (accountId ?? null));
  const rows = own.length > 0 ? own : ofProvider;
  let fullest: { used: number; at: number } | null = null;
  for (const row of rows) {
    for (const limit of row.limits) {
      const at = Date.parse(limit.resets_at);
      if (Number.isNaN(at) || at <= now) continue;
      if (!fullest || limit.used_percent > fullest.used) fullest = { used: limit.used_percent, at };
    }
  }
  return fullest ? fullest.at + RESUME_GRACE_MS : null;
}
