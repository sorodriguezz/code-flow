import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CircleAlert, Plug, RefreshCw } from "lucide-react";
import { Note } from "../../api/settingsChrome";
import { buttonClass, iconButtonClass } from "../../common/Button";
import { Select } from "../../common/Select";
import { Field } from "../../settings/modelPicker";
import { loadAdoConnections } from "../../../lib/adoConnections";
import { loadJiraConnections } from "../../../lib/jiraConnections";
import { loadMondayConnections } from "../../../lib/mondayConnections";
import { loadLinearConnections } from "../../../lib/linearConnections";
import {
  adoListClassificationNodes,
  adoListProjects,
  boardListItemTypes,
  jiraListProjects,
  linearListTeams,
  mondayBoardSchema,
  mondayListBoards,
} from "../../../lib/tauri/commands";
import {
  targetFrom,
  useStoriesStore,
  type BoardsTarget,
} from "../../../state/storiesStore";
import { useT } from "../../../state/languageStore";
import { useUiStore } from "../../../state/uiStore";
import { useActiveProjects } from "../../../state/workspaceStore";
import type {
  AdoClassificationNode,
  BoardItemType,
  BoardProvider,
  MondayBoardSchema,
} from "../../../types/domain";
import { fieldClass } from "../../common/recipes";
import { useAutosave } from "../../../lib/pendingEdits";
import type { TranslationKey } from "../../../lib/i18n/translations";

/** One entry of a target's host list. `value` is what gets stored; `label` is what is shown. */
interface Option {
  value: string;
  label: string;
}

/** The work item types most teams mean by "user story", so the picker lands on one instead of on
 * whatever the process happens to list first (which is "Bug" on Agile). */
const PREFERRED_TYPES = ["User Story", "Product Backlog Item", "Historia de usuario", "Requirement", "Issue"];

/**
 * What gets stored for a chosen slot.
 *
 * An id for Jira and monday, a name for Azure — because that is what each host's create call takes.
 * Two schemes on one Jira site can both define "Task" and two groups on a monday board can share a
 * title, so a name would resolve against whichever the API felt like; Azure, conversely, addresses a
 * work item type by the name shown on the form.
 */
/** Each board by name, in the order the picker lists them. */
const PROVIDER_LABEL: Record<BoardProvider, TranslationKey> = {
  azure: "stories.targetAzure",
  jira: "stories.targetJira",
  monday: "stories.targetMonday",
  github: "stories.targetGithub",
  gitlab: "stories.targetGitlab",
  linear: "stories.targetLinear",
};

function typeValue(type: BoardItemType, byId: boolean): string {
  return byId ? type.reference_name : type.name;
}

/** Indents a classification path so the tree is legible in a flat list — an area three levels deep
 * is otherwise indistinguishable from a root one at a glance. */
function nodeLabel(node: AdoClassificationNode): string {
  return `${"  ".repeat(node.depth)}${node.name}`;
}

/**
 * Where this batch publishes: the board, then the host, the container and the slot it names.
 *
 * Every list is read from the host rather than typed or assumed — which work item types exist
 * depends on the Azure process, the Jira issue-type scheme or the groups somebody made on a monday
 * board, and an area path that doesn't exist is a publish that fails one story at a time. The fields are dependent, so picking a project clears
 * what was chosen below it instead of leaving a stale type from another project selected; changing
 * the *board* clears all of it, because none of those values means anything on the other one.
 *
 * Area and iteration appear only for Azure. They are not disabled-but-visible: Jira has no such
 * concept at all, and a greyed-out field implies one that could be filled in.
 *
 * Saved to the batch on every change, not behind a Save button: this is configuration for an
 * action that happens later, and a half-configured target simply leaves the publish button
 * disabled with a reason.
 */
export function TargetFields({ batchId, disabled }: { batchId: string; disabled: boolean }) {
  const t = useT();
  const batch = useStoriesStore((s) => s.batches.find((b) => b.id === batchId) ?? null);
  const openSettings = useUiStore((s) => s.openSettings);
  const repos = useActiveProjects();

  const [orgs, setOrgs] = useState<string[]>([]);
  const [sites, setSites] = useState<Option[]>([]);
  const [mondayAccounts, setMondayAccounts] = useState<Option[]>([]);
  const [linearAccounts, setLinearAccounts] = useState<Option[]>([]);
  const [mondaySchema, setMondaySchema] = useState<MondayBoardSchema | null>(null);
  const [projects, setProjects] = useState<Option[]>([]);
  const [types, setTypes] = useState<BoardItemType[]>([]);
  const [areas, setAreas] = useState<AdoClassificationNode[]>([]);
  const [iterations, setIterations] = useState<AdoClassificationNode[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [tags, setTags] = useState(batch?.tags ?? "");

  const target = batch ? targetFrom(batch) : null;
  const provider: BoardProvider = target?.provider ?? "azure";
  const isJira = provider === "jira";
  const isMonday = provider === "monday";
  /** GitHub or GitLab Issues: host, repository, label. */
  const isTracker = provider === "github" || provider === "gitlab";
  const isLinear = provider === "linear";
  /** Boards whose "type" is an optional label rather than something to pick. */
  const labelled = isTracker || isLinear;
  const org = target?.org ?? "";
  const project = target?.project ?? "";
  /** The workspace's repositories on this tracker's hosts: `[host, owner/repo, name]`. */
  const trackerRepos = useMemo(() => {
    if (!isTracker) return [] as [string, string, string][];
    return repos.flatMap((repo): [string, string, string][] => {
      if (provider === "github" && repo.github_owner && repo.github_repo) {
        return [[repo.github_host || "github.com", `${repo.github_owner}/${repo.github_repo}`, repo.name]];
      }
      if (provider === "gitlab" && repo.gitlab_project) return [[repo.gitlab_host || "gitlab.com", repo.gitlab_project, repo.name]];
      return [];
    });
  }, [isTracker, provider, repos]);
  const hosts: Option[] = isJira
    ? sites
    : isMonday
      ? mondayAccounts
      : isLinear
        ? linearAccounts
        : isTracker
          ? [...new Set(trackerRepos.map(([host]) => host))].map((host) => ({ value: host, label: host }))
          : orgs.map((name) => ({ value: name, label: name }));
  // Read when it lands rather than captured: the tags are written a moment after the last key, and
  // a board picked in between must not be put back by them.
  useAutosave(tags, tags === (batch?.tags ?? ""), (next) => {
    const now = useStoriesStore.getState().batches.find((b) => b.id === batchId);
    if (now) return useStoriesStore.getState().setTarget(batchId, { ...targetFrom(now), tags: next });
  });

  useEffect(() => {
    void loadAdoConnections()
      .then((connections) => setOrgs(connections.map((c) => c.org)))
      .catch(() => setOrgs([]));
    // Both lists are loaded whichever board is selected, so switching boards doesn't wait on a
    // round trip to find out there is nothing connected.
    void loadJiraConnections()
      .then((connections) =>
        setSites(
          connections.map((c) => ({
            value: c.site,
            // The account is part of the identity here: two connections to the same site under
            // different accounts see different projects.
            label: c.email ? `${c.site} · ${c.email}` : c.site,
          })),
        ),
      )
      .catch(() => setSites([]));
    void loadMondayConnections()
      .then((connections) =>
        setMondayAccounts(
          connections.map((c) => ({ value: c.slug, label: c.name || c.slug })),
        ),
      )
      .catch(() => setMondayAccounts([]));
    void loadLinearConnections()
      .then((connections) => setLinearAccounts(connections.map((c) => ({ value: c.key, label: c.name || c.key }))))
      .catch(() => setLinearAccounts([]));
  }, []);

  const save = useCallback(
    (patch: Partial<BoardsTarget>) => {
      if (!target) return;
      void useStoriesStore.getState().setTarget(batchId, { ...target, ...patch });
    },
    [batchId, target],
  );

  /** Numbers each reading, so the lists of a project left behind never land under the new one. */
  const asking = useRef(0);
  /** Everything below the organization, refetched together — they all depend on the project. */
  const loadProjectLists = useCallback(
    async (nextProvider: BoardProvider, nextOrg: string, nextProject: string) => {
      const asked = (asking.current += 1);
      const stale = () => asking.current !== asked;
      if (!nextOrg || !nextProject) {
        setLoading(false);
        setTypes([]);
        setAreas([]);
        setIterations([]);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const [typeList, areaList, iterationList] = await Promise.all([
          boardListItemTypes(nextProvider, nextOrg, nextProject),
          // Azure-only trees. Asking any other board for them would be a guaranteed 404.
          nextProvider === "azure"
            ? adoListClassificationNodes(nextOrg, nextProject, "areas")
            : Promise.resolve([]),
          nextProvider === "azure"
            ? adoListClassificationNodes(nextOrg, nextProject, "iterations")
            : Promise.resolve([]),
        ]);
        if (stale()) return;
        // A sub-task type can't be created without a parent, and a story has none — offering one
        // would be offering a publish that fails for every story in the set.
        setTypes(typeList.filter((type) => !type.subtask));
        setAreas(areaList);
        setIterations(iterationList);
      } catch (e: unknown) {
        if (stale()) return;
        // Reported in the panel, not as a toast: the lists are right here, and the reason they are
        // empty belongs next to them.
        setError(String(e));
        setTypes([]);
        setAreas([]);
        setIterations([]);
      } finally {
        if (!stale()) setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    setProjects([]);
    setError(null);
    if (!org) return;
    let stale = false;
    // The stored value differs by board because the create call does: Azure addresses a project by
    // name, Jira by key. Storing what each host wants is what keeps `publish` from having to
    // translate — and a key shown on its own ("WEB") tells a Jira user less than "WEB · Web Store".
    const list = isJira
      ? jiraListProjects(org).then((found) =>
          found.map((p) => ({ value: p.key, label: p.name ? `${p.key} · ${p.name}` : p.key })),
        )
      : isMonday
        ? mondayListBoards(org).then((found) => found.map((b) => ({ value: b.id, label: b.name })))
        : isLinear
          ? linearListTeams(org).then((found) => found.map((team) => ({ value: team.id, label: `${team.key} · ${team.name}` })))
          : isTracker
            ? Promise.resolve(trackerRepos.filter(([host]) => host === org).map(([, path, name]) => ({ value: path, label: `${path} · ${name}` })))
            : adoListProjects(org).then((found) => found.map((p) => ({ value: p.name, label: p.name })));
    void list
      .then((found) => {
        if (!stale) setProjects(found);
      })
      .catch((e: unknown) => {
        if (!stale) setError(String(e));
      });
    return () => {
      stale = true;
    };
  }, [org, isJira, isMonday, isLinear, isTracker, trackerRepos, attempt]);

  // The mapping is read alongside the lists rather than at publish time, so "this board has nowhere
  // to put a story" is something the panel says while the user is still choosing the board.
  useEffect(() => {
    setMondaySchema(null);
    if (!isMonday || !org || !project) return;
    let stale = false;
    void mondayBoardSchema(org, project)
      .then((schema) => {
        if (!stale) setMondaySchema(schema);
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [isMonday, org, project, attempt]);

  useEffect(() => {
    void loadProjectLists(provider, org, project);
  }, [provider, org, project, loadProjectLists, attempt]);

  // Lands on the type the team actually files stories as — once per list, and only when nothing is
  // chosen, so it never overrides a deliberate pick. The ref is what makes it *once*: `save` is
  // rebuilt on every render (the target is derived, not stored), so without it this effect would
  // re-run and re-write until the store's answer came back.
  const autoPicked = useRef<string | null>(null);
  useEffect(() => {
    if (!target || target.workItemType || types.length === 0) return;
    // Only Azure and Jira have a conventional "this is what a story is" type. A monday group is
    // whatever somebody named it, so landing on the first one would be a decision, not a default.
    if (isMonday || labelled) return;
    if (autoPicked.current === project) return;
    const preferred =
      types.find((type) => PREFERRED_TYPES.includes(type.name)) ??
      types.find((type) => PREFERRED_TYPES.some((name) => type.name.includes(name)));
    if (!preferred) return;
    autoPicked.current = project;
    save({ workItemType: typeValue(preferred, isJira || isMonday) });
  }, [types, target, project, save, isMonday, isJira]);

  if (!batch || !target) return null;

  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-2.5">
      <div className="flex items-center gap-2">
        <h3 className="text-[14px] font-semibold text-[var(--cf-text)]">{t("stories.target")}</h3>
        {org && (
          <button
            type="button"
            onClick={() => setAttempt((n) => n + 1)}
            title={t("stories.reloadLists")}
            aria-label={t("stories.reloadLists")}
            className={iconButtonClass({ size: "xs" })}
          >
            <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
          </button>
        )}
      </div>
      <div className="grid grid-cols-1 items-start gap-x-4 gap-y-2.5 @md:grid-cols-2 @3xl:grid-cols-3">
          <div>
            <Field label={t("stories.board")} hint={t("stories.boardHint")}>
              <Select
                size="field"
                value={provider}
                ariaLabel={t("stories.board")}
                // Nothing below survives the switch. An org, a project and a type are all names on
                // one host, and carrying them across would leave a target that looks configured and
                // fails on the first story.
                onChange={(value) =>
                  save({
                    provider: value as BoardProvider,
                    org: "",
                    project: "",
                    workItemType: "",
                    areaPath: "",
                    iterationPath: "",
                  })
                }
                options={(Object.keys(PROVIDER_LABEL) as BoardProvider[]).map((value) => ({ value, label: t(PROVIDER_LABEL[value]) }))}
              />
            </Field>
          </div>

          {hosts.length === 0 ? (
            <div className="@md:pt-5">
              <Note tone="warning">
                {isJira
                  ? t("stories.noJiraConnection")
                  : isMonday
                    ? t("stories.noMondayConnection")
                    : isLinear
                      ? t("stories.noLinearConnection")
                      : isTracker
                        ? t("stories.noTrackerRepo", { host: provider === "github" ? "GitHub" : "GitLab" })
                        : t("stories.noAdoConnection")}
              </Note>
              <button
                type="button"
                onClick={() => openSettings("azure", isJira ? "jira" : isMonday ? "monday" : isLinear ? "linear" : isTracker ? provider : "azure")}
                className={buttonClass({ variant: "secondary" })}
              >
                <Plug size={12} />
                {isJira
                  ? t("stories.connectJira")
                  : isMonday
                    ? t("stories.connectMonday")
                    : isLinear
                      ? t("stories.connectLinear")
                      : isTracker
                        ? t("stories.connectTracker", { host: provider === "github" ? "GitHub" : "GitLab" })
                        : t("stories.connectAzure")}
              </button>
            </div>
          ) : (
            <>
              <Field
                label={
                  isJira ? t("stories.site") : isMonday || isLinear ? t("stories.account") : isTracker ? t("stories.host") : t("stories.organization")
                }
              >
                <Select
                  size="field"
                  value={org}
                  placeholder={
                    isJira
                      ? t("stories.pickSite")
                      : isMonday
                        ? t("stories.pickAccount")
                        : t("stories.pickOrganization")
                  }
                  ariaLabel={
                    isJira ? t("stories.site") : isMonday ? t("stories.account") : t("stories.organization")
                  }
                  // Everything below is scoped to the host; keeping a project from the previous one
                  // would publish into a board that doesn't exist here.
                  onChange={(value) =>
                    save({ org: value, project: "", workItemType: "", areaPath: "", iterationPath: "" })
                  }
                  options={hosts}
                />
              </Field>

              <Field label={isMonday ? t("stories.board_") : isLinear ? t("stories.team") : isTracker ? t("stories.repository") : t("stories.project")}>
                <Select
                  size="field"
                  value={project}
                  disabled={!org}
                  placeholder={isMonday ? t("stories.pickBoard") : t("stories.pickProject")}
                  ariaLabel={isMonday ? t("stories.board_") : isLinear ? t("stories.team") : isTracker ? t("stories.repository") : t("stories.project")}
                  onChange={(value) =>
                    save({ project: value, workItemType: "", areaPath: "", iterationPath: "" })
                  }
                  options={projects}
                />
              </Field>

              <Field
                label={
                  isJira
                    ? t("stories.issueType")
                    : isMonday
                      ? t("stories.group")
                      : labelled
                        ? t("stories.label")
                        : t("stories.workItemType")
                }
                hint={
                  isJira
                    ? t("stories.issueTypeHint")
                    : isMonday
                      ? t("stories.groupHint")
                      : labelled
                        ? t("stories.labelHint")
                        : t("stories.workItemTypeHint")
                }
              >
                <Select
                  size="field"
                  value={target.workItemType}
                  disabled={!project || types.length === 0}
                  placeholder={labelled ? t("stories.noLabel") : t("stories.pickType")}
                  ariaLabel={
                    isJira
                      ? t("stories.issueType")
                      : isMonday
                        ? t("stories.group")
                        : t("stories.workItemType")
                  }
                  onChange={(value) => save({ workItemType: value })}
                  options={types.map((type) => ({
                    value: typeValue(type, isJira || isMonday || labelled),
                    label: type.name,
                    leading: (
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: `#${type.color || "888888"}` }}
                      />
                    ),
                  }))}
                />
              </Field>

              {/* monday only: what this app worked out about a board that has no schema. Printed
                  rather than assumed, because it is the one target where the app is guessing. */}
              {isMonday && project && mondaySchema && (
                <div className="col-span-full space-y-1.5">
                  <p className="text-[10.5px] font-semibold uppercase tracking-wide text-[var(--cf-text-muted)]">
                    {t("stories.mondayMapping")}
                  </p>
                  {mondaySchema.text_column ? (
                    <ul className="space-y-0.5 text-[11px] text-[var(--cf-text)]">
                      <li>
                        {t("stories.mondayMappingText", { column: mondaySchema.text_column.title })}
                      </li>
                      {mondaySchema.numbers_column && (
                        <li>
                          {t("stories.mondayMappingPoints", {
                            column: mondaySchema.numbers_column.title,
                          })}
                        </li>
                      )}
                    </ul>
                  ) : (
                    // Said here, while the board is still being chosen, rather than discovered as a
                    // failed publish twelve stories in.
                    <Note tone="warning">{t("stories.mondayNoTextColumn")}</Note>
                  )}
                  <Note>{t("stories.mondayMappingHint")}</Note>
                </div>
              )}

              {/* Azure only, and absent rather than disabled elsewhere: a greyed-out field implies a
                  value that could be filled in, and neither of the other boards has one. */}
              {provider === "azure" && (
                <>
                  <Field label={t("stories.areaPath")} hint={t("stories.pathHint")}>
                    <Select
                      size="field"
                      value={target.areaPath}
                      disabled={!project || areas.length === 0}
                      placeholder={t("stories.pathDefault")}
                      ariaLabel={t("stories.areaPath")}
                      onChange={(value) => save({ areaPath: value })}
                      options={[
                        { value: "", label: t("stories.pathDefault") },
                        ...areas.map((node) => ({ value: node.path, label: nodeLabel(node) })),
                      ]}
                    />
                  </Field>

                  <Field label={t("stories.iterationPath")} hint={t("stories.pathHint")}>
                    <Select
                      size="field"
                      value={target.iterationPath}
                      disabled={!project || iterations.length === 0}
                      placeholder={t("stories.pathDefault")}
                      ariaLabel={t("stories.iterationPath")}
                      onChange={(value) => save({ iterationPath: value })}
                      options={[
                        { value: "", label: t("stories.pathDefault") },
                        ...iterations.map((node) => ({ value: node.path, label: nodeLabel(node) })),
                      ]}
                    />
                  </Field>
                </>
              )}

              <Field label={t("stories.batchTags")} hint={t("stories.batchTagsHint")}>
                <input
                  value={tags}
                  onChange={(e) => setTags(e.target.value)}
                  placeholder="backlog; checkout"
                  className={fieldClass({ className: "w-full" })}
                />
              </Field>

              {error && (
                <p role="alert" className="col-span-full flex items-start gap-1.5 text-[11px] leading-snug text-[var(--cf-danger)]">
                  <CircleAlert size={11} className="mt-[2px] shrink-0" />
                  <span className="min-w-0 break-words">{error}</span>
                </p>
              )}
            </>
          )}
      </div>
    </fieldset>
  );
}
