/**
 * «Variables» — the repository's environment variables, every file side by side.
 *
 * The tab was called «Entorno» until 2026-12-05, when it was renamed and given the header, the
 * cards and the teaching empty state below: people opened it, saw a title and one line saying no
 * file matched, and left without learning what it was for — and «Entorno» is also what the API
 * client and Containers call something else. The view id (`env`) and the file names kept the old
 * word.
 *
 * Asked for 2026-10-23 as a section of the repository view: «tabla comparativa entre
 * archivos/ambientes: qué variable falta en cuál y cuál está vacía. Avisa si una variable que el
 * código lee no está en `.env.example`. Pasar un secreto al Llavero con un clic». Not the API
 * client's environments: those are request variables, these are the files a program reads.
 *
 * One table per group of comparable files (same folder, same kind — see `lib/env/analysis`); rows
 * are keys, columns are files or profiles. **Values are masked by default and the scan does not even
 * carry them**: a cell's value is fetched on a click on that cell, shown for 30 seconds, and kept only
 * in this component — never in a store, never logged.
 *
 * Top to bottom: what the tab is for, the summary cards (which are also the filter), the legend of
 * the marks a cell can wear, what the code reads, and the tables.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleDashed,
  Eye,
  EyeOff,
  FileCode2,
  FilePlus2,
  Files,
  KeyRound,
  ListFilter,
  LoaderCircle,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  SquareAsterisk,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import { Button, iconButtonClass } from "../common/Button";
import { Checkbox } from "../common/Checkbox";
import { ContextMenu, type MenuItem } from "../common/ContextMenu";
import { Tooltip } from "../common/Tooltip";
import { chipClass, fieldClass, sectionLabelClass, toolbarClass } from "../common/recipes";
import { useLanguageStore, useT } from "../../state/languageStore";
import { useUiStore } from "../../state/uiStore";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { useRepoEnvStore } from "../../state/repoEnvStore";
import { pushErrorToast, pushSuccessToast, useToastStore } from "../../state/toastStore";
import { promptAction } from "../../state/promptStore";
import {
  buildGroups,
  codeKeys,
  exampleDraft,
  filterByCard,
  filterRows,
  summarize,
  usageReport,
  type EnvCard,
  type EnvCell,
  type EnvGroup,
  type EnvRow,
  type ExampleDraft,
  type RowProblem,
} from "../../lib/env/analysis";
import { emptyRepoConfig, ignoreFile, setEnvironment } from "../../lib/env/config";
import { createFile } from "../../lib/tauri/commands";
import { repoEnvAddKey, repoEnvReveal, type EnvSource } from "../../lib/tauri/envCommands";
import type { TranslationKey } from "../../lib/i18n/translations";
import { EnvFilesConfig } from "./EnvFilesConfig";
import { EnvMoveDialog } from "./EnvMoveDialog";
import { useShortcutHandlers } from "../../lib/shortcutHandlers";

/** How long a revealed value stays on screen. */
const REVEAL_MS = 30_000;

const FAMILY_LABEL: Record<EnvGroup["family"], TranslationKey> = {
  dotenv: "env.family.dotenv",
  dotnet: "env.family.dotnet",
  launch: "env.family.launch",
  compose: "env.family.compose",
  spring: "env.family.spring",
  yaml: "env.family.yaml",
  json: "env.family.json",
};

const PROBLEM_LABEL: Record<RowProblem, TranslationKey> = {
  notInExample: "env.problem.notInExample",
  missing: "env.problem.missing",
  onlyOne: "env.problem.onlyOne",
  empty: "env.problem.empty",
};

interface MoveTarget {
  source: EnvSource;
  key: string;
}

export function EnvView() {
  const t = useT();
  const project = useWorkspaceStore((s) => s.activeProject());
  const entry = useRepoEnvStore((s) => (project ? s.byProject[project.id] : undefined));
  const savedConfig = useRepoEnvStore((s) => (project ? s.repoConfig[project.id] : undefined));
  const [query, setQuery] = useState("");
  const [onlyProblems, setOnlyProblems] = useState(false);
  const [card, setCard] = useState<EnvCard>("all");
  const [creating, setCreating] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  const [move, setMove] = useState<MoveTarget | null>(null);
  const [revealed, setRevealed] = useState<Record<string, string>>({});
  const timers = useRef(new Map<string, number>());

  const forget = useCallback(() => {
    for (const timer of timers.current.values()) window.clearTimeout(timer);
    timers.current.clear();
    setRevealed({});
  }, []);

  // A repository is scanned the first time it is shown here, and every value shown for the last
  // one is dropped — and so is its card: "missing" in one repository says nothing about the next.
  useEffect(() => {
    forget();
    setCard("all");
    if (!project) return;
    void useRepoEnvStore.getState().loadConfig(project.id);
    if (!useRepoEnvStore.getState().byProject[project.id]?.scan) void useRepoEnvStore.getState().load(project.id, project.local_path);
  }, [project?.id, project?.local_path, forget]);
  useEffect(() => forget, [forget]);

  const scan = entry?.scan ?? null;
  const usage = entry?.usage ?? null;
  const groups = useMemo(() => (scan ? buildGroups(scan) : []), [scan]);
  const report = useMemo(() => (scan && usage ? usageReport(scan, usage) : null), [scan, usage]);
  const summary = useMemo(() => (scan ? summarize(scan, groups, report) : null), [scan, groups, report]);
  const readKeys = useMemo(() => codeKeys(report), [report]);
  const draft = useMemo(() => (scan && usage ? exampleDraft(scan, usage) : null), [scan, usage]);

  /**
   * ⌘F, ⌘R and ⇧F12. «Quién la usa» is VS Code's «references» for the variable whose row has the
   * focus: one place opens in the editor, several are listed to pick from.
   */
  const viewRoot = useRef<HTMLDivElement>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  const [placesMenu, setPlacesMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  useShortcutHandlers(
    {
      "env.find": () => {
        searchBox.current?.focus();
        searchBox.current?.select();
      },
      "env.refresh": () => {
        if (!project || entry?.loading) return false;
        forget();
        void useRepoEnvStore.getState().load(project.id, project.local_path);
      },
      "env.usages": (event) => {
        const row = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-env-key]") : null;
        const key = row?.dataset.envKey;
        if (!row || !key || !usage) return false;
        const places = usage.reads.filter((read) => read.key === key).flatMap((read) => read.places);
        if (places.length === 0) {
          const es = useLanguageStore.getState().language === "es";
          useToastStore.getState().pushToast(es ? `Ningún código lee ${key}.` : `No code reads ${key}.`, "info");
          return;
        }
        if (places.length === 1) {
          useUiStore.getState().openInEditor(places[0].path, places[0].line);
          return;
        }
        const box = row.getBoundingClientRect();
        setPlacesMenu({
          x: box.left + 12,
          y: box.bottom,
          items: places.map((place) => ({
            label: `${place.path}:${place.line}`,
            icon: FileCode2,
            onClick: () => useUiStore.getState().openInEditor(place.path, place.line),
          })),
        });
      },
    },
    { root: viewRoot },
  );

  if (!project) return null;

  const refresh = () => {
    forget();
    void useRepoEnvStore.getState().load(project.id, project.local_path);
  };
  const rescan = () => {
    forget();
    void useRepoEnvStore.getState().rescan(project.id, project.local_path);
  };

  const reveal = async (source: EnvSource, key: string) => {
    const id = `${source.id}\u0000${key}`;
    if (id in revealed) {
      window.clearTimeout(timers.current.get(id));
      timers.current.delete(id);
      setRevealed((was) => {
        const next = { ...was };
        delete next[id];
        return next;
      });
      return;
    }
    try {
      const value = await repoEnvReveal(project.local_path, source.id, key);
      setRevealed((was) => ({ ...was, [id]: value }));
      timers.current.set(
        id,
        window.setTimeout(() => {
          timers.current.delete(id);
          setRevealed((was) => {
            const next = { ...was };
            delete next[id];
            return next;
          });
        }, REVEAL_MS),
      );
    } catch (error) {
      pushErrorToast(String(error));
    }
  };

  const addToExample = async (path: string, key: string) => {
    try {
      await repoEnvAddKey(project.local_path, path, key);
      pushSuccessToast(t("env.added", { key, file: path }));
      rescan();
    } catch (error) {
      pushErrorToast(String(error));
    }
  };

  // Two commands that cannot do harm between them: `createFile` refuses a path that already has a
  // file (so nothing is ever overwritten), and `repoEnvAddKey` can only append `NAME=` to a dotenv
  // file. The draft holds names the code reads — no command here is ever handed a value.
  const createExample = async (target: ExampleDraft) => {
    setCreating(true);
    try {
      await createFile(project.local_path, target.path);
      for (const key of target.keys) await repoEnvAddKey(project.local_path, target.path, key);
      pushSuccessToast(t("env.example.created", { file: target.path, count: target.keys.length }));
    } catch (error) {
      const message = String(error);
      pushErrorToast(message.includes("already exists") ? t("env.example.exists", { file: target.path }) : message);
    } finally {
      setCreating(false);
      rescan();
    }
  };

  const config = savedConfig ?? emptyRepoConfig();
  const saveConfig = (next: typeof config) => void useRepoEnvStore.getState().saveConfig(project.id, project.local_path, next);

  // A card pressed twice lets go: back to every variable.
  const pick = (next: EnvCard) => setCard((was) => (was === next ? "all" : next));
  const narrowed = card !== "all" || onlyProblems || query.trim() !== "";
  const clearFilters = () => {
    setCard("all");
    setOnlyProblems(false);
    setQuery("");
  };
  // A group nothing in matches is left out while a filter is on: five tables each saying "nothing
  // matches" hid the one that did.
  const shown = groups
    .map((group) => ({ group, rows: filterByCard(filterRows(group.rows, query, onlyProblems), card, readKeys) }))
    .filter(({ rows }) => !narrowed || rows.length > 0);
  const hasFiles = !!scan && scan.files.length > 0;
  // The findings are the `code` card's subject, and noise under `missing` or `empty`.
  const showUsage = card === "all" || card === "code";
  const createAction = draft ? { draft, busy: creating, run: () => void createExample(draft) } : null;

  return (
    <div ref={viewRoot} className="flex h-full min-h-0 flex-col bg-[var(--cf-surface)]">
      {placesMenu && <ContextMenu x={placesMenu.x} y={placesMenu.y} items={placesMenu.items} onClose={() => setPlacesMenu(null)} />}
      <div className={toolbarClass}>
        <SquareAsterisk size={15} className="shrink-0 text-[var(--cf-text-muted)]" />
        <h2 className="text-[14px] font-semibold text-[var(--cf-text)]">{t("env.title")}</h2>
        <div className="flex-1" />
        <div className="relative flex items-center">
          <Search size={13} className="pointer-events-none absolute left-2 text-[var(--cf-text-faint)]" />
          <input
            ref={searchBox}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("env.search")}
            aria-label={t("env.search")}
            className={fieldClass({ size: "sm", className: "w-[200px] pl-7" })}
          />
        </div>
        <label className="flex shrink-0 cursor-pointer select-none items-center gap-1.5 text-[12px] text-[var(--cf-text-muted)]">
          <Checkbox checked={onlyProblems} onChange={setOnlyProblems} />
          <ListFilter size={12} />
          {t("env.onlyProblems")}
        </label>
        <div className="relative">
          <Tooltip label={t("env.files.title")}>
            <button
              type="button"
              aria-label={t("env.files.title")}
              aria-pressed={configOpen}
              data-env-files-toggle
              className={iconButtonClass({ active: configOpen })}
              onClick={() => setConfigOpen((open) => !open)}
            >
              <SlidersHorizontal size={14} />
            </button>
          </Tooltip>
          {configOpen && <EnvFilesConfig projectId={project.id} repoPath={project.local_path} scan={scan} onClose={() => setConfigOpen(false)} />}
        </div>
        <Tooltip label={t("env.refresh")}>
          <button type="button" aria-label={t("env.refresh")} className={iconButtonClass()} onClick={refresh} disabled={entry?.loading}>
            {entry?.loading ? <LoaderCircle size={14} className="animate-spin" /> : <RefreshCw size={14} />}
          </button>
        </Tooltip>
      </div>

      <div className="min-h-0 flex-1 overflow-auto px-4 pb-6">
        <p className="mt-3 max-w-[820px] text-[13px] leading-relaxed text-[var(--cf-text-muted)]">{t("env.intro")}</p>
        {entry?.error && <p className="mt-4 text-[12px] text-[var(--cf-danger)]">{entry.error}</p>}
        {!scan && entry?.loading && (
          <p className="mt-4 flex items-center gap-1.5 text-[12px] text-[var(--cf-text-muted)]">
            <LoaderCircle size={12} className="animate-spin" />
            {t("env.loading")}
          </p>
        )}
        {scan && !hasFiles && (
          <EnvEmptyState
            patterns={scan.config.patterns}
            usageLoading={!!entry?.usageLoading}
            create={createAction}
            onChoose={() => setConfigOpen((open) => !open)}
          />
        )}
        {hasFiles && summary && (
          <>
            {/* The cards are the summary and the filter at once: a count you can press to see what
                it counted. "Files" has no rows to narrow to, so it opens the list of files. */}
            <div role="group" aria-label={t("env.cards.label")} className="mt-3 grid max-w-[1040px] grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-2">
              <SummaryCard
                icon={Files}
                label={t("env.card.files")}
                hint={t("env.card.filesHint")}
                count={summary.files}
                pressed={configOpen}
                filesToggle
                alwaysOn
                onClick={() => setConfigOpen((open) => !open)}
              />
              <SummaryCard
                icon={SquareAsterisk}
                label={t("env.card.variables")}
                hint={t("env.card.variablesHint")}
                count={summary.variables}
                pressed={card === "all"}
                alwaysOn
                onClick={() => setCard("all")}
              />
              <SummaryCard
                icon={CircleAlert}
                label={t("env.card.missing")}
                hint={t("env.card.missingHint")}
                count={summary.missing}
                tone="bad"
                pressed={card === "missing"}
                onClick={() => pick("missing")}
              />
              <SummaryCard
                icon={CircleDashed}
                label={t("env.card.empty")}
                hint={t("env.card.emptyHint")}
                count={summary.empty}
                tone="warn"
                pressed={card === "empty"}
                onClick={() => pick("empty")}
              />
              <SummaryCard
                icon={FileCode2}
                label={t("env.card.code")}
                hint={t("env.card.codeHint")}
                count={entry?.usageLoading ? null : summary.code}
                pendingLabel={t("env.usage.scanning")}
                tone="warn"
                pressed={card === "code"}
                onClick={() => pick("code")}
              />
            </div>
            <Legend className="mt-3" />
          </>
        )}
        {report && showUsage && <UsagePanel report={report} create={createAction} onAdd={(path, key) => void addToExample(path, key)} />}
        {/* In the empty state the same line sits next to the action it is holding back. */}
        {hasFiles && entry?.usageLoading && (
          <p className="mt-3 flex items-center gap-1.5 text-[11px] text-[var(--cf-text-faint)]">
            <LoaderCircle size={11} className="animate-spin" />
            {t("env.usage.scanning")}
          </p>
        )}
        {narrowed && groups.length > 0 && shown.length === 0 && (
          <div className="mt-5 flex flex-wrap items-center gap-2 text-[12px] text-[var(--cf-text-muted)]">
            {/* A variable no file sets has no row: under the `code` card an empty table is not
                "nothing found", the findings are in the list above. */}
            {t(card === "code" && readKeys.size > 0 ? "env.filter.codeNoRows" : "env.noMatches")}
            <Button size="sm" onClick={clearFilters}>
              {t("env.filter.clear")}
            </Button>
          </div>
        )}
        {shown.map(({ group, rows }) => (
          <GroupTable
            key={group.id}
            group={group}
            rows={rows}
            revealed={revealed}
            onReveal={(source, key) => void reveal(source, key)}
            onMove={(source, key) => setMove({ source, key })}
            onAdd={(path, key) => void addToExample(path, key)}
            onOpen={(path, line) => useUiStore.getState().openInEditor(path, line)}
            onRename={async (source) => {
              const label = await promptAction(t("env.renamePrompt", { file: source.sub ? `${source.path} · ${source.sub}` : source.path }), {
                initial: source.environment,
                placeholder: source.environmentAuto,
                allowEmpty: true,
              });
              if (label !== null) saveConfig(setEnvironment(config, source.id, label, source.environmentAuto));
            }}
            onIgnore={(source) => saveConfig(ignoreFile(config, source.path))}
          />
        ))}
      </div>

      {move && (
        <EnvMoveDialog
          projectId={project.id}
          repoPath={project.local_path}
          repoName={project.name}
          sourceId={move.source.id}
          path={move.source.path}
          sub={move.source.sub}
          format={move.source.format}
          envKey={move.key}
          onClose={() => setMove(null)}
          onMoved={rescan}
        />
      )}
    </div>
  );
}

/** The offer to write a first example file: what it would hold, and whether it is being written. */
interface CreateExample {
  draft: ExampleDraft;
  busy: boolean;
  run: () => void;
}

const CARD_TONE = { bad: "text-[var(--cf-danger)]", warn: "text-[var(--cf-warning)]" } as const;

/**
 * One count of the summary, and the button that narrows the tables to what it counted.
 *
 * A count of zero cannot be pressed — there is nothing to show — unless it is the card that is on:
 * the last missing variable being fixed must not leave a filter nobody can let go of. `alwaysOn` is
 * for the two that are not a subset: the files (a popover) and every variable (the way back).
 */
function SummaryCard({
  icon: Icon,
  label,
  hint,
  count,
  pendingLabel,
  tone,
  pressed,
  filesToggle,
  alwaysOn,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  hint: string;
  /** `null` while it is still being worked out. */
  count: number | null;
  pendingLabel?: string;
  tone?: keyof typeof CARD_TONE;
  pressed: boolean;
  /** Marks the card as a switch of the files popover, so pressing it is not "a press outside". */
  filesToggle?: boolean;
  alwaysOn?: boolean;
  onClick: () => void;
}) {
  const idle = !pressed && !alwaysOn && (count === null || count === 0);
  return (
    <button
      type="button"
      aria-pressed={pressed}
      disabled={idle}
      data-env-files-toggle={filesToggle ? "" : undefined}
      onClick={onClick}
      className={`flex min-w-0 flex-col items-start gap-0.5 rounded-lg border px-3 py-2 text-left transition-colors duration-100 disabled:cursor-default ${
        pressed
          ? "border-[var(--cf-accent-line)] bg-[var(--cf-accent-soft)] shadow-[inset_0_0_0_1px_var(--cf-accent-line)]"
          : `border-[var(--cf-border)] bg-[var(--cf-surface-raised)] ${idle ? "" : "hover:border-[var(--cf-border-strong)] hover:bg-[var(--cf-hover)]"}`
      }`}
    >
      <span className="flex w-full min-w-0 items-center gap-1.5 text-[12px] font-medium text-[var(--cf-text)]">
        <Icon size={13} className={`shrink-0 ${pressed ? "text-[var(--cf-accent)]" : "text-[var(--cf-text-muted)]"}`} />
        <span className="truncate">{label}</span>
      </span>
      {count === null ? (
        <span className="flex h-[26px] items-center" role="status" aria-label={pendingLabel}>
          <LoaderCircle size={14} className="animate-spin text-[var(--cf-text-faint)]" />
        </span>
      ) : (
        <span className={`text-[18px] font-semibold leading-[26px] tabular-nums ${count > 0 && tone ? CARD_TONE[tone] : count > 0 ? "text-[var(--cf-text)]" : "text-[var(--cf-text-muted)]"}`}>
          {count}
        </span>
      )}
      <span className="text-[11px] leading-snug text-[var(--cf-text-muted)]">{hint}</span>
    </button>
  );
}

/**
 * The marks of a cell, drawn once: the table, the legend and the empty state's example all use
 * these, so the legend cannot drift from what it explains.
 */
function MissingMark({ label }: { label: string }) {
  return (
    <span aria-label={label} className="font-mono text-[12px] text-[color-mix(in_oklab,var(--cf-danger)_70%,var(--cf-text-faint))]">
      —
    </span>
  );
}

function MaskedMark() {
  return <span className="font-mono tracking-[0.15em] text-[var(--cf-text-muted)]">••••••</span>;
}

/** A missing cell is a tint as much as a dash, so the legend shows the dash on that tint. */
const MISSING_TINT = "bg-[color-mix(in_oklab,var(--cf-danger)_4%,transparent)]";

function Legend({ className = "" }: { className?: string }) {
  const t = useT();
  const items: { id: string; mark: ReactNode; text: string }[] = [
    {
      id: "missing",
      mark: (
        <span aria-hidden className={`inline-flex h-5 w-7 items-center justify-center rounded-[5px] shadow-[inset_0_0_0_1px_var(--cf-border)] ${MISSING_TINT}`}>
          <MissingMark label="" />
        </span>
      ),
      text: t("env.legend.missing"),
    },
    { id: "empty", mark: <span aria-hidden className={chipClass("warn")}>{t("env.cell.empty")}</span>, text: t("env.legend.empty") },
    {
      id: "reference",
      mark: (
        <span aria-hidden className={chipClass("accent")}>
          <KeyRound size={11} />
          {t("env.cell.reference")}
        </span>
      ),
      text: t("env.legend.reference"),
    },
    {
      id: "masked",
      mark: (
        <span aria-hidden className="inline-flex items-center gap-1.5">
          <Eye size={11} className="text-[var(--cf-text-faint)]" />
          <MaskedMark />
        </span>
      ),
      text: t("env.legend.masked", { seconds: REVEAL_MS / 1000 }),
    },
  ];
  return (
    <ul aria-label={t("env.legend.title")} className={`flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-[var(--cf-text-muted)] ${className}`}>
      <li aria-hidden className="font-semibold uppercase tracking-[0.06em] text-[var(--cf-text-faint)]">
        {t("env.legend.title")}
      </li>
      {items.map((item) => (
        <li key={item.id} className="flex items-center gap-1.5">
          {item.mark}
          {item.text}
        </li>
      ))}
    </ul>
  );
}

/** The example in the empty state: what a cell of it shows. Sample names, never a repository's. */
type SampleCell = "masked" | "empty" | "emptyReal" | "missing" | "reference";

const SAMPLE_FILES: { name: string; environment: string; tone: "info" | "neutral" | "warn" }[] = [
  { name: ".env.example", environment: "example", tone: "info" },
  { name: ".env", environment: "base", tone: "neutral" },
  { name: ".env.production", environment: "prod", tone: "warn" },
];

// The badges are the ones `buildGroups` would give these three rows — the example must not teach a
// reading the real table contradicts.
const SAMPLE_ROWS: { key: string; cells: [SampleCell, SampleCell, SampleCell]; problems: RowProblem[] }[] = [
  { key: "DATABASE_URL", cells: ["empty", "masked", "reference"], problems: [] },
  { key: "API_BASE_URL", cells: ["empty", "masked", "missing"], problems: ["onlyOne"] },
  { key: "LOG_LEVEL", cells: ["missing", "masked", "emptyReal"], problems: ["notInExample", "empty"] },
];

function problemTone(problem: RowProblem) {
  return problem === "empty" ? "neutral" : problem === "notInExample" ? "warn" : "bad";
}

function SampleTable() {
  const t = useT();
  const cell = (state: SampleCell) => {
    if (state === "missing") return <MissingMark label={t("env.cell.missing")} />;
    if (state === "masked") return <MaskedMark />;
    if (state === "reference")
      return (
        <span className={chipClass("accent")}>
          <KeyRound size={11} />
          {t("env.cell.reference")}
        </span>
      );
    return <span className={chipClass(state === "emptyReal" ? "warn" : "neutral")}>{t("env.cell.empty")}</span>;
  };
  return (
    <div className="overflow-x-auto rounded-lg border border-[var(--cf-border)]">
      <table className="w-full border-collapse text-[12px]">
        <caption className="sr-only">{t("env.empty.sampleCaption")}</caption>
        <thead>
          <tr className="bg-[var(--cf-sunken)]">
            <th scope="col" className="min-w-[200px] px-3 py-1.5 text-left font-medium text-[var(--cf-text-muted)]">
              {t("env.variable")}
            </th>
            {SAMPLE_FILES.map((file) => (
              <th key={file.name} scope="col" className="min-w-[150px] border-l border-[var(--cf-border)] px-2 py-1.5 text-left font-normal">
                <span className="flex items-center gap-1.5">
                  <span className={chipClass(file.tone)}>{file.environment}</span>
                  <span className="truncate font-mono text-[11px] text-[var(--cf-text-muted)]">{file.name}</span>
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {SAMPLE_ROWS.map((row) => (
            <tr key={row.key} className="border-t border-[var(--cf-border)]">
              <th scope="row" className="px-3 py-1.5 text-left font-normal">
                <span className="flex min-w-0 items-center gap-2">
                  <code className="min-w-0 flex-1 truncate font-mono text-[12px] text-[var(--cf-text)]">{row.key}</code>
                  {row.problems.map((problem) => (
                    <span key={problem} className={`${chipClass(problemTone(problem))} shrink-0 whitespace-nowrap`}>
                      {t(PROBLEM_LABEL[problem], { count: 1 })}
                    </span>
                  ))}
                </span>
              </th>
              {row.cells.map((state, index) => (
                <td key={SAMPLE_FILES[index].name} className={`border-l border-[var(--cf-border)] px-2 py-1.5 align-middle ${state === "missing" ? MISSING_TINT : ""}`}>
                  {cell(state)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * No file matched. Instead of saying only that, it says what the tab looks for, shows what the
 * comparison looks like once there is something to compare, and offers the two ways out: point it
 * at the files, or start an example from what the code already reads.
 */
function EnvEmptyState({
  patterns,
  usageLoading,
  create,
  onChoose,
}: {
  patterns: string[];
  usageLoading: boolean;
  create: CreateExample | null;
  onChoose: () => void;
}) {
  const t = useT();
  return (
    <section className="mt-4 max-w-[820px] rounded-lg border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] p-4">
      <h3 className="text-[14px] font-semibold text-[var(--cf-text)]">{t("env.empty.title")}</h3>
      <p className="mt-1 text-[12px] leading-relaxed text-[var(--cf-text-muted)]">{t("env.empty.body")}</p>
      {patterns.length > 0 && (
        <ul aria-label={t("env.files.patterns")} className="mt-2 flex flex-wrap gap-1">
          {patterns.map((pattern) => (
            <li key={pattern} className={chipClass("neutral", "font-mono")}>
              {pattern}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {/* The same mark as the toolbar's button: both switch the one popover. */}
        <Button variant="primary" data-env-files-toggle onClick={onChoose}>
          <SlidersHorizontal size={13} />
          {t("env.empty.choose")}
        </Button>
        {create && <CreateExampleButton create={create} />}
        {usageLoading && (
          <span className="flex items-center gap-1.5 text-[11px] text-[var(--cf-text-faint)]">
            <LoaderCircle size={11} className="animate-spin" />
            {t("env.usage.scanning")}
          </span>
        )}
      </div>
      {create && <p className="mt-1.5 text-[11px] text-[var(--cf-text-faint)]">{t("env.example.hint", { count: create.draft.keys.length })}</p>}
      <h4 className={`${sectionLabelClass} mt-3 px-0`}>{t("env.empty.sampleTitle")}</h4>
      <SampleTable />
      <Legend className="mt-2.5" />
      <p className="mt-2 text-[11px] text-[var(--cf-text-faint)]">{t("env.empty.sampleNote")}</p>
    </section>
  );
}

function CreateExampleButton({ create, size = "md" }: { create: CreateExample; size?: "sm" | "md" }) {
  const t = useT();
  return (
    <Button size={size} onClick={create.run} disabled={create.busy}>
      {create.busy ? <LoaderCircle size={size === "sm" ? 11 : 13} className="animate-spin" /> : <FilePlus2 size={size === "sm" ? 11 : 13} />}
      {t("env.example.create", { file: create.draft.path })}
    </Button>
  );
}

function UsagePanel({
  report,
  create,
  onAdd,
}: {
  report: ReturnType<typeof usageReport>;
  create: CreateExample | null;
  onAdd: (path: string, key: string) => void;
}) {
  const t = useT();
  const [leftoversOpen, setLeftoversOpen] = useState(false);
  if (report.findings.length === 0 && report.leftovers.length === 0 && !report.noExample) return null;
  return (
    <section className="mt-4 rounded-lg border border-[var(--cf-border)] p-3">
      <h3 className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--cf-text)]">
        <FileCode2 size={14} className="text-[var(--cf-text-muted)]" />
        {t("env.usage.title")}
      </h3>
      {report.noExample && (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
          <p className="flex items-center gap-1.5 text-[12px] text-[var(--cf-warning)]">
            <TriangleAlert size={12} className="shrink-0" />
            {t("env.usage.noExample")}
          </p>
          {/* The warning's own fix, where the warning is. */}
          {create && <CreateExampleButton create={create} size="sm" />}
        </div>
      )}
      {report.findings.length > 0 && (
        <ul className="mt-2 space-y-1">
          {report.findings.map((finding) => (
            <li key={`${finding.read.kind}:${finding.read.key}`} className="flex flex-wrap items-center gap-2 text-[12px]">
              {finding.problem === "undefined" ? (
                <CircleAlert size={12} className="shrink-0 text-[var(--cf-danger)]" />
              ) : (
                <TriangleAlert size={12} className="shrink-0 text-[var(--cf-warning)]" />
              )}
              <code className="font-mono text-[12px] text-[var(--cf-text)]">{finding.read.key}</code>
              <span className="text-[var(--cf-text-muted)]">
                {t(finding.problem === "undefined" ? "env.usage.undefined" : "env.usage.notInExample", { file: finding.example ?? ".env.example" })}
              </span>
              {finding.read.places.slice(0, 2).map((place) => (
                <button
                  key={`${place.path}:${place.line}`}
                  type="button"
                  className="truncate font-mono text-[11px] text-[var(--cf-accent)] hover:underline"
                  onClick={() => useUiStore.getState().openInEditor(place.path, place.line)}
                >
                  {place.path}:{place.line}
                </button>
              ))}
              {finding.read.count > 2 && <span className="text-[11px] text-[var(--cf-text-faint)]">{t("env.usage.more", { count: finding.read.count - 2 })}</span>}
              {finding.example && (
                <Button size="sm" variant="ghost" onClick={() => onAdd(finding.example!, finding.read.key)}>
                  <Plus size={11} />
                  {t("env.usage.addTo", { file: finding.example })}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {report.leftovers.length > 0 && (
        <div className="mt-2">
          <button type="button" className="text-[12px] text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]" onClick={() => setLeftoversOpen((o) => !o)}>
            {t("env.usage.leftovers", { count: report.leftovers.length })}
          </button>
          {leftoversOpen && (
            <p className="mt-1 flex flex-wrap gap-1">
              {report.leftovers.map((left) => (
                <Tooltip key={left.key} label={left.paths.join(", ")}>
                  <span className={chipClass("neutral", "font-mono")}>{left.key}</span>
                </Tooltip>
              ))}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

function GroupTable({
  group,
  rows,
  revealed,
  onReveal,
  onMove,
  onAdd,
  onOpen,
  onRename,
  onIgnore,
}: {
  group: EnvGroup;
  rows: EnvRow[];
  revealed: Record<string, string>;
  onReveal: (source: EnvSource, key: string) => void;
  onMove: (source: EnvSource, key: string) => void;
  onAdd: (path: string, key: string) => void;
  onOpen: (path: string, line?: number) => void;
  onRename: (source: EnvSource) => void;
  onIgnore: (source: EnvSource) => void;
}) {
  const t = useT();
  const [menu, setMenu] = useState<{ source: EnvSource; rect: DOMRect } | null>(null);
  const [open, setOpen] = useState(true);
  const label = [group.dir || t("env.root"), t(FAMILY_LABEL[group.family]), group.service].filter(Boolean).join(" · ");
  const withProblems = group.rows.filter((row) => row.problems.length > 0).length;
  const menuItems = (source: EnvSource): MenuItem[] => [
    { label: t("env.column.open"), icon: FileCode2, onClick: () => onOpen(source.path) },
    { label: t("env.column.rename"), icon: SlidersHorizontal, onClick: () => onRename(source) },
    { label: t("env.files.ignore"), icon: EyeOff, onClick: () => onIgnore(source), separated: true },
  ];

  return (
    <section className="mt-5">
      {/* A heading you can fold: a repository with five groups was one long scroll of tables, and
          the counts say which group is worth opening before you open it (user, 2026-11-19). */}
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="mb-1.5 flex w-full items-center gap-1.5 rounded px-0 py-0.5 text-left hover:text-[var(--cf-text)]"
      >
        {open ? <ChevronDown size={12} className="shrink-0 text-[var(--cf-text-faint)]" /> : <ChevronRight size={12} className="shrink-0 text-[var(--cf-text-faint)]" />}
        <span role="heading" aria-level={3} className={`${sectionLabelClass} px-0`}>{label}</span>
        <span className="text-[11px] tabular-nums text-[var(--cf-text-faint)]">
          {t("env.groupCounts", { vars: group.rows.length, files: group.sources.length })}
        </span>
        {withProblems > 0 && (
          <span className={chipClass("bad")}>
            <TriangleAlert size={10} />
            {withProblems}
          </span>
        )}
      </button>
      {!open ? null : rows.length === 0 ? (
        <p className="text-[12px] text-[var(--cf-text-faint)]">{t("env.groupEmpty")}</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-[var(--cf-border)]">
          <table className="w-full border-collapse text-[12px]">
            <thead>
              <tr className="bg-[var(--cf-sunken)]">
                <th className="sticky left-0 z-10 min-w-[220px] bg-[var(--cf-sunken)] px-3 py-1.5 text-left font-medium text-[var(--cf-text-muted)]">
                  {t("env.variable")}
                </th>
                {group.sources.map((source) => (
                  <th key={source.id} className="min-w-[160px] border-l border-[var(--cf-border)] px-2 py-1.5 text-left font-normal">
                    <div className="flex items-center gap-1.5">
                      <span className={chipClass(source.example ? "info" : source.environment.startsWith("prod") ? "warn" : "neutral")}>{source.environment}</span>
                      <Tooltip label={source.path}>
                        <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[var(--cf-text-muted)]">
                          {source.sub ?? source.path.split("/").pop()}
                        </span>
                      </Tooltip>
                      <button
                        type="button"
                        aria-label={t("env.column.menu")}
                        className={iconButtonClass({ size: "xs" })}
                        onClick={(e) => setMenu({ source, rect: e.currentTarget.getBoundingClientRect() })}
                      >
                        <MoreHorizontal size={12} />
                      </button>
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.key} data-env-key={row.key} className="group/row border-t border-[var(--cf-border)] hover:bg-[var(--cf-hover)]">
                  <td className="sticky left-0 z-10 max-w-[560px] bg-[var(--cf-surface)] px-3 py-1.5 align-middle group-hover/row:bg-[color-mix(in_oklab,var(--cf-text)_5%,var(--cf-surface))]">
                    {/* One line per variable: a long dotted key used to wrap and push its badge onto a
                        second line, so rows were different heights and the table read ragged. The
                        key is cut with an ellipsis (whole on hover) and the badges never wrap. */}
                    <div className="flex min-w-0 items-center gap-2">
                      {/* Focusable, so ⇧F12 («quién la usa») has a row to ask about after a click. */}
                      <code
                        title={row.key}
                        tabIndex={0}
                        className="min-w-0 flex-1 truncate rounded-sm font-mono text-[12px] text-[var(--cf-text)] outline-none focus-visible:ring-1 focus-visible:ring-[var(--cf-accent)]"
                      >
                        {row.key}
                      </code>
                      {row.problems.map((problem) => (
                        <span key={problem} className={`${chipClass(problemTone(problem))} shrink-0 whitespace-nowrap`}>
                          {t(PROBLEM_LABEL[problem], { count: row.missingIn.length })}
                        </span>
                      ))}
                    </div>
                  </td>
                  {group.sources.map((source) => (
                      <Cell
                        key={source.id}
                        cell={row.cells[source.id]}
                        source={source}
                        rowKey={row.key}
                        value={revealed[`${source.id}\u0000${row.key}`]}
                        canAdd={source.example && source.format === "dotenv" && row.cells[source.id].state === "missing"}
                        onReveal={() => onReveal(source, row.key)}
                        onMove={() => onMove(source, row.key)}
                        onAdd={() => onAdd(source.path, row.key)}
                        onOpen={(line) => onOpen(source.path, line)}
                      />
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {menu && (
        <ContextMenu
          x={menu.rect.left}
          y={menu.rect.bottom}
          anchor={{ top: menu.rect.top, bottom: menu.rect.bottom, left: menu.rect.left, right: menu.rect.right, align: "end" }}
          items={menuItems(menu.source)}
          onClose={() => setMenu(null)}
        />
      )}
    </section>
  );
}

function Cell({
  cell,
  source,
  rowKey,
  value,
  canAdd,
  onReveal,
  onMove,
  onAdd,
  onOpen,
}: {
  cell: EnvCell;
  source: EnvSource;
  rowKey: string;
  value: string | undefined;
  canAdd: boolean;
  onReveal: () => void;
  onMove: () => void;
  onAdd: () => void;
  onOpen: (line: number) => void;
}) {
  const t = useT();
  const base = "border-l border-[var(--cf-border)] px-2 py-1.5 align-middle";
  if (cell.state === "missing") {
    return (
      // A dash and a faint tint rather than the word «Falta» in red in every cell: a column of
      // them was a red wall that drowned the one badge on the row that already says what is wrong.
      <td className={`${base} ${MISSING_TINT}`} title={t("env.cell.missing")}>
        <div className="flex items-center gap-1">
          <MissingMark label={t("env.cell.missing")} />
          {canAdd && (
            <Tooltip label={t("env.usage.addTo", { file: source.path })}>
              <button type="button" aria-label={t("env.usage.addTo", { file: source.path })} className={iconButtonClass({ size: "xs" })} onClick={onAdd}>
                <Plus size={11} />
              </button>
            </Tooltip>
          )}
        </div>
      </td>
    );
  }
  const entry = cell.entry!;
  if (cell.state === "reference") {
    return (
      <td className={base}>
        <Tooltip label={t("env.cell.referenceHint", { id: entry.reference ?? "" })}>
          <button type="button" className={chipClass("accent")} onClick={() => onOpen(entry.line)}>
            <KeyRound size={11} />
            {t("env.cell.reference")}
          </button>
        </Tooltip>
      </td>
    );
  }
  if (cell.state === "empty") {
    return (
      <td className={base}>
        <button type="button" className={chipClass(source.example ? "neutral" : "warn")} onClick={() => onOpen(entry.line)}>
          {t("env.cell.empty")}
        </button>
      </td>
    );
  }
  const movable = !entry.refused && !source.example;
  return (
    <td className={base}>
      <div className="flex min-w-0 items-center gap-1">
        <button
          type="button"
          aria-label={t(value === undefined ? "env.cell.reveal" : "env.cell.hide", { key: rowKey })}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded px-1 py-0.5 text-left hover:bg-[var(--cf-hover)]"
          onClick={onReveal}
        >
          {value === undefined ? (
            <>
              <Eye size={11} className="shrink-0 text-[var(--cf-text-faint)]" />
              <MaskedMark />
            </>
          ) : (
            <>
              <EyeOff size={11} className="shrink-0 text-[var(--cf-text-faint)]" />
              <span className="min-w-0 max-w-[260px] select-text truncate font-mono text-[11.5px] text-[var(--cf-text)]" title={value}>
                {value}
              </span>
            </>
          )}
        </button>
        {movable ? (
          <Tooltip label={t("env.cell.move")}>
            <button
              type="button"
              aria-label={t("env.cell.move")}
              className={iconButtonClass({ size: "xs", className: "opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100" })}
              onClick={onMove}
            >
              <KeyRound size={11} />
            </button>
          </Tooltip>
        ) : (
          entry.refused && (
            <Tooltip label={t(entry.refused as TranslationKey)}>
              <span className="opacity-0 group-hover/row:opacity-100">
                <KeyRound size={11} className="text-[var(--cf-text-faint)]" />
              </span>
            </Tooltip>
          )
        )}
      </div>
    </td>
  );
}
