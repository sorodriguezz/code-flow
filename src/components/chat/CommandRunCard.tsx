import { useEffect, useState } from "react";
import {
  Check,
  CircleAlert,
  CircleStop,
  Copy,
  SquareTerminal,
  X,
} from "lucide-react";
import { parseOutputDocument, type ParsedRun } from "../../lib/chatPrefixes";
import { readFileText } from "../../lib/tauri/commands";
import { useT } from "../../state/languageStore";

/** Lines shown before «Ver todo». */
const PREVIEW_LINES = 6;

/** Each output read once per session: a sent message does not change. */
const cache = new Map<string, Promise<ParsedRun | null>>();

function load(path: string): Promise<ParsedRun | null> {
  let hit = cache.get(path);
  if (!hit) {
    const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
    hit = readFileText(path.slice(0, cut), path.slice(cut + 1))
      .then(parseOutputDocument)
      .catch(() => null);
    cache.set(path, hit);
  }
  return hit;
}

/**
 * A `!command`'s run, as the chat shows it instead of a file chip: what ran, where, how it ended and
 * how long it took, the last lines it printed and the rest a click away. The file is still what the
 * model reads (`outputDocument`); this is the person's view of it (user report, 2026-12-15: «ni
 * siquiera sé si se ejecutó ni qué devolvió»).
 */
export function CommandRunCard({
  name,
  path,
  onRemove,
}: {
  name: string;
  path: string;
  onRemove?: () => void;
}) {
  const t = useT();
  const [run, setRun] = useState<ParsedRun | null | undefined>(undefined);
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let alive = true;
    void load(path).then((parsed) => alive && setRun(parsed));
    return () => {
      alive = false;
    };
  }, [path]);

  const lines = run?.output ? run.output.split("\n") : [];
  const shown = open ? lines : lines.slice(-PREVIEW_LINES);
  const hidden = lines.length - shown.length;
  const status = run?.status ?? "ok";
  const tone =
    status === "ok"
      ? "var(--cf-success)"
      : status === "failed" || status === "signal"
        ? "var(--cf-danger)"
        : "var(--cf-warning)";
  const Icon =
    status === "ok" ? Check : status === "stopped" ? CircleStop : CircleAlert;
  const said =
    status === "ok"
      ? t("chat.run.ok")
      : status === "failed"
        ? t("chat.run.failed", { code: run?.code ?? "—" })
        : status === "stopped"
          ? t("chat.run.stopped")
          : t("chat.run.signal");

  return (
    <div
      className="w-full max-w-[560px] overflow-hidden rounded-lg border border-[var(--cf-border)] bg-[var(--cf-sunken)] text-left"
      style={{ borderLeft: `3px solid ${tone}` }}
    >
      <div className="flex min-w-0 items-center gap-2 px-2.5 py-1.5">
        <SquareTerminal
          size={13}
          className="shrink-0 text-[var(--cf-text-muted)]"
        />
        <span
          className="min-w-0 flex-1 truncate font-mono text-[12px] text-[var(--cf-text)]"
          title={run?.command ?? name}
        >
          <span className="text-[var(--cf-text-faint)]">$ </span>
          {run?.command ?? name}
        </span>
        {run && (
          <>
            <span
              className="flex shrink-0 items-center gap-1 text-[11px] font-medium"
              style={{ color: tone }}
            >
              <Icon size={12} />
              {said}
            </span>
            <span className="shrink-0 text-[11px] text-[var(--cf-text-faint)]">
              {run.time} · {run.repo}
            </span>
          </>
        )}
        {run?.output && (
          <button
            type="button"
            className="shrink-0 rounded p-0.5 text-[var(--cf-text-faint)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
            title={t("chat.run.copy")}
            aria-label={t("chat.run.copy")}
            onClick={() => {
              void navigator.clipboard.writeText(run.output);
              setCopied(true);
              setTimeout(() => setCopied(false), 1200);
            }}
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
          </button>
        )}
        {onRemove && (
          <button
            type="button"
            className="shrink-0 rounded p-0.5 text-[var(--cf-text-faint)] hover:text-[var(--cf-danger)]"
            title={t("chat.attachRemove")}
            aria-label={t("chat.attachRemove")}
            onClick={onRemove}
          >
            <X size={12} />
          </button>
        )}
      </div>
      {run && (
        <div className="border-t border-[var(--cf-border)]">
          {lines.length === 0 ? (
            <div className="px-2.5 py-1.5 font-mono text-[11.5px] text-[var(--cf-text-faint)]">
              {t("chat.run.noOutput")}
            </div>
          ) : (
            <pre
              className={`overflow-x-auto px-2.5 py-1.5 font-mono text-[11.5px] leading-[1.5] text-[var(--cf-text-muted)] ${open ? "max-h-[360px] overflow-y-auto" : ""}`}
            >
              {shown.join("\n")}
            </pre>
          )}
          {(hidden > 0 || open) && (
            <button
              type="button"
              className="w-full border-t border-[var(--cf-border)] px-2.5 py-1 text-left text-[11px] text-[var(--cf-text-faint)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
              onClick={() => setOpen(!open)}
            >
              {open ? t("chat.run.less") : t("chat.run.more", { n: hidden })}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
