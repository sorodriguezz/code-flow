/**
 * Tokens pasted into a message, found before it is sent. What is sent stays in the conversation and
 * reaches the provider, so the composer stops there and offers to keep the token out of it.
 *
 * Only formats that are a credential and nothing else — the prefixed tokens `secret_scan.rs` calls
 * critical. A plain password looks like any other word, and stopping a message over a guess would
 * teach people to click through this.
 */

export interface PastedSecret {
  value: string;
  /** What it is, by its own name: a brand, not translated. */
  what: string;
  /** The variable that takes its place in the message. */
  name: string;
}

const KINDS: readonly { re: RegExp; what: string; name: string }[] = [
  { re: /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----[\s\S]+?-----END (?:[A-Z]+ )?PRIVATE KEY-----/g, what: "Private key", name: "PRIVATE_KEY" },
  { re: /\b(?:gh[posur]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{22,})\b/g, what: "GitHub", name: "GITHUB_TOKEN" },
  { re: /\bglpat-[A-Za-z0-9_-]{20,}/g, what: "GitLab", name: "GITLAB_TOKEN" },
  { re: /\bsk-ant-[A-Za-z0-9_-]{20,}/g, what: "Anthropic", name: "ANTHROPIC_API_KEY" },
  { re: /\bsk-proj-[A-Za-z0-9_-]{20,}/g, what: "OpenAI", name: "OPENAI_API_KEY" },
  { re: /\bAIza[0-9A-Za-z_-]{35}/g, what: "Google", name: "GOOGLE_API_KEY" },
  { re: /\bxox[baprs]-[0-9A-Za-z-]{10,}/g, what: "Slack", name: "SLACK_TOKEN" },
  { re: /\b[sr]k_live_[0-9A-Za-z]{16,}\b/g, what: "Stripe", name: "STRIPE_KEY" },
  { re: /\bnpm_[A-Za-z0-9]{36}\b/g, what: "npm", name: "NPM_TOKEN" },
  { re: /\bAccountKey=([A-Za-z0-9+/=]{40,})/g, what: "Azure Storage", name: "AZURE_STORAGE_KEY" },
];

/** The tokens in `text`, each once, with a name of its own. */
export function pastedSecrets(text: string): PastedSecret[] {
  const found: PastedSecret[] = [];
  for (const kind of KINDS) {
    for (const match of text.matchAll(kind.re)) {
      const value = match[1] ?? match[0];
      if (found.some((one) => one.value === value)) continue;
      const same = found.filter((one) => one.what === kind.what).length;
      found.push({ value, what: kind.what, name: same === 0 ? kind.name : `${kind.name}_${same + 1}` });
    }
  }
  return found;
}

/** `text` with each token replaced by its `$NAME`. */
export function withoutSecrets(text: string, secrets: readonly PastedSecret[]): string {
  return [...secrets].sort((a, b) => b.value.length - a.value.length).reduce((out, secret) => out.split(secret.value).join(`$${secret.name}`), text);
}
