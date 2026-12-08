import { describe, expect, it } from "vitest";
import { pauseResumeAt } from "./chatPause";
import { RESUME_GRACE_MS } from "./chainPause";
import type { ProviderQuota, QuotaLimit } from "../types/domain";

const NOW = Date.parse("2026-12-08T11:00:00Z");
const limit = (kind: string, used: number, resets: string): QuotaLimit => ({ kind, scope: "", used_percent: used, resets_at: resets });
const row = (limits: QuotaLimit[], account: string | null = null, provider = "claude"): ProviderQuota => ({
  provider,
  limits,
  plan: "",
  error: "",
  fetched_at: "",
  account_id: account,
});

describe("pauseResumeAt", () => {
  it("waits for the reset of the fullest limit, with the grace", () => {
    const providers = [row([limit("session", 91, "2026-12-08T14:30:00Z"), limit("weekly", 40, "2026-12-12T09:00:00Z")])];
    expect(pauseResumeAt(providers, "claude", null, NOW)).toBe(Date.parse("2026-12-08T14:30:00Z") + RESUME_GRACE_MS);
    // The week at 98 % is what stops it, so the session's reset would only fail again.
    const week = [row([limit("session", 20, "2026-12-08T14:30:00Z"), limit("weekly", 98, "2026-12-12T09:00:00Z")])];
    expect(pauseResumeAt(week, "claude", null, NOW)).toBe(Date.parse("2026-12-12T09:00:00Z") + RESUME_GRACE_MS);
  });

  it("reads the conversation's own account first, then the provider's", () => {
    const providers = [
      row([limit("session", 95, "2026-12-08T13:00:00Z")], "work"),
      row([limit("session", 95, "2026-12-08T15:00:00Z")], null),
    ];
    expect(pauseResumeAt(providers, "claude", "work", NOW)).toBe(Date.parse("2026-12-08T13:00:00Z") + RESUME_GRACE_MS);
    expect(pauseResumeAt(providers, "claude", "other", NOW)).toBe(Date.parse("2026-12-08T13:00:00Z") + RESUME_GRACE_MS);
  });

  it("never guesses: no reset ahead, no time", () => {
    expect(pauseResumeAt([], "claude", null, NOW)).toBeNull();
    expect(pauseResumeAt([row([limit("session", 95, "2026-12-08T10:00:00Z")])], "claude", null, NOW)).toBeNull();
    expect(pauseResumeAt([row([limit("session", 95, "")])], "claude", null, NOW)).toBeNull();
    expect(pauseResumeAt([row([limit("session", 95, "2026-12-08T14:30:00Z")], null, "codex")], "claude", null, NOW)).toBeNull();
  });
});
