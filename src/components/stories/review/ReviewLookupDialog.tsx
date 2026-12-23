import { useCallback, useEffect, useRef, useState } from "react";
import { CircleAlert, Loader2, Plug, ScanSearch, Search } from "lucide-react";
import { ApiModal, GhostButton } from "../../api/ApiModal";
import { buttonClass } from "../../common/Button";
import { fieldClass } from "../../common/recipes";
import { Select } from "../../common/Select";
import { colourFor, iconFor } from "../../layout/WorkItemPicker";
import { loadAdoConnections } from "../../../lib/adoConnections";
import { adoListProjects, adoSearchWorkItems, getSetting, setSetting } from "../../../lib/tauri/commands";
import { useT } from "../../../state/languageStore";
import { useUiStore } from "../../../state/uiStore";
import { useWorkItemReviewStore } from "../../../state/workItemReviewStore";
import type { WorkItem } from "../../../types/domain";
import { review } from "./parts";

/** Long enough that typing an id doesn't fire a query per digit. */
const DEBOUNCE_MS = 300;

const looksLikeLink = (text: string) => text.includes("/");
/** Something that names one item by itself: a link, a number, a Jira key. */
const namesOne = (text: string) => looksLikeLink(text) || /^#?\d+$/.test(text) || /^[A-Z][A-Z0-9_]*-\d+$/i.test(text);

/**
 * Picks the item to review: from the ones assigned to you, by searching, or by pasting its link or
 * number. The list is Azure's, whose search this is; the other boards' items open by their link.
 */
export function ReviewLookupDialog({
  initial = "",
  onClose,
  onOpened,
}: {
  initial?: string;
  onClose: () => void;
  onOpened: (sessionId: string) => void;
}) {
  const t = useT();
  const org = useWorkItemReviewStore((s) => s.lookupOrg);
  const loading = useWorkItemReviewStore((s) => s.loading);

  const [text, setText] = useState(initial);
  const [orgs, setOrgs] = useState<string[] | null>(null);
  const [projects, setProjects] = useState<string[]>([]);
  // `null` until the remembered one is read, so the first search is not made twice.
  const [project, setProject] = useState<string | null>(null);
  const [results, setResults] = useState<WorkItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [openError, setOpenError] = useState("");
  const [opening, setOpening] = useState<string | null>(null);
  const [cursor, setCursor] = useState(-1);

  useEffect(() => {
    void loadAdoConnections()
      .then((connections) => {
        const names = connections.map((connection) => connection.org);
        setOrgs(names);
        if (names.length > 0 && !names.includes(review().lookupOrg)) review().setLookupOrg(names[0]);
      })
      .catch(() => setOrgs([]));
  }, []);

  const connected = Boolean(orgs?.length) && Boolean(org);
  useEffect(() => {
    setProjects([]);
    setProject(null);
    if (!connected) return;
    let stale = false;
    void Promise.all([
      adoListProjects(org).catch(() => []),
      getSetting(`hu_review_search_project:${org}`).catch(() => null),
    ]).then(([found, saved]) => {
      if (stale) return;
      const names = found.map((each) => each.name).sort((a, b) => a.localeCompare(b));
      setProjects(names);
      setProject(saved && names.includes(saved) ? saved : "");
    });
    return () => {
      stale = true;
    };
  }, [connected, org]);

  const query = text.trim();
  const searchable = connected && project !== null && !looksLikeLink(query);
  useEffect(() => {
    if (!searchable) {
      setResults([]);
      setSearchError("");
      setSearching(false);
      return;
    }
    // Only the newest search writes: a slow one for "3" must not land on the one for "391974".
    let stale = false;
    setSearching(true);
    const timer = window.setTimeout(
      () => {
        void adoSearchWorkItems(org, project ?? "", query)
          .then((found) => {
            if (stale) return;
            setResults(found);
            setSearchError("");
            setCursor(-1);
          })
          .catch((e: unknown) => {
            if (stale) return;
            setResults([]);
            setSearchError(String(e));
          })
          .finally(() => {
            if (!stale) setSearching(false);
          });
      },
      query ? DEBOUNCE_MS : 0,
    );
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [searchable, org, project, query]);

  const open = useCallback(
    async (address: string) => {
      if (!address || review().loading) return;
      setOpening(address);
      setOpenError("");
      review().setInput(address);
      const id = await review().load();
      setOpening(null);
      if (id) onOpened(id);
      else setOpenError(review().error);
    },
    [onOpened],
  );

  // A link handed over is already the answer.
  const handed = useRef(false);
  useEffect(() => {
    if (handed.current || !looksLikeLink(initial.trim())) return;
    handed.current = true;
    void open(initial.trim());
  }, [initial, open]);

  const submit = () => {
    if (cursor >= 0 && results[cursor]) void open(String(results[cursor].id));
    else if (namesOne(query)) void open(query.replace(/^#/, ""));
    else if (results.length === 1 && !searching) void open(String(results[0].id));
  };

  return (
    <ApiModal
      icon={ScanSearch}
      title={t("rev.lookupTitle")}
      width="max-w-xl"
      busy={opening !== null}
      onClose={onClose}
      footer={
        <span className="ml-auto flex items-center gap-2">
          <GhostButton onClick={onClose} disabled={opening !== null}>
            {t("common.cancel")}
          </GhostButton>
          {namesOne(query) && (
            <button type="button" disabled={loading} onClick={submit} className={buttonClass({ variant: "primary" })}>
              {loading && <Loader2 size={13} className="animate-spin" />}
              {t("rev.open")}
            </button>
          )}
        </span>
      }
    >
      <div className="shrink-0 space-y-2 p-4 pb-2">
        <div className="relative">
          <Search
            size={13}
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--cf-text-muted)]"
          />
          <input
            autoFocus
            value={text}
            disabled={opening !== null}
            onChange={(e) => {
              setText(e.target.value);
              setOpenError("");
              setCursor(-1);
            }}
            onKeyDown={(e) => {
              if ((e.key === "ArrowDown" || e.key === "ArrowUp") && results.length > 0) {
                e.preventDefault();
                const step = e.key === "ArrowDown" ? 1 : -1;
                setCursor((at) => (at < 0 && step < 0 ? results.length - 1 : (at + step + results.length) % results.length));
              } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
            aria-label={t("rev.lookupPlaceholder")}
            placeholder={t(connected ? "rev.lookupPlaceholder" : "huReview.inputPlaceholder")}
            className={fieldClass({ className: "w-full pl-8" })}
          />
        </div>
        {(orgs?.length ?? 0) > 1 || projects.length > 1 ? (
          <div className="flex flex-wrap gap-2">
            {(orgs?.length ?? 0) > 1 && (
              <div className="min-w-40 flex-1">
                <Select
                  size="field"
                  value={org}
                  ariaLabel={t("huReview.orgPlaceholder")}
                  onChange={(next) => review().setLookupOrg(next)}
                  options={(orgs ?? []).map((name) => ({ value: name, label: name }))}
                />
              </div>
            )}
            {projects.length > 1 && (
              <div className="min-w-40 flex-1">
                <Select
                  size="field"
                  value={project ?? ""}
                  ariaLabel={t("huReview.projectFilter")}
                  onChange={(next) => {
                    setProject(next);
                    void setSetting(`hu_review_search_project:${org}`, next).catch(() => {});
                  }}
                  options={[
                    { value: "", label: t("huReview.allProjects") },
                    ...projects.map((name) => ({ value: name, label: name })),
                  ]}
                />
              </div>
            )}
          </div>
        ) : null}
        {openError && (
          <p role="alert" className="flex items-start gap-1.5 break-words text-[12px] leading-snug text-[var(--cf-danger)]">
            <CircleAlert size={12} className="mt-[2px] shrink-0" />
            <span className="min-w-0">{openError}</span>
          </p>
        )}
      </div>

      <div className="min-h-32 flex-1 overflow-y-auto px-4 pb-3">
        {orgs !== null && orgs.length === 0 ? (
          <div className="flex flex-wrap items-center gap-2 py-3 text-[12.5px] text-[var(--cf-text-muted)]">
            <span className="min-w-48 flex-1">{t("rev.connectHint")}</span>
            <button
              type="button"
              onClick={() => {
                onClose();
                useUiStore.getState().openSettings("azure", "azure");
              }}
              className={buttonClass({ variant: "secondary", size: "sm" })}
            >
              <Plug size={12} />
              {t("huReview.connectAzure")}
            </button>
          </div>
        ) : looksLikeLink(query) ? null : (
          <>
            <p className="flex items-center gap-1.5 pb-1 text-[12px] font-medium text-[var(--cf-text-muted)]">
              {t(query ? "rev.matches" : "rev.mine")}
              {(searching || orgs === null) && <Loader2 size={11} className="animate-spin" />}
            </p>
            {searchError ? (
              <p role="alert" className="break-words py-1 text-[12px] leading-snug text-[var(--cf-danger)]">
                {searchError}
              </p>
            ) : results.length === 0 ? (
              !searching && searchable && <p className="py-1 text-[12.5px] text-[var(--cf-text-muted)]">{t("huReview.pickNone")}</p>
            ) : (
              <ul>
                {results.map((item, at) => {
                  const Icon = iconFor(item.work_item_type);
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        disabled={opening !== null}
                        onClick={() => void open(String(item.id))}
                        onMouseEnter={() => setCursor(at)}
                        title={[item.work_item_type, item.state, item.assigned_to].filter(Boolean).join(" · ")}
                        className={`flex min-h-8 w-full items-center gap-2 rounded-md px-2 py-1 text-left ${
                          at === cursor ? "bg-[var(--cf-hover)]" : ""
                        }`}
                      >
                        <Icon size={12} style={{ color: colourFor(item.work_item_type) }} className="shrink-0" />
                        <span className="shrink-0 font-mono text-[11px] text-[var(--cf-text-muted)]">#{item.id}</span>
                        <span className="min-w-0 flex-1 truncate text-[12.5px] text-[var(--cf-text)]">{item.title}</span>
                        {opening === String(item.id) ? (
                          <Loader2 size={12} className="shrink-0 animate-spin text-[var(--cf-text-muted)]" />
                        ) : (
                          <span className="max-w-[45%] shrink-0 truncate text-[11.5px] text-[var(--cf-text-muted)]">
                            {[item.state, project ? null : item.project].filter(Boolean).join(" · ")}
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
      </div>
    </ApiModal>
  );
}
