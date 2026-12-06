/**
 * «Comparar con lo construido»: the screen on the canvas against the real page built from it.
 *
 * Both are photographed in the same headless browser at the screen's width and measured the same
 * way (`pageProfile`); `design::compare` says where the page departs — a text that is missing, a
 * heading two sizes smaller, a colour that is not in the palette, a button eight pixels shorter.
 * The two pictures are shown side by side, or one over the other with a slider, because a list of
 * measures tells what differs and a picture tells whether it matters.
 *
 * What only eyes can tell — a wrong icon, blocks in another order — is asked of the AI over the
 * same two pictures, on a button: it spends a turn, so it is never run unasked.
 *
 * The comparison is kept in «Estado del commit» (source «Diseño contra lo construido») about this design,
 * on the repository chosen here, so it shows in the repository's tab and in the design's thread.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { BadgeCheck, Columns2, Layers, LoaderCircle, ScanEye, Sparkles, X } from "lucide-react";
import { useDesignStore } from "../../state/designStore";
import { useT } from "../../state/languageStore";
import { openCommitStatus } from "../../state/reviewerViewStore";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { useDialog } from "../../lib/useFocusTrap";
import { designCompareBuilt, designGenerate, type BuiltComparison } from "../../lib/tauri/designCommands";
import { listeningPorts } from "../../lib/tauri/services";
import { pageProfile } from "../../lib/design/pageProfile";
import { screenHtml } from "../../lib/design/screenHtml";
import { screenOf } from "../../lib/design/tree";
import { SEVERITY_LABEL, SEVERITY_TONE } from "../../lib/quality/model";
import { pushErrorToast } from "../../state/toastStore";
import { Button } from "../common/Button";
import { Markdown } from "../common/Markdown";
import { Segmented } from "../common/Segmented";
import { Select } from "../common/Select";
import { chipClass, fieldClass } from "../common/recipes";

const NO_PROJECT = "";

/** `localhost:5173/orders` is an address somebody typed; a browser needs its scheme. */
export function withScheme(address: string): string {
  const text = address.trim();
  if (!text || /^https?:\/\//i.test(text)) return text;
  return `http://${text}`;
}

export function CompareDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const panel = useRef<HTMLDivElement>(null);
  useDialog(panel, true, onClose);
  const current = useDesignStore((s) => s.current);
  const activeScreen = useDesignStore((s) => s.activeScreen);
  const dark = useDesignStore((s) => s.dark);
  const projects = useWorkspaceStore((s) => (current ? s.projectsByWorkspace[current.workspaceId] : undefined));
  const [url, setUrl] = useState("");
  const [projectId, setProjectId] = useState(current?.originProjectId ?? NO_PROJECT);
  const [ports, setPorts] = useState<{ port: number; name: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<BuiltComparison | null>(null);
  const [mode, setMode] = useState<"side" | "over">("side");
  const [mix, setMix] = useState(50);
  const [asking, setAsking] = useState(false);
  const [seen, setSeen] = useState<string | null>(null);

  // The services of this workspace that are listening: the page being built is usually one of them.
  useEffect(() => {
    let live = true;
    listeningPorts()
      .then((all) => {
        if (!live || !current) return;
        setPorts(
          all
            .filter((p) => p.serviceName && (!p.workspaceId || p.workspaceId === current.workspaceId))
            .slice(0, 6)
            .map((p) => ({ port: p.port, name: p.serviceName ?? "" })),
        );
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [current]);

  const screen = current && activeScreen ? screenOf(current.doc, activeScreen) : null;
  const projectOptions = useMemo(
    () => [{ value: NO_PROJECT, label: t("design.compareNoRepo") }, ...(projects ?? []).map((p) => ({ value: p.id, label: p.name }))],
    [projects, t],
  );
  if (!current || !screen) return null;

  const run = async () => {
    const address = withScheme(url);
    if (!address) return;
    setBusy(true);
    setSeen(null);
    try {
      setResult(
        await designCompareBuilt({
          id: current.id,
          screen: screen.name,
          html: screenHtml(current.doc, screen, dark),
          width: screen.width,
          url: address,
          profile: pageProfile.toString(),
          projectId: projectId || null,
        }),
      );
    } catch (error) {
      pushErrorToast(String(error));
    } finally {
      setBusy(false);
    }
  };

  const ask = async () => {
    if (!result) return;
    setAsking(true);
    try {
      const answer = await designGenerate({
        id: current.id,
        mode: "compare",
        prompt: "",
        screen: screen.id,
        images: [result.designShot, result.builtShot],
        extra: JSON.stringify({ pantalla: screen.name, medido: result.findings.map((f) => f.title) }, null, 1),
      });
      setSeen(answer.summary.trim() || t("design.compareAiNothing"));
    } catch (error) {
      pushErrorToast(String(error));
    } finally {
      setAsking(false);
    }
  };

  const real = result?.findings.filter((f) => f.severity !== "info") ?? [];

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/30 p-4" onClick={onClose}>
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={t("design.compareTitle")}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="cf-fade-in flex max-h-[92vh] w-[1120px] max-w-[96vw] flex-col rounded-[14px] border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] shadow-[var(--cf-shadow-modal)]"
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-[var(--cf-border)] px-5 py-3">
          <ScanEye size={16} className="shrink-0 text-[var(--cf-accent)]" />
          <span className="text-[14px] font-medium text-[var(--cf-text)]">{t("design.compareTitle")}</span>
          <span className="truncate text-[12px] text-[var(--cf-text-muted)]">
            {screen.name} · {screen.width}px
          </span>
          <button type="button" className="ml-auto text-[var(--cf-text-muted)]" onClick={onClose} aria-label={t("design.close")}>
            <X size={15} />
          </button>
        </div>

        <div className="shrink-0 border-b border-[var(--cf-border)] px-5 py-3">
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void run();
            }}
          >
            <input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="http://localhost:5173/…"
              aria-label={t("design.compareUrl")}
              autoFocus
              spellCheck={false}
              className={fieldClass({ className: "min-w-[260px] flex-1 font-mono text-[12px]" })}
            />
            <Select value={projectId} onChange={setProjectId} options={projectOptions} ariaLabel={t("design.compareRepo")} className="w-[200px]" />
            <Button type="submit" variant="primary" disabled={busy || !url.trim()}>
              {busy ? <LoaderCircle size={13} className="animate-spin" /> : <ScanEye size={13} />}
              {t(result ? "design.compareAgain" : "design.compareRun")}
            </Button>
          </form>
          {ports.length > 0 && (
            <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11.5px] text-[var(--cf-text-muted)]">
              {t("design.compareRunning")}
              {ports.map((p) => (
                <button key={p.port} type="button" className={chipClass("neutral", "cursor-pointer hover:text-[var(--cf-text)]")} onClick={() => setUrl(`http://localhost:${p.port}/`)}>
                  {p.name} · {p.port}
                </button>
              ))}
            </div>
          )}
        </div>

        {!result ? (
          <p className="px-5 py-10 text-center text-[12.5px] leading-relaxed text-[var(--cf-text-muted)]">{busy ? t("design.compareBusy") : t("design.compareIntro")}</p>
        ) : (
          <div className="flex min-h-0 flex-1">
            <div className="flex min-w-0 flex-1 flex-col border-r border-[var(--cf-border)]">
              <div className="flex shrink-0 items-center gap-3 px-4 py-2">
                <Segmented
                  layoutId="design-compare-mode"
                  size="sm"
                  value={mode}
                  onChange={setMode}
                  options={[
                    { value: "side", label: t("design.compareSide"), icon: Columns2 },
                    { value: "over", label: t("design.compareOver"), icon: Layers },
                  ]}
                />
                {mode === "over" && (
                  <label className="flex items-center gap-2 text-[11.5px] text-[var(--cf-text-muted)]">
                    {t("design.compareDesigned")}
                    <input type="range" min={0} max={100} value={mix} onChange={(e) => setMix(Number(e.target.value))} aria-label={t("design.compareMix")} className="w-40" />
                    {t("design.compareBuilt")}
                  </label>
                )}
                {result.title && <span className="ml-auto truncate text-[11.5px] text-[var(--cf-text-faint)]">{result.title}</span>}
              </div>
              <div className="min-h-0 flex-1 overflow-auto bg-[var(--cf-sunken,var(--cf-bg))] p-4">
                {mode === "side" ? (
                  <div className="grid grid-cols-2 gap-4">
                    <Shot label={t("design.compareDesigned")} src={result.designImage} />
                    <Shot label={t("design.compareBuilt")} src={result.builtImage} />
                  </div>
                ) : (
                  <div className="relative mx-auto w-full max-w-[720px]">
                    <img src={result.designImage} alt={t("design.compareDesigned")} className="block w-full rounded-md border border-[var(--cf-border)]" />
                    <img
                      src={result.builtImage}
                      alt={t("design.compareBuilt")}
                      className="absolute left-0 top-0 block w-full rounded-md"
                      style={{ opacity: mix / 100 }}
                    />
                  </div>
                )}
              </div>
            </div>

            <div className="flex w-[380px] shrink-0 flex-col">
              <div className="flex shrink-0 items-center gap-2 px-4 py-2.5">
                <span className={chipClass(real.length === 0 ? "ok" : result.run?.status === "failed" ? "bad" : "warn")}>
                  {real.length === 0 ? t("design.compareSame") : t("design.compareCount", { count: String(real.length) })}
                </span>
                <span className="flex-1" />
                {result.run?.projectId && (
                  <button
                    type="button"
                    className="flex items-center gap-1 text-[11.5px] text-[var(--cf-accent)] hover:underline"
                    onClick={() => {
                      useWorkspaceStore.getState().setActiveProject(result.run!.projectId);
                      openCommitStatus("design_diff");
                      onClose();
                    }}
                  >
                    <BadgeCheck size={12} /> {t("quality.ws.openStatus")}
                  </button>
                )}
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
                {result.errors.length > 0 && (
                  <p className="mb-2 rounded-md border border-[var(--cf-border)] px-2.5 py-2 text-[11.5px] leading-snug text-[var(--cf-warning)]">
                    {t("design.comparePageErrors", { count: String(result.errors.length) })}
                    <span className="mt-1 block truncate font-mono text-[11px] text-[var(--cf-text-muted)]">{result.errors[0]}</span>
                  </p>
                )}
                {result.findings.length === 0 ? (
                  <p className="py-2 text-[12.5px] leading-relaxed text-[var(--cf-text-muted)]">{t("design.compareSameHint")}</p>
                ) : (
                  <ul className="space-y-1.5">
                    {result.findings.map((finding, index) => (
                      <li key={`${finding.rule}-${index}`} className="rounded-md border border-[var(--cf-border)] px-2.5 py-2">
                        <div className="flex items-start gap-2">
                          <span className={chipClass(SEVERITY_TONE[finding.severity], "mt-[1px]")}>{t(SEVERITY_LABEL[finding.severity])}</span>
                          <span className="min-w-0 flex-1 text-[12.5px] leading-snug text-[var(--cf-text)]">{finding.title}</span>
                        </div>
                        {finding.detail && <p className="mt-1 text-[11.5px] leading-snug text-[var(--cf-text-muted)]">{finding.detail}</p>}
                        {finding.fix && <p className="mt-1 text-[11.5px] leading-snug text-[var(--cf-text-muted)]">{finding.fix}</p>}
                      </li>
                    ))}
                  </ul>
                )}

                <div className="mt-4 border-t border-[var(--cf-border)] pt-3">
                  <div className="flex items-center gap-2">
                    <span className="text-[12px] font-medium text-[var(--cf-text)]">{t("design.compareAiTitle")}</span>
                    <span className="flex-1" />
                    <Button size="sm" variant="ghost" disabled={asking} onClick={() => void ask()}>
                      {asking ? <LoaderCircle size={12} className="animate-spin" /> : <Sparkles size={12} />}
                      {t(seen ? "design.compareAiAgain" : "design.compareAiAsk")}
                    </Button>
                  </div>
                  {seen ? (
                    <Markdown source={seen} className="cf-markdown-preview mt-2 text-[12.5px] leading-relaxed" />
                  ) : (
                    <p className="mt-1 text-[11.5px] leading-snug text-[var(--cf-text-muted)]">{t("design.compareAiHint")}</p>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function Shot({ label, src }: { label: string; src: string }) {
  return (
    <figure className="min-w-0">
      <figcaption className="mb-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--cf-text-faint)]">{label}</figcaption>
      <img src={src} alt={label} className="block w-full rounded-md border border-[var(--cf-border)]" />
    </figure>
  );
}
