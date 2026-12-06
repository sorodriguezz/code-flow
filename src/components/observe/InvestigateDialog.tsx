/**
 * «Investigar»: what the telemetry says about one service over a stretch of time — three series,
 * its log lines, its traces — read from the sources the workspace has saved. Nothing here is a
 * dashboard: it opens on a service, answers, and leaves a runbook as a note when asked.
 *
 * The three tabs stay mounted, so each has its answer by the time the runbook is written.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Activity, NotebookPen, Plus, RefreshCw, Settings2 } from "lucide-react";
import { ApiModal } from "../api/ApiModal";
import { buttonClass, iconButtonClass } from "../common/Button";
import { EmptyState } from "../common/EmptyState";
import { Segmented } from "../common/Segmented";
import { Select } from "../common/Select";
import { Tooltip } from "../common/Tooltip";
import { fieldClass } from "../common/recipes";
import { KIND_LABEL, RANGES, SIGNALS, guessService, rangeLabel, runbook, sourceFor, sourcesFor, type Signal } from "../../lib/observe/model";
import { observeListServices, observeListSources, type ObserveKind, type ObserveLogs, type ObservePanel, type ObserveSource, type ObserveTraceSummary } from "../../lib/tauri/observeCommands";
import type { TranslationKey } from "../../lib/i18n/translations";
import { useLanguageStore, useT } from "../../state/languageStore";
import { useObserveStore } from "../../state/observeStore";
import { pushErrorToast, pushSuccessToast } from "../../state/toastStore";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { LogsTab } from "./LogsTab";
import { MetricsTab } from "./MetricsTab";
import { SourcesDialog } from "./SourcesDialog";
import { TracesTab } from "./TracesTab";

const TAB_LABEL: Record<Signal, TranslationKey> = { metrics: "observe.tab.metrics", logs: "observe.tab.logs", traces: "observe.tab.traces" };
const FIRST_KIND: Record<Signal, ObserveKind> = { metrics: "prometheus", logs: "loki", traces: "tempo" };

/** Mounted once by the app; draws nothing until «Investigar» is asked for. */
export function InvestigateHost() {
  const request = useObserveStore((s) => s.request);
  const close = useObserveStore((s) => s.close);
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  if (!request || !workspaceId) return null;
  return <InvestigateDialog key={request.service} workspaceId={workspaceId} asked={request.service} onClose={close} />;
}

function InvestigateDialog({ workspaceId, asked, onClose }: { workspaceId: string; asked: string; onClose: () => void }) {
  const t = useT();
  const locale = useLanguageStore((s) => s.language);
  const [sources, setSources] = useState<ObserveSource[] | null>(null);
  const [services, setServices] = useState<string[]>([]);
  const [typed, setTyped] = useState(asked);
  const [service, setService] = useState(asked);
  const [minutes, setMinutes] = useState<number>(60);
  const [tab, setTab] = useState<Signal>("metrics");
  const [tick, setTick] = useState(0);
  const [picked, setPicked] = useState<Partial<Record<Signal, string>>>({});
  const [managing, setManaging] = useState<{ kind: ObserveKind | null } | null>(null);
  const [writing, setWriting] = useState(false);
  // What each tab last answered: the runbook is written from these.
  const seen = useRef<{ panels: Record<"rate" | "errors" | "duration", ObservePanel> | null; logs: ObserveLogs | null; traces: ObserveTraceSummary[] }>({ panels: null, logs: null, traces: [] });
  const matched = useRef(false);

  const load = useCallback(() => {
    void observeListSources(workspaceId)
      .then(setSources)
      .catch((why) => {
        setSources([]);
        pushErrorToast(String(why));
      });
  }, [workspaceId]);
  useEffect(load, [load]);

  // The services every source knows of, together: the name to type is whichever one of them says.
  useEffect(() => {
    if (!sources || sources.length === 0) return;
    let alive = true;
    void Promise.all(sources.map((source) => observeListServices(source.id).catch(() => [] as string[]))).then((lists) => {
      if (!alive) return;
      const all = [...new Set(lists.flat())].sort((a, b) => a.localeCompare(b));
      setServices(all);
      // Opened from a container: its name is matched once to the service the sources call it.
      if (!matched.current && asked) {
        matched.current = true;
        const found = guessService(asked, all);
        if (found && found !== asked) {
          setTyped(found);
          setService(found);
        }
      }
    });
    return () => {
      alive = false;
    };
  }, [sources, asked]);

  const tabs = useMemo(() => SIGNALS.map((signal) => ({ value: signal, label: t(TAB_LABEL[signal]) })), [t]);
  const commit = (name: string) => setService(name.trim());

  const writeRunbook = async () => {
    if (writing || !service) return;
    setWriting(true);
    try {
      const text = runbook(
        {
          service,
          minutes,
          at: new Date().toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" }),
          panels: [
            { title: t("observe.metrics.rate"), panel: seen.current.panels?.rate ?? null },
            { title: t("observe.metrics.errors"), panel: seen.current.panels?.errors ?? null },
            { title: t("observe.metrics.duration"), panel: seen.current.panels?.duration ?? null },
          ],
          logQuery: seen.current.logs?.query ?? "",
          lines: seen.current.logs?.lines ?? [],
          traces: seen.current.traces,
        },
        {
          title: t("observe.runbook.title"),
          window: t("observe.runbook.window"),
          metrics: t("observe.tab.metrics"),
          last: t("observe.runbook.last"),
          peak: t("observe.runbook.peak"),
          logs: t("observe.tab.logs"),
          traces: t("observe.tab.traces"),
          failed: t("observe.traces.failed"),
          nothing: t("observe.runbook.nothing"),
          happened: t("observe.runbook.happened"),
          done: t("observe.runbook.done"),
          next: t("observe.runbook.next"),
        },
        locale,
      );
      const [{ ensureNotesStoreLoaded, useNotesStore }, { showAppHere }] = await Promise.all([import("../../state/notesStore"), import("../../lib/codi/actions/shared")]);
      await ensureNotesStoreLoaded();
      const id = await useNotesStore.getState().createNote(null);
      if (!id) throw new Error(t("observe.runbook.failed"));
      useNotesStore.getState().editDraft({ title: `${t("observe.runbook.title")}: ${service}`, content: text });
      await useNotesStore.getState().flush({ interactive: false });
      pushSuccessToast(t("observe.runbook.created"));
      onClose();
      showAppHere("notes");
    } catch (why) {
      pushErrorToast(String(why instanceof Error ? why.message : why));
    } finally {
      setWriting(false);
    }
  };

  const body = (signal: Signal) => {
    const mine = sourcesFor(sources ?? [], signal);
    const source = sourceFor(sources ?? [], signal, picked[signal]);
    if (!source) {
      return (
        <EmptyState
          icon={Activity}
          title={t(`observe.none.${signal}`)}
          subtitle={t(`observe.none.${signal}.hint`)}
          action={
            <button type="button" onClick={() => setManaging({ kind: FIRST_KIND[signal] })} className={buttonClass({ variant: "primary", size: "sm" })}>
              <Plus size={13} />
              {t("observe.sources.add")}
            </button>
          }
        />
      );
    }
    return (
      <>
        {mine.length > 1 && (
          <div className="mb-2 w-[240px]">
            <Select size="sm" value={source.id} onChange={(id) => setPicked((current) => ({ ...current, [signal]: id }))} options={mine.map((one) => ({ value: one.id, label: `${one.name} · ${KIND_LABEL[one.kind]}` }))} ariaLabel={t("observe.sources.title")} />
          </div>
        )}
        {signal === "metrics" && <MetricsTab sourceId={source.id} service={service} minutes={minutes} tick={tick} onPanels={(panels) => (seen.current.panels = panels)} />}
        {signal === "logs" && <LogsTab sourceId={source.id} service={service} minutes={minutes} tick={tick} onLogs={(logs) => (seen.current.logs = logs)} />}
        {signal === "traces" && <TracesTab sourceId={source.id} service={service} minutes={minutes} tick={tick} onTraces={(traces) => (seen.current.traces = traces)} />}
      </>
    );
  };

  return (
    <>
      <ApiModal
        icon={Activity}
        title={t("observe.title")}
        subtitle={t("observe.subtitle")}
        width="max-w-5xl"
        height="h-[84vh]"
        tourAnchor="investigate"
        onClose={onClose}
        toolbar={
          <>
            <button type="button" onClick={() => setManaging({ kind: null })} className={buttonClass({ variant: "ghost", size: "sm" })}>
              <Settings2 size={13} />
              {t("observe.sources.title")}
            </button>
            <button type="button" onClick={() => void writeRunbook()} disabled={writing || !service || !sources?.length} className={buttonClass({ variant: "ghost", size: "sm" })}>
              <NotebookPen size={13} />
              {t("observe.runbook.create")}
            </button>
          </>
        }
      >
        <div className="flex min-h-0 flex-1 flex-col">
          {/* One row, above everything it scopes: the service and the stretch of time are the same for the three tabs. */}
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--cf-border)] px-4 py-2">
            <input
              list="observe-services"
              value={typed}
              placeholder={t("observe.service")}
              aria-label={t("observe.service")}
              spellCheck={false}
              autoFocus
              onChange={(event) => {
                setTyped(event.target.value);
                // Picked from the list: asked at once. Typed: asked on Enter, not on every letter.
                if (services.includes(event.target.value)) commit(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") commit(typed);
              }}
              onBlur={() => commit(typed)}
              className={fieldClass({ size: "sm", className: "w-[240px]" })}
            />
            <datalist id="observe-services">
              {services.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
            <Segmented size="sm" layoutId="observe-range" ariaLabel={t("observe.range")} value={String(minutes)} onChange={(value) => setMinutes(Number(value))} options={RANGES.map((range) => ({ value: String(range), label: rangeLabel(range) }))} />
            <Tooltip label={t("observe.refresh")}>
              <button type="button" aria-label={t("observe.refresh")} onClick={() => setTick((n) => n + 1)} className={iconButtonClass({ size: "sm" })}>
                <RefreshCw size={13} />
              </button>
            </Tooltip>
            <span className="ml-auto">
              <Segmented size="sm" layoutId="observe-tab" ariaLabel={t("observe.title")} value={tab} onChange={setTab} options={tabs} />
            </span>
          </div>
          {sources !== null &&
            SIGNALS.map((signal) => (
              <div key={signal} className={`min-h-0 flex-1 flex-col overflow-auto px-4 py-3 ${tab === signal ? "flex" : "hidden"}`}>
                {body(signal)}
              </div>
            ))}
        </div>
      </ApiModal>
      {managing && (
        <SourcesDialog
          workspaceId={workspaceId}
          sources={sources ?? []}
          startWith={managing.kind}
          onClose={() => setManaging(null)}
          onChanged={() => {
            load();
            setTick((n) => n + 1);
          }}
        />
      )}
    </>
  );
}
