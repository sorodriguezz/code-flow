import { MultiSelect } from "../common/MultiSelect";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { Check, ChevronRight, History, Lightbulb, Pencil, Plus, Search, Trash2, Undo2, X } from "lucide-react";
import { buttonClass } from "../common/Button";
import { Checkbox } from "../common/Checkbox";
import { Select } from "../common/Select";
import { chipClass, fieldClass } from "../common/recipes";
import { DateField } from "../common/DateField";
import { useT } from "../../state/languageStore";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { pushErrorToast, pushInfoToast, pushSuccessToast } from "../../state/toastStore";
import {
  aiMemoryConfirm,
  aiMemoryCreate,
  aiMemoryDelete,
  aiMemoryEdit,
  aiMemoryList,
  aiMemoryPropose,
  aiMemoryReview,
  aiMemoryRevisions,
  aiMemorySetStatus,
  aiMemorySettleClash,
  aiMemorySetWorkspaces,
  aiMemorySetGroup,
  aiMemorySetWorkspaceGroup,
  aiMemoryWorkspaceGroups,
  type WorkspaceGroup,
  MEMORY_REVIEW_DAYS,
  type Memory,
  type MemoryFilter,
  type MemoryKind,
  type MemoryPatch,
  type MemoryRevision,
  type MemoryScope,
  type NewMemoryScope,
  type MemoryStatus,
} from "../../lib/tauri/memoryCommands";
import type { TranslationKey } from "../../lib/i18n/translations";

const KIND_KEY: Record<MemoryKind, TranslationKey> = {
  preference: "memory.kindPreference",
  convention: "memory.kindConvention",
  decision: "memory.kindDecision",
  fact: "memory.kindFact",
};

const SCOPE_KEY: Record<MemoryScope, TranslationKey> = {
  global: "memory.scopeGlobal",
  workspace: "memory.scopeWorkspace",
  group: "memory.scopeGroup",
  project: "memory.scopeProject",
  task: "memory.scopeTask",
};

/** Who proposed a memory. Anything else (a future writer) shows as it is stored. */
const SOURCE_KEY: Record<string, TranslationKey> = {
  user: "memory.sourceUser",
  agent: "memory.sourceAgent",
  flow: "memory.sourceFlow",
  experience: "memory.sourceExperience",
};

/** Who changed a memory, in its history. */
const ACTOR_KEY: Record<string, TranslationKey> = {
  user: "memory.sourceUser",
  agent: "memory.sourceAgent",
  flow: "memory.sourceFlow",
  experience: "memory.sourceExperience",
  system: "memory.actorSystem",
};

/** Where a global or workspace memory holds, its own workspace first; empty = everywhere. `null`: a repository's or a task's. */
function placeOf(memory: Memory): string[] | null {
  if (memory.scope === "global") return [];
  if (memory.scope === "workspace" && memory.workspaceId) return [memory.workspaceId, ...(memory.alsoIn ?? [])];
  if (memory.scope === "group") return [];
  return null;
}

const GROUP_LIST_ID = "cf-memory-groups";

/**
 * The group of memories the open workspace is in — «Trabajo», «Personal» — written as it is left.
 * A group's memories hold in every workspace put in it; the names already in use are offered.
 */
function WorkspaceGroupField({ value, names, onCommit }: { value: string; names: string[]; onCommit: (group: string) => void }) {
  const t = useT();
  const [text, setText] = useState(value);
  const commit = () => {
    const next = text.trim();
    if (next !== value) onCommit(next);
  };
  return (
    <label className="flex items-center gap-1.5 text-[11px] text-[var(--cf-text-muted)]" title={t("memory.groupHint")}>
      {t("memory.groupOfWorkspace")}
      <input
        value={text}
        list={GROUP_LIST_ID}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
        }}
        placeholder={t("memory.groupNone")}
        aria-label={t("memory.groupOfWorkspace")}
        className={fieldClass({ size: "sm", className: "w-[120px]" })}
      />
      <datalist id={GROUP_LIST_ID}>
        {names.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
    </label>
  );
}

function sameSet(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id));
}

/**
 * The workspaces a memory holds in: one, several, or none picked for everywhere — a multiple choice
 * with a search box, not a checkbox per workspace across the form. Hidden when there is only one
 * workspace to choose — then «Este workspace» and «En todas partes» say it all.
 */
export function WorkspacePicker({ value, onChange }: { value: string[]; onChange: (ids: string[]) => void }) {
  const t = useT();
  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const options = useMemo(() => workspaces.map((workspace) => ({ value: workspace.id, label: workspace.name })), [workspaces]);
  if (workspaces.length < 2) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <span className="text-[11px] text-[var(--cf-text-muted)]">{t("memory.workspaces")}</span>
      <MultiSelect
        options={options}
        value={value}
        onChange={onChange}
        ariaLabel={t("memory.workspaces")}
        emptyLabel={t("memory.workspacesAll")}
        clearLabel={t("memory.workspacesClear")}
        searchPlaceholder={t("memory.workspacesSearch")}
        noMatchLabel={t("memory.workspacesNoMatch")}
      />
      <span className="text-[11px] text-[var(--cf-text-faint)]">{t(value.length === 0 ? "memory.workspacesEverywhere" : "memory.workspacesOnly", { n: String(value.length) })}</span>
    </div>
  );
}

/** What happened to a memory, in its history. Anything else shows as it is stored. */
const ACTION_KEY: Record<string, TranslationKey> = {
  created: "memory.actionCreated",
  edited: "memory.actionEdited",
  approved: "memory.actionApproved",
  revoked: "memory.actionRevoked",
  candidate: "memory.actionCandidate",
  confirmed: "memory.actionConfirmed",
  distinct: "memory.actionDistinct",
  proposed: "memory.actionProposed",
  flagged: "memory.actionFlagged",
  superseded: "memory.actionSuperseded",
  expired: "memory.actionExpired",
  code_changed: "memory.actionCodeChanged",
  code_restored: "memory.actionCodeRestored",
};

/** Rows per page — the pane pages in SQL instead of loading every memory of every workspace. */
const PAGE = 50;

/** Keep pasted documents and HTML bounded; expanded text scrolls inside the row. */
function MemoryBody({ body }: { body: string }) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const long = body.length > 600 || body.split("\n").length > 4;
  return (
    <div className="min-w-0 max-w-full">
      <p className={`whitespace-pre-wrap [overflow-wrap:anywhere] text-[11px] leading-snug text-[var(--cf-text-muted)] ${expanded ? "max-h-64 overflow-y-auto overscroll-contain" : long ? "line-clamp-4" : ""}`}>
        {expanded || !long ? body : `${body.slice(0, 600)}…`}
      </p>
      {long && <button type="button" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)} className={buttonClass({ variant: "ghost", size: "sm" })}>
        {t(expanded ? "memory.collapseBody" : "memory.expandBody")}
      </button>}
    </div>
  );
}

/** Which memories the list shows: what applies here (the default), one repository, one workspace, or the global ones. */
type Where = "all" | "project" | "workspace" | "group" | "global";
/** A status, or «para revisar» — approved and waiting for the user (see `ai_memory::review`). */
type StatusFilter = "" | MemoryStatus | "review";

/** What a memory is besides its text — shared by the add and the edit forms. */
interface Fields {
  kind: MemoryKind;
  localOnly: boolean;
  /** `yyyy-mm-dd`, or empty for no expiry. */
  expires: string;
  /** The id of the memory this one replaces, or empty. */
  supersedes: string;
}

/** A moment as a date input holds it: the local day, `yyyy-mm-dd`. */
function toDay(ms: number | null): string {
  if (ms == null) return "";
  const date = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The last moment of a local day — "expires on the 3rd" keeps the memory all of the 3rd. */
function fromDay(day: string): number | null {
  const [y, m, d] = day.split("-").map(Number);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d, 23, 59, 59, 999).getTime();
}

const shortDate = (ms: number) => new Date(ms).toLocaleDateString();

/** The fields' part of a patch: an empty expiry or replacement clears it. */
function fieldsPatch(fields: Fields): MemoryPatch {
  const expiresAt = fromDay(fields.expires);
  return {
    kind: fields.kind,
    localOnly: fields.localOnly,
    ...(expiresAt == null ? { clearExpiry: true } : { expiresAt }),
    ...(fields.supersedes ? { supersedes: fields.supersedes } : { clearSupersedes: true }),
  };
}

/** The server-side filter for what the pane shows. With no workspace open, only the global memories. */
function filterFor(where: Where, status: StatusFilter, query: string, workspaceId: string | null, projectId: string | null): MemoryFilter {
  const base: MemoryFilter = {
    query: query.trim() || null,
    status: status && status !== "review" ? status : null,
    review: status === "review",
  };
  if (where === "global" || !workspaceId) return { ...base, scope: "global" };
  if (where === "project" && projectId) return { ...base, projectId };
  if (where === "workspace") return { ...base, scope: "workspace", workspaceId };
  if (where === "group") return { ...base, scope: "group", workspaceId };
  return { ...base, workspaceId, includeGlobal: true };
}

/**
 * «Reemplaza a…»: an approved memory this one replaces — revoked when this one is approved (at once
 * when it already is). The options are the approved memories that apply in the memory's workspace.
 */
function ReplaceSelect({
  workspaceId,
  exclude,
  value,
  currentTitle,
  onChange,
}: {
  workspaceId: string | null;
  exclude?: string;
  value: string;
  /** The title of what it replaces now — revoked by then, so not among the approved options. */
  currentTitle?: string | null;
  onChange: (id: string) => void;
}) {
  const t = useT();
  const [options, setOptions] = useState<Memory[]>([]);
  useEffect(() => {
    let live = true;
    const place: MemoryFilter = workspaceId ? { workspaceId, includeGlobal: true } : { scope: "global" };
    aiMemoryList({ ...place, status: "approved", limit: 200 })
      .then((page) => live && setOptions(page.rows))
      .catch(() => live && setOptions([]));
    return () => {
      live = false;
    };
  }, [workspaceId]);
  const items = options.filter((m) => m.id !== exclude).map((m) => ({ value: m.id, label: m.title }));
  if (value && !items.some((item) => item.value === value)) items.unshift({ value, label: currentTitle ?? value });
  return (
    <div className="w-[190px]">
      <Select
        size="sm"
        value={value}
        ariaLabel={t("memory.supersedes")}
        onChange={onChange}
        options={[{ value: "", label: t("memory.supersedesNone") }, ...items]}
      />
    </div>
  );
}

/** Kind, expiry, replacement and local-only — the same controls when adding and when editing. */
function FieldsRow({
  value,
  onChange,
  workspaceId,
  exclude,
  currentTitle,
}: {
  value: Fields;
  onChange: (next: Fields) => void;
  workspaceId: string | null;
  exclude?: string;
  currentTitle?: string | null;
}) {
  const t = useT();
  return (
    <>
      <div className="w-[150px]">
        <Select
          size="sm"
          value={value.kind}
          ariaLabel={t("memory.kind")}
          onChange={(kind) => onChange({ ...value, kind: kind as MemoryKind })}
          options={(Object.keys(KIND_KEY) as MemoryKind[]).map((k) => ({ value: k, label: t(KIND_KEY[k]) }))}
        />
      </div>
      <label className="flex items-center gap-1 text-[12px] text-[var(--cf-text-muted)]">
        {t("memory.expires")}
        <DateField
          size="sm"
          clearable
          value={value.expires}
          onChange={(expires) => onChange({ ...value, expires })}
          ariaLabel={t("memory.expires")}
          placeholder={t("dateField.none")}
          className="w-[150px]"
        />
      </label>
      <ReplaceSelect workspaceId={workspaceId} exclude={exclude} value={value.supersedes} currentTitle={currentTitle} onChange={(supersedes) => onChange({ ...value, supersedes })} />
      <label className="flex items-center gap-1.5 text-[12px] text-[var(--cf-text)]">
        <Checkbox checked={value.localOnly} onChange={(localOnly) => onChange({ ...value, localOnly })} />
        {t("memory.localOnly")}
      </label>
    </>
  );
}

/**
 * Why a memory waits for the user, in a line each — what is gone from the code (and where a file of
 * that name lives now), what a model said contradicts it, the memory it seems to clash with, its
 * age — and the answers: keep it as it is, edit it, revoke it; for a clash, whether it replaces the
 * other one. A proposal with a clash shows only the clash: approving it is the pane's own button.
 */
function ReviewStrip({
  memory,
  onKeep,
  onEdit,
  onRevoke,
  onSettle,
}: {
  memory: Memory;
  onKeep: () => void;
  onEdit: () => void;
  onRevoke: () => void;
  onSettle: (replaces: boolean) => void;
}) {
  const t = useT();
  const review = memory.review;
  const days = MEMORY_REVIEW_DAYS[memory.kind];
  const approved = memory.status === "approved";
  return (
    <div className="mt-1.5 flex flex-col gap-1 rounded-md bg-[var(--cf-sunken)] px-2 py-1.5 text-[11px] leading-snug text-[var(--cf-text-muted)]">
      {approved &&
        review?.reason === "code_changed" &&
        review.missing.map((m, i) => (
          <span key={i}>
            {m.symbol
              ? t("memory.missingSymbol", { symbol: m.symbol })
              : m.movedTo
                ? t("memory.missingPathMoved", { path: m.path ?? "", moved: m.movedTo })
                : t("memory.missingPath", { path: m.path ?? "" })}
          </span>
        ))}
      {approved && review?.reason === "contradicted" && (
        <>
          <span>{t("memory.contradictedBy", { by: review.by, detail: review.detail })}</span>
          {review.evidence.map((entry) => (
            <span key={entry} className="truncate pl-2 font-mono text-[10.5px] text-[var(--cf-text-faint)]" title={entry}>
              {entry}
            </span>
          ))}
        </>
      )}
      {memory.conflictsWith && memory.conflictsWithTitle && (
        <span className="flex flex-wrap items-center gap-1.5">
          {t("memory.clash", { title: memory.conflictsWithTitle })}
          <button type="button" onClick={() => onSettle(true)} className={buttonClass({ variant: "secondary", size: "sm" })}>
            {t("memory.clashReplaces")}
          </button>
          <button type="button" onClick={() => onSettle(false)} className={buttonClass({ variant: "ghost", size: "sm" })}>
            {t("memory.clashDistinct")}
          </button>
        </span>
      )}
      {approved && memory.stale && days != null && <span>{t("memory.staleLine", { n: String(days) })}</span>}
      {approved && (
        <span className="flex flex-wrap gap-1 pt-0.5">
          <button type="button" title={t("memory.keepHint")} onClick={onKeep} className={buttonClass({ variant: "secondary", size: "sm" })}>
            <Check size={12} /> {t("memory.keep")}
          </button>
          <button type="button" onClick={onEdit} className={buttonClass({ variant: "ghost", size: "sm" })}>
            <Pencil size={12} /> {t("memory.edit")}
          </button>
          <button type="button" onClick={onRevoke} className={buttonClass({ variant: "ghost", size: "sm" })}>
            <Undo2 size={12} /> {t("memory.revoke")}
          </button>
        </span>
      )}
    </div>
  );
}

/**
 * Settings › Memoria: what CodeFlow remembers between conversations (`crate::ai_memory`) — shared
 * by every engine, local or cloud. Candidates wait here for approval (and are approved as the kind
 * the user picks: an agent's proposal arrives as a fact); only approved memories are shown to a
 * model, and a local-only one never to a cloud engine. Filtered and paged by the backend; each row
 * says where it applies, who proposed it, when it expires or what it replaces.
 *
 * «Para revisar» is the queue of approved memories that may no longer be true — the code they name
 * changed, a model found them contradicted, they clash with a newer one, or nobody confirmed them in
 * their kind's time — each with its reason and the user's three answers: keep it, edit it, revoke
 * it. Opening the pane runs a pass over the workspace's memories first (`aiMemoryReview`), so the
 * queue reflects the code as it is now. Nothing leaves the queue on its own but a file coming back.
 */
export function AiMemorySettings() {
  const t = useT();
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const projectId = useWorkspaceStore((s) => s.activeProjectId);
  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const projectsByWorkspace = useWorkspaceStore((s) => s.projectsByWorkspace);
  const [where, setWhere] = useState<Where>("all");
  const [status, setStatus] = useState<StatusFilter>("");
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [rows, setRows] = useState<Memory[]>([]);
  const loadVersion = useRef(0);
  const [counts, setCounts] = useState({ total: 0, candidates: 0, review: 0 });
  /** Bumped when a pass over the code finished, so the list shows what it found. */
  const [reviewed, setReviewed] = useState(0);
  const [draft, setDraft] = useState<({ title: string; body: string; scope: MemoryScope; workspaces: string[] } & Fields) | null>(null);
  /** `workspaces`: where a global or workspace memory holds (empty = everywhere); `null` for a repository's.
   *  `inGroup`: it holds in the open workspace's whole group instead; `wasInGroup`, as it was. */
  const [editing, setEditing] = useState<
    ({ id: string; title: string; body: string; workspaceId: string | null; workspaces: string[] | null; wasIn: string[] | null; inGroup: boolean; wasInGroup: boolean } & Fields) | null
  >(null);
  const [groups, setGroups] = useState<WorkspaceGroup[]>([]);
  const ownGroup = groups.find((row) => row.workspaceId === workspaceId)?.group ?? null;
  const groupNames = useMemo(() => [...new Set(groups.flatMap((row) => (row.group ? [row.group] : [])))].sort(), [groups]);
  const [details, setDetails] = useState<{ id: string; revisions: MemoryRevision[] } | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(query), 250);
    return () => window.clearTimeout(timer);
  }, [query]);

  const filter = useMemo(() => filterFor(where, status, debounced, workspaceId, projectId), [where, status, debounced, workspaceId, projectId]);

  /** Loads the first `size` rows again — after an action, as many as were showing, so the user keeps their place. */
  const reload = useCallback(
    async (size = PAGE) => {
      const version = ++loadVersion.current;
      try {
        const page = await aiMemoryList({ ...filter, limit: Math.max(PAGE, size), offset: 0 });
        if (version !== loadVersion.current) return;
        setRows(page.rows);
        setCounts({ total: page.total, candidates: page.candidates, review: page.review });
      } catch (e) {
        pushErrorToast(String(e));
      }
    },
    [filter],
  );

  useEffect(() => {
    void reload();
  }, [reload, reviewed]);

  useEffect(() => {
    let live = true;
    aiMemoryWorkspaceGroups()
      .then((rows) => live && setGroups(rows))
      .catch(() => live && setGroups([]));
    return () => {
      live = false;
    };
  }, [reviewed]);

  const putWorkspaceInGroup = (group: string) => {
    if (!workspaceId) return;
    void act(async () => {
      await aiMemorySetWorkspaceGroup(workspaceId, group);
      setGroups((rows) => rows.map((row) => (row.workspaceId === workspaceId ? { ...row, group: group || null } : row)));
    });
  };

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen("ai-memory:changed", () => setReviewed((n) => n + 1)).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    }).catch(() => undefined);
    return () => { disposed = true; unlisten?.(); };
  }, []);

  // The code may have changed since the last look: anchor new memories, check the anchored ones.
  useEffect(() => {
    if (!workspaceId) return;
    let live = true;
    aiMemoryReview(workspaceId)
      .then(() => live && setReviewed((n) => n + 1))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [workspaceId]);

  const more = async () => {
    try {
      const page = await aiMemoryList({ ...filter, limit: PAGE, offset: rows.length });
      setRows((current) => [...current, ...page.rows.filter((m) => !current.some((c) => c.id === m.id))]);
      setCounts({ total: page.total, candidates: page.candidates, review: page.review });
    } catch (e) {
      pushErrorToast(String(e));
    }
  };

  const act = async (work: () => Promise<unknown>) => {
    try {
      await work();
    } catch (e) {
      pushErrorToast(String(e));
    }
    void reload(rows.length);
  };

  const save = async () => {
    if (!draft || (!draft.title.trim() && !draft.body.trim())) return;
    const current = draft;
    setDraft(null);
    await act(async () => {
      const toGroup = current.scope === "group" && ownGroup !== null;
      const written: NewMemoryScope = current.scope === "group" ? "workspace" : current.scope;
      const { memory, outcome } = await aiMemoryCreate({
        scope: written,
        workspaceId,
        projectId: current.scope === "project" ? projectId : null,
        kind: current.kind,
        title: current.title,
        body: current.body,
        approved: true,
        localOnly: current.localOnly,
        expiresAt: fromDay(current.expires),
        supersedes: current.supersedes || null,
      });
      // Shared with more workspaces than this one, or none at all (everywhere).
      if (current.scope === "workspace" && !sameSet(current.workspaces, workspaceId ? [workspaceId] : [])) {
        await aiMemorySetWorkspaces(memory.id, current.workspaces);
      }
      if (toGroup) await aiMemorySetGroup(memory.id, ownGroup);
      // The same title was already there: say what became of it rather than pretend it is new.
      if (outcome === "approved") pushSuccessToast(t("memory.approvedExisting", { title: memory.title }));
      else if (outcome === "updated") pushSuccessToast(t("memory.updated", { title: memory.title }));
      else if (outcome === "already_known") pushInfoToast(t("memory.alreadyKnown", { title: memory.title }));
    });
  };

  const propose = async () => {
    if (!workspaceId) return;
    try {
      const found = await aiMemoryPropose(workspaceId);
      pushSuccessToast(t("memory.proposed", { n: String(found.length) }));
    } catch (e) {
      pushErrorToast(String(e));
    }
    void reload(rows.length);
  };

  const startEditing = (memory: Memory) =>
    setEditing({
      id: memory.id,
      title: memory.title,
      body: memory.body,
      workspaceId: memory.workspaceId,
      workspaces: placeOf(memory),
      wasIn: placeOf(memory),
      inGroup: memory.scope === "group",
      wasInGroup: memory.scope === "group",
      kind: memory.kind,
      localOnly: memory.localOnly,
      expires: toDay(memory.expiresAt),
      supersedes: memory.supersedes ?? "",
    });

  /** Where a memory applies, by name: the repository's or workspace's own, not "this one". */
  const placeLabel = (memory: Memory) => {
    if (memory.scope === "project" && memory.workspaceId) {
      const name = projectsByWorkspace[memory.workspaceId]?.find((p) => p.id === memory.projectId)?.name;
      if (name) return name;
    }
    if (memory.scope === "workspace") {
      const names = [memory.workspaceId, ...(memory.alsoIn ?? [])].map((id) => workspaces.find((w) => w.id === id)?.name).filter(Boolean);
      if (names.length) return names.join(", ");
    }
    if (memory.scope === "group" && memory.groupName) return t("memory.scopeGroupNamed", { name: memory.groupName });
    return t(SCOPE_KEY[memory.scope]);
  };

  const sourceLabel = (source: string) => (SOURCE_KEY[source] ? t(SOURCE_KEY[source]) : source);
  /** Who wrote a memory: a model the user asked shows as such, not as the user. */
  const originLabel = (memory: Memory) => (memory.onRequest ? t("memory.sourceAgentOnRequest") : sourceLabel(memory.source));
  const actorLabel = (revision: MemoryRevision) =>
    revision.onRequest ? t("memory.sourceAgentOnRequest") : ACTOR_KEY[revision.actor] ? t(ACTOR_KEY[revision.actor]) : revision.actor;
  const kindOptions = (Object.keys(KIND_KEY) as MemoryKind[]).map((k) => ({ value: k, label: t(KIND_KEY[k]) }));
  const filtering = where !== "all" || status !== "" || debounced.trim() !== "";

  return (
    <div className="flex min-w-0 max-w-full flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-[190px]">
          <Select
            size="sm"
            value={where}
            ariaLabel={t("memory.where")}
            onChange={(value) => setWhere(value as Where)}
            options={[
              { value: "all", label: t("memory.whereAll") },
              ...(projectId ? [{ value: "project", label: t("memory.scopeProject") }] : []),
              { value: "workspace", label: t("memory.scopeWorkspace") },
              ...(ownGroup ? [{ value: "group", label: t("memory.scopeGroupNamed", { name: ownGroup }) }] : []),
              { value: "global", label: t("memory.scopeGlobal") },
            ]}
          />
        </div>
        <div className="w-[170px]">
          <Select
            size="sm"
            value={status}
            ariaLabel={t("memory.status")}
            onChange={(value) => setStatus(value as StatusFilter)}
            options={[
              { value: "", label: t("memory.allStatuses") },
              { value: "candidate", label: t("memory.candidates") },
              { value: "approved", label: t("memory.approved") },
              { value: "review", label: t("memory.reviewFilter") },
              { value: "revoked", label: t("memory.revoked") },
            ]}
          />
        </div>
        <label className="relative flex items-center">
          <Search size={12} className="pointer-events-none absolute left-2 text-[var(--cf-text-faint)]" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("memory.search")}
            aria-label={t("memory.search")}
            className={fieldClass({ size: "sm", className: "w-[160px] pl-6" })}
          />
        </label>
        <button
          type="button"
          onClick={() =>
            setDraft({ title: "", body: "", kind: "convention", scope: projectId ? "project" : "workspace", workspaces: workspaceId ? [workspaceId] : [], localOnly: false, expires: "", supersedes: "" })
          }
          className={buttonClass({ variant: "secondary", size: "sm" })}
        >
          <Plus size={13} /> {t("memory.add")}
        </button>
        <button type="button" disabled={!workspaceId} onClick={() => void propose()} className={buttonClass({ variant: "ghost", size: "sm" })}>
          <Lightbulb size={13} /> {t("memory.propose")}
        </button>
        {workspaceId && <WorkspaceGroupField key={`${workspaceId}:${ownGroup ?? ""}`} value={ownGroup ?? ""} names={groupNames} onCommit={putWorkspaceInGroup} />}
        {counts.candidates > 0 && <span className={chipClass("info")}>{t("memory.pending", { n: String(counts.candidates) })}</span>}
        {counts.review > 0 && (
          <button type="button" title={t("memory.reviewHint")} onClick={() => setStatus("review")} className={chipClass("warn")}>
            {t("memory.reviewCount", { n: String(counts.review) })}
          </button>
        )}
      </div>

      {draft && (
        <div className="flex flex-col gap-2 rounded-lg border border-[var(--cf-border)] p-3">
          <input
            autoFocus
            value={draft.title}
            onChange={(e) => setDraft({ ...draft, title: e.target.value })}
            placeholder={t("memory.titlePlaceholder")}
            aria-label={t("memory.title")}
            className={fieldClass({ size: "sm" })}
          />
          <textarea
            value={draft.body}
            onChange={(e) => setDraft({ ...draft, body: e.target.value })}
            placeholder={t("memory.bodyPlaceholder")}
            aria-label={t("memory.body")}
            rows={3}
            className={`${fieldClass({ size: "sm" })} h-auto py-1.5`}
          />
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-[160px]">
              <Select
                size="sm"
                value={draft.scope}
                ariaLabel={t("memory.scope")}
                onChange={(value) => setDraft({ ...draft, scope: value as MemoryScope })}
                options={(["global", "workspace", ...(ownGroup ? ["group"] : []), ...(projectId ? ["project"] : [])] as MemoryScope[]).map((k) => ({
                  value: k,
                  label: k === "group" && ownGroup ? t("memory.scopeGroupNamed", { name: ownGroup }) : t(SCOPE_KEY[k]),
                }))}
              />
            </div>
            {draft.scope === "workspace" && <WorkspacePicker value={draft.workspaces} onChange={(ids) => setDraft({ ...draft, workspaces: ids })} />}
            <FieldsRow value={draft} onChange={(fields) => setDraft({ ...draft, ...fields })} workspaceId={workspaceId} />
            <div className="ml-auto flex gap-1">
              <button type="button" onClick={() => setDraft(null)} className={buttonClass({ variant: "ghost", size: "sm" })}>
                {t("memory.cancel")}
              </button>
              <button type="button" onClick={() => void save()} className={buttonClass({ variant: "primary", size: "sm" })}>
                {t("memory.save")}
              </button>
            </div>
          </div>
        </div>
      )}

      {rows.length === 0 ? (
        <span className="text-[12px] leading-snug text-[var(--cf-text-muted)]">{t(filtering ? "memory.noMatch" : "memory.empty")}</span>
      ) : (
        <div className="min-w-0 max-w-full overflow-hidden rounded-lg border border-[var(--cf-border)]">
          {rows.map((memory) => (
            <div key={memory.id} className="border-b border-[var(--cf-border)] px-3 py-2 last:border-b-0">
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={chipClass(memory.status === "candidate" ? "info" : memory.status === "approved" ? "ok" : "neutral")}>
                      {t(memory.status === "candidate" ? "memory.candidate" : memory.status === "approved" ? "memory.approvedOne" : "memory.revokedOne")}
                    </span>
                    {memory.status === "candidate" ? (
                      // A proposal is approved as whatever kind this says — the user's call, not the agent's.
                      <div className="w-[120px]">
                        <Select
                          size="sm"
                          value={memory.kind}
                          ariaLabel={t("memory.kind")}
                          onChange={(kind) => void act(() => aiMemoryEdit(memory.id, { kind: kind as MemoryKind }))}
                          options={kindOptions}
                        />
                      </div>
                    ) : (
                      <span className="text-[11px] text-[var(--cf-text-muted)]">{t(KIND_KEY[memory.kind])}</span>
                    )}
                    <span className="text-[11px] text-[var(--cf-text-muted)]">· {placeLabel(memory)}</span>
                    {memory.onRequest ? (
                      <span className="text-[11px] text-[var(--cf-text-muted)]">· {t("memory.writtenOnRequest")}</span>
                    ) : (
                      memory.source !== "user" && <span className="text-[11px] text-[var(--cf-text-muted)]">· {t("memory.from", { source: sourceLabel(memory.source) })}</span>
                    )}
                    {memory.localOnly && <span className={chipClass("warn")}>{t("memory.localOnlyChip")}</span>}
                    {memory.status === "approved" && memory.review?.reason === "code_changed" && <span className={chipClass("warn")}>{t("memory.codeChanged")}</span>}
                    {memory.status === "approved" && memory.review?.reason === "contradicted" && <span className={chipClass("bad")}>{t("memory.contradicted")}</span>}
                    {memory.stale && (
                      <span className={chipClass("warn")} title={t("memory.staleHint", { n: String(MEMORY_REVIEW_DAYS[memory.kind] ?? "") })}>
                        {t("memory.stale")}
                      </span>
                    )}
                    {memory.expiresAt != null && <span className="text-[11px] text-[var(--cf-text-muted)]">· {t("memory.expiresOn", { date: shortDate(memory.expiresAt) })}</span>}
                    {memory.supersedesTitle && <span className="truncate text-[11px] text-[var(--cf-text-muted)]">· {t("memory.supersedesOne", { title: memory.supersedesTitle })}</span>}
                    {memory.useCount > 0 && <span className="text-[11px] text-[var(--cf-text-faint)]">· {t("memory.used", { n: String(memory.useCount) })}</span>}
                  </div>
                  {editing?.id === memory.id ? (
                    <div className="mt-1.5 flex flex-col gap-1.5">
                      <input value={editing.title} onChange={(e) => setEditing({ ...editing, title: e.target.value })} aria-label={t("memory.title")} className={fieldClass({ size: "sm" })} />
                      <textarea value={editing.body} onChange={(e) => setEditing({ ...editing, body: e.target.value })} aria-label={t("memory.body")} rows={3} className={`${fieldClass({ size: "sm" })} h-auto py-1.5`} />
                      {editing.workspaces && ownGroup && (
                        <label className="flex items-center gap-1.5 text-[12px] text-[var(--cf-text)]">
                          <Checkbox checked={editing.inGroup} onChange={(on) => setEditing({ ...editing, inGroup: on })} />
                          {t("memory.holdInGroup", { name: ownGroup })}
                        </label>
                      )}
                      {editing.workspaces && !editing.inGroup && <WorkspacePicker value={editing.workspaces} onChange={(ids) => setEditing({ ...editing, workspaces: ids })} />}
                      <div className="flex flex-wrap items-center gap-2">
                        <FieldsRow
                          value={editing}
                          onChange={(fields) => setEditing({ ...editing, ...fields })}
                          workspaceId={editing.workspaceId}
                          exclude={editing.id}
                          currentTitle={memory.supersedesTitle}
                        />
                        <div className="ml-auto flex gap-1">
                          <button type="button" onClick={() => setEditing(null)} className={buttonClass({ variant: "ghost", size: "sm" })}>
                            {t("memory.cancel")}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const current = editing;
                              setEditing(null);
                              void act(async () => {
                                await aiMemoryEdit(current.id, { title: current.title, body: current.body, ...fieldsPatch(current) });
                                const groupChanged = current.inGroup !== current.wasInGroup;
                                if (current.inGroup && groupChanged && ownGroup) {
                                  await aiMemorySetGroup(current.id, ownGroup);
                                  return;
                                }
                                const placeChanged = current.workspaces && current.wasIn && !sameSet(current.workspaces, current.wasIn);
                                if (current.workspaces && !current.inGroup && (placeChanged || groupChanged)) {
                                  await aiMemorySetWorkspaces(current.id, current.workspaces);
                                }
                              });
                            }}
                            className={buttonClass({ variant: "primary", size: "sm" })}
                          >
                            {t("memory.save")}
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <>
                      {(!memory.body || memory.body === memory.title) && memory.title.length > 200 ? (
                        <MemoryBody key={memory.updatedAt} body={memory.title} />
                      ) : <p className="mt-0.5 line-clamp-2 [overflow-wrap:anywhere] text-[12px] text-[var(--cf-text)]">{memory.title}</p>}
                      {memory.body && memory.body !== memory.title && <MemoryBody key={memory.updatedAt} body={memory.body} />}
                      {(memory.needsReview || (memory.status === "candidate" && memory.conflictsWith)) && (
                        <ReviewStrip
                          memory={memory}
                          onKeep={() => void act(() => aiMemoryConfirm(memory.id))}
                          onEdit={() => startEditing(memory)}
                          onRevoke={() => void act(() => aiMemorySetStatus(memory.id, "revoked"))}
                          onSettle={(replaces) => void act(() => aiMemorySettleClash(memory.id, replaces))}
                        />
                      )}
                    </>
                  )}
                </div>
                <div className="flex shrink-0 items-center">
                  {memory.status !== "approved" && (
                    <button type="button" title={t("memory.approve")} onClick={() => void act(() => aiMemorySetStatus(memory.id, "approved"))} className={buttonClass({ variant: "ghost", size: "sm" })}>
                      <Check size={13} />
                    </button>
                  )}
                  {memory.status === "approved" && (
                    <button type="button" title={t("memory.revoke")} onClick={() => void act(() => aiMemorySetStatus(memory.id, "revoked"))} className={buttonClass({ variant: "ghost", size: "sm" })}>
                      <Undo2 size={13} />
                    </button>
                  )}
                  {memory.status === "candidate" && (
                    <button type="button" title={t("memory.discard")} onClick={() => void act(() => aiMemorySetStatus(memory.id, "revoked"))} className={buttonClass({ variant: "ghost", size: "sm" })}>
                      <X size={13} />
                    </button>
                  )}
                  <button type="button" title={t("memory.edit")} onClick={() => startEditing(memory)} className={buttonClass({ variant: "ghost", size: "sm" })}>
                    <Pencil size={13} />
                  </button>
                  <button
                    type="button"
                    title={t("memory.history")}
                    onClick={() =>
                      details?.id === memory.id
                        ? setDetails(null)
                        : void aiMemoryRevisions(memory.id)
                            .then((revisions) => setDetails({ id: memory.id, revisions }))
                            .catch((e) => pushErrorToast(String(e)))
                    }
                    className={buttonClass({ variant: "ghost", size: "sm" })}
                  >
                    <History size={13} />
                  </button>
                  <button type="button" title={t("memory.delete")} onClick={() => void act(() => aiMemoryDelete(memory.id))} className={buttonClass({ variant: "ghost", size: "sm" })}>
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
              {details?.id === memory.id && (
                <div className="mt-1.5 flex max-h-48 min-w-0 flex-col gap-0.5 overflow-y-auto pl-1 [overflow-wrap:anywhere] text-[11px] text-[var(--cf-text-muted)]">
                  <span>
                    {[
                      t("memory.createdOn", { date: shortDate(memory.createdAt) }),
                      memory.approvedAt != null ? t("memory.approvedOn", { date: shortDate(memory.approvedAt) }) : null,
                      memory.confirmedAt != null ? t("memory.confirmedOn", { date: shortDate(memory.confirmedAt) }) : null,
                      memory.usedAt != null ? t("memory.lastUsed", { date: shortDate(memory.usedAt) }) : t("memory.neverUsed"),
                      t("memory.origin", { source: originLabel(memory) }),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                  {memory.anchors.length > 0 && (
                    <span className="truncate">
                      {t("memory.anchors")}{" "}
                      <span className="font-mono text-[10.5px] text-[var(--cf-text-faint)]">{memory.anchors.map((a) => a.path ?? a.symbol).join(", ")}</span>
                      {memory.anchorHead && ` · ${t("memory.anchoredAt", { head: memory.anchorHead })}`}
                    </span>
                  )}
                  {memory.evidence.length > 0 && (
                    <div className="flex flex-col">
                      <span>{t("memory.evidence")}</span>
                      {memory.evidence.map((entry) => (
                        <span key={entry} className="truncate pl-2 font-mono text-[10.5px] text-[var(--cf-text-faint)]" title={entry}>
                          {entry}
                        </span>
                      ))}
                    </div>
                  )}
                  {details.revisions.map((revision, index) => (
                    <span key={index} className="flex min-w-0 items-center gap-1">
                      <ChevronRight size={11} className="shrink-0" />
                      <span className="shrink-0">
                        {new Date(revision.at).toLocaleString()} · {ACTION_KEY[revision.action] ? t(ACTION_KEY[revision.action]) : revision.action} · {actorLabel(revision)}
                      </span>
                      {revision.body && (revision.action === "edited" || revision.action === "proposed") && <span className="truncate text-[var(--cf-text-faint)]">— {revision.body}</span>}
                    </span>
                  ))}
                </div>
              )}
            </div>
          ))}
          {rows.length < counts.total && (
            <button type="button" onClick={() => void more()} className={buttonClass({ variant: "ghost", size: "sm", className: "w-full justify-center rounded-none" })}>
              {t("memory.more", { n: String(counts.total - rows.length) })}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
