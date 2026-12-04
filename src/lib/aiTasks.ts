import type { TranslationKey } from "./i18n/translations";

export interface AiTaskDef {
  /** Settings-key fragment. Must match Rust's `AiTask::key()` — these strings are the contract
   * between the routing UI (`ai_provider_{key}`, `{provider}_{key}_model`) and the backend. */
  key: string;
  labelKey: TranslationKey;
  hintKey: TranslationKey;
  /** Needs a write-capable agentic engine, so local models can't be routed here. */
  agenticOnly?: boolean;
  /**
   * Which heading the settings table files this task under.
   *
   * Sixteen rows in one flat list is a list you read top to bottom every time, because nothing in
   * it tells you where to start looking. Grouped by the part of the app the task belongs to, the
   * one you came for is in the group you already had in mind.
   */
  area: AiTaskArea;
  /** "Model for …", heading the model picker wherever this task's route can be changed in place
   *  (`ChatModelPicker`). Absent: the picker is headed with the task's own name. */
  modelForKey?: TranslationKey;
}

/** The groups the AI tasks table is divided into, in the order it shows them. */
export type AiTaskArea = "git" | "review" | "stories" | "docs" | "code" | "data" | "chat" | "other";

export const AI_TASK_AREAS: { id: AiTaskArea; labelKey: TranslationKey }[] = [
  { id: "git", labelKey: "task.areaGit" },
  { id: "review", labelKey: "task.areaReview" },
  { id: "stories", labelKey: "task.areaStories" },
  { id: "docs", labelKey: "task.areaDocs" },
  { id: "code", labelKey: "task.areaCode" },
  { id: "data", labelKey: "task.areaData" },
  { id: "chat", labelKey: "task.areaChat" },
  { id: "other", labelKey: "task.areaOther" },
];

/** Every AI action that can be pointed at its own provider + model, in the order the settings
 * table lists them (most-used first). */
export const AI_TASKS: AiTaskDef[] = [
  { key: "chat", labelKey: "task.chat", hintKey: "task.chatHint", area: "chat", modelForKey: "chat.modelForChat" },
  { key: "commit", labelKey: "task.commit", hintKey: "task.commitHint", area: "git", modelForKey: "task.commitModelFor" },
  { key: "analyze", labelKey: "task.analyze", hintKey: "task.analyzeHint", area: "git", modelForKey: "task.analyzeModelFor" },
  { key: "review", labelKey: "task.review", hintKey: "task.reviewHint", area: "review", modelForKey: "task.reviewModelFor" },
  { key: "pr_description", labelKey: "task.prDescription", hintKey: "task.prDescriptionHint", area: "git" },
  { key: "fix", labelKey: "task.fix", hintKey: "task.fixHint", agenticOnly: true, area: "code" },
  { key: "conflict", labelKey: "task.conflict", hintKey: "task.conflictHint", area: "git" },
  { key: "inline", labelKey: "task.inline", hintKey: "task.inlineHint", area: "code", modelForKey: "task.inlineModelFor" },
  // Text-only like `inline`: the cells go to the engine on stdin and what comes back is shown as a
  // diff to accept. Its own row because a notebook is analysis more often than application code,
  // and which engine explains a traceback is not the one a team picks for a quick rewrite.
  { key: "notebook", labelKey: "task.notebook", hintKey: "task.notebookHint", area: "code", modelForKey: "task.notebookModelFor" },
  // Text-only for the same reason `inline` is: the schema is read by CodeFlow's own driver and put
  // on stdin, so the engine never reaches the database and any provider can answer.
  { key: "db_query", labelKey: "task.dbQuery", hintKey: "task.dbQueryHint", area: "data", modelForKey: "task.dbQueryModelFor" },
  // The API client's assistant (`AiTask::Api`): «Explicar con IA» on a response, «Generar tests», a
  // request from a description. Text-only — the exchange goes on stdin with its credentials masked —
  // so it routes anywhere, a local model included.
  { key: "api", labelKey: "task.api", hintKey: "task.apiHint", area: "data", modelForKey: "task.apiModelFor" },
  // Text-only too: the note goes to the engine on stdin, nothing is read from disk. Its own row
  // rather than riding on `inline` because the two are different jobs — prose in a document versus
  // a rewrite of a code fragment — and which engine writes your notes is a matter of taste in a way
  // that inline edit is not.
  { key: "notes", labelKey: "task.notes", hintKey: "task.notesHint", area: "docs", modelForKey: "task.notesModelFor" },
  // Text-only, like `notes` above it: the engine is asked to *describe* a diagram as nodes and
  // edges and never places anything, so nothing is read from disk and any provider can answer.
  // Its own row rather than sharing the notes one, because the two produce different things and a
  // team routinely wants the cheaper engine for one of them.
  { key: "diagram", labelKey: "task.diagram", hintKey: "task.diagramHint", area: "data", modelForKey: "task.diagramModelFor" },
  // Its own row rather than riding on `diagram`, which is its closest relative: drawing a schema is
  // one short answer and filling it is fifteen tables of data, so this is the long, cheap,
  // repetitive one — exactly the job a team points at a different engine. Text-only: the reply is
  // JSON that CodeFlow validates against the schema and inserts itself, so it routes anywhere.
  { key: "sample_rows", labelKey: "task.sampleRows", hintKey: "task.sampleRowsHint", area: "data", modelForKey: "task.sampleRowsModelFor" },
  { key: "stories", labelKey: "task.stories", hintKey: "task.storiesHint", area: "stories", modelForKey: "task.storiesModelFor" },
  // Reads the repository to answer, so it needs an engine with tools — a text-only local model
  // would answer from the criteria alone, which is the confident-and-wrong verdict this whole
  // feature exists to avoid.
  { key: "story_verify", labelKey: "task.storyVerify", hintKey: "task.storyVerifyHint", agenticOnly: true, area: "stories" },
  // The other two tabs of that same section. They used to ride on `story_verify`, which meant one
  // model choice for three jobs of very different length — and the one that reads a whole
  // repository to write its documentation is not the one that judges four acceptance criteria.
  {
    key: "work_item_review",
    labelKey: "task.workItemReview",
    hintKey: "task.workItemReviewHint",
    agenticOnly: true,
    area: "review",
    modelForKey: "task.workItemReviewModelFor",
  },
  { key: "wiki", labelKey: "task.wiki", hintKey: "task.wikiHint", agenticOnly: true, area: "docs", modelForKey: "task.wikiModelFor" },
  // Reads the repository — that is the entire value of asking it here rather than pasting the
  // log into a chat window — so it needs an engine with tools. Its own row rather than sharing
  // `analyze`'s: that one is handed a diff and answers about the diff, this one is handed a log
  // and has to go looking, which is a different length of run and routinely a different engine.
  { key: "pipeline", labelKey: "task.pipeline", hintKey: "task.pipelineHint", agenticOnly: true, area: "other" },
  // A few words naming a new conversation after its first question, in both chats — written once,
  // after the first answer, without being asked (`chat_title.rs`). Text-only, and like `commit` it
  // runs on the engine's fast model unless this row names another.
  { key: "chat_title", labelKey: "task.chatTitle", hintKey: "task.chatTitleHint", area: "chat", modelForKey: "task.chatTitleModelFor" },
  // The AI nodes of a flow that leave their engine automatic (`AiTask::Flows`). A node that names
  // its own engine runs on that one; this row is the default for the rest — and since an agent node
  // may edit, it wants an engine with tools.
  { key: "flows", labelKey: "task.flows", hintKey: "task.flowsHint", agenticOnly: true, area: "other", modelForKey: "task.flowsModelFor" },
  // Writing or changing a flow from a description (`flows::builder`). Text-only: the catalogue goes
  // on stdin and the answer is JSON checked before it is drawn, so it routes anywhere. Its own row
  // rather than `flows`': picking a strong model to build with must not move every automatic AI
  // node onto it.
  { key: "flow_builder", labelKey: "task.flowBuilder", hintKey: "task.flowBuilderHint", area: "other", modelForKey: "task.flowBuilderModelFor" },
  // «Analizar con IA» on a container's or a pod's log (`AiTask::Logs`). Text-only: the log goes on
  // stdin as the pane shows it and nothing else is opened, so it routes anywhere. Its own row rather
  // than `pipeline`'s, which reads a repository with tools — this one reads a log and nothing else.
  { key: "logs", labelKey: "task.logs", hintKey: "task.logsHint", area: "other", modelForKey: "task.logsModelFor" },
  // «Reuniones»: minutes, decisions, tasks… from a meeting's transcript, and questions about it.
  // Text-only — the transcript goes on stdin — so it routes anywhere. Unset, it follows the `notes`
  // row (Rust's `load_ai_config_in`), since a meeting is written into a note.
  { key: "meetings", labelKey: "task.meetings", hintKey: "task.meetingsHint", area: "docs", modelForKey: "task.meetingsModelFor" },
  // «Resumen hablado»: a long answer cut to two or three sentences before the thinking mark reads
  // it aloud (`speechStore.speakAnswer`). Text-only, and like `chat_title` it runs on the engine's
  // fast model unless this row names another — it runs after every answer the user asked to hear.
  // «Generar skill» in Herramientas de IA › Skills (`AiTask::Skills`). Text-only: CodeFlow reads the
  // repository, documents or pages itself and puts them on stdin, so it routes anywhere, a local
  // model included. Its prompt — what a good skill is — is the `skill_template` row below it.
  { key: "skills", labelKey: "task.skills", hintKey: "task.skillsHint", area: "docs", modelForKey: "task.skillsModelFor" },
  // Arquitectura's assistant (`AiTask::Architecture`): ask, review board, ADRs, threat model, tutor
  // and design from an idea. Read-only in the section's own folder with its bundled skills; the
  // document goes on stdin, so it routes anywhere, a local model included.
  { key: "architecture", labelKey: "task.architecture", hintKey: "task.architectureHint", area: "docs", modelForKey: "task.architectureModelFor" },
  { key: "design", labelKey: "task.design", hintKey: "task.designHint", area: "docs", modelForKey: "task.designModelFor" },
  { key: "spoken_summary", labelKey: "task.spokenSummary", hintKey: "task.spokenSummaryHint", area: "other", modelForKey: "task.spokenSummaryModelFor" },
  // «Codi», the voice assistant (`AiTask::Codi`): what its own router and the local model cannot run
  // goes to this row's engine, with the app's UI actions as its only tools. Like `chat_title` it runs
  // on the engine's fast model unless this row names another — the user waits with the mic open.
  { key: "codi", labelKey: "task.codi", hintKey: "task.codiHint", area: "other", modelForKey: "task.codiModelFor" },
  // Codi's research (`AiTask::CodiResearch`): questions about a repository's code, read from inside it
  // in the background. Unset, the default engine's base model — not the fast one Codi's orders use.
  { key: "codi_research", labelKey: "task.codiResearch", hintKey: "task.codiResearchHint", area: "other", modelForKey: "task.codiResearchModelFor" },
];

