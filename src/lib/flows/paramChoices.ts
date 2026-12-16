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
import { flowsListVariables, flowsLocalChoices } from "../tauri/flowsCommands";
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
import { listDocPages } from "../tauri/commands";
import { diagramsLoadTree } from "../tauri/diagramsCommands";
import { keyvaultLoadTree } from "../tauri/keyvaultCommands";
import { KIND_FIELDS } from "../../types/vault";
import { translate } from "../../state/languageStore";
import type { MainView } from "../../state/uiStore";
import { discoverKernels } from "../tauri/notebookCommands";
import { chatListConversations } from "../tauri/chatCommands";
import { aiMemoryList } from "../tauri/memoryCommands";
import { speechStatus } from "../tauri/speechCommands";
import { parseTags, tagCounts } from "../notes/tags";
import { actionSpecs } from "../codi/registry";
import { allZones } from "../toolbox/time";
import {
  getReviewRun,
  listCommitsPage,
  listPipelineRuns,
  listPrCommentThreads,
  listPullRequestsPage,
  listRepoFiles,
  listReviewRuns,
  listTags,
} from "../tauri/commands";
import { codemapKeySymbols } from "../tauri/codemapCommands";
import { reviewerDetect } from "../tauri/reviewerCommands";
import { useWorkspaceStore } from "../../state/workspaceStore";
import type {
  ContainerRow,
  ImageRow,
  KubeRow,
  NetworkRow,
} from "../../types/containers";
import type { TranslationKey } from "../i18n/translations";
import { apiGrpcDescribe, apiLoadTree } from "../tauri/apiCommands";
import { messagingListChannels, messagingListConnections } from "../tauri/messagingCommands";
import type { MessagingConnection } from "../tauri/messagingCommands";
import { remoteListFiles } from "../tauri/remoteCommands";
import type { ApiProtocol, NetworkOptions } from "../../types/api";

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

/** The views «Abrir» can show: every `MainView` of `uiStore`. */
const APP_VIEWS: MainView[] = [
  "graph",
  "changes",
  "editor",
  "pipelines",
  "reviewer",
  "codemap",
  "env",
  "chat",
  "agents",
  "flows",
  "notes",
  "diagrams",
  "architecture",
  "design",
  "stories",
  "api",
  "remote",
  "containers",
  "toolbox",
  "vault",
];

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
    case "pullRequests":
    case "prThreads":
    case "prFindings":
    case "prFixTargets":
    case "pipelineRuns":
    case "commits":
    case "tagRanges":
    case "repoFiles":
    case "codeSymbols":
    case "reviewerPrepare":
    case "reviewerBuild":
    case "reviewerTest":
    case "preids":
      return gitChoices(source, params, ws, project, repo, make);
    case "apiUrls":
    case "apiGraphqlUrls":
    case "apiWsUrls":
    case "apiSocketioUrls":
    case "apiMqttUrls":
    case "apiGrpcUrls":
    case "grpcServices":
    case "grpcMethods":
    case "messagingBrokers":
    case "messagingTopics":
    case "messagingQueues":
    case "remoteEntries":
    case "awsServices":
    case "awsRegions":
    case "searchLanguages":
    case "mimeTypes":
      return netChoices(source, params, ws, language, make);
    case "githubRepos":
      return make([], async () =>
        plain(
          (useWorkspaceStore.getState().projectsByWorkspace[ws] ?? [])
            .filter((p) => p.github_owner && p.github_repo)
            .map((p) => `${p.github_owner}/${p.github_repo}`),
        ),
      );
    case "serviceNames":
      // The «Evento de CodeFlow» service events match a service by its name.
      return make([], async () =>
        plain((await listServices(ws)).map((row) => row.name)),
      );
    case "imapCriteria": {
      // IMAP SEARCH keys, the usual ones: picked and then completed by hand («FROM» takes an address).
      const es = language === "es";
      return make([language], async () =>
        (
          [
            ["UNSEEN", "sin leer", "unread"],
            ["ALL", "todos", "all"],
            ["FLAGGED", "destacados", "flagged"],
            ["UNANSWERED", "sin responder", "unanswered"],
            ['UNSEEN FROM "facturas@example.com"', "sin leer de un remitente", "unread from a sender"],
            ['UNSEEN SUBJECT "factura"', "sin leer con un asunto", "unread with a subject"],
            ["SINCE 1-Jan-2026", "desde una fecha", "since a date"],
          ] as const
        ).map(([value, spanish, english]) => ({
          value,
          label: `${value} · ${es ? spanish : english}`,
        })),
      );
    }
    case "outlookFolders": {
      // Graph's well-known folder names; any other folder goes by its id.
      const es = language === "es";
      return make([language], async () =>
        (
          [
            ["inbox", "Bandeja de entrada", "Inbox"],
            ["sentitems", "Enviados", "Sent items"],
            ["drafts", "Borradores", "Drafts"],
            ["archive", "Archivo", "Archive"],
            ["junkemail", "Correo no deseado", "Junk email"],
            ["deleteditems", "Elementos eliminados", "Deleted items"],
          ] as const
        ).map(([value, spanish, english]) => ({
          value,
          label: `${es ? spanish : english} · ${value}`,
        })),
      );
    }
    case "containers":
      // «Línea en un log» from a pod: its containers are the pod's, not the engine's.
      if (fixed(params.logSource) === "logPod")
        return choiceSource("kubeContainers", params, workspaceId, language);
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
    case "kubeObjects":
    case "kubeContainers":
    case "kubeLabels": {
      // What the cluster has, of the kind the node works on: a pod's logs or a command run in it take
      // a pod whatever the kind says; a container is one of the chosen pod's (or of any pod).
      const context = fixed(params.kubeContext) || fixed(params.context);
      const namespace = fixed(params.namespace);
      const op = fixed(params.k8sOp);
      const kind =
        source === "kubeContainers" || op === "k8sLogs" || op === "k8sExec"
          ? "pods"
          : fixed(params.k8sKind) || "pods";
      const pod = source === "kubeContainers" ? fixed(params.k8sName) : "";
      return make([context, namespace, kind, pod], async () => {
        const rows = await containersList<KubeRow>(
          "kubernetes",
          context || null,
          namespace || null,
          kind,
        );
        if (source === "kubeObjects")
          return rows.map((row) => ({
            value: row.name,
            label: [row.name, row.status, row.ready]
              .filter(Boolean)
              .join(" · "),
          }));
        if (source === "kubeLabels")
          return plain(
            rows.flatMap((row) =>
              Object.entries(row.labels ?? {})
                .filter(([key]) => !key.includes("pod-template-hash"))
                .map(([key, value]) => `${key}=${value}`),
            ),
          ).sort((a, b) => a.value.localeCompare(b.value));
        const pods = pod ? rows.filter((row) => row.name === pod) : rows;
        const containers = pods.flatMap((row) =>
          Array.isArray(row.extra?.containers)
            ? (row.extra.containers as { name?: string; image?: string }[])
            : [],
        );
        const seen = new Set<string>();
        return containers
          .filter((c) => c.name && !seen.has(c.name) && !!seen.add(c.name))
          .map((c) => ({
            value: c.name as string,
            label: c.image ? `${c.name} · ${c.image}` : (c.name as string),
          }));
      });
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
    case "units": {
      // What «Números» converts between (`nodes::textkit::unit_factor`), by what each measures.
      const families: [string, string, string, string[]][] = [
        ["length", "longitud", "length", ["mm", "cm", "m", "km", "in", "ft", "yd", "mi"]],
        ["mass", "masa", "mass", ["mg", "g", "kg", "t", "oz", "lb"]],
        ["time", "tiempo", "time", ["ms", "s", "min", "h", "d", "wk"]],
        ["data", "datos", "data", ["b", "kb", "mb", "gb", "tb", "kib", "mib", "gib"]],
        ["volume", "volumen", "volume", ["ml", "l", "gal", "floz"]],
        ["area", "área", "area", ["m2", "km2", "ha", "ft2", "acre"]],
        ["speed", "velocidad", "speed", ["kmh", "mph", "mps"]],
        ["temperature", "temperatura", "temperature", ["c", "f", "k"]],
      ];
      return make([language], async () =>
        families.flatMap(([, es, en, units]) =>
          units.map((value) => ({
            value,
            label: `${value} · ${language === "es" ? es : en}`,
          })),
        ),
      );
    }
    case "numberLocales": {
      // How a number is written (`nodes::textkit::separators`): the locale's decimal mark and grouping.
      const locales = [
        "es-CL", "es-ES", "es-AR", "es-CO", "es-PE", "es-MX", "es-US", "en-US", "en-GB",
        "pt-BR", "pt-PT", "fr-FR", "de-DE", "de-CH", "it-IT", "nl-NL", "sv-SE", "ja-JP",
      ];
      let display: Intl.DisplayNames | null = null;
      try {
        display = new Intl.DisplayNames([language], { type: "language" });
      } catch {
        display = null;
      }
      return make([language], async () =>
        locales.map((value) => ({
          value,
          label: `${display?.of(value) ?? value} · ${value}`,
        })),
      );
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
    case "memoryTopics":
      // What the approved memories are about, by their titles — the topic a recall is matched to.
      return make([project], async () => {
        const page = await aiMemoryList({
          status: "approved",
          projectId: project || null,
          workspaceId: project ? null : ws || null,
          includeGlobal: true,
          limit: 200,
        });
        return plain(page.rows.map((memory) => memory.title.trim()));
      });
    case "chatConversations":
    case "chatTitles":
      // The Chat's threads of this workspace: by id, or by the title «ai.chat» finds a thread by.
      return make([], async () => {
        const threads = (await chatListConversations(false)).filter(
          (thread) => thread.workspaceId === ws,
        );
        if (source === "chatTitles")
          return plain(threads.map((thread) => thread.title.trim()));
        return threads.map((thread) => ({
          value: thread.id,
          label: thread.title ? `${thread.title} · ${thread.provider}` : thread.id,
        }));
      });
    case "imageModels": {
      // Suggestions by provider — a newer model is still typed by hand.
      const provider = fixed(params.imageProvider) || "openaiApi";
      return make([provider], async () =>
        plain(
          provider === "gemini"
            ? ["gemini-2.5-flash-image", "imagen-4.0-generate-001", "imagen-3.0-generate-002"]
            : provider === "openaiApi"
              ? ["gpt-image-1", "dall-e-3", "dall-e-2"]
              : [],
        ),
      );
    }
    case "speechModels": {
      const engine = fixed(params.speechEngine);
      return make([engine], async () =>
        plain(
          engine === "elevenlabs"
            ? ["eleven_multilingual_v2", "eleven_turbo_v2_5", "eleven_flash_v2_5", "eleven_v3"]
            : engine === "openaiApi"
              ? ["gpt-4o-mini-tts", "tts-1", "tts-1-hd"]
              : [],
        ),
      );
    }
    case "speechVoices": {
      // OpenAI's voices by name; this computer's and the downloaded ones as Ajustes › Voz y sonido has
      // them. ElevenLabs' voices are the account's own ids, so there is nothing to offer.
      const engine = fixed(params.speechEngine) || "systemVoice";
      return make([engine], async () => {
        if (engine === "openaiApi")
          return plain(["alloy", "ash", "ballad", "coral", "echo", "fable", "nova", "onyx", "sage", "shimmer", "verse"]);
        if (engine === "systemVoice")
          return (await speechStatus()).systemVoices.map((voice) => ({
            value: voice.id,
            label: voice.lang ? `${voice.name} · ${voice.lang}` : voice.name,
          }));
        if (engine === "localVoice")
          return (await speechStatus()).voices
            .filter((voice) => voice.installed)
            .map((voice) => ({ value: voice.id, label: `${voice.label} · ${voice.lang}` }));
        return [];
      });
    }
    case "transcribeModels": {
      const engine = fixed(params.transcribeEngine) || "openaiApi";
      return make([engine], async () =>
        plain(
          engine === "gemini"
            ? ["gemini-2.5-flash", "gemini-2.5-pro", "gemini-2.5-flash-lite"]
            : engine === "compatible"
              ? ["whisper-large-v3-turbo", "whisper-large-v3"]
              : ["gpt-4o-mini-transcribe", "gpt-4o-transcribe", "whisper-1"],
        ),
      );
    }
    case "whisperModels": {
      // CodeFlow's Whisper takes the models Dictar downloads; the Python CLI its own names (whisper.cpp
      // takes a ggml file's path, typed or picked by hand).
      const engine = fixed(params.transcribeEngine);
      return make([engine], async () =>
        plain(
          engine === "codeflowWhisper"
            ? ["tiny", "base", "small", "turbo"]
            : ["tiny", "base", "small", "medium", "large-v3", "turbo"],
        ),
      );
    }
    case "audioLanguages": {
      let display: Intl.DisplayNames | null = null;
      try {
        display = new Intl.DisplayNames([language], { type: "language" });
      } catch {
        display = null;
      }
      return make([language], async () =>
        ["es", "en", "pt", "fr", "de", "it", "ca", "nl", "ja", "zh", "ko", "ru"].map((code) => ({
          value: code,
          label: `${display?.of(code) ?? code} · ${code}`,
        })),
      );
    }
    case "noteBooks":
      // The books at the root of Notes: `note.create` finds (or makes) its book there, by name.
      return make([], async () => {
        const tree = await notesLoadTree(ws);
        return plain(
          tree.books
            .filter((book) => book.parent_id === null && book.workspace_id === ws)
            .map((book) => book.name),
        );
      });
    case "appViews": {
      // «Abrir» a view of the app takes its id; a page, file or folder has no list (no button).
      if ((fixed(params.openKind) || "url") !== "view") return null;
      return make([language], async () =>
        APP_VIEWS.map((view) => ({
          value: view,
          label: `${translate(`tabbar.${view}` as TranslationKey)} · ${view}`,
        })),
      );
    }
    case "diagrams":
      return make([], async () =>
        (await diagramsLoadTree(ws)).diagrams.map((diagram) => ({
          value: diagram.title,
          label: `${diagram.title} · ${diagram.format}`,
        })),
      );
    case "docPages":
      return make([], async () =>
        (await listDocPages(ws)).map((page) => ({
          value: page.title,
          label: `${page.title} · ${page.scope}`,
        })),
      );
    case "vaultFields": {
      // The fields the item's kind has — the metadata says the kind with the Llavero locked. Never
      // the 2FA seed: the node asks for the code instead.
      const item = fixed(params.item);
      return make(
        [item, language],
        async () => {
          const kind = (await keyvaultLoadTree(ws)).items.find((row) => row.id === item)?.kind;
          return kind
            ? KIND_FIELDS[kind]
                .filter((field) => field !== "totp")
                .map((field) => ({
                  value: field,
                  label: `${translate(`vault.field.${field}` as TranslationKey)} · ${field}`,
                }))
            : [];
        },
        item ? null : "flows.choices.needsVaultItem",
      );
    }
    case "processes":
      return make([], async () => plain(await flowsLocalChoices("processes")));
    case "shortcuts":
      return make([], async () => plain(await flowsLocalChoices("shortcuts")));
    case "sheets": {
      // The workbook's own sheets; a CSV has none to offer.
      const workbook = fixed(params.path);
      return make(
        [workbook],
        async () => plain(await flowsLocalChoices("sheets", workbook)),
        workbook ? null : "flows.choices.needsSpreadsheet",
      );
    }
    case "flowVariables":
      return make([], async () =>
        (await flowsListVariables(ws)).map((variable) => ({
          value: variable.name,
          label:
            variable.scope === "workspace"
              ? variable.name
              : `${variable.name} · ${variable.scope}`,
        })),
      );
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

type Make = (
  parts: string[],
  load: () => Promise<FlowChoice[]>,
  blocked?: TranslationKey | null,
) => ChoiceSource;

/** A pull request's number as written — not blank, not an expression. */
function prNumber(value: unknown): number | null {
  const text = typeof value === "number" ? String(value) : fixed(value);
  const number = Number(text.replace(/^#/, ""));
  return text && Number.isInteger(number) && number > 0 ? number : null;
}

const short = (text: string, max = 60) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

/** The findings of a pull request's latest saved review — the run its memory nodes work on. */
async function latestFindings(
  workspaceId: string,
  project: string,
  pr: number,
): Promise<{ id: string; severity: string; subtitulo: string; estado?: string }[]> {
  const runs = (await listReviewRuns(workspaceId))
    .filter((run) => run.project_id === project && run.pr_id === pr)
    .sort((a, b) => b.iter - a.iter || b.created_at.localeCompare(a.created_at));
  if (!runs.length) return [];
  const run = await getReviewRun(runs[0].id);
  try {
    const findings: unknown = JSON.parse(run?.findings ?? "[]");
    return Array.isArray(findings) ? findings : [];
  } catch {
    return [];
  }
}

/**
 * The lists of the Git, pull request and CI nodes: a repository's pull requests (and a chosen one's
 * threads and review findings), its pipeline runs, commits, tags, files and symbols, and what the
 * Reviewer would run on it.
 */
function gitChoices(
  source: string,
  params: Record<string, unknown>,
  ws: string,
  project: string,
  repo: ReturnType<typeof projectOf>,
  make: Make,
): ChoiceSource | null {
  const needsRepo: TranslationKey | null = repo
    ? null
    : "flows.choices.needsProject";
  const needsProject: TranslationKey | null = project
    ? null
    : "flows.choices.needsProject";
  const pr = prNumber(params.prId);
  const needsPr: TranslationKey | null =
    needsProject ?? (pr === null ? "flows.choices.needsPr" : null);
  const threads = () =>
    make(
      ["threads", project, String(pr)],
      async () =>
        project && pr !== null
          ? (await listPrCommentThreads(project, pr)).map((thread) => {
              const first = thread.comments[0];
              const where = thread.file_path
                ? `${thread.file_path}${thread.start_line ? `:${thread.start_line}` : ""}`
                : "PR";
              return {
                value: String(thread.id),
                label: [
                  `#${thread.id}`,
                  where,
                  first ? `${first.author}: ${short(first.content)}` : "",
                ]
                  .filter(Boolean)
                  .join(" · "),
              };
            })
          : [],
      needsPr,
    );
  const findings = (onlyStanding: boolean) =>
    make(
      ["findings", project, String(pr), String(onlyStanding)],
      async () =>
        project && pr !== null
          ? (await latestFindings(ws, project, pr))
              .filter(
                (f) =>
                  !onlyStanding ||
                  f.estado === undefined ||
                  f.estado === "abierto" ||
                  f.estado === "posteado",
              )
              .map((f) => ({
                value: f.id,
                label: `${f.id} · ${f.severity} · ${short(f.subtitulo ?? "")}`,
              }))
          : [],
      needsPr,
    );
  const reviewerStep = (step: "prepare" | "build" | "test") =>
    make(
      [project],
      async () => {
        if (!repo) return [];
        const suggestion = await reviewerDetect(repo.local_path, repo.name);
        const command = suggestion[step]?.trim();
        return command
          ? [
              {
                value: command,
                label: suggestion.stacks.length
                  ? `${command} · ${suggestion.stacks.join(", ")}`
                  : command,
              },
            ]
          : [];
      },
      needsRepo,
    );

  switch (source) {
    case "pullRequests":
      return make(
        [project],
        async () =>
          project
            ? (await listPullRequestsPage(project, "open", 1)).items.map(
                (item) => ({
                  value: String(item.id),
                  label: `#${item.id} · ${short(item.title)} · ${item.source_branch} → ${item.target_branch}`,
                }),
              )
            : [],
        needsProject,
      );
    case "prThreads":
      return threads();
    case "prFindings":
      return findings(false);
    case "prFixTargets":
      return params.fixSource === "fixThreads" ? threads() : findings(true);
    case "pipelineRuns":
      return make(
        [project],
        async () =>
          project
            ? (await listPipelineRuns(project, null, 20)).map((run) => ({
                value: run.id,
                label: [
                  `#${run.number ?? run.id}`,
                  run.name,
                  run.status,
                  run.branch,
                ]
                  .filter(Boolean)
                  .join(" · "),
              }))
            : [],
        needsProject,
      );
    case "commits":
      return make(
        [project],
        async () =>
          repo
            ? (await listCommitsPage(repo.local_path, false, 0, 50)).commits.map(
                (commit) => ({
                  value: commit.id,
                  label: `${commit.short_id} · ${short(commit.summary)} · ${commit.author_name}`,
                }),
              )
            : [],
        needsRepo,
      );
    case "tagRanges":
      // A release's commits: from a tag up to now — what release notes are written from.
      return make(
        [project],
        async () =>
          repo
            ? plain(
                (await listTags(repo.local_path)).map(
                  (tag) => `${tag.name}..HEAD`,
                ),
              )
            : [],
        needsRepo,
      );
    case "repoFiles":
      return make(
        [project],
        async () => (repo ? plain(await listRepoFiles(repo.local_path)) : []),
        needsRepo,
      );
    case "codeSymbols":
      return make(
        [project],
        async () => {
          if (!repo) return [];
          const seen = new Set<string>();
          return (await codemapKeySymbols(repo.local_path))
            .filter((hit) => !seen.has(hit.name) && !!seen.add(hit.name))
            .map((hit) => ({
              value: hit.name,
              label: `${hit.name} · ${hit.kind} · ${hit.path}`,
            }));
        },
        needsRepo,
      );
    case "reviewerPrepare":
      return reviewerStep("prepare");
    case "reviewerBuild":
      return reviewerStep("build");
    case "reviewerTest":
      return reviewerStep("test");
    case "preids":
      return make([], async () => plain(["alpha", "beta", "rc", "next", "canary"]));
    default:
      return null;
  }
}

// ------------------------------------------------------------------ network and messaging nodes

/** Which protocol of the API client's saved requests each address list offers. */
const API_URL_SOURCES: Record<string, ApiProtocol> = {
  apiUrls: "http",
  apiGraphqlUrls: "graphql",
  apiWsUrls: "websocket",
  apiSocketioUrls: "socketio",
  apiMqttUrls: "mqtt",
  apiGrpcUrls: "grpc",
};

/** AWS services whose endpoint is `<name>.<region>.amazonaws.com` and whose signing name is the same — what the AWS node builds. */
const AWS_SERVICES: [string, string][] = [
  ["lambda", "Lambda"],
  ["s3", "S3"],
  ["sqs", "SQS"],
  ["sns", "SNS"],
  ["dynamodb", "DynamoDB"],
  ["sts", "STS"],
  ["ec2", "EC2"],
  ["ecs", "ECS"],
  ["logs", "CloudWatch Logs"],
  ["monitoring", "CloudWatch"],
  ["events", "EventBridge"],
  ["states", "Step Functions"],
  ["secretsmanager", "Secrets Manager"],
  ["ssm", "Systems Manager"],
  ["kinesis", "Kinesis"],
  ["athena", "Athena"],
  ["glue", "Glue"],
  ["cloudformation", "CloudFormation"],
  ["kms", "KMS"],
  ["iam", "IAM"],
  ["route53", "Route 53"],
  ["cloudfront", "CloudFront"],
];

const AWS_REGIONS: [string, string][] = [
  ["us-east-1", "N. Virginia"],
  ["us-east-2", "Ohio"],
  ["us-west-1", "N. California"],
  ["us-west-2", "Oregon"],
  ["ca-central-1", "Canada"],
  ["mx-central-1", "México"],
  ["sa-east-1", "São Paulo"],
  ["eu-west-1", "Ireland"],
  ["eu-west-2", "London"],
  ["eu-west-3", "Paris"],
  ["eu-central-1", "Frankfurt"],
  ["eu-north-1", "Stockholm"],
  ["eu-south-1", "Milan"],
  ["eu-south-2", "Spain"],
  ["ap-south-1", "Mumbai"],
  ["ap-southeast-1", "Singapore"],
  ["ap-southeast-2", "Sydney"],
  ["ap-northeast-1", "Tokyo"],
  ["ap-northeast-2", "Seoul"],
  ["ap-northeast-3", "Osaka"],
  ["ap-east-1", "Hong Kong"],
  ["me-south-1", "Bahrain"],
  ["af-south-1", "Cape Town"],
];

const SEARCH_LANGUAGES = ["es", "en", "pt", "fr", "de", "it", "nl", "ca", "pl", "sv", "ru", "ja", "zh", "ko"];

const MIME_TYPES = [
  "application/json",
  "text/plain; charset=utf-8",
  "text/html; charset=utf-8",
  "text/csv; charset=utf-8",
  "text/markdown; charset=utf-8",
  "application/xml",
  "application/x-www-form-urlencoded",
  "application/pdf",
  "application/octet-stream",
];

/** A connection request's transport, for asking a gRPC server what it serves. */
const DESCRIBE_OPTIONS: NetworkOptions = {
  timeout_ms: 15_000,
  follow_redirects: true,
  max_redirects: 10,
  verify_ssl: true,
  keep_auth_on_redirect: false,
  proxy_url: "",
  client_cert_path: "",
  client_key_path: "",
  client_cert_password: "",
  ca_cert_path: "",
  cookies: [],
  max_response_bytes: 0,
  stream: false,
};

const hostOf = (address: string): string => {
  try {
    return new URL(address.includes("://") ? address : `x://${address}`).hostname.toLowerCase();
  } catch {
    return "";
  }
};

/** `a:9092, b:9092` and `b:9092,a:9092` are the same brokers. */
const brokerSet = (text: string): string =>
  text
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean)
    .sort()
    .join(",");

/**
 * The channels (Kafka topics, RabbitMQ queues) of the «Mensajería» connections that match what the
 * node points at — all of that kind when none matches — named with the connection they came from.
 */
async function messagingChannels(
  ws: string,
  kinds: MessagingConnection["kind"][],
  matches: (connection: MessagingConnection) => boolean,
): Promise<FlowChoice[]> {
  const all = (await messagingListConnections(ws)).filter((c) => kinds.includes(c.kind));
  const matching = all.filter(matches);
  const chosen = (matching.length ? matching : all).slice(0, 4);
  const lists = await Promise.allSettled(chosen.map((c) => messagingListChannels(c.id)));
  const failed = lists.find((list): list is PromiseRejectedResult => list.status === "rejected");
  if (failed && lists.every((list) => list.status === "rejected")) throw failed.reason;
  const seen = new Set<string>();
  return lists.flatMap((list, index) =>
    list.status === "fulfilled"
      ? list.value
          .filter((channel) => !seen.has(channel.name) && !!seen.add(channel.name))
          .map((channel) => ({ value: channel.name, label: `${channel.name} · ${chosen[index].name}` }))
      : [],
  );
}

/**
 * The lists of the network and messaging nodes: the API client's saved addresses, what a gRPC
 * server serves, the «Mensajería» connections' brokers, topics and queues, a remote host's folders,
 * and the fixed sets a field takes (AWS services and regions, languages, content types).
 */
function netChoices(
  source: string,
  params: Record<string, unknown>,
  ws: string,
  language: "es" | "en",
  make: Make,
): ChoiceSource | null {
  const protocol = API_URL_SOURCES[source];
  if (protocol) {
    // An address with `{{variable}}` is the API client's, resolved by its environments: written into a
    // flow it would read as an expression, so only plain addresses are offered.
    return make([], async () => {
      const tree = await apiLoadTree(ws);
      const seen = new Set<string>();
      return tree.requests
        .filter((r) => r.protocol === protocol && r.url.trim() && !r.url.includes("{{"))
        .filter((r) => !seen.has(r.url.trim()) && !!seen.add(r.url.trim()))
        .map((r) => ({
          value: r.url.trim(),
          label: protocol === "http" ? `${r.name} · ${r.method} ${r.url.trim()}` : `${r.name} · ${r.url.trim()}`,
        }));
    });
  }
  switch (source) {
    case "grpcServices":
    case "grpcMethods": {
      const proto = fixed(params.source) === "proto";
      const endpoint = fixed(params.endpoint);
      const protoPath = fixed(params.protoPath);
      const service = source === "grpcMethods" ? fixed(params.service) : "";
      const importPaths = Array.isArray(params.importPaths)
        ? params.importPaths.map(fixed).filter(Boolean)
        : [];
      const metadata: [string, string][] = Array.isArray(params.metadata)
        ? (params.metadata as { name?: unknown; value?: unknown }[])
            .map((row): [string, string] => [fixed(row?.name).toLowerCase(), fixed(row?.value)])
            .filter(([name]) => !!name)
        : [];
      const blocked: TranslationKey | null = proto
        ? protoPath
          ? null
          : "flows.choices.needsProto"
        : endpoint
          ? null
          : "flows.choices.needsEndpoint";
      return make(
        [proto ? "proto" : "reflection", proto ? protoPath : endpoint, service],
        async () => {
          const services = await apiGrpcDescribe({
            source: proto ? "proto" : "reflection",
            proto_path: protoPath,
            import_paths: importPaths,
            endpoint,
            use_tls: params.tls !== false,
            metadata,
            options: DESCRIBE_OPTIONS,
          });
          if (source === "grpcServices")
            return services.map((s) => ({
              value: s.name,
              label: `${s.name} · ${s.methods.map((m) => m.name).slice(0, 4).join(", ")}${s.methods.length > 4 ? "…" : ""}`,
            }));
          const chosen = service ? services.filter((s) => s.name === service) : services;
          const seen = new Set<string>();
          return chosen
            .flatMap((s) => s.methods)
            .filter((m) => !seen.has(m.name) && !!seen.add(m.name))
            .map((m) => ({
              value: m.name,
              label: `${m.name} · ${m.input_type} → ${m.output_type}${m.server_streaming ? " (stream)" : ""}`,
            }));
        },
        blocked,
      );
    }
    case "messagingBrokers":
      return make([], async () =>
        (await messagingListConnections(ws))
          .filter((c) => c.kind === "kafka" && c.spec.brokers.trim())
          .map((c) => ({ value: c.spec.brokers.trim(), label: `${c.spec.brokers.trim()} · ${c.name}` })),
      );
    case "messagingTopics": {
      const brokers = brokerSet(fixed(params.brokers));
      return make([brokers], () =>
        messagingChannels(ws, ["kafka", "eventhubs"], (c) => !!brokers && brokerSet(c.spec.brokers) === brokers),
      );
    }
    case "messagingQueues": {
      const host = hostOf(fixed(params.amqpUrl));
      return make([host], () => messagingChannels(ws, ["rabbitmq"], (c) => !!host && hostOf(c.spec.url) === host));
    }
    case "remoteEntries": {
      // The folder the path names — or, when it names a file (or nothing there), the folder it is in.
      const host = fixed(params.host);
      const path = fixed(params.remotePath);
      return make(
        [host, path],
        async () => {
          const parent = path.replace(/\/+$/, "").replace(/\/[^/]*$/, "");
          let listing = await remoteListFiles(host, path).catch((error) => {
            if (!path || parent === path) throw error;
            return null;
          });
          if ((!listing || !listing.entries.length) && path && parent !== path) {
            listing = await remoteListFiles(host, parent);
          }
          return (listing?.entries ?? []).map((entry) => ({
            value: entry.path,
            label: entry.is_dir ? `${entry.name}/` : entry.name,
          }));
        },
        host ? null : "flows.choices.needsHost",
      );
    }
    case "awsServices":
      return make([], async () => AWS_SERVICES.map(([value, name]) => ({ value, label: `${name} · ${value}` })));
    case "awsRegions":
      return make([], async () => AWS_REGIONS.map(([value, place]) => ({ value, label: `${value} · ${place}` })));
    case "searchLanguages": {
      let display: Intl.DisplayNames | null = null;
      try {
        display = new Intl.DisplayNames([language], { type: "language" });
      } catch {
        display = null;
      }
      return make([language], async () =>
        SEARCH_LANGUAGES.map((code) => ({ value: code, label: `${display?.of(code) ?? code} · ${code}` })),
      );
    }
    case "mimeTypes":
      return make([], async () => plain(MIME_TYPES));
    default:
      return null;
  }
}
