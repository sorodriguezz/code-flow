# Scheduling fixture

A tiny project used by HDP's own tests and as a demonstration of `hdp verify`. It models
reservations as half-open intervals `[start, end)`: adjacent reservations do not overlap.

It has deliberate legacy debt (two TODO markers counted by `scripts/lint.ts`) so the legacy
ratchet can be exercised: verification does not ask to pay that debt, only not to add to it.
