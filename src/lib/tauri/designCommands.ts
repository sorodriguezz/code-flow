import type { QualityFinding, QualityRun } from "../../types/quality";
import { invoke } from "./invoke";
import type {
  DesignA11yFinding,
  DesignDoc,
  DesignExportFile,
  DesignOp,
  DesignOutcome,
  DesignProposal,
  DesignRow,
  DesignStack,
  DesignSummary,
  FoundToken,
} from "../../types/design";

/** «Diseño» — mirrors `commands::design_cmd`. */

export interface DesignApplied {
  design: DesignRow;
  outcomes: DesignOutcome[];
}

export const designList = (workspaceId: string) => invoke<DesignSummary[]>("design_list", { workspaceId });
export const designGet = (id: string) => invoke<DesignRow>("design_get", { id });
export const designCreate = (workspaceId: string, name: string, width?: number) =>
  invoke<DesignRow>("design_create", { workspaceId, name, width: width ?? null });
export const designRename = (id: string, name: string) => invoke<void>("design_rename", { id, name });
export const designDelete = (id: string) => invoke<void>("design_delete", { id });
export const designApplyOps = (id: string, ops: DesignOp[]) => invoke<DesignApplied>("design_apply_ops", { id, ops });
export const designSave = (id: string, doc: DesignDoc) => invoke<DesignRow>("design_save", { id, doc });

export const designProposals = (id: string) => invoke<DesignProposal[]>("design_proposals", { id });
/** The design with `ops` tried on a copy, saved nowhere — the AI's answer drawn as it streams in. */
export const designPreviewOps = (id: string, ops: unknown[]) =>
  invoke<{ doc: DesignDoc; outcomes: DesignOutcome[] }>("design_preview_ops", { id, ops });
export const designProposalPreview = (id: string, accept: number[] | null) =>
  invoke<{ doc: DesignDoc; outcomes: DesignOutcome[] }>("design_proposal_preview", { id, accept });
/** `accept`: null accepts all, `[]` rejects, a list accepts those operations. */
export const designProposalDecide = (id: string, accept: number[] | null) =>
  invoke<DesignApplied | null>("design_proposal_decide", { id, accept });

export interface DesignGenerated {
  proposal: DesignProposal | null;
  summary: string;
  /** The answer's operations: a review's fixes, weighed before they join the proposal. */
  ops: DesignOp[];
  outcomes: DesignOutcome[];
  unreadable: string[];
}

export const designGenerate = (args: {
  id: string;
  mode: "edit" | "critique" | "a11y" | "review" | "compare";
  prompt: string;
  screen?: string | null;
  selection?: string[];
  extra?: string;
  images?: string[];
  runId?: string;
  /** An engine for this request alone, and its model (empty: the one saved for it). Without it, the
   *  «Diseño» row's. */
  provider?: string | null;
  model?: string | null;
  /** A review: the proposal whose result it looks at (its operations are applied first). */
  base?: string | null;
}) =>
  invoke<DesignGenerated>("design_generate", {
    id: args.id,
    mode: args.mode,
    prompt: args.prompt,
    screen: args.screen ?? null,
    selection: args.selection ?? [],
    extra: args.extra ?? null,
    images: args.images ?? null,
    runId: args.runId ?? null,
    provider: args.provider ?? null,
    model: args.model ?? null,
    base: args.base ?? null,
  });

/** Adds a review's fixes to the proposal it reviewed, with what it found as a note. */
export const designAmendProposal = (proposal: string, ops: DesignOp[], note: string) =>
  invoke<DesignProposal>("design_amend_proposal", { proposal, ops, note });

/** One screen photographed in a headless browser; `check` (layoutCheck's source) measured on it. */
export const designCapture = (html: string, width: number, check?: string) =>
  invoke<{ path: string; report: unknown }>("design_capture", { html, width, check: check ?? null });

/** A designed screen against the page built from it — mirrors `design_cmd::BuiltComparison`. */
export interface BuiltComparison {
  /** The two pictures on disk, for the AI's look. */
  designShot: string;
  builtShot: string;
  /** The same two as `data:` addresses, to draw. */
  designImage: string;
  builtImage: string;
  title: string;
  errors: string[];
  findings: QualityFinding[];
  run: QualityRun | null;
}

/** «Comparar con lo construido»: both drawn at `width` and measured by `profile` (the source of
 *  `pageProfile`); the differences are kept in «Estado del commit». */
export const designCompareBuilt = (args: { id: string; screen: string; html: string; width: number; url: string; profile: string; projectId: string | null }) =>
  invoke<BuiltComparison>("design_compare_built", args);

/** Tokens from JSON files a designer exported (Figma Variables / W3C, Tokens Studio), for review:
 *  nothing is applied. `notes` says what was left out. */
export const designReadTokenFiles = (paths: string[]) =>
  invoke<{ tokens: FoundToken[]; files: string[]; notes: string[] }>("design_read_token_files", { paths });
export const designExtractTokens = (projectId: string) =>
  invoke<{ tokens: FoundToken[]; files: string[]; skipped: string[] }>("design_extract_tokens", { projectId });
export const designImportTokens = (id: string, projectId: string, chosen: string[] | null) =>
  invoke<DesignApplied>("design_import_tokens", { id, projectId, chosen });

export const designExportPreview = (args: { id: string; screens: string[]; projectId?: string | null; folder?: string; styling?: string | null }) =>
  invoke<{ files: DesignExportFile[]; stack: DesignStack | null; existing: string[] }>("design_export_preview", {
    id: args.id,
    screens: args.screens,
    projectId: args.projectId ?? null,
    folder: args.folder ?? null,
    styling: args.styling ?? null,
  });
/** `skip`: paths of the preview's files to leave out — not written, a file already there untouched. */
export const designExportWrite = (args: { id: string; screens: string[]; projectId: string; folder: string; styling?: string | null; skip?: string[] }) =>
  invoke<string[]>("design_export_write", { ...args, styling: args.styling ?? null, skip: args.skip ?? null });

export const designA11y = (id: string, screen?: string | null) => invoke<DesignA11yFinding[]>("design_a11y", { id, screen: screen ?? null });

export const designFigmaTokenStatus = () => invoke<boolean>("design_figma_token_status");
export const designFigmaSetToken = (token: string) => invoke<void>("design_figma_set_token", { token });
export const designFigmaImport = (id: string, url: string) =>
  invoke<DesignApplied & { screens: number; components: number; tokens: number; notes: string[] }>("design_figma_import", { id, url });

export const designLinkToRepo = (id: string, projectId: string, path?: string) =>
  invoke<DesignRow>("design_link_to_repo", { id, projectId, path: path ?? null });
export const designUnlink = (id: string) => invoke<void>("design_unlink", { id });
/** What attaching to `path` would do: the path it would use, whether another file is there (and it
 *  would be refused), and whether the design is already attached there. */
export const designAttachCheck = (id: string, projectId: string, path: string) =>
  invoke<{ path: string; taken: boolean; same: boolean }>("design_check_attach", { id, projectId, path });
export const designOpenFromRepo = (workspaceId: string, projectId: string, path: string) =>
  invoke<DesignRow>("design_open_from_repo", { workspaceId, projectId, path });
export const designRepoFiles = (projectId: string) => invoke<string[]>("design_repo_files", { projectId });

/** Which providers have an API key saved for drawing pictures (never the keys). */
export const designImageKeyStatus = () => invoke<{ openai: boolean; gemini: boolean }>("design_image_key_status");
/** Saves a provider's API key for pictures; empty forgets it. */
export const designImageSetKey = (provider: DesignImageProvider, key: string) => invoke<void>("design_image_set_key", { provider, key });
/** Draws a picture for an image node: the `data:` URL its `src` takes. The design is not changed. */
export const designGenerateImage = (args: { id: string; node: string; prompt: string; provider: DesignImageProvider; model?: string | null }) =>
  invoke<string>("design_generate_image", { ...args, model: args.model ?? null });

export type DesignImageProvider = "openai" | "gemini";
