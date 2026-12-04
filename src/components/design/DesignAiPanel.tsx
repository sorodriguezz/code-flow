/**
 * The AI side of «Diseño»: ask for screens, flows or changes with any engine of the «Diseño» row
 * (a reference image goes with it where the engine sees images), ask for a UX critique, or review
 * accessibility and have it fixed. Whatever the model — or a chat of a repository — proposes waits
 * here as operations: preview it on the canvas, accept all, some, or none.
 */
import { useEffect, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { ArrowUp, Check, Eye, EyeOff, ImagePlus, ShieldCheck, Sparkles, X, MessageSquareText, Square } from "lucide-react";
import type { DesignA11yFinding, DesignOp, DesignProposal } from "../../types/design";
import { useDesignStore } from "../../state/designStore";
import { useT } from "../../state/languageStore";
import { designA11y, designGenerate } from "../../lib/tauri/designCommands";
import { isCancellation, newRunId, useAiRunStore } from "../../state/aiRunStore";
import { pushErrorToast } from "../../state/toastStore";
import { ChatModelPicker } from "../ai/ChatModelPicker";
import { Button } from "../common/Button";
import { Markdown } from "../common/Markdown";

const SUGGESTIONS = ["design.suggest.login", "design.suggest.onboarding", "design.suggest.dashboard", "design.suggest.denser", "design.suggest.dark"] as const;

/** One line for an operation, so a person can choose among them. */
export function describeOp(op: DesignOp): string {
  switch (op.op) {
    case "add_screen":
      return `+ ${op.screen.name ?? "screen"}`;
    case "add_node":
      return `+ ${op.node.name ?? op.node.type}${op.node.props?.text ? ` «${String(op.node.props.text).slice(0, 30)}»` : ""}`;
    case "update_node":
      return `✎ ${op.id}${op.breakpoint ? ` @${op.breakpoint}` : ""}: ${[...Object.keys(op.layout ?? {}), ...Object.keys(op.style ?? {}), ...Object.keys(op.props ?? {})].join(", ")}`;
    case "remove_node":
      return `− ${op.id}`;
    case "move_node":
      return `↕ ${op.id} → ${op.parent}`;
    case "set_token":
      return `◆ {${op.group}.${op.name}} = ${op.value ?? "—"}${op.dark ? ` / ${op.dark}` : ""}`;
    case "add_component":
      return `◇ ${op.component.name}`;
    case "make_component":
      return `◇ ${op.name} ← ${op.node}`;
    case "set_interactions":
      return `⇢ ${op.id}: ${op.interactions.map((i) => `${i.on} → ${i.action}${i.target ? ` ${i.target}` : ""}`).join(", ")}`;
    case "add_flow":
      return `⇢ ${op.flow.from} → ${op.flow.to}${op.flow.label ? ` (${op.flow.label})` : ""}`;
    default:
      return op.op.replace(/_/g, " ");
  }
}

export function DesignAiPanel() {
  const t = useT();
  const current = useDesignStore((s) => s.current);
  const selection = useDesignStore((s) => s.selection);
  const activeScreen = useDesignStore((s) => s.activeScreen);
  const proposals = useDesignStore((s) => s.proposals);
  const refresh = useDesignStore((s) => s.refreshProposals);
  const select = useDesignStore((s) => s.select);
  const setScreen = useDesignStore((s) => s.setScreen);
  const [prompt, setPrompt] = useState("");
  const [images, setImages] = useState<string[]>([]);
  const [run, setRun] = useState<{ id: string; kind: string } | null>(null);
  const [critique, setCritique] = useState<string | null>(null);
  const [findings, setFindings] = useState<DesignA11yFinding[] | null>(null);

  useEffect(() => {
    setCritique(null);
    setFindings(null);
  }, [current?.id]);

  if (!current) return null;

  const go = async (mode: "edit" | "critique" | "a11y", text: string) => {
    if (run) return;
    const id = newRunId("design");
    setRun({ id, kind: mode });
    try {
      const r = await designGenerate({ id: current.id, mode, prompt: text, screen: activeScreen, selection, images, runId: id });
      if (mode === "critique") setCritique(r.summary);
      if (r.unreadable.length) pushErrorToast(t("design.unreadableOps", { count: r.unreadable.length }));
      if (!r.proposal && mode !== "critique") pushErrorToast(r.summary || t("design.noChanges"));
      if (mode === "edit") {
        setPrompt("");
        setImages([]);
      }
      await refresh();
      if (r.proposal) void useDesignStore.getState().previewProposal(r.proposal.id);
    } catch (e) {
      if (!isCancellation(e)) pushErrorToast(String(e));
    } finally {
      setRun(null);
    }
  };

  const review = async () => {
    try {
      setFindings(await designA11y(current.id, null));
    } catch (e) {
      pushErrorToast(String(e));
    }
  };

  const attach = async () => {
    const picked = await openDialog({ multiple: true, filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "gif"] }] });
    if (!picked) return;
    setImages((prev) => [...prev, ...(Array.isArray(picked) ? picked : [picked])].slice(0, 4));
  };

  const pending = proposals.filter((p) => p.status === "pending");
  const decided = proposals.filter((p) => p.status !== "pending").slice(0, 5);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        {pending.map((p) => (
          <ProposalCard key={p.id} proposal={p} />
        ))}
        {critique && (
          <div className="border-b border-[var(--cf-border)] p-3">
            <div className="mb-1 flex items-center justify-between text-[11px] font-medium uppercase tracking-wide text-[var(--cf-text-muted)]">
              {t("design.critique")}
              <button type="button" onClick={() => setCritique(null)} aria-label={t("design.close")}>
                <X size={12} />
              </button>
            </div>
            <div className="text-[12.5px]">
              <Markdown source={critique} />
            </div>
          </div>
        )}
        {findings && (
          <div className="border-b border-[var(--cf-border)] p-3">
            <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium uppercase tracking-wide text-[var(--cf-text-muted)]">
              {t("design.a11yTitle", { count: findings.length })}
              <button type="button" onClick={() => setFindings(null)} aria-label={t("design.close")}>
                <X size={12} />
              </button>
            </div>
            {findings.length === 0 && <div className="text-[12px] text-[var(--cf-success)]">{t("design.a11yClean")}</div>}
            {findings.map((f, i) => (
              <button
                key={i}
                type="button"
                onClick={() => {
                  setScreen(f.screen);
                  if (f.node) select([f.node]);
                }}
                className="mb-1 flex w-full items-start gap-1.5 rounded-md p-1 text-left text-[12px] hover:bg-[var(--cf-hover)]"
              >
                <span className={`mt-[3px] h-2 w-2 shrink-0 rounded-full ${f.severity === "error" ? "bg-[var(--cf-danger)]" : f.severity === "warning" ? "bg-[var(--cf-warning)]" : "bg-[var(--cf-text-faint)]"}`} />
                <span className="text-[var(--cf-text)]">{f.message}</span>
              </button>
            ))}
            {findings.some((f) => f.severity !== "info") && (
              <Button size="sm" variant="secondary" className="mt-1" disabled={!!run} onClick={() => void go("a11y", "")}>
                <Sparkles size={13} /> {t("design.fixWithAi")}
              </Button>
            )}
          </div>
        )}
        {pending.length === 0 && !critique && !findings && (
          <div className="p-3 text-[12px] leading-relaxed text-[var(--cf-text-muted)]">{t("design.aiIntro")}</div>
        )}
        {decided.length > 0 && (
          <div className="p-3">
            <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-[var(--cf-text-muted)]">{t("design.history")}</div>
            {decided.map((p) => (
              <div key={p.id} className="flex items-center gap-1.5 py-0.5 text-[11.5px] text-[var(--cf-text-muted)]">
                {p.status === "rejected" ? <X size={11} /> : <Check size={11} className="text-[var(--cf-success)]" />}
                <span className="truncate">{p.summary || p.prompt || t(`design.origin.${p.origin}` as never)}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="grid gap-2 border-t border-[var(--cf-border)] p-2.5">
        <div className="flex flex-wrap gap-1">
          <Button size="sm" variant="ghost" disabled={!!run} onClick={() => void go("critique", "")}>
            <MessageSquareText size={13} /> {t("design.critiqueAction")}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void review()}>
            <ShieldCheck size={13} /> {t("design.a11yAction")}
          </Button>
        </div>
        {!prompt && (
          <div className="flex flex-wrap gap-1">
            {SUGGESTIONS.map((k) => (
              <button key={k} type="button" disabled={!!run} onClick={() => setPrompt(t(k))} className="rounded-full border border-[var(--cf-border)] px-2 py-[1px] text-[11px] text-[var(--cf-text)] hover:border-[var(--cf-accent)] hover:text-[var(--cf-accent)]">
                {t(k)}
              </button>
            ))}
          </div>
        )}
        {images.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {images.map((p) => (
              <span key={p} className="flex items-center gap-1 rounded bg-[var(--cf-hover)] px-1.5 text-[11px] text-[var(--cf-text)]">
                {p.split(/[\\/]/).pop()}
                <button type="button" aria-label={t("design.delete")} onClick={() => setImages(images.filter((x) => x !== p))}>
                  <X size={10} />
                </button>
              </span>
            ))}
          </div>
        )}
        <div className="rounded-[10px] border border-[var(--cf-field-border)] bg-[var(--cf-field)] focus-within:border-[var(--cf-accent)]">
          <textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                if (prompt.trim()) void go("edit", prompt.trim());
              }
            }}
            rows={3}
            placeholder={selection.length ? t("design.promptSelection") : t("design.prompt")}
            className="block w-full resize-none bg-transparent px-2.5 pt-2 text-[12.5px] text-[var(--cf-text)] outline-none"
          />
          <div className="flex items-center gap-1 px-1.5 pb-1.5">
            <ChatModelPicker task="design" liveModel={null} chatActive={false} variant="chip" />
            <button type="button" title={t("design.attachImage")} aria-label={t("design.attachImage")} onClick={() => void attach()} className="grid h-7 w-7 place-items-center rounded-md text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)]">
              <ImagePlus size={14} />
            </button>
            <span className="ml-auto" />
            {run ? (
              <button type="button" aria-label={t("design.stop")} onClick={() => void useAiRunStore.getState().cancel(run.id)} className="grid h-7 w-7 place-items-center rounded-full bg-[var(--cf-text)] text-[var(--cf-bg)]">
                <Square size={11} />
              </button>
            ) : (
              <button type="button" aria-label={t("design.send")} disabled={!prompt.trim()} onClick={() => void go("edit", prompt.trim())} className="grid h-7 w-7 place-items-center rounded-full bg-[var(--cf-accent)] text-[var(--cf-on-accent)] disabled:opacity-40">
                <ArrowUp size={14} />
              </button>
            )}
          </div>
        </div>
        {run && <div className="text-[11.5px] text-[var(--cf-text-muted)]">{t(run.kind === "critique" ? "design.thinkingCritique" : "design.thinking")}</div>}
      </div>
    </div>
  );
}

function ProposalCard({ proposal }: { proposal: DesignProposal }) {
  const t = useT();
  const preview = useDesignStore((s) => s.preview);
  const previewProposal = useDesignStore((s) => s.previewProposal);
  const decide = useDesignStore((s) => s.decide);
  const [chosen, setChosen] = useState<Set<number>>(() => new Set(proposal.ops.map((_, i) => i)));
  const showing = preview?.proposalId === proposal.id;
  const failed = showing ? new Map(preview!.outcomes.filter((o) => !o.ok).map((o) => [o.index, o.error ?? ""])) : new Map<number, string>();
  const accept = chosen.size === proposal.ops.length ? null : [...chosen].sort((a, b) => a - b);

  const toggle = (i: number) => {
    const next = new Set(chosen);
    if (next.has(i)) next.delete(i);
    else next.add(i);
    setChosen(next);
    if (showing) void previewProposal(proposal.id, next.size === proposal.ops.length ? null : [...next].sort((a, b) => a - b));
  };

  return (
    <div className={`border-b border-[var(--cf-border)] p-3 ${showing ? "bg-[var(--cf-accent-soft)]" : ""}`}>
      <div className="mb-1 flex items-center gap-1.5 text-[11px] text-[var(--cf-text-muted)]">
        <Sparkles size={12} className="text-[var(--cf-accent)]" />
        <span className="font-medium uppercase tracking-wide">{t(`design.origin.${proposal.origin}` as never)}</span>
        <span className="ml-auto">{t("design.opsCount", { count: proposal.ops.length })}</span>
      </div>
      {proposal.prompt && <div className="mb-1 text-[11.5px] italic text-[var(--cf-text-muted)]">«{proposal.prompt}»</div>}
      {proposal.summary && <div className="mb-2 text-[12.5px] text-[var(--cf-text)]">{proposal.summary}</div>}
      <details className="mb-2">
        <summary className="cursor-pointer text-[11.5px] text-[var(--cf-text-muted)]">{t("design.chooseOps")}</summary>
        <div className="mt-1 max-h-[200px] overflow-y-auto">
          {proposal.ops.map((op, i) => (
            <label key={i} className="flex items-start gap-1.5 py-0.5 text-[11.5px]">
              <input type="checkbox" className="mt-[3px]" checked={chosen.has(i)} onChange={() => toggle(i)} />
              <span className={failed.has(i) ? "text-[var(--cf-danger)]" : "text-[var(--cf-text)]"} title={failed.get(i)}>
                {describeOp(op)}
              </span>
            </label>
          ))}
        </div>
      </details>
      <div className="flex flex-wrap gap-1.5">
        <Button size="sm" variant="secondary" onClick={() => void previewProposal(showing ? null : proposal.id, accept)}>
          {showing ? <EyeOff size={13} /> : <Eye size={13} />} {showing ? t("design.hidePreview") : t("design.showPreview")}
        </Button>
        <Button size="sm" variant="primary" disabled={chosen.size === 0} onClick={() => void decide(proposal.id, accept)}>
          <Check size={13} /> {accept ? t("design.acceptChosen", { count: chosen.size }) : t("design.acceptAll")}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => void decide(proposal.id, [])}>
          <X size={13} /> {t("design.reject")}
        </Button>
      </div>
    </div>
  );
}
