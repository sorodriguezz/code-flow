/**
 * The AI side of «Diseño»: ask for screens, flows or changes with any engine of the «Diseño» row
 * (a reference image goes with it where the engine sees images), ask for a UX critique, or review
 * accessibility and have it fixed. Whatever the model — or a chat of a repository — proposes waits
 * here as operations: preview it on the canvas, accept all, some, or none.
 */
import { useEffect, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { AlertTriangle, ArrowUp, Check, Eye, EyeOff, ImagePlus, Loader2, ScanEye, ShieldCheck, Sparkles, Split, Wand2, X, MessageSquareText, Square, Shuffle } from "lucide-react";
import type { DesignA11yFinding, DesignOp, DesignProposal } from "../../types/design";
import { useDesignStore, type DesignLeftover } from "../../state/designStore";
import { useT } from "../../state/languageStore";
import { designA11y, designGenerate } from "../../lib/tauri/designCommands";
import { layoutFindings } from "./layoutReview";
import { reviewProposal } from "./visualReview";
import { markBuilt } from "./AiCursor";
import { AGENT_COLORS, drewLive, finishLive, startLive, zoneOf } from "./liveRuns";
import { adaptNote, busyNote, collisions, sectionNote, sectionsOf, structureNote } from "./aiCoordination";
import { isCancellation, newRunId, useAiRunStore } from "../../state/aiRunStore";
import { pushErrorToast, pushSuccessToast } from "../../state/toastStore";
import { notify, type NotificationInput } from "../../state/notificationStore";
import { errorDetail, joinDetail, viewOnScreen } from "../../lib/notifyGaps";
import { ChatModelPicker } from "../ai/ChatModelPicker";
import { useTaskProvider } from "../../state/aiProviderStore";
import { AI_PROVIDERS, providerDisplayLabel } from "../../lib/aiProviders";
import { isProviderReady, useProviderStatusStore } from "../../state/providerStatusStore";
import { Button } from "../common/Button";
import { Markdown } from "../common/Markdown";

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
    case "set_direction":
      return `✦ ${op.direction.split("\n").find((l) => l.trim())?.replace(/^#+\s*/, "").slice(0, 60) ?? ""}`;
    default:
      return op.op.replace(/_/g, " ");
  }
}

/**
 * How a design's AI run ended. A generation or a visual review takes minutes, and the person often
 * leaves for another app meanwhile: filed as a notification, quiet when this design is still the one
 * on screen — where the toast (kept for errors and the late fixes) is the immediate answer.
 */
function announceDesign(
  design: { id: string; name: string; workspaceId: string },
  input: Pick<NotificationInput, "titleKey" | "params" | "status"> & { detail?: string },
  toast?: string,
) {
  const here = viewOnScreen("design") && useDesignStore.getState().current?.id === design.id;
  if (here && toast) (input.status === "error" ? pushErrorToast : pushSuccessToast)(toast);
  notify({
    ...input,
    source: "design",
    workspaceId: design.workspaceId,
    detail: joinDetail(design.name, input.detail),
    target: { view: "design" },
    key: `design:${design.id}`,
    seenHere: here,
  });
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
  const agents = useDesignStore((s) => s.aiAgents);
  const running = Object.entries(agents);
  const [critique, setCritique] = useState<string | null>(null);
  const [findings, setFindings] = useState<DesignA11yFinding[] | null>(null);
  const provider = useTaskProvider("design");
  const leftovers = useDesignStore((s) => s.leftovers);
  const ready = useProviderStatusStore((s) => s.byProvider);
  // «Repartir entre IAs»: on, and with which engines (2 or 3, the «Diseño» row's first).
  const [splitOn, setSplitOn] = useState(false);
  // «Revisión visual»: after a proposal arrives, the AI looks at it drawn and fixes it once. On by
  // default; the person can turn it off (it costs one more request).
  const [visualOn, setVisualOn] = useState(() => localStorage.getItem(VISUAL_KEY) !== "0");
  // «2 direcciones»: two proposals with opposite directions, to choose from.
  const [twoWays, setTwoWays] = useState(false);
  /** Proposals whose visual review is still looking: their card says so. */
  const [reviewing, setReviewing] = useState<Set<string>>(() => new Set());
  const [splitWith, setSplitWith] = useState<string[]>([]);
  const engines = AI_PROVIDERS.filter((p) => p.available && isProviderReady(ready, p.id)).map((p) => p.id);

  useEffect(() => {
    setCritique(null);
    setFindings(null);
  }, [current?.id]);

  if (!current) return null;

  /**
   * One request. Several may run at once, each on the engine picked when it was sent — switch the
   * model and send again to have another AI work beside the first, with its own cursor. Each holds a
   * zone (what was selected, or what its answer touches) and is told the others' so it keeps out of
   * them. `opts` is for the requests the panel makes itself: «Adaptar» and «Repartir entre IAs».
   * Resolves to the proposal it left, if any.
   */
  const go = async (
    mode: "edit" | "critique" | "a11y",
    text: string,
    opts: { extra?: string; selection?: string[]; provider?: string; screen?: string | null; keepPrompt?: boolean; review?: boolean; images?: string[]; tag?: string } = {},
  ): Promise<string | null> => {
    const id = newRunId("design");
    const store = useDesignStore.getState();
    const engine = opts.provider ?? provider;
    const named = engine ? providerDisplayLabel(engine, t) : t("design.ai");
    // «2 direcciones»: each card says which one it is, so the two are not taken for each other.
    const label = opts.tag ? `${named} · ${opts.tag}` : named;
    const used = new Set(Object.values(store.aiAgents).map((a) => a.color));
    const color = AGENT_COLORS.find((c) => !used.has(c)) ?? AGENT_COLORS[Object.keys(store.aiAgents).length % AGENT_COLORS.length];
    const sel = opts.selection ?? selection;
    const doc = store.current?.doc ?? current.doc;
    // Who else is at work, and where — said to this one so it works outside their zones.
    const busy = busyNote(
      doc,
      Object.entries(store.aiAgents)
        .filter(([, a]) => a.kind !== "critique")
        .map(([runId, a]) => ({ label: a.label, prompt: a.prompt, zone: a.zone.length ? a.zone : zoneOf(runId) })),
    );
    const extra = [opts.extra, busy].filter(Boolean).join("\n\n") || undefined;
    const agent = { label, color, prompt: text, kind: mode, zone: mode === "critique" ? [] : sel };
    store.setAiAgent(id, agent);
    // Out of the box as soon as it is sent — it is shown above while it is worked on, and comes back
    // if the request fails.
    const sentImages = opts.images ?? (opts.keepPrompt ? [] : images);
    if (mode === "edit" && !opts.keepPrompt) {
      setPrompt("");
      setImages([]);
    }
    // The answer as it streams in, drawn on the canvas with the others running — not a critique,
    // which draws nothing.
    if (mode !== "critique") startLive(current.id, id);
    let proposalId: string | null = null;
    try {
      const r = await designGenerate({
        id: current.id,
        mode,
        prompt: text,
        screen: opts.screen === undefined ? activeScreen : opts.screen,
        selection: sel,
        extra,
        images: sentImages,
        runId: id,
        provider: opts.provider ?? null,
      });
      if (mode === "critique") setCritique(r.summary);
      if (r.unreadable.length) pushErrorToast(t("design.unreadableOps", { count: r.unreadable.length }));
      if (!r.proposal && mode !== "critique") {
        const why = r.summary || t("design.noChanges");
        announceDesign(current, { titleKey: "notifications.gaps.designNoChanges", detail: why.split("\n")[0], status: "warning" }, why);
      } else {
        announceDesign(current, { titleKey: mode === "edit" ? "notifications.gaps.designProposalReady" : "notifications.gaps.designCritiqueReady", status: "success" });
      }
      if (r.proposal) {
        proposalId = r.proposal.id;
        useDesignStore.getState().setProposalAuthor(r.proposal.id, { label, color });
        // Already built on the canvas while it streamed: shown whole, not built a second time.
        if (drewLive(id)) markBuilt(r.proposal.id);
      }
      await refresh();
    } catch (e) {
      if (!isCancellation(e)) announceDesign(current, { titleKey: "notifications.gaps.designFailed", detail: errorDetail(e), status: "error" }, String(e));
      if (mode === "edit" && !opts.keepPrompt) {
        setPrompt((now) => now || text);
        setImages((now) => (now.length ? now : sentImages));
      }
    } finally {
      const now = useDesignStore.getState();
      now.setAiAgent(id, null);
      const others = Object.values(useDesignStore.getState().aiAgents).filter((a) => a.kind !== "critique").length;
      const last = mode === "critique" ? false : finishLive(id, others);
      // With others still drawing, the canvas stays live; the last one to end opens its proposal.
      if (proposalId && (last || mode === "critique")) await useDesignStore.getState().previewProposal(proposalId);
    }
    if (proposalId && mode === "edit" && opts.review && visualOn) await polish(proposalId, text, opts.provider ?? null, opts.screen === undefined ? activeScreen : opts.screen);
    return proposalId;
  };

  /**
   * «Revisión visual» of one proposal: its screens photographed and measured, looked at by an AI told
   * to find faults, its fixes added when they do not make the drawing worse. Shown as a run of its
   * own while it works.
   */
  const polish = async (proposalId: string, ask: string, engine: string | null, screen: string | null) => {
    const proposal = useDesignStore.getState().proposals.find((p) => p.id === proposalId);
    if (!proposal) return;
    const runId = newRunId("design");
    const label = `${engine ? providerDisplayLabel(engine, t) : provider ? providerDisplayLabel(provider, t) : t("design.ai")} · ${t("design.reviewing")}`;
    const author = useDesignStore.getState().proposalAuthors[proposalId];
    useDesignStore.getState().setAiAgent(runId, { label, color: author?.color ?? AGENT_COLORS[0], prompt: ask, kind: "critique", zone: [] });
    setReviewing((now) => new Set(now).add(proposalId));
    try {
      const outcome = await reviewProposal({
        designId: current.id,
        proposal,
        ask,
        screen,
        provider: engine,
        runId,
        labels: {
          found: (text, fixed) => `**${t("design.reviewTitle")}** · ${fixed ? t("design.reviewFixed", { count: fixed }) : t("design.reviewNoFix")}\n\n${text}`,
          discarded: (text, count) => `**${t("design.reviewTitle")}** · ${t("design.reviewDiscarded", { count })}\n\n${text}`,
          clean: `**${t("design.reviewTitle")}** · ${t("design.reviewClean")}`,
        },
      });
      await refresh();
      // Accepted while it looked: its fixes came as a proposal of their own.
      if (outcome.late === "accepted" && outcome.fixed) announceDesign(current, { titleKey: "notifications.gaps.designReviewDone", params: { count: outcome.fixed }, status: "success" }, t("design.reviewLate", { count: outcome.fixed }));
      else if (!outcome.late) announceDesign(current, { titleKey: "notifications.gaps.designReviewDone", params: { count: outcome.fixed }, status: "success" });
      const now = useDesignStore.getState();
      if (!outcome.late && now.preview?.proposalId === proposalId) await now.previewProposal(proposalId);
    } catch (e) {
      if (!isCancellation(e)) announceDesign(current, { titleKey: "notifications.gaps.designReviewFailed", detail: errorDetail(e), status: "error" }, t("design.reviewFailed", { error: String(e) }));
    } finally {
      useDesignStore.getState().setAiAgent(runId, null);
      setReviewing((now) => {
        const next = new Set(now);
        next.delete(proposalId);
        return next;
      });
    }
  };

  /** «Adaptar»: the operations that failed when a proposal was accepted, redone by an AI on the
   *  design as it is now. */
  const adapt = (left: DesignLeftover) => {
    useDesignStore.getState().dismissLeftover(left.proposalId);
    void go("edit", left.prompt || t("design.adaptPrompt"), { extra: adaptNote(left), selection: [], keepPrompt: true });
  };

  /**
   * «Repartir entre IAs»: the first engine lays out the structure — the screen and an empty, named
   * frame per section — which is accepted at once; then every section goes to an engine of the ones
   * picked, in turn, all at the same time, each held to its own section.
   */
  const split = async (text: string, engines: string[]) => {
    setPrompt("");
    setImages([]);
    const store = useDesignStore.getState();
    const before = store.current?.doc;
    if (!before) return;
    const structure = await go("edit", text, { extra: structureNote(engines.length), provider: engines[0], keepPrompt: true });
    if (!structure) {
      setPrompt((now) => now || text);
      return;
    }
    await useDesignStore.getState().decide(structure, null);
    const after = useDesignStore.getState().current?.doc;
    if (!after) return;
    const parts = sectionsOf(before, after);
    if (!parts.sections.length) {
      pushErrorToast(t("design.splitNoSections"));
      return;
    }
    if (parts.screen) setScreen(parts.screen);
    const screen = parts.screen ?? activeScreen;
    await Promise.all(
      parts.sections.map((section, i) =>
        go("edit", text, {
          extra: sectionNote(section, parts.sections),
          selection: [section.id],
          provider: engines[i % engines.length],
          screen,
          keepPrompt: true,
        }),
      ),
    );
  };

  const send = () => {
    const text = prompt.trim();
    if (!text) return;
    if (splitOn && splitWith.length >= 2) void split(text, splitWith);
    else if (twoWays) {
      // Two at once, each told to take the opposite road; both are proposals, the person picks.
      setPrompt("");
      const sent = images;
      setImages([]);
      void Promise.all([
        go("edit", text, { extra: t("design.twoWaysA"), review: true, keepPrompt: true, images: sent, tag: t("design.twoWaysTagA") }),
        go("edit", text, { extra: t("design.twoWaysB"), review: true, keepPrompt: true, images: sent, tag: t("design.twoWaysTagB") }),
      ]).then((ids) => {
        if (ids.every((x) => !x)) {
          setPrompt((now) => now || text);
          setImages((now) => (now.length ? now : sent));
        }
      });
    } else void go("edit", text, { review: true });
  };

  const toggleSplit = () => {
    const on = !splitOn;
    setSplitOn(on);
    if (!on) return;
    if (!Object.keys(useProviderStatusStore.getState().byProvider).length) void useProviderStatusStore.getState().checkAll();
    if (splitWith.length < 2) {
      const first = provider && engines.includes(provider) ? provider : engines[0];
      setSplitWith([first, ...engines.filter((e) => e !== first)].filter(Boolean).slice(0, 2));
    }
  };
  const pickEngine = (id: string) =>
    setSplitWith((now) => (now.includes(id) ? now.filter((x) => x !== id) : now.length >= 3 ? now : [...now, id]));

  const review = async () => {
    try {
      // Accessibility from the design itself, composition from the screens as the canvas draws them.
      const a11y = await designA11y(current.id, null);
      const shown = useDesignStore.getState().current?.doc ?? current.doc;
      setFindings([...a11y, ...(shown ? layoutFindings(shown, t as never) : [])]);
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
  /** Every pending proposal, oldest first; what fails in one waits for «Adaptar». */
  const acceptAll = async () => {
    for (const p of [...pending].reverse()) await useDesignStore.getState().decide(p.id, null);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        {running.map(([id, agent]) => (
          <div key={id} className="cf-fade-in border-b border-[var(--cf-border)] p-3" style={{ background: `color-mix(in srgb, ${agent.color} 9%, transparent)` }}>
            <div className="mb-1 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide" style={{ color: agent.color }}>
              <Loader2 size={12} className="animate-spin" />
              <span className="truncate">
                {agent.label} · {t(agent.kind === "critique" ? "design.thinkingCritique" : "design.thinking")}
              </span>
              <button
                type="button"
                aria-label={t("design.stop")}
                title={t("design.stop")}
                onClick={() => void useAiRunStore.getState().cancel(id)}
                className="ml-auto grid h-6 w-6 shrink-0 place-items-center rounded-full text-white hover:opacity-90"
                style={{ background: agent.color }}
              >
                <Square size={9} className="fill-current" />
              </button>
            </div>
            {agent.prompt && <div className="text-[12.5px] text-[var(--cf-text)]">«{agent.prompt}»</div>}
          </div>
        ))}
        {running.length === 1 && running[0][1].kind === "edit" && <div className="border-b border-[var(--cf-border)] px-3 py-2 text-[11.5px] text-[var(--cf-text-muted)]">{t("design.parallelHint")}</div>}
        {leftovers.map((left) => (
          <div key={left.proposalId} className="cf-fade-in border-b border-[var(--cf-border)] bg-[color-mix(in_srgb,var(--cf-warning)_9%,transparent)] p-3">
            <div className="mb-1 flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-[var(--cf-warning)]">
              <AlertTriangle size={12} /> {t("design.leftoverTitle", { count: left.ops.length })}
            </div>
            <div className="mb-2 text-[12px] text-[var(--cf-text-muted)]">{t("design.leftoverHint")}</div>
            <div className="mb-2 max-h-[120px] overflow-y-auto">
              {left.ops.map((op, i) => (
                <div key={i} className="truncate text-[11.5px] text-[var(--cf-text)]" title={left.errors[i]}>
                  {describeOp(op)}
                </div>
              ))}
            </div>
            <div className="flex flex-wrap gap-1.5">
              <Button size="sm" variant="primary" onClick={() => adapt(left)}>
                <Wand2 size={13} /> {t("design.adapt")}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => useDesignStore.getState().dismissLeftover(left.proposalId)}>
                <X size={13} /> {t("design.discard")}
              </Button>
            </div>
          </div>
        ))}
        {pending.length > 1 && (
          <div className="flex items-center justify-between border-b border-[var(--cf-border)] px-3 py-1.5 text-[11.5px] text-[var(--cf-text-muted)]">
            {t("design.pendingCount", { count: pending.length })}
            <button type="button" className="font-medium text-[var(--cf-accent)] hover:underline" onClick={() => void acceptAll()}>
              {t("design.acceptEvery")}
            </button>
          </div>
        )}
        {pending.map((p) => (
          <ProposalCard key={p.id} proposal={p} others={pending} reviewing={reviewing.has(p.id)} onPolish={(pp) => void polish(pp.id, pp.prompt, null, activeScreen)} />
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
              <Button size="sm" variant="secondary" className="mt-1" onClick={() => void go("a11y", "", { extra: JSON.stringify(findings.filter((f) => f.severity !== "info"), null, 1) })}>
                <Sparkles size={13} /> {t("design.fixWithAi")}
              </Button>
            )}
          </div>
        )}
        {running.length === 0 && pending.length === 0 && leftovers.length === 0 && !critique && !findings && (
          <div className="p-3 text-[12px] leading-relaxed text-[var(--cf-text-muted)]">{t("design.aiIntro")}</div>
        )}
      </div>

      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2 border-t border-[var(--cf-border)] p-2.5">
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
        {splitOn && (
          <div className="cf-fade-in rounded-[10px] border border-[var(--cf-border)] p-2">
            <div className="mb-1.5 text-[11.5px] text-[var(--cf-text-muted)]">{t("design.splitHint")}</div>
            <div className="flex flex-wrap gap-1">
              {engines.map((id) => {
                const at = splitWith.indexOf(id);
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={at >= 0}
                    onClick={() => pickEngine(id)}
                    className={`flex items-center gap-1 rounded-full border px-2 py-[2px] text-[11.5px] ${at >= 0 ? "border-[var(--cf-accent)] bg-[var(--cf-accent-soft)] text-[var(--cf-text)]" : "border-[var(--cf-border)] text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)]"}`}
                  >
                    {at >= 0 && <span className="grid h-3.5 w-3.5 place-items-center rounded-full bg-[var(--cf-accent)] text-[9px] text-[var(--cf-on-accent)]">{at + 1}</span>}
                    {providerDisplayLabel(id, t)}
                  </button>
                );
              })}
            </div>
            {splitWith.length < 2 && <div className="mt-1.5 text-[11px] text-[var(--cf-warning)]">{t("design.splitPickTwo")}</div>}
          </div>
        )}
        {/* The repository chat's composer (`PanelChat`), so the two read as one product: inside the
            box what acts on this message — add an image, send it or stop — and under it how it runs:
            the model, sharing out, and the two reviews. */}
        <div className="flex min-w-0 flex-col gap-1.5 rounded-xl border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] p-1.5 focus-within:border-[color-mix(in_oklab,var(--cf-accent)_45%,var(--cf-border))]">
          <textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send();
              }
            }}
            rows={2}
            placeholder={selection.length ? t("design.promptSelection") : t("design.prompt")}
            className="max-h-[180px] w-full resize-none bg-transparent px-1.5 py-1 text-[13px] leading-relaxed text-[var(--cf-text)] outline-none placeholder:text-[var(--cf-text-muted)]"
          />
          <div className="flex min-w-0 items-center gap-1.5 px-0.5">
            <button
              type="button"
              title={t("design.attachImage")}
              aria-label={t("design.attachImage")}
              onClick={() => void attach()}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
            >
              <ImagePlus size={14} />
            </button>
            <span className="flex-1" />
            {/* Always a send: another request runs beside the ones at work. With nothing typed while
                something runs, it stops them all — the chat's own Stop. */}
            {!prompt.trim() && running.length > 0 ? (
              <button
                type="button"
                title={t("design.stopAll")}
                onClick={() => running.forEach(([id]) => void useAiRunStore.getState().cancel(id))}
                className="flex shrink-0 items-center gap-1 rounded-lg border border-[var(--cf-border)] px-2 py-0.5 text-[11px] text-[var(--cf-text-muted)] hover:border-[var(--cf-danger)] hover:text-[var(--cf-danger)]"
              >
                <Square size={9} className="fill-current" />
                {t("chat.stop")}
              </button>
            ) : (
              <button
                type="button"
                title={t("design.send")}
                aria-label={t("design.send")}
                disabled={!prompt.trim()}
                onClick={send}
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[var(--cf-accent-fill)] text-[var(--cf-on-accent)] hover:bg-[color-mix(in_oklab,var(--cf-accent-fill)_86%,var(--cf-text))] disabled:opacity-40"
              >
                <ArrowUp size={13} />
              </button>
            )}
          </div>
        </div>
        {/* One row, never two: the model's name gives way (truncated) and the three actions keep to
            their icons at the right, their names in the tooltip. */}
        <div className="flex min-w-0 items-center gap-1 px-1">
          <ChatModelPicker task="design" liveModel={null} chatActive={false} className="min-w-0 shrink" />
          <span className="flex-1" />
          <button
            type="button"
            aria-pressed={splitOn}
            title={t("design.splitTitle")}
            aria-label={t("design.splitTitle")}
            onClick={toggleSplit}
            className={chipClass(splitOn)}
          >
            <Split size={13} />
            {splitOn && <span className="tabular-nums">{splitWith.length}</span>}
          </button>
          <button
            type="button"
            title={t("design.critiqueAction")}
            aria-label={t("design.critiqueAction")}
            disabled={running.some(([, a]) => a.kind === "critique")}
            onClick={() => void go("critique", "")}
            className={chipClass(false)}
          >
            <MessageSquareText size={13} />
          </button>
          <button type="button" title={t("design.visualReview")} aria-label={t("design.visualReview")} aria-pressed={visualOn} onClick={() => setVisualOn((v) => { localStorage.setItem(VISUAL_KEY, v ? "0" : "1"); return !v; })} className={chipClass(visualOn)}>
            <ScanEye size={13} />
          </button>
          <button type="button" title={t("design.twoWays")} aria-label={t("design.twoWays")} aria-pressed={twoWays} onClick={() => setTwoWays((v) => !v)} className={chipClass(twoWays)}>
            <Shuffle size={13} />
          </button>
          <button type="button" title={t("design.a11yAction")} aria-label={t("design.a11yAction")} onClick={() => void review()} className={chipClass(false)}>
            <ShieldCheck size={13} />
          </button>
        </div>
      </div>
    </div>
  );
}

const VISUAL_KEY = "cf.design.visualReview";

/** A chip under the composer, as the chat's «Plan» is: muted, tinted with the accent while on. */
const chipClass = (on: boolean) =>
  `flex h-6 min-w-6 shrink-0 items-center justify-center gap-1 rounded-md px-1 text-[11px] disabled:opacity-40 ${
    on ? "bg-[color-mix(in_oklab,var(--cf-accent)_14%,transparent)] text-[var(--cf-accent)]" : "text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
  }`;

function ProposalCard({ proposal, others, reviewing, onPolish }: { proposal: DesignProposal; others: DesignProposal[]; reviewing: boolean; onPolish: (p: DesignProposal) => void }) {
  const t = useT();
  const preview = useDesignStore((s) => s.preview);
  const previewProposal = useDesignStore((s) => s.previewProposal);
  const decide = useDesignStore((s) => s.decide);
  const doc = useDesignStore((s) => s.current?.doc);
  const authors = useDesignStore((s) => s.proposalAuthors);
  const [chosen, setChosen] = useState<Set<number>>(() => new Set(proposal.ops.map((_, i) => i)));
  // A review adds its fixes to the proposal: they come in chosen, like the rest.
  useEffect(() => setChosen(new Set(proposal.ops.map((_, i) => i))), [proposal.ops.length]);
  const showing = preview?.proposalId === proposal.id;
  // A preview's outcomes count the operations it applied — the chosen ones, in order.
  const failed = new Map<number, string>();
  if (showing)
    for (const o of preview!.outcomes)
      if (!o.ok) failed.set(preview!.accept ? (preview!.accept[o.index] ?? o.index) : o.index, o.error ?? "");
  const author = authors[proposal.id];
  const clash = doc ? collisions(doc, proposal, others) : null;
  const nameOf = (id: string) => {
    const other = others.find((o) => o.id === id);
    return authors[id]?.label ?? (other ? t(`design.origin.${other.origin}` as never) : t("design.ai"));
  };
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
        <Sparkles size={12} style={{ color: author?.color ?? "var(--cf-accent)" }} />
        <span className="font-medium uppercase tracking-wide">{author ? author.label : t(`design.origin.${proposal.origin}` as never)}</span>
        <span className="ml-auto">{t("design.opsCount", { count: proposal.ops.length })}</span>
      </div>
      {proposal.prompt && <div className="mb-1 text-[11.5px] italic text-[var(--cf-text-muted)]">«{proposal.prompt}»</div>}
      {proposal.summary && (
        <div className="mb-2 text-[12.5px] text-[var(--cf-text)]">
          <Markdown source={proposal.summary} />
        </div>
      )}
      {reviewing && (
        <div className="mb-2 flex items-start gap-1.5 rounded-md bg-[var(--cf-surface-2,transparent)] px-2 py-1.5 text-[11.5px] text-[var(--cf-text-muted)]">
          <Loader2 size={12} className="mt-[2px] shrink-0 animate-spin" />
          <span>{t("design.reviewingCard")}</span>
        </div>
      )}
      {clash && clash.against.size > 0 && (
        <div className="mb-2 flex items-start gap-1.5 rounded-md bg-[color-mix(in_srgb,var(--cf-warning)_10%,transparent)] px-2 py-1.5 text-[11.5px] text-[var(--cf-text)]">
          <AlertTriangle size={12} className="mt-[2px] shrink-0 text-[var(--cf-warning)]" />
          <span>
            {[...clash.against.entries()].map(([id, count]) => t("design.collides", { count, who: nameOf(id) })).join(" · ")}
            <span className="text-[var(--cf-text-muted)]"> — {t("design.collidesHint")}</span>
          </span>
        </div>
      )}
      <details className="mb-2">
        <summary className="cursor-pointer text-[11.5px] text-[var(--cf-text-muted)]">{t("design.chooseOps")}</summary>
        <div className="mt-1 max-h-[200px] overflow-y-auto">
          {proposal.ops.map((op, i) => (
            <label key={i} className="flex items-start gap-1.5 py-0.5 text-[11.5px]">
              <input type="checkbox" className="mt-[3px]" checked={chosen.has(i)} onChange={() => toggle(i)} />
              <span
                className={failed.has(i) ? "text-[var(--cf-danger)]" : clash?.byOp.has(i) ? "text-[var(--cf-warning)]" : "text-[var(--cf-text)]"}
                title={failed.get(i) ?? (clash?.byOp.has(i) ? t("design.collidesWith", { who: clash.byOp.get(i)!.map(nameOf).join(", ") }) : undefined)}
              >
                {clash?.byOp.has(i) && !failed.has(i) ? "⚠ " : ""}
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
        <Button size="sm" variant="ghost" disabled={reviewing} title={t("design.polishHint")} onClick={() => onPolish(proposal)}>
          <ScanEye size={13} /> {t("design.polish")}
        </Button>
      </div>
    </div>
  );
}
