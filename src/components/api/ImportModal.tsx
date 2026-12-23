import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import type { UnlistenFn } from "@tauri-apps/api/event";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  FileJson,
  FileText,
  Folder,
  FolderOpen,
  Globe,
  Link2,
  Loader2,
  Upload,
} from "lucide-react";
import { Checkbox } from "../common/Checkbox";
import { CollapsibleSection } from "../common/CollapsibleSection";
import { buttonClass, iconButtonClass } from "../common/Button";
import { fieldClass } from "../common/recipes";
import { ApiModal, GhostButton, PrimaryButton } from "./ApiModal";
import { badgeColor, badgeLabel, statusColor } from "./methodStyle";
import { useApiStore } from "../../state/apiStore";
import { pushErrorToast, useToastStore } from "../../state/toastStore";
import { useT } from "../../state/languageStore";
import { detectFormat, importAny, importCollectionFolder } from "../../lib/api/importers";
import { buildImportPayload } from "../../lib/api/importPayload";
import { SpecFetchError, fetchSpec } from "../../lib/api/specFetch";
import { apiImportTree, apiPickFile, apiReadCollectionDir, apiReadTextFile } from "../../lib/tauri/apiCommands";
import { pickFolder } from "../../lib/tauri/commands";
import { Tooltip } from "../common/Tooltip";
import type { TranslationKey } from "../../lib/i18n/translations";
import type { ImportFormat, ImportResult, ImportedItem } from "../../types/api";

/** Parsing a 5 MB OpenAPI document on every keystroke would make the textarea unusable. */
const PARSE_DEBOUNCE_MS = 250;

const FILE_EXTENSIONS = ["json", "yaml", "yml", "har", "bru", "http", "rest", "txt", "sh", "curl"];

/** Format names are product names, not UI copy — they read the same in every language. */
const FORMAT_LABELS: Record<ImportFormat, string> = {
  postman: "Postman",
  openapi: "OpenAPI / Swagger",
  curl: "cURL",
  har: "HAR",
  insomnia: "Insomnia",
  bruno: "Bruno",
  datadog: "Datadog",
  http: ".http / .rest",
  codeflow: "CodeFlow",
};

/** What can be brought in, shown rather than found out: how each one arrives and in what file. */
const SOURCES: { format: ImportFormat; hint: TranslationKey; files: string }[] = [
  { format: "postman", hint: "api.import.src.postman", files: ".json" },
  { format: "bruno", hint: "api.import.src.bruno", files: ".bru · .json" },
  { format: "insomnia", hint: "api.import.src.insomnia", files: ".json · .yaml" },
  { format: "datadog", hint: "api.import.src.datadog", files: ".json" },
  { format: "openapi", hint: "api.import.src.openapi", files: ".json · .yaml" },
  { format: "har", hint: "api.import.src.har", files: ".har" },
  { format: "http", hint: "api.import.src.http", files: ".http · .rest" },
  { format: "curl", hint: "api.import.src.curl", files: "curl …" },
  { format: "codeflow", hint: "api.import.src.codeflow", files: ".json" },
];

/** One indent step of the preview tree: a checkbox and its gap, so a child's box sits under its
 *  parent's twisty. */
const INDENT = 22;

/** A field's label, above it. */
const LABEL = "mb-1.5 block text-[12px] font-medium text-[var(--cf-text-muted)]";

/** The paste box: a field in every token but its height, which is its own. */
const TEXTAREA =
  "rounded-md border border-[var(--cf-field-border)] bg-[var(--cf-field)] px-2.5 py-2 font-mono text-[12px] leading-relaxed text-[var(--cf-text)] outline-none transition-[border-color,box-shadow] duration-100 placeholder:text-[var(--cf-text-faint)] focus:border-[var(--cf-accent)] focus:shadow-[0_0_0_3px_color-mix(in_oklab,var(--cf-accent)_20%,transparent)] disabled:opacity-50";

// ---------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------

/**
 * A node's identity is its position: `"0.3.1"` is the second item of the fourth item of the first
 * collection. Positions rather than names because names repeat — two tags can both hold a
 * `GET /` — and because the tree is derived deterministically from the document, so re-parsing
 * the same text yields the same positions and a selection survives it.
 *
 * Only requests are ever in the set. A folder's checkbox is computed from the requests under it,
 * which is one source of truth instead of two that can disagree.
 */
type Key = string;

function collectRequestKeys(items: ImportedItem[], prefix: Key, out: Key[]): void {
  items.forEach((item, index) => {
    const key = `${prefix}.${index}`;
    if (item.kind === "request") out.push(key);
    else collectRequestKeys(item.items, key, out);
  });
}

function allRequestKeys(result: ImportResult): Key[] {
  const out: Key[] = [];
  result.collections.forEach((collection, index) => collectRequestKeys(collection.items, String(index), out));
  return out;
}

function descendantKeys(items: ImportedItem[], prefix: Key): Key[] {
  const out: Key[] = [];
  collectRequestKeys(items, prefix, out);
  return out;
}

type CheckState = "all" | "some" | "none";

function checkStateOf(keys: Key[], selected: Set<Key>): CheckState {
  if (keys.length === 0) return "none";
  let hits = 0;
  for (const key of keys) if (selected.has(key)) hits += 1;
  if (hits === 0) return "none";
  return hits === keys.length ? "all" : "some";
}

/** Drops everything unselected, and any folder left holding nothing. */
function pruneItems(items: ImportedItem[], prefix: Key, selected: Set<Key>): ImportedItem[] {
  const out: ImportedItem[] = [];
  items.forEach((item, index) => {
    const key = `${prefix}.${index}`;
    if (item.kind === "request") {
      if (selected.has(key)) out.push(item);
      return;
    }
    const kept = pruneItems(item.items, key, selected);
    if (kept.length > 0) out.push({ ...item, items: kept });
  });
  return out;
}

function countTree(items: ImportedItem[]): { folders: number; requests: number; examples: number } {
  let folders = 0;
  let requests = 0;
  let examples = 0;
  for (const item of items) {
    if (item.kind === "request") {
      requests += 1;
      examples += item.spec.examples.length;
      continue;
    }
    folders += 1;
    const nested = countTree(item.items);
    folders += nested.folders;
    requests += nested.requests;
    examples += nested.examples;
  }
  return { folders, requests, examples };
}

// ---------------------------------------------------------------------------
// Filtering
// ---------------------------------------------------------------------------

function markAll(items: ImportedItem[], prefix: Key, out: Set<Key>): void {
  items.forEach((item, index) => {
    const key = `${prefix}.${index}`;
    out.add(key);
    if (item.kind === "folder") markAll(item.items, key, out);
  });
}

/**
 * The keys a query leaves on screen: matching requests, every folder above them, and — when a
 * folder matches by its own name — everything inside it.
 *
 * A filter marks nodes rather than rebuilding the tree, because rebuilding renumbers it and the
 * selection is keyed by number.
 */
function markVisible(items: ImportedItem[], prefix: Key, query: string, out: Set<Key>): boolean {
  let any = false;
  items.forEach((item, index) => {
    const key = `${prefix}.${index}`;
    if (item.kind === "request") {
      if (item.name.toLowerCase().includes(query) || item.spec.url.toLowerCase().includes(query)) {
        out.add(key);
        any = true;
      }
      return;
    }
    const childMatched = markVisible(item.items, key, query, out);
    const selfMatched = item.name.toLowerCase().includes(query);
    if (childMatched || selfMatched) {
      out.add(key);
      any = true;
      if (!childMatched) markAll(item.items, key, out);
    }
  });
  return any;
}

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

function TriCheckbox({
  state,
  onChange,
  label,
  disabled,
}: {
  state: CheckState;
  onChange: () => void;
  label: string;
  disabled?: boolean;
}) {
  // The shared box, which draws the mixed state itself. It takes no `aria-label`, so the name rides
  // on a visually hidden label around it — a folder's box still has to say which folder it is.
  return (
    <label className="inline-flex shrink-0">
      <span className="sr-only">{label}</span>
      <Checkbox
        checked={state === "all"}
        indeterminate={state === "some"}
        disabled={disabled}
        onChange={() => onChange()}
      />
    </label>
  );
}

function Twisty({ open, onClick }: { open: boolean; onClick: () => void }) {
  const Icon = open ? ChevronDown : ChevronRight;
  return (
    <button
      type="button"
      onClick={onClick}
      className={iconButtonClass({ size: "xs" })}
      tabIndex={-1}
      aria-hidden
    >
      <Icon size={13} />
    </button>
  );
}

function TreeRows({
  items,
  prefix,
  depth,
  selected,
  visible,
  toggled,
  onToggleSelect,
  onToggleOpen,
}: {
  items: ImportedItem[];
  prefix: Key;
  depth: number;
  selected: Set<Key>;
  /** `null` while no filter is active — everything shows. */
  visible: Set<Key> | null;
  toggled: Set<Key>;
  onToggleSelect: (keys: Key[], next: boolean) => void;
  onToggleOpen: (key: Key) => void;
}) {
  return (
    <>
      {items.map((item, index) => {
        const key = `${prefix}.${index}`;
        if (visible && !visible.has(key)) return null;
        const pad = { paddingLeft: `${depth * INDENT}px` };

        if (item.kind === "folder") {
          const keys = descendantKeys(item.items, key);
          const state = checkStateOf(keys, selected);
          // A filtered tree is open: hiding a match behind a collapsed folder defeats the filter.
          const open = visible !== null || !toggled.has(key);
          return (
            <div key={key}>
              <div className="flex min-h-[26px] items-center gap-1.5 text-[13px]" style={pad}>
                <TriCheckbox
                  state={state}
                  label={item.name}
                  onChange={() => onToggleSelect(keys, state !== "all")}
                />
                <Twisty open={open} onClick={() => onToggleOpen(key)} />
                <Folder size={12} className="shrink-0 text-[var(--cf-text-muted)]" />
                <span className="truncate text-[var(--cf-text)]">{item.name}</span>
                <span className="shrink-0 text-[11px] text-[var(--cf-text-muted)]">{keys.length}</span>
              </div>
              {open && (
                <TreeRows
                  items={item.items}
                  prefix={key}
                  depth={depth + 1}
                  selected={selected}
                  visible={visible}
                  toggled={toggled}
                  onToggleSelect={onToggleSelect}
                  onToggleOpen={onToggleOpen}
                />
              )}
            </div>
          );
        }

        const examples = item.spec.examples;
        const checked = selected.has(key);
        const open = toggled.has(key);
        return (
          <div key={key}>
            <div
              className={`flex min-h-[26px] items-center gap-1.5 text-[13px] ${checked ? "" : "opacity-50"}`}
              style={pad}
            >
              <TriCheckbox
                state={checked ? "all" : "none"}
                label={item.name}
                onChange={() => onToggleSelect([key], !checked)}
              />
              {examples.length > 0 ? (
                <Twisty open={open} onClick={() => onToggleOpen(key)} />
              ) : (
                <span className="w-3 shrink-0" />
              )}
              <span
                className="w-[46px] shrink-0 font-mono text-[10.5px] font-semibold uppercase"
                style={{ color: badgeColor(item.spec.protocol, item.spec.method) }}
              >
                {badgeLabel(item.spec.protocol, item.spec.method)}
              </span>
              <span className="truncate text-[var(--cf-text)]">{item.name}</span>
              <span className="truncate font-mono text-[11px] text-[var(--cf-text-muted)]">
                {item.spec.url}
              </span>
            </div>
            {open &&
              examples.map((example) => (
                <div
                  key={example.id}
                  className="flex items-center gap-1.5 py-[2px] text-[11px]"
                  style={{ paddingLeft: `${(depth + 1) * INDENT + 32}px` }}
                >
                  <FileText size={11} className="shrink-0 text-[var(--cf-text-muted)]" />
                  <span
                    className="shrink-0 font-mono text-[10.5px] font-semibold"
                    style={{ color: statusColor(example.status) }}
                  >
                    {example.status}
                  </span>
                  <span className="truncate text-[var(--cf-text-muted)]">{example.name}</span>
                </div>
              ))}
          </div>
        );
      })}
    </>
  );
}

// ---------------------------------------------------------------------------
// Modal
// ---------------------------------------------------------------------------

export function ImportModal({ onClose }: { onClose: () => void }) {
  const t = useT();
  const pushToast = useToastStore((s) => s.pushToast);
  const settings = useApiStore((s) => s.settings);

  const [text, setText] = useState("");
  const [sourcePath, setSourcePath] = useState<string | null>(null);
  /**
   * A Bruno collection read from a folder. It has no single text to put in the paste box, so it
   * stands in for `text` while it is set — and any typing, a file or a clear replaces it.
   */
  const [folder, setFolder] = useState<{ path: string; files: { path: string; text: string }[] } | null>(null);
  /** Where a fetched document came from — the host an OpenAPI description usually omits. */
  const [sourceUrl, setSourceUrl] = useState<string | null>(null);
  const [dropActive, setDropActive] = useState(false);
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);

  const [url, setUrl] = useState("");
  const [fetching, setFetching] = useState(false);
  const [fetchNote, setFetchNote] = useState<{ ok: boolean; message: string } | null>(null);

  const [name, setName] = useState("");
  const [nameDirty, setNameDirty] = useState(false);
  const [includeExamples, setIncludeExamples] = useState(true);

  const [selected, setSelected] = useState<Set<Key>>(new Set());
  const [toggled, setToggled] = useState<Set<Key>>(new Set());
  const [filter, setFilter] = useState("");
  /** The document the current selection was built for, so a re-parse doesn't clear it. */
  const selectionSource = useRef<string | null>(null);

  const busy = importing || fetching;

  // Detection is cheap (structure sniffing, no full parse) so the badge can follow every keystroke.
  const format = useMemo(
    // A folder can be Bruno or a pile of exports; what it was is known once it has been read.
    () => (folder ? (result?.format ?? null) : text.trim() ? detectFormat(text) : null),
    [text, folder, result],
  );
  /** What the current selection was made for: the pasted text, or the folder standing in for it. */
  const documentKey = folder ? `folder:${folder.path}` : text;

  useEffect(() => {
    if (folder) {
      const name = folder.path.split(/[\\/]/).filter(Boolean).pop() ?? "";
      let current = true;
      void importCollectionFolder(folder.files, name, { includeExamples })
        .then((parsed) => {
          if (current) setResult(parsed);
        })
        .catch((e: unknown) => {
          // The readers don't throw by design; if one ever does, say so instead of showing the
          // previous folder's preview as if it were this one's.
          if (!current) return;
          setResult(null);
          pushErrorToast(t("api.import.failed", { error: String(e) }));
        });
      return () => {
        current = false;
      };
    }
    if (!text.trim()) {
      setResult(null);
      return;
    }
    // `importAny` is async (it loads the YAML parser on demand, only for a YAML document), so the
    // timer alone is no longer enough to serialise this: clearing it cancels a parse that hasn't
    // started, but a parse already in flight still resolves afterwards and would overwrite the
    // newer document's result with the older one's tree. `live` is the latch — the effect cleanup
    // drops it, and a resolve that arrives for a superseded input throws its result away.
    let live = true;
    const timer = setTimeout(() => {
      void importAny(text, { includeExamples, sourceUrl: sourceUrl ?? undefined }).then((parsed) => {
        if (live) setResult(parsed);
      });
    }, PARSE_DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [text, includeExamples, sourceUrl, folder, t]);

  // A fresh document starts fully selected; a re-parse of the same one (toggling examples) keeps
  // whatever the user had unticked, because the keys are positional and the positions didn't move.
  useEffect(() => {
    if (!result) {
      selectionSource.current = null;
      return;
    }
    if (selectionSource.current === documentKey) return;
    selectionSource.current = documentKey;
    setSelected(new Set(allRequestKeys(result)));
    setToggled(new Set());
    setFilter("");
    if (!nameDirty) setName(result.collections[0]?.name ?? "");
  }, [result, documentKey, nameDirty]);

  const loadFile = useCallback(
    async (path: string) => {
      try {
        // A folder is read as a collection folder (see `importCollectionFolder`); anything else is
        // read as the one document it is.
        const files = await apiReadCollectionDir(path);
        if (files !== null) {
          setFolder({ path, files });
          setText("");
        } else {
          setFolder(null);
          setText(await apiReadTextFile(path));
        }
        setSourcePath(path);
        setSourceUrl(null);
        setFetchNote(null);
        // A new document brings its own title; a name typed for the previous one is stale.
        setNameDirty(false);
      } catch (e) {
        pushErrorToast(t("api.import.failed", { error: String(e) }));
      }
    },
    [t],
  );

  const loadFileRef = useRef(loadFile);
  loadFileRef.current = loadFile;

  /**
   * File drops arrive on Tauri's native webview channel, not as DOM `drop` events — the native
   * drag handler consumes those before the page sees them. The event is window-wide with a
   * physical-pixel position, so rather than hit-test the zone we accept a drop anywhere while this
   * modal is up: it's modal, nothing else can be the intended target.
   */
  useEffect(() => {
    let unlisten: UnlistenFn | null = null;
    let disposed = false;
    void getCurrentWebview()
      .onDragDropEvent((event) => {
        const payload = event.payload;
        if (payload.type === "enter" || payload.type === "over") setDropActive(true);
        else if (payload.type === "leave") setDropActive(false);
        else if (payload.type === "drop") {
          setDropActive(false);
          const path = payload.paths[0];
          if (path) void loadFileRef.current(path);
        }
      })
      .then((fn) => {
        if (disposed) void fn();
        else unlisten = fn;
      });
    return () => {
      disposed = true;
      if (unlisten) void unlisten();
    };
  }, []);

  const pick = async () => {
    const path = await apiPickFile(FILE_EXTENSIONS).catch((e: unknown) => {
      pushErrorToast(String(e));
      return null;
    });
    if (path) await loadFile(path);
  };

  const pickCollectionFolder = async () => {
    const path = await pickFolder().catch((e: unknown) => {
      pushErrorToast(String(e));
      return null;
    });
    if (path) await loadFile(path);
  };

  const load = async () => {
    if (!url.trim()) return;
    setFetching(true);
    setFetchNote(null);
    try {
      const spec = await fetchSpec(url, settings);
      setFolder(null);
      setText(spec.text);
      setSourcePath(null);
      // Where the document actually was, not the page that pointed at it — that is what a relative
      // `servers` entry is relative to, and both share the origin we need when there is no server.
      setSourceUrl(spec.url);
      setNameDirty(false);
      setFetchNote({
        ok: true,
        message: spec.resolvedFrom
          ? t("api.import.urlResolved", { url: spec.url })
          : t("api.import.urlLoaded"),
      });
    } catch (e) {
      setFetchNote({ ok: false, message: describeFetchError(e, t) });
    } finally {
      setFetching(false);
    }
  };

  const visible = useMemo(() => {
    const query = filter.trim().toLowerCase();
    if (!query || !result) return null;
    const out = new Set<Key>();
    result.collections.forEach((collection, index) =>
      markVisible(collection.items, String(index), query, out),
    );
    return out;
  }, [filter, result]);

  /** What `Import` will actually create: the tree with everything unticked removed. */
  const pruned = useMemo(() => {
    if (!result) return [];
    return result.collections
      .map((collection, index) => ({
        ...collection,
        items: pruneItems(collection.items, String(index), selected),
      }))
      .filter((collection) => collection.items.length > 0);
  }, [result, selected]);

  const totals = useMemo(() => {
    let requests = 0;
    let examples = 0;
    for (const collection of pruned) {
      const counted = countTree(collection.items);
      requests += counted.requests;
      examples += counted.examples;
    }
    return {
      collections: pruned.length,
      requests,
      examples,
      environments: result?.environments.length ?? 0,
      variables: (result?.environments ?? []).reduce((sum, e) => sum + e.variables.length, 0),
    };
  }, [pruned, result]);

  /**
   * What the import will create, environments included: an environment-only file (a Postman
   * environment export) used to read "0 request(s), 0 example(s)" and look like nothing happened.
   */
  const willCreate = [
    totals.collections > 0 &&
      t("api.import.willCreate", { requests: totals.requests, examples: totals.examples }),
    totals.environments > 0 &&
      t("api.import.willCreateEnvironments", {
        environments: totals.environments,
        variables: totals.variables,
      }),
  ]
    .filter(Boolean)
    .join(" · ");

  const hasSomething = totals.collections > 0 || totals.environments > 0;
  const hasAnyRequest = (result?.collections.length ?? 0) > 0;

  const toggleSelect = useCallback((keys: Key[], next: boolean) => {
    setSelected((previous) => {
      const out = new Set(previous);
      for (const key of keys) {
        if (next) out.add(key);
        else out.delete(key);
      }
      return out;
    });
  }, []);

  const toggleOpen = useCallback((key: Key) => {
    setToggled((previous) => {
      const out = new Set(previous);
      if (out.has(key)) out.delete(key);
      else out.add(key);
      return out;
    });
  }, []);

  /** Bulk actions act on what the filter leaves on screen, which is what "all" reads as there. */
  const setAll = (next: boolean) => {
    if (!result) return;
    const keys = allRequestKeys(result).filter((key) => !visible || visible.has(key));
    toggleSelect(keys, next);
  };

  /**
   * One IPC call and one transaction for the whole tree (`api_import_tree`): a failure half way
   * leaves nothing half-created, where a row-per-call import left a collection missing whichever
   * requests came after the one that failed. The scripts it brings are recorded as untrusted in the
   * same transaction, so the first send that would run one asks first.
   */
  const runImport = async () => {
    if (!result || !hasSomething) return;
    const store = useApiStore.getState();
    const workspaceId = store.workspaceId;
    if (workspaceId === null) return;
    setImporting(true);
    try {
      const outcome = await apiImportTree(
        workspaceId,
        buildImportPayload(result.format, pruned, result.environments, name),
      );
      await store.reloadTree();
      await store.reloadEnvironments();
      // An import that brought only environments leaves nothing new in the tree to look at, so the
      // first one becomes active: the selector is where it shows up, and it is ready to send with.
      const environmentOnly = totals.collections === 0 && outcome.environment_ids.length > 0;
      if (environmentOnly) useApiStore.getState().setActiveEnvironment(outcome.environment_ids[0]);
      const message =
        environmentOnly && result.environments.length === 1
          ? t("api.import.doneEnvironmentActive", {
              name: result.environments[0].name,
              variables: totals.variables,
            })
          : environmentOnly
            ? t("api.import.doneEnvironments", {
                environments: totals.environments,
                variables: totals.variables,
              })
            : totals.environments > 0
              ? t("api.import.doneWithEnvironments", {
                  collections: totals.collections,
                  requests: totals.requests,
                  environments: totals.environments,
                })
              : t("api.import.done", { collections: totals.collections, requests: totals.requests });
      pushToast(message, "success");
      onClose();
    } catch (e) {
      pushErrorToast(t("api.import.failed", { error: String(e) }));
    } finally {
      setImporting(false);
    }
  };

  return (
    <ApiModal
      icon={Download}
      title={t("api.import.title")}
      subtitle={t("api.import.subtitle")}
      width="max-w-3xl"
      height="h-[80vh]"
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <span className="mr-auto text-[11px] text-[var(--cf-text-muted)]">
            {hasSomething
              ? [format && t("api.import.detected", { format: FORMAT_LABELS[format] }), willCreate].filter(Boolean).join(" · ")
              : format
                ? t("api.import.detected", { format: FORMAT_LABELS[format] })
                : text.trim()
                  ? t("api.import.unknownFormat")
                  : ""}
          </span>
          <GhostButton onClick={onClose} disabled={busy}>
            {t("common.cancel")}
          </GhostButton>
          <PrimaryButton onClick={() => void runImport()} disabled={busy || !hasSomething}>
            {importing ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
            {t("api.import.run")}
          </PrimaryButton>
        </>
      }
    >
      <div className="min-h-0 flex-1 overflow-auto p-3">
        {/* What it reads, and — once something is in — which of them it turned out to be. Not a choice:
            the format is recognised, so these say what to bring rather than asking what it is. */}
        <ul
          aria-label={t("api.import.accepts")}
          className="mb-3 grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-1.5"
        >
          {SOURCES.map((source) => {
            const found = format === source.format;
            return (
              <li
                key={source.format}
                className={`flex min-w-0 items-start gap-2 rounded-md border px-2.5 py-1.5 transition-colors duration-100 ${
                  found
                    ? "border-[var(--cf-accent)] bg-[var(--cf-accent-soft)]"
                    : `border-[var(--cf-border)] ${format ? "opacity-55" : ""}`
                }`}
              >
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-baseline gap-1.5">
                    <span className="truncate text-[12.5px] font-medium text-[var(--cf-text)]">{FORMAT_LABELS[source.format]}</span>
                    <span className="ml-auto shrink-0 font-mono text-[10.5px] text-[var(--cf-text-faint)]">{source.files}</span>
                  </span>
                  <span className="block truncate text-[11px] text-[var(--cf-text-muted)]" title={t(source.hint)}>
                    {found ? t("api.import.detectedShort") : t(source.hint)}
                  </span>
                </span>
                {found && <Check size={13} className="mt-[3px] shrink-0 text-[var(--cf-accent)]" />}
              </li>
            );
          })}
        </ul>

        <div className="mb-3">
          <label className={LABEL}>
            {t("api.import.urlLabel")}
          </label>
          <div className="flex gap-2">
            <div className="relative min-w-0 flex-1">
              <Link2
                size={13}
                className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[var(--cf-text-muted)]"
              />
              <input
                autoFocus
                type="url"
                spellCheck={false}
                disabled={busy}
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void load();
                }}
                placeholder={t("api.import.urlPlaceholder")}
                className={fieldClass({ className: "w-full pl-7 font-mono" })}
              />
            </div>
            <button
              type="button"
              onClick={() => void load()}
              disabled={busy || !url.trim()}
              className={buttonClass({ variant: "secondary", size: "lg" })}
            >
              {fetching ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
              {t("api.import.load")}
            </button>
          </div>
          {fetchNote && (
            <p
              className={`mt-1 text-[11px] leading-snug ${
                fetchNote.ok ? "text-[var(--cf-text-muted)]" : "text-[var(--cf-danger)]"
              }`}
            >
              {fetchNote.message}
            </p>
          )}
        </div>

        <div
          className={`mb-3 rounded-lg border border-dashed p-3 transition-colors ${
            dropActive
              ? "border-[var(--cf-accent)] bg-[var(--cf-accent-soft)]"
              : "border-[var(--cf-border)]"
          }`}
        >
          <div className="flex items-center gap-2">
            <Upload size={14} className="shrink-0 text-[var(--cf-text-muted)]" />
            <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--cf-text-muted)]">
              {dropActive
                ? t("api.import.dropActive")
                : folder
                  ? t("api.import.folderRead", { n: folder.files.length, path: folder.path })
                  : sourcePath
                    ? t("api.import.fileRead", { path: sourcePath })
                    : t("api.import.dropHint")}
            </span>
            <GhostButton onClick={() => void pick()} disabled={busy}>
              {t("api.import.pickFile")}
            </GhostButton>
            <Tooltip label={t("api.import.pickFolder")} description={t("api.import.pickFolderHint")}>
              <GhostButton onClick={() => void pickCollectionFolder()} disabled={busy}>
                <FolderOpen size={13} />
                {t("api.import.pickFolder")}
              </GhostButton>
            </Tooltip>
            {(text !== "" || folder !== null) && (
              <GhostButton
                onClick={() => {
                  setText("");
                  setFolder(null);
                  setSourcePath(null);
                  setSourceUrl(null);
                  setFetchNote(null);
                  setName("");
                  setNameDirty(false);
                }}
                disabled={busy}
              >
                {t("api.import.clear")}
              </GhostButton>
            )}
          </div>
        </div>

        <label className={LABEL}>
          {t("api.import.pasteText")}
        </label>
        <textarea
          spellCheck={false}
          disabled={busy}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setFolder(null);
            setSourcePath(null);
            setSourceUrl(null);
            setFetchNote(null);
          }}
          placeholder={t("api.import.curlPlaceholder")}
          className={`${TEXTAREA} mb-3 h-24 w-full resize-y`}
        />

        {result && result.collections.length === 1 && (
          <>
            <label className={LABEL}>
              {t("api.import.name")}
            </label>
            <input
              type="text"
              disabled={busy}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setNameDirty(true);
              }}
              placeholder={result.collections[0]?.name}
              className={fieldClass({ className: "mb-3 w-full" })}
            />
          </>
        )}

        {result && result.warnings.length > 0 && (
          <div className="mb-3">
            <CollapsibleSection
              icon={AlertTriangle}
              title={t("api.import.warnings", { n: result.warnings.length })}
            >
              <ul className="space-y-1 rounded-md border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] p-2">
                {result.warnings.map((warning, index) => (
                  <li
                    key={index}
                    className="flex gap-1.5 text-[11px] leading-snug text-[var(--cf-text-muted)]"
                  >
                    <ChevronRight size={11} className="mt-[2px] shrink-0" />
                    <span className="min-w-0 break-words">{warning}</span>
                  </li>
                ))}
              </ul>
            </CollapsibleSection>
          </div>
        )}

        <div className="mb-1 flex items-center gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--cf-text-faint)]">
            {t("api.import.preview")}
          </span>
          {hasAnyRequest && (
            <>
              <input
                type="text"
                disabled={busy}
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder={t("api.import.filter")}
                className={fieldClass({ size: "sm", className: "ml-auto w-44" })}
              />
              <GhostButton onClick={() => setAll(true)} disabled={busy}>
                {t("api.import.selectAll")}
              </GhostButton>
              <GhostButton onClick={() => setAll(false)} disabled={busy}>
                {t("api.import.selectNone")}
              </GhostButton>
            </>
          )}
        </div>

        <div className="rounded-md border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] p-2">
          {!hasAnyRequest && totals.environments === 0 ? (
            <p className="p-2 text-[12px] text-[var(--cf-text-muted)]">
              {t("api.import.previewEmpty")}
            </p>
          ) : (
            <>
              {result?.collections.map((collection, index) => {
                const keys = descendantKeys(collection.items, String(index));
                const state = checkStateOf(keys, selected);
                return (
                  <div key={`${index}-${collection.name}`} className="mb-1">
                    <div className="flex items-center gap-1.5 py-[3px] text-[12px] font-medium text-[var(--cf-text)]">
                      <TriCheckbox
                        state={state}
                        label={collection.name}
                        onChange={() => toggleSelect(keys, state !== "all")}
                      />
                      <FileJson size={12} className="shrink-0 text-[var(--cf-accent)]" />
                      <span className="truncate">
                        {index === 0 && name.trim() && result.collections.length === 1
                          ? name.trim()
                          : collection.name}
                      </span>
                    </div>
                    <TreeRows
                      items={collection.items}
                      prefix={String(index)}
                      depth={1}
                      selected={selected}
                      visible={visible}
                      toggled={toggled}
                      onToggleSelect={toggleSelect}
                      onToggleOpen={toggleOpen}
                    />
                  </div>
                );
              })}
              {result?.environments.map((environment, index) => (
                <div
                  key={`env-${index}-${environment.name}`}
                  className="flex items-center gap-1.5 py-[3px] text-[12px] text-[var(--cf-text)]"
                >
                  <Globe size={12} className="shrink-0 text-[var(--cf-accent)]" />
                  <span className="truncate">{environment.name}</span>
                  <span className="text-[11px] text-[var(--cf-text-muted)]">
                    {environment.variables.length}
                  </span>
                </div>
              ))}
            </>
          )}
        </div>

        <label className="mt-2 flex items-center gap-1.5 text-[11px] text-[var(--cf-text-muted)]">
          <input
            type="checkbox"
            disabled={busy}
            checked={includeExamples}
            onChange={(e) => setIncludeExamples(e.target.checked)}
            className="h-3 w-3 accent-[var(--cf-accent)]"
          />
          {t("api.import.includeExamples")}
        </label>
      </div>
    </ApiModal>
  );
}

function describeFetchError(e: unknown, t: ReturnType<typeof useT>): string {
  if (e instanceof SpecFetchError) {
    switch (e.failure.code) {
      case "badUrl":
        return t("api.import.urlBad");
      case "http":
        return t("api.import.urlHttp", { status: e.failure.status });
      case "network":
        return t("api.import.urlNetwork", { error: e.failure.detail });
      case "notASpec":
        return t("api.import.urlNotASpec");
    }
  }
  return t("api.import.failed", { error: String(e) });
}
