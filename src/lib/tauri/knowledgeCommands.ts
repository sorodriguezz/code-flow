import { invoke } from "./invoke";

/** The Knowledge Engine. Mirrors `src-tauri/src/commands/knowledge_cmd.rs` and `knowledge/mod.rs`. */

export interface KnowledgeStatus {
  collection: string;
  files: number;
  chunks: number;
  vectors: number;
  refreshedAt: number | null;
  /** The commit the collection was indexed at (repositories), empty otherwise. */
  head: string;
}

export interface KnowledgeCollection {
  id: string;
  workspaceId: string | null;
  name: string;
  kind: string;
  path: string;
  localOnly: boolean;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface EmbedRow {
  id: string;
  label: string;
  params: string;
  licence: string;
  sizeBytes: number;
  installed: boolean;
  partialBytes: number | null;
  dims: number;
  minRamGb: number;
}

export interface KnowledgeOverview {
  cloudAllowed: boolean;
  embedModels: EmbedRow[];
  embedSetting: string | null;
  space: string | null;
  embeddingModel: string | null;
  /** Whether code files get vectors too, beside the prose (`knowledge::KEY_CODE_VECTORS`). */
  codeVectors: boolean;
  /** Whether the reference repositories' code gets vectors (`knowledge::KEY_REFERENCE_VECTORS`). */
  referenceVectors: boolean;
  pendingVectors: number;
  /** Vectors of before 3.0.5 still to be checked against their text, after the pending ones. */
  uncheckedVectors: number;
  /** The index is being compacted in the background; searches carry on meanwhile. */
  compacting: boolean;
  repos: { projectId: string; name: string; status: KnowledgeStatus }[];
  folders: { collection: KnowledgeCollection; status: KnowledgeStatus }[];
  /** The workspace's own content indexed beside the repositories: notes, meetings, generated docs,
   *  story drafts, PR review findings and commit messages. */
  sources: { kind: "note" | "meeting" | "doc" | "story" | "review" | "commit" | "api"; status: KnowledgeStatus }[];
}

export interface KnowledgeFound {
  source: "repo" | "folder" | "note" | "symbol" | "meeting" | "doc" | "story" | "review" | "commit" | "api";
  label: string;
  path: string;
  startLine: number;
  endLine: number;
  heading: string;
  snippet: string;
  score: number;
  /** A note's or document's title. */
  title: string;
  /** The commit its repository was indexed at, empty when it has none. */
  commit: string;
  indexedAt: number | null;
  matchedBy: "textAndCode" | "semantic" | "hybrid";
}

export interface KnowledgeRefreshed {
  added: number;
  updated: number;
  removed: number;
  unchanged: number;
  chunks: number;
}

export interface KnowledgeSearchResult {
  found: KnowledgeFound[];
  /** Set only when the search actually queried the vector index. */
  embeddingModel: string | null;
  embeddingFallback: "noModel" | "modelUnavailable" | "indexing" | "noVectors" | "failed" | null;
  embeddingFallbackModel: string | null;
  embeddingIndexing: boolean;
}

export const knowledgeOverview = (workspaceId: string) => invoke<KnowledgeOverview>("knowledge_overview", { workspaceId });
export const knowledgeAddFolder = (workspaceId: string, path: string, localOnly: boolean) =>
  invoke<KnowledgeCollection>("knowledge_add_folder", { workspaceId, path, name: null, localOnly });
export const knowledgeUpdateFolder = (id: string, patch: { localOnly?: boolean; enabled?: boolean }) =>
  invoke<void>("knowledge_update_folder", { id, localOnly: patch.localOnly ?? null, enabled: patch.enabled ?? null });
export const knowledgeRemoveFolder = (id: string) => invoke<void>("knowledge_remove_folder", { id });
export const knowledgeSetCloud = (workspaceId: string, allowed: boolean) => invoke<void>("knowledge_set_cloud", { workspaceId, allowed });
/** Code vectors on (the workspace's code starts embedding) or off (every code vector is dropped). */
export const knowledgeSetCodeVectors = (enabled: boolean, workspaceId: string | null) =>
  invoke<void>("knowledge_set_code_vectors", { enabled, workspaceId });
/** The same for the reference repositories' code (their prose keeps its vectors either way). */
export const knowledgeSetReferenceVectors = (enabled: boolean, workspaceId: string | null) =>
  invoke<void>("knowledge_set_reference_vectors", { enabled, workspaceId });
/** Chooses the embedding model; with a workspace, its vectors start at once (in the background). */
export const knowledgeSetEmbedModel = (model: string | null, workspaceId: string | null) =>
  invoke<void>("knowledge_set_embed_model", { model, workspaceId });
export const knowledgeReindex = (workspaceId: string) => invoke<[string, KnowledgeRefreshed][]>("knowledge_reindex", { workspaceId });
/** Empties the workspace's part of the index (rebuilt by the next search); resolves to the collections removed. */
export const knowledgeClear = (workspaceId: string) => invoke<number>("knowledge_clear", { workspaceId });
export const knowledgeSearch = (workspaceId: string, query: string, limit?: number) =>
  invoke<KnowledgeSearchResult>("knowledge_search", { workspaceId, query, limit: limit ?? null });
/** Downloads an embedding model; with a workspace, its vectors start as soon as it is in. */
export const knowledgeDownloadModel = (modelId: string, workspaceId: string | null) =>
  invoke<void>("knowledge_download_model", { modelId, workspaceId });
/** A vectorizing pass under way (`knowledge::Vectorizing`). */
export interface KnowledgeVectorizing {
  workspaceId: string | null;
  /** `<model>@<digest>`. */
  space: string;
  done: number;
  total: number;
  /** Seconds left at the pace so far; null before the first batch. */
  etaSecs: number | null;
  /** Held by the user: no batch runs and the embedder is let go. */
  paused: boolean;
  /** Checking the vectors stored before 3.0.5; `done`/`total` count those. */
  checking: boolean;
}
/** Pauses or resumes vectorizing, for this session. */
export const knowledgePauseVectorizing = (paused: boolean) => invoke<void>("knowledge_pause_vectorizing", { paused });
/** Embeds the workspace's backlog in the background (paused by battery saving). */
export const knowledgeVectorizeBacklog = (workspaceId: string) => invoke<void>("knowledge_vectorize_backlog", { workspaceId });

/** One embedding model's vectors in the index (`knowledge_cmd::VectorSpace`). */
export interface KnowledgeVectorSpace {
  space: string;
  label: string;
  vectors: number;
  bytes: number;
  current: boolean;
}
export const knowledgeVectorSpaces = () => invoke<KnowledgeVectorSpace[]>("knowledge_vector_spaces");
export const knowledgeDropVectorSpace = (space: string) => invoke<number>("knowledge_drop_vector_space", { space });

/** Mirrors `knowledge::SYNC_EMBED`: past this many pending passages, a search is lexical only until
 *  the backlog is embedded. */
export const SEMANTIC_SYNC_LIMIT = 256;
export const knowledgeCancelDownload = (modelId: string) => invoke<void>("knowledge_cancel_download", { modelId });
export const knowledgeDeleteModel = (modelId: string) => invoke<void>("knowledge_delete_model", { modelId });
