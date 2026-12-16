/**
 * The lists a flow node's free-text fields offer: what the app already has configured, so a branch,
 * a container, a schema or a terminal is picked instead of typed from memory. The field stays free
 * text — a value not listed, or an expression, is still written by hand — and a list that cannot be
 * read (no engine running, a repository not cloned) just answers empty or says why.
 *
 * `ParamSpec::choices` in `flows/params.rs` names the source; this file is the only place that
 * knows how each one is read.
 */
import type { FlowChoice } from "../tauri/flowsCommands";
import { flowsLocalChoices } from "../tauri/flowsCommands";
import {
  listBranches,
  listRemotes,
  listWorkspaceAgents,
  listWorkspaceTerminals,
  pipelineLaunchContext,
} from "../tauri/commands";
import { dbLoadTree } from "../tauri/dbCommands";
import { flowsLoadTree } from "../tauri/flowsCommands";
import { remoteLoadTree } from "../tauri/remoteCommands";
import { listServices } from "../tauri/services";
import { teamList } from "../tauri/teamCommands";
import {
  containersDetect,
  containersList,
  containersNamespaces,
} from "../tauri/containersCommands";
import { dbChildren, dbSchemaCatalog } from "../tauri/dbCommands";
import { notesLoadTree } from "../tauri/notesCommands";
import { discoverKernels } from "../tauri/notebookCommands";
import { parseTags, tagCounts } from "../notes/tags";
import { actionSpecs } from "../codi/registry";
import { allZones } from "../toolbox/time";
import { useWorkspaceStore } from "../../state/workspaceStore";
import type {
  ContainerRow,
  ImageRow,
  NetworkRow,
} from "../../types/containers";
import type { TranslationKey } from "../i18n/translations";

export interface ChoiceSource {
  /** Where the list is kept for the session: the source and what it was read for. */
  key: string;
  load: () => Promise<FlowChoice[]>;
  /** Why it cannot list yet — a field it reads is empty or an expression. */
  blocked: TranslationKey | null;
}

/** Countries whose public holidays the date nodes can fetch (Nager.Date). */
const HOLIDAY_COUNTRIES =
  "AR AT AU BE BO BR CA CH CL CN CO CR CU CZ DE DK DO EC EE EG ES FI FR GB GR GT HK HN HR HU ID IE IN IS IT JM JP KR LT LU LV MA MX NI NL NO NZ PA PE PH PL PR PT PY RO RS RU SE SG SI SK SV TR UA US UY VE VN ZA".split(
    " ",
  );

const fixed = (value: unknown): string =>
  typeof value === "string" && !value.startsWith("=") ? value.trim() : "";
const plain = (values: string[]): FlowChoice[] =>
  [...new Set(values.filter(Boolean))].map((value) => ({
    value,
    label: value,
  }));

function projectOf(workspaceId: string, id: string) {
  return (
    useWorkspaceStore.getState().projectsByWorkspace[workspaceId] ?? []
  ).find((project) => project.id === id);
}

/** The engine a container field lists from: the first running one that is not Kubernetes. */
async function engine() {
  const runtimes = await containersDetect();
  const running = runtimes.filter((runtime) => runtime.running);
  return {
    engine: running.find((runtime) => runtime.id !== "kubernetes") ?? null,
    kube: running.find((runtime) => runtime.id === "kubernetes") ?? null,
    runtimes,
  };
}

async function containers(): Promise<ContainerRow[]> {
  const found = (await engine()).engine;
  return found
    ? containersList<ContainerRow>(
        found.id,
        found.currentContext,
        null,
        "containers",
      )
    : [];
}

export function choiceSource(
  source: string,
  params: Record<string, unknown>,
  workspaceId: string | null,
  language: "es" | "en",
): ChoiceSource | null {
  const ws = workspaceId ?? "";
  const make = (
    parts: string[],
    load: () => Promise<FlowChoice[]>,
    blocked: TranslationKey | null = null,
  ): ChoiceSource => ({
    key: [source, ws, ...parts].join("\u0001"),
    load,
    blocked,
  });
  const project = fixed(params.project);
  const repo = project ? projectOf(ws, project) : undefined;
  const needsRepo: TranslationKey | null = repo
    ? null
    : "flows.choices.needsProject";
  const connectionField = source.endsWith("B")
    ? params.connectionB
    : params.connection;
  const connection = fixed(connectionField);
  const needsConnection: TranslationKey | null = connection
    ? null
    : "flows.choices.needsConnection";
  const names = (language: "es" | "en", type: "region" | "currency") => {
    try {
      return new Intl.DisplayNames([language], { type });
    } catch {
      return null;
    }
  };

  switch (source) {
    case "branches":
      return make(
        [project],
        async () => {
          if (!repo) return [];
          const branches = await listBranches(repo.local_path);
          const local = branches.filter((b) => !b.is_remote).map((b) => b.name);
          // A branch only on the remote is offered by its own name, which is what a checkout takes.
          const remoteOnly = branches
            .filter((b) => b.is_remote && !b.name.endsWith("/HEAD"))
            .map((b) => b.name.replace(/^[^/]+\//, ""))
            .filter((name) => !local.includes(name));
          return [
            ...plain(local),
            ...remoteOnly.map((value) => ({
              value,
              label: `${value} · origin`,
            })),
          ];
        },
        needsRepo,
      );
    case "remotes":
      return make(
        [project],
        async () =>
          repo
            ? (await listRemotes(repo.local_path)).map((r) => ({
                value: r.name,
                label: `${r.name} · ${r.url}`,
              }))
            : [],
        needsRepo,
      );
    case "pipelines":
      return make(
        [project],
        async () =>
          project
            ? (await pipelineLaunchContext(project)).definitions.map((d) => ({
                value: d.id,
                label: d.path ? `${d.name} · ${d.path}` : d.name,
              }))
            : [],
        project ? null : "flows.choices.needsProject",
      );
    case "githubRepos":
      return make([], async () =>
        plain(
          (useWorkspaceStore.getState().projectsByWorkspace[ws] ?? [])
            .filter((p) => p.github_owner && p.github_repo)
            .map((p) => `${p.github_owner}/${p.github_repo}`),
        ),
      );
    case "containers":
      return make([], async () =>
        (await containers()).map((c) => ({
          value: c.name,
          label: c.project
            ? `${c.name} · ${c.project}`
            : `${c.name} · ${c.image}`,
        })),
      );
    case "composeProjects":
      return make([], async () =>
        plain((await containers()).map((c) => c.project ?? "")),
      );
    case "images":
      return make([], async () => {
        const found = (await engine()).engine;
        if (!found) return [];
        const rows = await containersList<ImageRow>(
          found.id,
          found.currentContext,
          null,
          "images",
        );
        return plain(
          rows
            .map(
              (image) => image.reference || `${image.repository}:${image.tag}`,
            )
            .filter((ref) => !ref.includes("<none>")),
        );
      });
    case "networks":
      return make([], async () => {
        const found = (await engine()).engine;
        return found
          ? plain(
              (
                await containersList<NetworkRow>(
                  found.id,
                  found.currentContext,
                  null,
                  "networks",
                )
              ).map((n) => n.name),
            )
          : [];
      });
    case "kubeContexts":
      return make([], async () =>
        (
          (await engine()).runtimes.find((r) => r.id === "kubernetes")
            ?.contexts ?? []
        ).map((c) => ({
          value: c.name,
          label: c.detail ? `${c.name} · ${c.detail}` : c.name,
        })),
      );
    case "containerContexts":
      return make([], async () =>
        (
          (await engine()).runtimes.find((r) => r.id === "docker")?.contexts ??
          []
        ).map((c) => ({
          value: c.name,
          label: c.provider ? `${c.name} · ${c.provider}` : c.name,
        })),
      );
    case "kubeNamespaces": {
      const context = fixed(params.context) || fixed(params.kubeContext);
      return make([context], async () =>
        plain(await containersNamespaces("kubernetes", context || null)),
      );
    }
    case "dbDatabases":
    case "dbDatabasesB":
      return make(
        [connection],
        async () =>
          plain(
            (await dbSchemaCatalog(connection)).map((group) => group.database),
          ),
        needsConnection,
      );
    case "dbSchemas":
    case "dbSchemasB": {
      const database = fixed(
        source.endsWith("B") ? params.databaseB : params.database,
      );
      return make(
        [connection, database],
        async () => {
          const groups = await dbSchemaCatalog(connection);
          const chosen = database
            ? groups.filter((group) => group.database === database)
            : groups;
          return plain(chosen.flatMap((group) => group.schemas));
        },
        needsConnection,
      );
    }
    case "dbTables":
      return make(
        [connection],
        async () =>
          plain(
            (
              await dbChildren(connection, {
                kind: "table_folder",
                database: null,
                schema: null,
                name: null,
              })
            ).map((node) => node.name),
          ),
        needsConnection,
      );
    case "timezones":
      return make([], async () => plain(allZones()));
    case "holidayCountries": {
      const display = names(language, "region");
      return make([language], async () =>
        HOLIDAY_COUNTRIES.map((code) => ({
          value: code,
          label: `${display?.of(code) ?? code} · ${code}`,
        })),
      );
    }
    case "currencies": {
      const display = names(language, "currency");
      return make([language], async () => {
        const intl = Intl as unknown as {
          supportedValuesOf?: (key: string) => string[];
        };
        const codes: string[] = intl.supportedValuesOf?.("currency") ?? [
          "CLP",
          "USD",
          "EUR",
        ];
        return codes.map((code) => ({
          value: code,
          label: `${display?.of(code) ?? code} · ${code}`,
        }));
      });
    }
    case "noteTags":
      return make([], async () => {
        const tree = await notesLoadTree(ws);
        return tagCounts(
          tree.notes.map((note) => ({ tags: parseTags(note.tags) })),
        ).map(({ tag, count }) => ({ value: tag, label: `${tag} · ${count}` }));
      });
    case "terminals":
      return make([], async () =>
        (await listWorkspaceTerminals(ws)).terminals.map((terminal) => ({
          value: terminal.title,
          label: terminal.cwd
            ? `${terminal.title} · ${terminal.cwd}`
            : terminal.title,
        })),
      );
    case "uiActions":
      return make([language], async () =>
        actionSpecs().map((spec) => ({
          value: spec.id,
          label: `${spec.title[language]} · ${spec.id}`,
        })),
      );
    case "kernels": {
      const notebook = fixed(params.path);
      return make(
        [notebook],
        async () => {
          const folder = notebook.replace(/\/[^/]*$/, "") || notebook;
          const found = await discoverKernels(folder, notebook);
          return found.kernels.map((kernel) => ({
            value: kernel.name,
            label: kernel.displayName
              ? `${kernel.displayName} · ${kernel.name}`
              : kernel.name,
          }));
        },
        notebook ? null : "flows.choices.needsNotebook",
      );
    }
    case "processes":
      return make([], async () => plain(await flowsLocalChoices("processes")));
    case "shortcuts":
      return make([], async () => plain(await flowsLocalChoices("shortcuts")));
    default:
      return null;
  }
}

/**
 * The list an app command's argument offers, read from its name: `projectId` the workspace's
 * repositories, `connectionId` its database connections, `branch` the branches of the repository
 * the call names, and so on (the «Acción de CodeFlow» node). `null` when the name says nothing.
 */
export function argChoiceSource(
  name: string,
  args: Record<string, unknown>,
  workspaceId: string | null,
  language: "es" | "en",
): ChoiceSource | null {
  const ws = workspaceId ?? "";
  const word = name.replace(/_/g, "").toLowerCase();
  const own = (
    source: string,
    load: () => Promise<FlowChoice[]>,
  ): ChoiceSource => ({
    key: ["arg", source, ws].join("\u0001"),
    load,
    blocked: null,
  });
  const projects = () =>
    useWorkspaceStore.getState().projectsByWorkspace[ws] ?? [];
  const path = fixed(args.repoPath) || fixed(args.repo_path);
  const project =
    fixed(args.projectId) ||
    fixed(args.project_id) ||
    fixed(args.project) ||
    (path ? (projects().find((p) => p.local_path === path)?.id ?? "") : "");
  switch (word) {
    case "projectid":
    case "project":
    case "repoid":
      return own("projects", async () =>
        projects().map((p) => ({ value: p.id, label: p.name })),
      );
    case "repopath":
    case "repo":
    case "projectpath":
      return own("repoPaths", async () =>
        projects().map((p) => ({
          value: p.local_path,
          label: `${p.name} · ${p.local_path}`,
        })),
      );
    case "connectionid":
      return own("connections", async () =>
        (await dbLoadTree(ws)).connections.map((c) => ({
          value: c.id,
          label: `${c.name} · ${c.kind}`,
        })),
      );
    case "hostid":
      return own("hosts", async () =>
        (await remoteLoadTree(ws)).hosts.map((h) => ({
          value: h.id,
          label: h.name,
        })),
      );
    case "noteid":
      return own("notes", async () =>
        (await notesLoadTree(ws)).notes.map((n) => ({
          value: n.id,
          label: n.title || n.id,
        })),
      );
    case "flowid":
      return own("flows", async () =>
        (await flowsLoadTree(ws)).flows.map((f) => ({
          value: f.id,
          label: f.name,
        })),
      );
    case "serviceid":
      return own("services", async () =>
        (await listServices(ws)).map((row) => ({
          value: row.id,
          label: row.name,
        })),
      );
    case "teamid":
      return own("teams", async () =>
        (await teamList(ws)).map((team) => ({
          value: team.id,
          label: team.name,
        })),
      );
    case "agentid":
      return own("agents", async () =>
        (await listWorkspaceAgents(ws)).map((agent) => ({
          value: agent.id,
          label: agent.name,
        })),
      );
    case "branch":
    case "base":
    case "basebranch":
    case "targetbranch":
    case "sourcebranch":
    case "headbranch":
      return choiceSource("branches", { project }, workspaceId, language);
    case "remote":
      return choiceSource("remotes", { project }, workspaceId, language);
    case "terminal":
    case "terminalname":
      return choiceSource("terminals", {}, workspaceId, language);
    case "container":
    case "containername":
      return choiceSource("containers", {}, workspaceId, language);
    case "image":
      return choiceSource("images", {}, workspaceId, language);
    case "timezone":
    case "zone":
      return choiceSource("timezones", {}, workspaceId, language);
    default:
      return null;
  }
}
