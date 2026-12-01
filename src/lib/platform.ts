import { useState } from "react";
import { arch, platform } from "@tauri-apps/plugin-os";

export type Platform = "macos" | "windows" | "linux" | "unknown";

function resolvePlatform(): Platform {
  try {
    const p = platform();
    return p === "macos" || p === "windows" || p === "linux" ? p : "unknown";
  } catch {
    // The OS plugin is unavailable outside the Tauri shell (plain `vite dev` in a browser).
    // Falling back to the user agent keeps modifier keys correct there instead of silently
    // treating a Mac as a PC.
    if (typeof navigator !== "undefined" && /mac/i.test(navigator.platform)) return "macos";
    return "unknown";
  }
}

let cached: Platform | null = null;

/** Same value as `usePlatform`, callable from non-React code (key handling, stores). Resolved
 * once and memoized — the OS doesn't change while the app runs. */
export function currentPlatform(): Platform {
  if (cached === null) cached = resolvePlatform();
  return cached;
}

export function isMac(): boolean {
  return currentPlatform() === "macos";
}

export function usePlatform(): Platform {
  const [value] = useState<Platform>(currentPlatform);
  return value;
}

let intelMac: boolean | null = null;

/**
 * A Mac with an Intel processor. Some engines exist only for Apple silicon — PyTorch stopped
 * building for Intel Macs at 2.2.2, and MLX is Apple silicon by design — so what needs them is
 * hidden there rather than offered and then failing (2026-11-30).
 */
export function isIntelMac(): boolean {
  if (intelMac === null) {
    try {
      intelMac = isMac() && arch() === "x86_64";
    } catch {
      intelMac = false;
    }
  }
  return intelMac;
}
