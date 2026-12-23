use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Workspace {
    pub id: String,
    pub name: String,
    pub icon: String,
    pub color: String,
    pub sort_order: i64,
    pub created_at: String,
}

/// A repository the user removed from CodeFlow whose chats are still kept — under its old id, in its
/// workspace, until the workspace goes or the user deletes them (`queries::remove_project_keeping_chats`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RemovedProject {
    pub id: String,
    pub workspace_id: String,
    /// Empty when the record of its name is gone (a database restored without it): the UI names it
    /// generically.
    pub name: String,
    pub local_path: String,
    pub removed_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Project {
    pub id: String,
    pub workspace_id: String,
    pub name: String,
    pub local_path: String,
    pub remote_url: Option<String>,
    pub color: String,
    pub icon: String,
    pub ado_org: Option<String>,
    pub ado_project: Option<String>,
    pub ado_repo_id: Option<String>,
    pub github_owner: Option<String>,
    pub github_repo: Option<String>,
    pub github_host: Option<String>,
    /// The project's full path including every group it is nested under
    /// (`acme/backend/services/auth`) — GitLab has no "owner/repo" split to store.
    pub gitlab_project: Option<String>,
    pub gitlab_host: Option<String>,
    pub sort_order: i64,
    pub created_at: String,
    /// Bitbucket Cloud's coordinates: the workspace and the repository slug. No host column — there
    /// is only bitbucket.org. Absent from `NewProject` on purpose: a project is linked to Bitbucket
    /// after it exists (auto-link, a pasted link, the connect modal), never at creation.
    pub bitbucket_workspace: Option<String>,
    pub bitbucket_repo: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NewProject {
    pub workspace_id: String,
    pub name: String,
    pub local_path: String,
    pub remote_url: Option<String>,
    pub color: String,
    pub icon: String,
    #[serde(default)]
    pub ado_org: Option<String>,
    #[serde(default)]
    pub ado_project: Option<String>,
    #[serde(default)]
    pub ado_repo_id: Option<String>,
    #[serde(default)]
    pub github_owner: Option<String>,
    #[serde(default)]
    pub github_repo: Option<String>,
    #[serde(default)]
    pub github_host: Option<String>,
    #[serde(default)]
    pub gitlab_project: Option<String>,
    #[serde(default)]
    pub gitlab_host: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReviewContext {
    pub id: String,
    pub workspace_id: String,
    pub name: String,
    pub content: String,
    pub enabled: bool,
    pub created_at: String,
    /// A chat lists it and reads it when needed instead of opening with it (`context::on_demand`).
    /// Reviews, stories and analyses read every enabled context whole regardless.
    #[serde(default)]
    pub on_demand: bool,
}

/// A saved PR-review run as listed in the memory manager — the slim projection (no heavy
/// review/diff text), joined with the project name for display.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReviewRunSummary {
    pub id: String,
    pub project_id: String,
    pub project_name: String,
    pub pr_id: i64,
    pub pr_title: String,
    pub iter: i64,
    pub level: String,
    pub findings_count: i64,
    pub created_at: String,
    /// The repository the run reviewed (`provider:host/owner/repo`). With an empty `project_id` it
    /// is all there is: a review reached by link, kept by repository until the repo is cloned.
    #[serde(default)]
    pub repo_key: String,
}

/// The full content of one saved review run, for the in-app viewer / export.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReviewRunDetail {
    pub id: String,
    pub project_id: String,
    pub pr_id: i64,
    pub iter: i64,
    pub level: String,
    pub meta: String,
    pub review_md: String,
    pub diff: String,
    pub findings: String,
    pub created_at: String,
}

/// A user-defined SDD/Harness agent (role) — name, role description, its model, an optional
/// prompt, and an on/off toggle. Empty by default; the user builds their own roster.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkspaceAgent {
    pub id: String,
    pub workspace_id: String,
    pub name: String,
    pub role: String,
    pub provider: String,
    pub model: String,
    pub prompt: String,
    pub enabled: bool,
    pub sort_order: i64,
    pub created_at: String,
    /// Which account of its provider this agent runs as: `None` automatic (the workspace's),
    /// `"system"` the CLI's own login, else an account id. Copied into every task and chain step it
    /// starts, like the provider and model. See `crate::ai_accounts`.
    #[serde(default)]
    pub account_id: Option<String>,
    /// How hard it thinks (`low`…`max`), or `""` for the CLI's own default. Copied into every task
    /// it starts; the engine drops it for a model that takes no level (`AiEngine::model_supports_effort`).
    #[serde(default)]
    pub effort: String,
    /// The lucide icon the agent is drawn with, `""` for one derived from its id.
    #[serde(default)]
    pub icon: String,
    /// A palette key (`violet`, `teal`…) or `#rrggbb`, `""` for one derived from its id.
    #[serde(default)]
    pub color: String,
    /// Whether it may edit files. A team member inherits it unless the member overrides it, and a
    /// task started from a read-only agent runs read-only.
    #[serde(default = "default_true")]
    pub edits: bool,
    /// Project ids it may work in; empty is every repository of the workspace.
    #[serde(default)]
    pub repos: Vec<String>,
    /// `headless` (turns with no terminal) or `terminal` (the interactive CLI in the bench).
    #[serde(default = "default_run_in")]
    pub run_in: String,
    /// How many tasks of a team run it takes at once.
    #[serde(default = "default_one")]
    pub max_parallel: i64,
    /// Same-provider models to retry on after a failure, cheapest first.
    #[serde(default)]
    pub model_ladder: Vec<String>,
    /// The library template it was made from (`builtin:<key>` or a library id), `""` for none.
    #[serde(default)]
    pub template_id: String,
    /// The template's version when this agent last took from it.
    #[serde(default)]
    pub template_version: i64,
    /// Fields the user changed here, which a template sync leaves alone.
    #[serde(default)]
    pub overrides: Vec<String>,
    /// Extra permissions shown on the card: `cmds`, `commit`, `push`.
    #[serde(default)]
    pub perms: Vec<String>,
    /// The voice it speaks with in a call with its team; none is «Automática» — one is given to it
    /// from what this computer has (`team::call::cast`).
    #[serde(default)]
    pub voice: Option<crate::speech::Voice>,
    /// The model it talks with in a call with its team; empty follows the call's own choice — its
    /// provider's fast model, or the agent's own (`team::call::stage::talk_config`).
    #[serde(default)]
    pub call_model: String,
    /// The face it has in a call, `<head>/<body>` (`src/lib/visi/cast.ts`); empty is «Automático».
    #[serde(default)]
    pub face: String,
}

fn default_true() -> bool {
    true
}

fn default_run_in() -> String {
    "headless".to_string()
}

fn default_one() -> i64 {
    1
}

/// Everything the roster editor saves in one go. `id: None` creates the agent.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct AgentDraft {
    pub id: Option<String>,
    pub workspace_id: String,
    pub name: String,
    pub role: String,
    pub provider: String,
    pub model: String,
    pub prompt: String,
    pub enabled: bool,
    pub account_id: Option<String>,
    pub effort: String,
    pub icon: String,
    pub color: String,
    pub edits: bool,
    pub repos: Vec<String>,
    pub run_in: String,
    pub max_parallel: i64,
    pub model_ladder: Vec<String>,
    pub template_id: String,
    pub template_version: i64,
    pub overrides: Vec<String>,
    pub perms: Vec<String>,
    pub voice: Option<crate::speech::Voice>,
    pub call_model: String,
    pub face: String,
}

/// A folder the user files agent work into. Not a repository: a task still names the `Project` its
/// turns run in, and this only says where the user put it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentProject {
    pub id: String,
    pub workspace_id: String,
    pub name: String,
    pub description: String,
    pub color: String,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

/// One shell on the agent console's terminal bench.
///
/// The row is what survives; the shell is not. A pty belongs to the process that opened it, so
/// closing the app ends every one of them — what is kept is enough to put the same shell back in
/// the same directory (`cwd`, `profile_id`) with everything it had already said still on screen
/// (`transcript`).
/// One tab of the agent console's terminal bench, and the arrangement of shells inside it.
///
/// `layout` is a JSON binary tree over this tab's terminal ids — opaque here on purpose. The
/// backend keeps it and never walks it; the only place it means anything is `lib/bench/layout.ts`,
/// which is also where a tree that fails to parse or names a deleted terminal is repaired.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BenchTab {
    pub id: String,
    pub workspace_id: String,
    /// Empty until the user renames it, in which case the bench names it after its shells.
    pub title: String,
    pub layout: String,
    pub sort_order: i64,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkspaceTerminal {
    pub id: String,
    pub workspace_id: String,
    /// Which [`BenchTab`] this shell is a pane of.
    pub tab_id: String,
    pub title: String,
    pub cwd: String,
    /// Empty means the configured default profile, resolved at open time — not a fixed shell.
    pub profile_id: String,
    /// Everything the shell printed, capped. See `terminal::Transcript`.
    pub transcript: String,
    pub sort_order: i64,
    pub created_at: String,
}

/// One agent task: a goal handed to a roster agent and worked on against one repository. The
/// turns themselves are `activity_log` rows sharing `conversation_id`; this row is the task's
/// identity and its overall state.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentTask {
    pub id: String,
    pub workspace_id: String,
    pub project_id: String,
    /// The roster row this came from, or `""` once that agent has been deleted.
    pub agent_id: String,
    /// Snapshot of the agent's name at creation, so a deleted agent still reads as itself.
    pub agent_name: String,
    pub provider: String,
    pub model: String,
    pub prompt: String,
    pub goal: String,
    pub title: String,
    /// The [`AgentProject`] this is filed under, or `""` for none. Organisation only — it never
    /// changes which repository a turn runs in.
    pub agent_project_id: String,
    /// The race this was started as part of, or `""` for a task started on its own: several agents
    /// handed one goal, each in a worktree of its own, to be compared afterwards.
    #[serde(default)]
    pub batch_id: String,
    /// Whether the list keeps it in its pinned section, wherever else it lives.
    pub pinned: bool,
    pub conversation_id: String,
    /// `draft` | `running` | `idle` | `done` | `error` | `cancelled`.
    pub status: String,
    pub turns: i64,
    pub last_error: String,
    pub created_at: String,
    pub updated_at: String,
    /// The agent's account preference when this task was created — see
    /// [`WorkspaceAgent::account_id`]. Automatic is resolved per turn; a change of account starts a
    /// fresh session, which the turn's own session rule takes care of.
    #[serde(default)]
    pub account_id: Option<String>,
    /// The linked worktree the task's turns run in, or `""` for the repository's own working copy.
    /// Made when the task is created and removed with it (only when clean — see `delete_agent_task`).
    #[serde(default)]
    pub worktree_path: String,
    /// The branch that worktree has checked out — the task's work lives there once it is gone.
    #[serde(default)]
    pub worktree_branch: String,
    /// 0 none, 1 low, 2 medium, 3 high.
    #[serde(default)]
    pub priority: i64,
    /// `YYYY-MM-DD`, or `""`.
    #[serde(default)]
    pub due_date: String,
    #[serde(default)]
    pub labels: Vec<String>,
    /// Out of the list, kept with its history.
    #[serde(default)]
    pub archived: bool,
    /// What its turns spent, summed as each one finishes.
    #[serde(default)]
    pub input_tokens: i64,
    #[serde(default)]
    pub output_tokens: i64,
    #[serde(default)]
    pub cost_usd: f64,
    /// How many of its turns reported a price.
    #[serde(default)]
    pub costed_turns: i64,
    /// The agent's reasoning level when this task was created — see [`WorkspaceAgent::effort`].
    #[serde(default)]
    pub effort: String,
}

/// One run of "read this documentation, write the backlog": where the requirements came from,
/// where the stories are going on Azure Boards, and how the generation itself went.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoryBatch {
    pub id: String,
    pub workspace_id: String,
    /// The repository whose Markdown was read, for the `files` source. `None` otherwise — a batch
    /// derived from a wiki needs no repository at all.
    pub project_id: Option<String>,
    pub title: String,
    /// `wiki` | `files` | `text`.
    pub source_kind: String,
    /// Human-readable provenance: the wiki pages, the file paths, or `""` for pasted text.
    pub source_ref: String,
    /// A copy of exactly what was sent to the model — the wiki moves on, this doesn't.
    pub source_text: String,
    pub instructions: String,
    pub provider: String,
    pub model: String,
    /// The prompt the last successful generation ran with, frozen at the moment it ran: the
    /// resolved template, and the preamble that was actually sent (instructions plus answered
    /// questions). `instructions` above is the value the *next* run will use, and the template is
    /// shared and editable, so neither can answer "what did this set come out of?" later. Empty
    /// until a generation has succeeded.
    pub prompt_template: String,
    pub prompt_instructions: String,
    pub generated_at: String,
    /// Which board this set publishes to: `""` | `azure` | `jira`. Empty reads as Azure, which is
    /// what every set predating Jira was.
    pub board_provider: String,
    /// The target, as three strings whose meaning is the board's: on Azure the organisation, the
    /// project and the work item type; on Jira the site, the project key and the issue type id.
    pub ado_org: String,
    pub ado_project: String,
    pub work_item_type: String,
    /// Azure only — Jira has no equivalent, and leaves both empty.
    pub area_path: String,
    pub iteration_path: String,
    pub tags: String,
    /// JSON array of strings: what the documentation left ambiguous.
    pub open_questions: String,
    /// JSON array of `{question, answer}`: those questions once the team answered them. They
    /// accumulate rather than being consumed — an answer is a requirement the documentation was
    /// missing, and it stays true after the question stops being asked.
    pub question_answers: String,
    /// JSON array of project ids: the repositories the acceptance criteria are checked against.
    /// Deliberately not `project_id`, which records where the source came from. Several because one
    /// capability is routinely split across a service, its BFF and its jobs.
    pub verify_project_ids: String,
    /// Where the `.feature` file is written — one repository out of the set above, because a spec
    /// copied into each would be several files drifting apart. `None` until the user picks one.
    pub feature_project_id: Option<String>,
    /// What the last verification ran on, and when. Empty until one has run.
    pub verify_provider: String,
    pub verify_model: String,
    pub verified_at: String,
    /// `draft` | `generating` | `ready` | `error`.
    pub status: String,
    pub last_error: String,
    pub created_at: String,
    pub updated_at: String,
}

/// One page of generated technical documentation.
///
/// See the `doc_pages` table comment for why the two scopes share a table and what `project_id`
/// being absent actually means.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DocPage {
    pub id: String,
    pub workspace_id: String,
    /// The repository this documents. `None` for a workspace-scope document.
    pub project_id: Option<String>,
    /// `repo` | `workspace`.
    pub scope: String,
    pub title: String,
    /// Markdown, which is what a wiki page is.
    pub content: String,
    pub ado_org: String,
    pub ado_project: String,
    pub wiki_id: String,
    pub wiki_name: String,
    /// Wiki-absolute, e.g. `/Servicios/Checkout API`.
    pub page_path: String,
    /// Whether that page holds this body: `current`, `behind` (it holds another one), or `""` when
    /// this document has never been read from it nor written to it.
    #[serde(default)]
    pub wiki_state: String,
    pub published_at: String,
    pub published_url: String,
    pub engine: String,
    pub model: String,
    pub version: String,
    /// `draft` | `generating` | `ready` | `error`.
    pub status: String,
    pub last_error: String,
    pub created_at: String,
    pub updated_at: String,
}

/// One saved review of a work item that already exists on the board.
///
/// A record of a session, not a live view of the item: the story on Azure moves on and this does
/// not follow it. See the `work_item_reviews` table comment for why that is the point.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkItemReviewRow {
    pub id: String,
    pub workspace_id: String,
    pub ado_org: String,
    pub work_item_id: i64,
    pub work_item_type: String,
    pub work_item_url: String,
    /// The title as the user last had it locally — not necessarily the one on the board.
    pub title: String,
    /// The whole session as JSON. Opaque here: its shape belongs to the screen that wrote it.
    pub payload: String,
    pub engine: String,
    pub model: String,
    pub version: String,
    pub created_at: String,
    pub updated_at: String,
}

/// One user story as it stands right now — the model's proposal plus every edit since, and the
/// work item it became.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoryDraft {
    pub id: String,
    pub batch_id: String,
    pub seq: i64,
    pub title: String,
    /// "Como <rol>, quiero <capacidad>, para <beneficio>".
    pub narrative: String,
    pub description: String,
    /// JSON array of strings, one criterion per element (each may be multi-line Gherkin).
    pub acceptance_criteria: String,
    /// Azure Boards' scale: 1 (critical) … 4 (low). `0` leaves the field alone.
    pub priority: i64,
    /// `0` leaves the estimate alone. Fractional on purpose — Azure accepts half points.
    pub story_points: f64,
    /// Hours the story is expected to take, which is a different question from the points above:
    /// points size it against the rest of the backlog, hours are what a sprint's capacity is
    /// planned against. Azure keeps both, and so does this. `0` leaves the field alone.
    #[serde(default)]
    pub original_estimate: f64,
    pub tags: String,
    pub notes: String,
    /// `0` until published; the host's numeric id afterwards, which is what stops a duplicate.
    pub work_item_id: i64,
    /// What the board calls it out loud — Jira's `PROJ-123`. Empty on Azure, where the id is the
    /// name, and the card falls back to `#id`.
    pub work_item_key: String,
    pub work_item_url: String,
    /// What the last check against the code concluded: `""` (never checked) | `pass` | `partial` |
    /// `fail` | `unknown`. Rolled up from `verify_criteria`, never taken from the model directly.
    pub verify_status: String,
    pub verify_summary: String,
    /// JSON array positionally aligned with `acceptance_criteria` — one verdict per criterion.
    pub verify_criteria: String,
    /// Cleared whenever the criteria are edited: a verdict about text that has since changed is
    /// worse than no verdict at all.
    pub verified_at: String,
    /// `draft` | `published` | `error`.
    pub status: String,
    pub last_error: String,
    pub created_at: String,
    pub updated_at: String,
    /// The published item's state on the board when it was last read back (`Active`, `Done`,
    /// `closed`…), in the board's own words. Empty until read.
    #[serde(default)]
    pub board_state: String,
    #[serde(default)]
    pub board_state_at: String,
    /// `""` for a story the model proposed, `hand` for one a person added.
    #[serde(default)]
    pub origin: String,
    /// When a person last changed it. Empty while it says what the model wrote.
    #[serde(default)]
    pub edited_at: String,
}

/// How many stories a set has and how many of them reached the board.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoryBatchCounts {
    pub batch_id: String,
    pub stories: i64,
    pub published: i64,
    pub failed: i64,
}

/// A batch and its stories in one round trip — what the detail pane renders.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoryBatchDetail {
    pub batch: StoryBatch,
    pub stories: Vec<StoryDraft>,
}

/// An ordered plan of agent steps against one repository. The steps' turns are ordinary agent
/// tasks; this row is the plan's identity and the scheduler's whole state.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentChain {
    pub id: String,
    pub project_id: String,
    pub title: String,
    pub goal: String,
    /// The [`AgentProject`] this is filed under, or `""` for none. Its steps' tasks inherit it, so
    /// a chain and the work it produced are always filed together.
    pub agent_project_id: String,
    /// Whether the list keeps it in its pinned section, wherever else it lives.
    pub pinned: bool,
    /// `queued` | `running` | `gated` | `paused` | `failed` | `done` | `aborted`.
    pub status: String,
    pub current_step: i64,
    pub step_count: i64,
    /// A translation key (`chain.interrupted`, `chain.repoBusy`, …) or a raw engine error.
    pub last_reason: String,
    /// Step runs started, ever. Bounded by `queries::MAX_CHAIN_DISPATCHES` — `step_count` stopped
    /// being the bound once a step could send the plan backwards.
    pub dispatches: i64,
    /// When a chain paused on its engine (quota, sign-in, missing CLI) resumes by itself, in
    /// seconds since the epoch — `0` when it waits for the user. Armed only by the user, cleared by
    /// every transition and by a restart. See `queries::set_chain_resume_at`.
    pub resume_at: i64,
    pub created_at: String,
    pub updated_at: String,
    /// `chain` for one a user authored step by step, `story` for one the story realizer built out
    /// of a work item. The scheduler treats both identically; only the panes differ.
    pub kind: String,
    /// The work item a `story` chain was built from — empty on every ordinary chain. Kept as the
    /// same four opaque strings every other board caller uses (`provider`, `org`, `id`, `key`), so
    /// a link back to the board needs no second lookup.
    pub work_item_provider: String,
    pub work_item_org: String,
    pub work_item_id: i64,
    pub work_item_key: String,
    pub work_item_url: String,
    pub work_item_title: String,
    /// How many repositories the chain works across. A count and not the list: the task list draws
    /// one badge per chain and would otherwise pay a query per row for names it never shows.
    pub repo_count: i64,
}

/// One repository a chain works across, with the name to draw it by.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChainRepo {
    pub project_id: String,
    /// Empty when the repository has been removed from the workspace since — the chain keeps the
    /// row so the plan can still say where a finished step ran.
    pub name: String,
    pub position: i64,
}

/// One step of a chain. The agent's identity and routing are snapshotted at creation — see the
/// table's comment in `migrations.rs`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentChainStep {
    pub id: String,
    pub chain_id: String,
    pub step_index: i64,
    /// Which repository *this* step runs in. Always written — a chain across three repositories is
    /// three sets of steps, each naming its own — and backfilled to the chain's own `project_id`
    /// for every row that predates multi-repo chains.
    pub project_id: String,
    /// The repository's name, joined at read time. Empty when it has left the workspace.
    pub project_name: String,
    /// `` for a step of an ordinary chain; `analyze` | `implement` for the two halves of a story
    /// realizer run. What lets the detail pane group the plan into the two phases the user asked
    /// for rather than into 2N flat rows.
    pub phase: String,
    pub agent_id: String,
    pub agent_name: String,
    pub provider: String,
    pub model: String,
    pub prompt: String,
    pub instruction: String,
    pub gate: bool,
    pub gate_cleared: bool,
    pub pending_input: String,
    pub task_id: String,
    pub run_id: String,
    pub log_count_at_dispatch: i64,
    pub output_text: String,
    pub output_truncated: bool,
    /// `pending` | `running` | `done` | `error` | `interrupted` | `skipped`.
    pub status: String,
    pub attempts: i64,
    pub last_error: String,
    /// A shell command run in [`Self::project_id`]'s working copy once the turn lands. Exit code 0
    /// is the whole verdict. Empty means this step has no check and advances on having answered,
    /// which is what every step did before checks existed.
    pub check_command: String,
    /// Step index to continue at when the check passes. `-1` is the next step.
    pub on_pass: i64,
    /// Step index to continue at when the check fails. `-1` stops the plan. A value **below**
    /// [`Self::step_index`] is a loop.
    pub on_fail: i64,
    /// What the step that jumped here said and why its check failed — written onto the target so a
    /// backward jump arrives knowing what it is fixing. Cleared once this step passes.
    pub feedback: String,
    pub created_at: String,
    pub updated_at: String,
    /// The step's agent's account preference, copied at creation — see
    /// [`WorkspaceAgent::account_id`].
    #[serde(default)]
    pub account_id: Option<String>,
}

/// A chain step stripped to what the task list needs to draw it: which chain it belongs to, which
/// task it produced, and how it ended. Deliberately without `prompt`, `pending_input` and
/// `output_text` — the handoff alone runs to 6k characters a step, and the list loads every chain
/// of the workspace at once.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChainStepBrief {
    pub id: String,
    pub chain_id: String,
    pub step_index: i64,
    pub agent_name: String,
    pub instruction: String,
    pub gate: bool,
    pub task_id: String,
    pub status: String,
    /// Which repository this step runs in. The id as well as the name, because deleting a
    /// repository has to find every chain with a step in it — including the ones whose *primary*
    /// repository is something else and which therefore survive the cascade.
    pub project_id: String,
    pub project_name: String,
    /// See [`AgentChainStep::phase`].
    pub phase: String,
}

/// What one poll of a recovered step found.
///
/// Two answers used to share the shape `None`: "the turn is still out there" and "the step no
/// longer exists". The poller cannot tell them apart, so it treated the second as the first and
/// went on asking every few seconds — for three quarters of an hour, until its own timeout gave up
/// — about a row that had been deleted with its chain, or cascaded away with the repository the
/// chain was filed under. Separating them is what lets a timer stop itself the moment there is
/// nothing left to wait for, whichever workspace the deletion happened in and whoever asked for it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HarvestOutcome {
    /// The chain, once the step has settled. `None` while its turn is still out there.
    pub chain: Option<AgentChain>,
    /// The step is gone, and so is anything there was to collect. Stop polling.
    pub gone: bool,
    /// The step's run is still going in this process. A hybrid run's local execution can last
    /// longer than the poller's patience, and it is no less alive for it — so while this is true the
    /// frontend keeps waiting instead of giving up on a run that is plainly still working.
    #[serde(default)]
    pub alive: bool,
}

/// A plan parked on a human decision, named from **outside** any one workspace.
///
/// Every other chain read is scoped to a workspace, because every other chain read feeds a screen
/// that shows one. The status bar is the exception: it is the app's single answer to "is anything
/// waiting on me?", and an answer that only counts the workspace you happen to be standing in is
/// one you have to ask again in every other workspace before you can trust it. A plan stops dead at
/// a gate — nothing moves until it is answered — so a gate you cannot see is work that has silently
/// stopped.
///
/// Slim on purpose: a row is one line of a 300px panel, so this is what that line needs and nothing
/// else. The whole chain is one `get_chain_detail` away, after the click has crossed into its
/// workspace.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GatedChain {
    pub chain_id: String,
    /// Resolved through `projects` at read time, the way every workspace-scoped chain query does it
    /// — `agent_chains` carries no `workspace_id` of its own, and adding one would be a second
    /// copy of a fact the join already answers.
    pub workspace_id: String,
    /// The repository to bring to the front, which is the one the step it is *waiting on* runs in —
    /// not necessarily the chain's first. Falls back to the chain's own when no step is pending,
    /// which is a chain gated on its last step having just been cleared.
    pub project_id: String,
    pub title: String,
    pub goal: String,
    /// `chain`, `story` or `hybrid`. Only an ordinary plan's gate is a plain "go on": a story's is a
    /// decision about several repositories and a hybrid's is its plan, so those are answered where they
    /// are shown.
    #[serde(default)]
    pub kind: String,
    /// The step the gate is in front of, so an approval can say which it was looking at.
    #[serde(default)]
    pub step_id: String,
}

/// A chain parked on something only the person can resolve, other than a gate: its engine's plan is spent,
/// its CLI is signed out or missing, or a reviewer stopped the loop and is waiting to be told what to do.
///
/// Its own list rather than more rows of [`GatedChain`] because a gate has one meaning on every client —
/// "approve this" — and a phone that offered Approve on a chain whose engine is out of quota would be
/// offering something that cannot work. This one is only ever *shown*, and opened.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParkedChain {
    pub chain_id: String,
    pub workspace_id: String,
    pub project_id: String,
    pub title: String,
    pub goal: String,
    /// The translation key the chain is parked under (`chain.pausedQuota`, `chain.lapsExhausted`…).
    pub reason: String,
    /// When it resumes by itself, in seconds since the epoch; `0` when it waits for the person.
    pub resume_at: i64,
}

/// One step as the frontend authors it, before anything is snapshotted or persisted.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NewChainStep {
    pub agent_id: String,
    pub instruction: String,
    pub gate: bool,
    /// Which of the chain's repositories this step runs in.
    ///
    /// Three spellings, and the third is the one that makes a multi-repo chain worth authoring:
    /// a project id runs the step there, `""` runs it in the chain's first repository, and `"*"`
    /// means *every* repository the chain was given — which
    /// [`queries::create_agent_chain`](crate::db::queries::create_agent_chain) expands into one
    /// consecutive row per repository at creation, so the plan on disk stays the flat list the
    /// scheduler knows how to walk.
    #[serde(default)]
    pub project_id: String,
    /// See [`AgentChainStep::phase`]. Empty for everything a user authors by hand.
    #[serde(default)]
    pub phase: String,
    /// See [`AgentChainStep::check_command`]. `#[serde(default)]` on all three of these is what
    /// keeps an older frontend — or a saved template written before they existed — able to author
    /// a chain: absent means no check and the linear defaults.
    #[serde(default)]
    pub check_command: String,
    /// See [`AgentChainStep::on_pass`]. Authored against the step positions of the plan as typed,
    /// which is why a `"*"` step cannot carry one: expansion turns one authored step into N rows
    /// and there is no single index left to point at.
    #[serde(default = "minus_one")]
    pub on_pass: i64,
    /// See [`AgentChainStep::on_fail`].
    #[serde(default = "minus_one")]
    pub on_fail: i64,
    /// Makes this step a reviewer. `None` for every step authored before reviewers existed.
    #[serde(default)]
    pub review: Option<ReviewSpec>,
}

/// How strict a reviewer step is and how many times it may send the work back. See `chain_review`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ReviewSpec {
    /// `correct` (only what is wrong goes back) or `polished` (what could be better too).
    #[serde(default)]
    pub exigence: String,
    /// Laps before the plan stops for the person to decide. 1..=8; 3 when absent.
    #[serde(default)]
    pub max_laps: i64,
    /// Globs of files the worker must not change (`**/*.test.ts`, `tests/**`). Empty for none.
    #[serde(default)]
    pub protected_paths: Vec<String>,
}

/// A reviewer step's settings, as the detail pane reads them.
#[derive(Debug, Clone, Serialize)]
pub struct ReviewInfo {
    pub step_id: String,
    pub exigence: String,
    pub max_laps: i64,
}

/// One lap a reviewer sent work back for.
#[derive(Debug, Clone, Serialize)]
pub struct LapInfo {
    pub step_id: String,
    pub lap: i64,
    pub blocking: i64,
    pub must_count: i64,
    pub should_count: i64,
    pub summary: String,
    pub created_at: String,
}

/// The reviewers of a chain and the laps they have sent back.
#[derive(Debug, Clone, Serialize)]
pub struct ChainReviewInfo {
    pub reviews: Vec<ReviewInfo>,
    pub laps: Vec<LapInfo>,
}

/// `-1` — "the default target", which is not what `i64::default()` gives.
fn minus_one() -> i64 {
    -1
}

/// Hand-written for exactly that reason: `#[derive(Default)]` would make `on_pass`/`on_fail` zero,
/// which is not "no target" but "jump to the first step" — a plan that loops forever, arrived at by
/// deriving a trait.
impl Default for NewChainStep {
    fn default() -> Self {
        Self {
            agent_id: String::new(),
            instruction: String::new(),
            gate: false,
            project_id: String::new(),
            phase: String::new(),
            check_command: String::new(),
            on_pass: -1,
            on_fail: -1,
            review: None,
        }
    }
}

/// The verdict on one step: what its declared check said when it ran.
///
/// `ran: false` is the ordinary case and covers both a step with no check and a repository that has
/// gone missing — the caller then completes the step exactly as it always did, on having answered.
/// Keeping "there was nothing to check" distinct from "the check passed" is what stops a chain
/// silently reporting every unverified step as verified.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StepCheck {
    pub ran: bool,
    pub passed: bool,
    /// stdout and stderr together, in the order the process wrote them to each. Fed back to the
    /// agent being asked to fix it, so it is the process's own words and not a summary.
    pub output: String,
}

/// What [`queries::claim_next_chain_step`] hands back: the chain as it now stands, plus — only
/// when it decided a step must actually run — the task to run it against and the exact message.
///
/// Deliberately one type with an optional payload rather than an enum: the caller must apply the
/// chain state on *every* outcome, and an enum invites handling only the interesting arm.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChainClaim {
    pub chain: AgentChain,
    /// `run` when there is work to dispatch, `idle` when the claim decided otherwise (gated,
    /// finished, failed, or the chain was not queued to begin with).
    pub kind: String,
    pub task: Option<AgentTask>,
    pub step: Option<AgentChainStep>,
    pub message: String,
}

/// A chain and its steps, for the detail pane.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChainDetail {
    pub chain: AgentChain,
    pub steps: Vec<AgentChainStep>,
    /// Every repository the chain works across, in the order they were picked. Always at least
    /// one, and for a single-repo chain exactly the one `chain.project_id` names.
    pub repos: Vec<ChainRepo>,
}

/// The work item a story chain is built from, as the dialog hands it over.
///
/// The prose arrives already flattened to text by the caller: the board clients answer in HTML, and
/// the Markdown renderer that turns it back into something an engine should read lives on the
/// frontend, beside the review screen that already does it.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct NewStoryWorkItem {
    pub provider: String,
    pub org: String,
    pub id: i64,
    #[serde(default)]
    pub key: String,
    #[serde(default)]
    pub url: String,
    pub title: String,
    /// Title, narrative, description and acceptance criteria as one block of plain text. This is
    /// what every step of the run reads as its objective.
    pub body: String,
}

/// A reusable chain plan. Configuration, not history — see the table comment in `migrations.rs`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChainTemplate {
    pub id: String,
    pub workspace_id: String,
    pub name: String,
    pub description: String,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
    /// Always loaded with the template: a plan with its steps withheld is not a plan.
    pub steps: Vec<ChainTemplateStep>,
    /// `chain` (a list of steps) or `hybrid` (a hybrid task's setup, in `hybrid`, with no steps).
    #[serde(default = "chain_kind")]
    pub kind: String,
    #[serde(default)]
    pub hybrid: Option<crate::db::hybrid_queries::HybridTemplateConfig>,
}

fn chain_kind() -> String {
    "chain".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChainTemplateStep {
    pub id: String,
    pub template_id: String,
    pub step_index: i64,
    /// Named, never snapshotted: a template is meant to follow the roster.
    pub agent_id: String,
    pub instruction: String,
    pub gate: bool,
    /// See [`AgentChainStep::check_command`]. Kept by a template because it is workspace-neutral,
    /// unlike the repository a step runs in.
    #[serde(default)]
    pub check_command: String,
    /// See [`AgentChainStep::on_pass`], against the template's own step positions.
    #[serde(default = "minus_one")]
    pub on_pass: i64,
    /// See [`AgentChainStep::on_fail`].
    #[serde(default = "minus_one")]
    pub on_fail: i64,
    /// Makes the step a reviewer when the template is applied. Workspace-neutral, so it travels.
    #[serde(default)]
    pub review: Option<ReviewSpec>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkspaceSkill {
    pub id: String,
    pub workspace_id: String,
    pub skill_name: String,
    pub source_repo: String,
    pub enabled: bool,
    pub installed_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ActivityLogEntry {
    pub id: String,
    pub project_id: String,
    /// The **conversation** this turn belongs to — app-minted and stable for the conversation's
    /// whole life. Not the engine's session token; see `engine_session_id`.
    pub session_id: Option<String>,
    /// The engine's own resume token for this turn, when it reported one. Only used to carry a
    /// reopened conversation forward on the CLI's side.
    pub engine_session_id: Option<String>,
    pub question: String,
    pub answer: String,
    /// What the engine printed while working on this turn, as a JSON array of
    /// `{stream, line}` — `None` for turns recorded before traces were kept.
    pub trace: Option<String>,
    pub created_at: String,
    /// How long the engine took to answer this turn, in milliseconds. `None` for turns recorded
    /// before this was tracked.
    pub response_time_ms: Option<i64>,
    /// Provider id this turn ran through (`claude`, `codex`, …). Recorded per turn rather than
    /// read from the setting at display time, because the setting is a *current* choice — a
    /// conversation reopened later would otherwise claim to have run on whatever is configured
    /// now. `None` for turns recorded before this was tracked.
    pub provider: Option<String>,
    /// Model the CLI reported for this turn, for the same reason as `provider`.
    pub model: Option<String>,
    /// Version of the engine CLI that answered this turn.
    pub engine_version: Option<String>,
    /// Whether this turn failed — `answer` then holds the engine's error rather than a reply, so
    /// a run that died (out of credit, CLI missing) is still there tomorrow.
    pub is_error: bool,
    /// The account this turn ran as — `None` for the CLI's system account, and for turns recorded
    /// before accounts existed. A session lives in its account's state directory, so a change of
    /// account between two turns is where the engine lost the conversation — and a reopened chat
    /// has to be able to say so, not only the reply that happened to be on screen.
    #[serde(default)]
    pub account_id: Option<String>,
    /// What this turn changed on disk, as JSON `{"id", "paths"}`: the checkpoint taken before it and
    /// the files that differed from it when it ended — the chat's per-turn review. `None` for a turn
    /// that changed nothing, and for turns recorded before this was kept.
    #[serde(default)]
    pub checkpoint: Option<String>,
    /// What CodeFlow put in front of the engine for this turn, as JSON `[{kind, label, path,
    /// lines}]` — the editor's file, selection, unsaved buffer, diagnostics, mentions, memories,
    /// knowledge — for the «Contexto usado» chips. `None` for turns before this was kept.
    #[serde(default)]
    pub context: Option<String>,
    /// What the turn spent as the engine reported it, as JSON `ai::AiUsage`
    /// (`{input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd}`). `None`
    /// when the engine said nothing — which is not "free" — and for turns before this was kept.
    #[serde(default)]
    pub usage: Option<String>,
    /// What the question carried: JSON `{"files": [{id, name, path, isImage}], "skill": "…"}`, or
    /// `None` — see `migrations::add_question_files_to_activity_log`.
    #[serde(default)]
    pub question_files: Option<String>,
    /// The engine's own compaction in this turn, as JSON `ai::EngineCompaction`
    /// (`{trigger, preTokens, postTokens}`): Claude summarised its session — by `/compact` or because
    /// it filled — and the context after it is `postTokens`, not the transcript. `None` for every
    /// other turn.
    #[serde(default)]
    pub engine_compaction: Option<String>,
}

/// A finished PR review or pre-commit analysis run — `meta` is a small JSON blob (e.g.
/// `{"prId": 123}`) rather than its own columns, since it varies by `kind` and nothing
/// queries into it at the SQL level.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JobHistoryEntry {
    pub id: String,
    pub project_id: String,
    pub kind: String,
    pub label: String,
    /// A user-given rename, taking priority over `label` (and over whatever the frontend
    /// would otherwise auto-derive, e.g. the PR title) when set.
    pub custom_label: Option<String>,
    pub status: String,
    pub result: Option<String>,
    pub error: Option<String>,
    pub meta: String,
    pub created_at: String,
}

/// The repo-less twin of [`JobHistoryEntry`]: a PR review (or a decision taken on it) that ran
/// from a link alone, filed against the workspace it ran in because there is no project to file
/// it against. Same shape on purpose — the frontend folds both into the one Activity list.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkspaceActivityEntry {
    pub id: String,
    pub workspace_id: String,
    pub kind: String,
    pub label: String,
    pub custom_label: Option<String>,
    pub status: String,
    pub result: Option<String>,
    pub error: Option<String>,
    /// Carries everything needed to reopen the review without the link being pasted again:
    /// `prUrl`, `repoLabel`, `cloneUrl` and a snapshot of the pull request itself.
    pub meta: String,
    pub created_at: String,
}

/// One row per Claude Code `session_id` seen in `activity_log` for a project — the
/// conversation-level view the "Chat history" sidebar/modal actually lists, as opposed to
/// the individual question/answer turns underneath it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatConversationSummary {
    pub session_id: String,
    pub project_id: String,
    pub title: String,
    pub created_at: String,
    pub updated_at: String,
    pub turn_count: i64,
}


// ===================== API client (per workspace) =====================
//
// These mirror `src/types/api.ts` one-for-one. Everything editable about a request travels in
// the `spec` JSON string rather than in typed fields — the backend never interprets it, it only
// stores and returns it, so a new protocol or auth scheme is a frontend-only change.
//
// Only the roots carry `workspace_id`; folders and requests reach it through their collection.

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApiCollection {
    pub id: String,
    pub workspace_id: String,
    pub name: String,
    pub description: String,
    /// JSON `AuthConfig`, or `""` when nothing is configured.
    pub auth: String,
    pub pre_script: String,
    pub post_script: String,
    /// JSON `ApiVariable[]`.
    pub variables: String,
    pub sort_order: i64,
    /// Sorts above the unpinned ones in the explorer, ahead of `sort_order`.
    pub pinned: bool,
    pub created_at: String,
    pub updated_at: String,
    /// `"workspace"` or `"global"` — whether this collection is on one workspace's shelf or all of
    /// them.
    ///
    /// The `#[serde(default)]` is load-bearing here in a way it is not on the other rows that have
    /// this column: this struct crosses the *network*. `api_sync::push_live` deserialises a peer's
    /// payload with `serde_json::from_value` and silently skips one it cannot read, so without the
    /// default, every collection shared by a machine on an older build would never arrive and
    /// nothing would say so.
    ///
    /// Treated as local placement by the sync layer — `comparable` strips it, `localise_collection`
    /// restores the local value. See both.
    #[serde(default = "scope_workspace")]
    pub scope: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApiFolder {
    pub id: String,
    pub collection_id: String,
    /// `None` = directly under the collection.
    pub parent_id: Option<String>,
    pub name: String,
    pub description: String,
    pub auth: String,
    pub pre_script: String,
    pub post_script: String,
    pub sort_order: i64,
    pub created_at: String,
    /// Defaulted so a payload written by an older build still deserialises; the migration
    /// backfills stored rows from their `created_at`.
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApiRequestRow {
    pub id: String,
    pub collection_id: String,
    pub folder_id: Option<String>,
    pub name: String,
    pub protocol: String,
    pub method: String,
    pub url: String,
    /// JSON `ApiRequestSpec`.
    pub spec: String,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

/// The whole tree in one round trip — the UI rebuilds nesting client-side from the parent ids,
/// which is cheaper than three chatty queries per expand.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApiTree {
    pub collections: Vec<ApiCollection>,
    pub folders: Vec<ApiFolder>,
    pub requests: Vec<ApiRequestRow>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApiEnvironment {
    pub id: String,
    pub workspace_id: String,
    pub name: String,
    /// JSON `ApiVariable[]`.
    pub variables: String,
    pub is_global: bool,
    pub sort_order: i64,
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
    /// Asks before a request that writes is sent with it active («Proteger»). Always `Some` when read;
    /// `None` on the way in means "leave it as it is", so a caller that writes an environment without
    /// knowing about protection — an older backup, a chat's model — cannot switch it off by omission.
    #[serde(default)]
    pub protected: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApiHistoryEntry {
    pub id: String,
    pub workspace_id: String,
    pub request_id: Option<String>,
    pub name: String,
    pub protocol: String,
    pub method: String,
    pub url: String,
    pub status: Option<i64>,
    pub duration_ms: Option<i64>,
    pub size_bytes: Option<i64>,
    /// JSON `{ request, response }`.
    pub snapshot: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApiCookie {
    pub id: String,
    pub workspace_id: String,
    pub domain: String,
    pub path: String,
    pub name: String,
    pub value: String,
    pub secure: bool,
    pub http_only: bool,
    pub expires: Option<String>,
    pub updated_at: String,
}

// ---------------------------------------------------------------------------
// Database workspace
// ---------------------------------------------------------------------------

/// A saved database connection.
///
/// `spec` is the JSON the driver layer deserializes into a `datasource::DbConnectionConfig`, minus
/// the password — that lives in the OS keychain, so this row can be read by anything that can read
/// the config file without leaking a credential.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbConnectionRow {
    pub id: String,
    pub workspace_id: String,
    pub name: String,
    /// Free text. Empty is "ungrouped", which the UI shows as a bucket of its own at the top.
    pub group_name: String,
    pub kind: String,
    pub spec: String,
    pub color: String,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
    /// `"workspace"` or `"global"` — whether this row is on one workspace's shelf or on all of
    /// them. See `migrations::add_scope_to_scoped_tables`.
    #[serde(default = "scope_workspace")]
    pub scope: String,
}

/// A saved SQL (or Mongo) console, bound to one connection.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbConsole {
    pub id: String,
    pub connection_id: String,
    pub name: String,
    pub body: String,
    pub database_name: String,
    pub schema_name: String,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

/// One statement that ran. `error` is empty on success.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbQueryHistoryEntry {
    pub id: String,
    pub workspace_id: String,
    pub connection_id: String,
    pub connection_name: String,
    pub statement: String,
    pub database_name: String,
    pub duration_ms: i64,
    pub row_count: i64,
    pub error: String,
    pub ran_at: String,
    /// `""` the user ran it, `ai` a chat or agent did (`db_read`/`db_write`).
    #[serde(default)]
    pub source: String,
}

/// A folder in the connection tree.
///
/// Carries no members: a connection's `group_name` is still what puts it in a group. This row
/// exists so a group can exist while empty — see the table's comment in `migrations` for why that
/// is the one thing the string alone cannot express.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbGroupRow {
    pub id: String,
    pub workspace_id: String,
    pub name: String,
    pub sort_order: i64,
    pub created_at: String,
    /// `"workspace"` or `"global"` — whether this row is on one workspace's shelf or on all of
    /// them. See `migrations::add_scope_to_scoped_tables`.
    #[serde(default = "scope_workspace")]
    pub scope: String,
}

/// Everything the database workspace needs on load, in one round trip.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbWorkspaceTree {
    pub connections: Vec<DbConnectionRow>,
    pub groups: Vec<DbGroupRow>,
    pub consoles: Vec<DbConsole>,
}

// ---------------------------------------------------------------------------
// Remote workspace
// ---------------------------------------------------------------------------

/// A saved SSH host.
///
/// `spec` is the JSON the remote layer deserializes into a [`crate::remotes::RemoteHostSpec`],
/// minus the password — that lives in the OS keychain, so this row can be read by anything that can
/// read the config file without leaking a credential. The same split, and the same reason, as
/// [`DbConnectionRow`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteHostRow {
    pub id: String,
    pub workspace_id: String,
    pub name: String,
    /// Free text. Empty is "ungrouped", which the UI shows as a group of its own at the top.
    pub group_name: String,
    pub spec: String,
    pub color: String,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

/// A command to send into a session.
///
/// Workspace-scoped rather than host-scoped, because the point of a snippet is that it runs on more
/// than one host — "tail the app log", "show disk", "restart the service" are written once and used
/// across the whole estate.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteSnippet {
    pub id: String,
    pub workspace_id: String,
    pub name: String,
    pub body: String,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

/// One thing that was opened against a host, and how it went.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteLogEntry {
    pub id: String,
    pub workspace_id: String,
    pub host_id: String,
    pub host_name: String,
    pub kind: String,
    pub detail: String,
    /// Empty when it worked.
    pub error: String,
    pub at: String,
}

/// A folder in the host tree.
///
/// Carries no members: a host's `group_name` is still what puts it in a group. This row exists so a
/// group can exist while empty — see the table's comment in `migrations` for why that is the one
/// thing the string alone cannot express.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteGroupRow {
    pub id: String,
    pub workspace_id: String,
    pub name: String,
    pub sort_order: i64,
    pub created_at: String,
}

/// Everything the Remote workspace needs on load, in one round trip.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RemoteWorkspaceTree {
    pub hosts: Vec<RemoteHostRow>,
    pub groups: Vec<RemoteGroupRow>,
    pub snippets: Vec<RemoteSnippet>,
}

/// The wire default for `scope` on every row that has one.
///
/// It exists for one case and it is not a theoretical one: `api_sync::push_live` deserialises a
/// peer's `ApiCollection` with `serde_json::from_value` and **silently skips a payload it cannot
/// read**. Without this default, every collection shared by a machine on an older build would
/// simply never arrive, and nothing anywhere would say so.
///
/// Unrelated to `DocPage::scope` above, which is a different question (`repo` | `workspace`) about
/// a different table.
pub(crate) fn scope_workspace() -> String {
    "workspace".to_string()
}

// ---------------------------------------------------------------------------
// Notes workspace
// ---------------------------------------------------------------------------

/// A book in the note tree — a shelf, nestable. `parent_id` is `None` at the top level.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteBookRow {
    pub id: String,
    pub workspace_id: String,
    pub parent_id: Option<String>,
    pub name: String,
    pub color: String,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
    /// `"workspace"` or `"global"` — whether this row is on one workspace's shelf or on all of
    /// them. Defaulted on the wire so a payload written by a build without the column still
    /// deserialises; see `migrations::add_scope_to_scoped_tables`.
    #[serde(default = "scope_workspace")]
    pub scope: String,
    /// Meetings filed in this book (or a book inside it) transcribe and run their AI on this
    /// computer only — see `crate::meetings`. Read in `load_tree`; written by `meeting_queries`.
    #[serde(default)]
    pub local_only: bool,
}

/// A note **without its body** — every column of `notes` except `content`.
///
/// This is what the tree, the gallery and the tag counts are built from, and it is a separate type
/// from [`NoteRow`] rather than one with an optional field so that "the list does not carry
/// bodies" is enforced by the compiler instead of by remembering. See the `notes` table comment.
///
/// `excerpt` and `word_count` are here precisely because of that: they are the two things a list
/// wants from a body it is not allowed to have.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteMeta {
    pub id: String,
    pub workspace_id: String,
    pub book_id: Option<String>,
    pub title: String,
    pub excerpt: String,
    /// JSON array of strings, verbatim as stored.
    pub tags: String,
    pub pinned: bool,
    pub word_count: i64,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
    /// `"workspace"` or `"global"` — whether this row is on one workspace's shelf or on all of
    /// them. Defaulted on the wire so a payload written by a build without the column still
    /// deserialises; see `migrations::add_scope_to_scoped_tables`.
    #[serde(default = "scope_workspace")]
    pub scope: String,
    /// The project whose working tree holds [`Self::origin_path`], or empty.
    #[serde(default)]
    pub origin_project_id: String,
    /// The repo-relative Markdown file this note mirrors, or empty for a note that lives only here.
    /// On the metadata because the tree marks a linked note, and the tree never reads bodies. See
    /// `notes.origin_path`.
    #[serde(default)]
    pub origin_path: String,
}

/// One note, body included. Fetched one at a time by [`super::note_queries::get_note`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteRow {
    pub id: String,
    pub workspace_id: String,
    pub book_id: Option<String>,
    pub title: String,
    pub content: String,
    pub excerpt: String,
    pub tags: String,
    pub pinned: bool,
    pub word_count: i64,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
    /// `"workspace"` or `"global"` — whether this row is on one workspace's shelf or on all of
    /// them. Defaulted on the wire so a payload written by a build without the column still
    /// deserialises; see `migrations::add_scope_to_scoped_tables`.
    #[serde(default = "scope_workspace")]
    pub scope: String,
    /// See [`NoteMeta::origin_project_id`].
    #[serde(default)]
    pub origin_project_id: String,
    /// See [`NoteMeta::origin_path`].
    #[serde(default)]
    pub origin_path: String,
}

/// A note skeleton the user saved to start from again.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteTemplateRow {
    pub id: String,
    pub workspace_id: String,
    pub name: String,
    pub description: String,
    /// A lucide icon name.
    pub icon: String,
    pub content: String,
    pub tags: String,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

/// Everything the Notes workspace needs on load, in one round trip — and no note bodies.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NotesWorkspaceTree {
    pub notes: Vec<NoteMeta>,
    pub books: Vec<NoteBookRow>,
    pub templates: Vec<NoteTemplateRow>,
}

/// A note whose *body* matched a search, with the matching stretch of it.
///
/// Only bodies produce these. A title or tag match needs no round trip — the frontend already
/// holds every [`NoteMeta`] and filters them as the user types; see `note_queries::search_notes`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteSearchHit {
    pub id: String,
    /// A window of the body around the first match, with the surrounding words for context.
    pub snippet: String,
    /// Offset of the match *within `snippet`*, so the frontend can mark it without searching again.
    pub match_start: i64,
    pub match_len: i64,
    /// Set when the match is in a meeting's transcript rather than the note's body: which meeting,
    /// and where in the recording the line starts — so opening the result can play from there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub meeting_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at_ms: Option<i64>,
}

/// A folder in the Diagrams tree. The same shape as [`NoteBookRow`], and deliberately so — the two
/// trees are the same gesture over different documents, and a reader who knows one knows the other.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiagramFolderRow {
    pub id: String,
    pub workspace_id: String,
    /// `None` is the root, which is a real place: a diagram made from the gallery lands there.
    pub parent_id: Option<String>,
    pub name: String,
    /// Empty for "no colour", which draws the folder in the muted default.
    pub color: String,
    /// The repository this folder collects `.dbml` files for, or empty for an ordinary folder.
    /// Identity, not decoration: it is how the next schema opened from that repository finds its
    /// way here after the folder has been renamed or moved.
    pub origin_project_id: String,
    /// Whose tree it is in: empty for Diagramas, `arch` for Arquitectura (which shares the tables).
    #[serde(default)]
    pub app: String,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

/// A diagram **without its document** — every column of `diagrams` except `doc`.
///
/// Separate from [`DiagramRow`] for exactly the reason [`NoteMeta`] is separate from [`NoteRow`]:
/// so that "the tree does not carry documents" is enforced by the compiler rather than by
/// remembering. A workspace of two hundred diagrams is tens of megabytes of XML, and the sidebar
/// draws titles.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiagramMeta {
    pub id: String,
    pub workspace_id: String,
    /// `None` is the root of the tree — unlike a note, a diagram is not forced into a folder.
    pub folder_id: Option<String>,
    pub title: String,
    /// Which dialect `doc` is written in. See the `diagrams` table comment; this is the column that
    /// keeps the choice of editor from being baked into every row.
    pub format: String,
    /// JSON array of strings, verbatim as stored.
    pub tags: String,
    pub pinned: bool,
    /// Vertices plus edges, derived from `doc` on every write. What a list wants from a document
    /// it is not allowed to have.
    pub shape_count: i64,
    /// The project whose working tree holds [`Self::origin_path`], or empty.
    pub origin_project_id: String,
    /// The repo-relative file this diagram mirrors, or empty for a diagram made in the app.
    ///
    /// Non-empty is what makes the row a bridge: the document is re-read from that file on open
    /// and written back on every save. It travels on the *metadata* rather than only on the full
    /// row because the tree draws it — a linked diagram is marked in the explorer, and the
    /// explorer never fetches documents.
    pub origin_path: String,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

/// One diagram, document included. The only shape that carries `doc`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiagramRow {
    pub id: String,
    pub workspace_id: String,
    pub folder_id: Option<String>,
    pub title: String,
    pub doc: String,
    pub format: String,
    pub thumbnail: String,
    pub tags: String,
    pub pinned: bool,
    pub shape_count: i64,
    /// See [`DiagramMeta::origin_project_id`].
    pub origin_project_id: String,
    /// See [`DiagramMeta::origin_path`].
    pub origin_path: String,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

/// A diagram skeleton the user starts from.
///
/// Carries its own `doc`, unlike [`DiagramMeta`] — a template *is* its document, and there are a
/// handful of them rather than hundreds, so the rule that keeps documents out of the tree has
/// nothing to say here.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiagramTemplateRow {
    pub id: String,
    pub workspace_id: String,
    pub name: String,
    pub description: String,
    /// A lucide icon name.
    pub icon: String,
    pub doc: String,
    pub format: String,
    pub tags: String,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

/// Everything the Diagrams workspace needs on load, in one round trip — and no documents.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiagramsWorkspaceTree {
    pub diagrams: Vec<DiagramMeta>,
    pub folders: Vec<DiagramFolderRow>,
    pub templates: Vec<DiagramTemplateRow>,
}

/// One diagram's picture, fetched separately from its metadata.
///
/// **Deliberately not a field of [`DiagramMeta`].** A thumbnail is a rendered PNG — tens of
/// kilobytes each — and the workspace holds every diagram's metadata at once. Carrying pictures in
/// that load would undo the same rule the `doc` split exists for, just an order of magnitude
/// further down: a hundred diagrams would be megabytes of image fetched to draw a sidebar of
/// titles. The gallery asks for the ones it is about to draw and no more.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiagramThumbnail {
    pub id: String,
    /// A `data:` URI, exactly as the editor exported it. Empty for a diagram never saved.
    pub thumbnail: String,
}

// ---------------------------------------------------------------------------
// The keyring
// ---------------------------------------------------------------------------
//
// Note what these types do *not* carry across the IPC bridge. `VaultStatus` never holds the wrapped
// key, and `VaultItemMeta` never holds the ciphertext — the meta/full split is the same
// compiler-enforced rule `NoteMeta`/`NoteRow` and `DiagramMeta` use, and here it is the difference
// between a list of four hundred entries costing a few kilobytes and costing every sealed payload
// and photo in the vault.

/// What the UI needs to decide between the setup screen, the lock screen and the vault.
///
/// Deliberately says nothing about *what is in* the vault, and carries no part of the key. A locked
/// app knows only that a vault exists.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultStatus {
    pub initialised: bool,
    pub unlocked: bool,
    pub autolock_minutes: u32,
    /// Whether this machine has been asked to remember the master password in the OS store.
    pub remembered: bool,
    /// Whether Touch ID / Windows Hello (or the Mac's login password) can confirm who is there.
    #[serde(default)]
    pub biometric_available: bool,
    /// Whether the remembered password is only used after that check — see `keyvault::biometric`.
    #[serde(default)]
    pub biometric: bool,
}

/// A folder in the keyring's tree.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultFolderRow {
    pub id: String,
    pub parent_id: Option<String>,
    pub name: String,
    pub color: String,
    /// `""` is every workspace. Not a foreign key — see the `vault_folders` table comment.
    pub workspace_id: String,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

/// One entry, **without its secret**. What the list is built from.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultItemMeta {
    pub id: String,
    pub folder_id: Option<String>,
    pub kind: String,
    pub title: String,
    pub subtitle: String,
    pub site: String,
    /// JSON array of strings, verbatim as stored.
    pub tags: String,
    pub favorite: bool,
    pub workspace_id: String,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
    /// Empty unless the entry is in the trash.
    pub deleted_at: String,
    /// How many files are attached, so the row can say so without reading any of them.
    #[serde(default)]
    pub attachments: i64,
}

/// One entry with its secret **decrypted** — the only shape that carries one.
///
/// `secret` is a JSON object whose shape depends on `kind`; the driver does not interpret it beyond
/// sealing and opening it. Produced only by `keyvault_cmd::keyvault_get_item`, one at a time, and
/// never held in a list.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultItemPlain {
    #[serde(flatten)]
    pub meta: VaultItemMeta,
    pub secret: serde_json::Value,
}

/// An attachment's description, without its bytes.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultBlobMeta {
    pub id: String,
    pub item_id: String,
    pub name: String,
    pub mime: String,
    /// The plaintext length, so a list can say "2.4 MB" without decrypting anything.
    pub size_bytes: i64,
    pub created_at: String,
}

/// Everything the keyring needs on load — and not one sealed payload.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultTree {
    pub folders: Vec<VaultFolderRow>,
    pub items: Vec<VaultItemMeta>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VaultAuditRow {
    pub id: String,
    pub item_id: String,
    pub action: String,
    pub at: String,
}

/// One named runnable. See `db/service_queries.rs` for what is deliberately *not* on it.
///
/// `env`, `ports` and `depends_on` cross the IPC boundary as the JSON strings they are stored as,
/// parsed on the frontend. Keeping them opaque here means adding a field to a service's environment
/// is a frontend change and nothing else.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Service {
    pub id: String,
    pub workspace_id: String,
    pub group_id: Option<String>,
    pub name: String,
    /// `shell` | `script` | `compose`.
    pub kind: String,
    /// The repository the working directory is relative to, when there is one. Storing the project
    /// rather than an absolute path is what lets a service survive its checkout being moved.
    pub project_id: Option<String>,
    pub cwd: String,
    pub command: String,
    /// JSON object.
    pub env: String,
    /// JSON array of numbers the user pinned. Optional — see `detected_ports`.
    pub ports: String,
    /// `auto` | `port` | `log` | `http` | `exit` | `none`. See `services::supervisor::Gate`.
    pub ready_kind: String,
    pub ready_value: String,
    /// JSON array of service ids.
    pub depends_on: String,
    pub autorestart: bool,
    pub color: String,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
    /// JSON array of the ports the last run was seen listening on. Written by the supervisor, never
    /// by the editor — defaulted so a row sent from the form without it still deserializes.
    #[serde(default = "empty_json_array")]
    pub detected_ports: String,
    /// JSON array of the env files loaded at every start, relative to the working folder, in order.
    /// See `services::envfile`. Defaulted for the same reason as `detected_ports`.
    #[serde(default = "empty_json_array")]
    pub env_files: String,
}

fn empty_json_array() -> String {
    "[]".to_string()
}

/// A folder of services that start together, in dependency order.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ServiceGroup {
    pub id: String,
    pub workspace_id: String,
    pub name: String,
    pub sort_order: i64,
    pub created_at: String,
    pub updated_at: String,
}

// ---------------------------------------------------------------------------
// The chat workspace
// ---------------------------------------------------------------------------
//
// The three structs below are the only ones in this file that carry
// `#[serde(rename_all = "camelCase")]`, and that is deliberate rather than an inconsistency worth
// correcting. Every older model here predates the convention and is read by frontend code that
// already spells its fields `workspace_id`; renaming them now would be a rename across hundreds of
// call sites for no behavioural gain. The chat surface is new, has no such callers, and its
// TypeScript mirror in `src/lib/tauri/chatCommands.ts` is written camelCase like the rest of the
// frontend — so the boundary is drawn here, at the newest feature, instead of nowhere.

/// One thread in the chat sidebar.
///
/// `project_name` is not a column: it is joined from `projects` so a row can label itself without
/// the frontend holding the project list, and it is `None` both for a conversation that was never
/// bound to a repository (the normal case) and for one whose project has since been deleted. Those
/// two states render identically on purpose — an orphaned thread is exactly a repo-less thread.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatConversation {
    pub id: String,
    /// Stamped, never filtered on. See the `chat_conversations` table comment.
    pub workspace_id: String,
    pub project_id: Option<String>,
    #[serde(default)]
    pub project_name: Option<String>,
    pub title: String,
    pub provider: String,
    pub model: String,
    pub system_prompt: String,
    /// One of `ai::effort`'s four levels, or empty for "leave the CLI's default alone". Empty is a
    /// real state and not a missing value — see the column comment in `migrations`.
    #[serde(default)]
    pub effort: String,
    /// The folder this thread is filed under, or `None` for the ungrouped list. Deleting a group
    /// sets this back to `None` rather than removing the conversation — see the column comment.
    #[serde(default)]
    pub group_id: Option<String>,
    /// An answer landed here that has not been looked at. Cleared when the conversation is opened.
    #[serde(default)]
    pub unread: bool,
    /// Whether the most recent turn failed. Derived by the listing query from the last message
    /// rather than stored: a flag would be a second answer to a question the messages already
    /// settle, and the two would eventually disagree.
    #[serde(default)]
    pub last_failed: bool,
    /// What the turns up to [`Self::compacted_through_turn`] were compacted down to, or empty on a
    /// thread nobody has compacted. Shown in the transcript, not just used: it is the only copy of
    /// what the engine will be told those turns said.
    #[serde(default)]
    pub compacted_summary: String,
    /// The last turn the summary covers. `None` when there is no summary; the two always move
    /// together, because a summary without a cut cannot be replayed — see the column comment.
    #[serde(default)]
    pub compacted_through_turn: Option<i64>,
    /// What the engine said it read on the most recent turn, or `None` before one has reported.
    /// Measured, never computed — see the column comment in `migrations`.
    #[serde(default)]
    pub context_tokens: Option<i64>,
    /// One of `caveman::LEVELS`, or empty for off. A prompt rather than a flag, so it works on
    /// every engine — see [`crate::caveman`].
    #[serde(default)]
    pub caveman_level: String,
    pub engine_session_id: Option<String>,
    pub pinned_at: Option<String>,
    pub archived_at: Option<String>,
    pub parent_conversation_id: Option<String>,
    pub branched_at_turn: Option<i64>,
    pub created_at: String,
    pub updated_at: String,
    /// The account this thread runs as — `None` for the CLI's system account, which is also what
    /// every thread started before accounts existed ran as. Fixed when the thread is created and
    /// changed only by choosing another account for it; a change drops [`Self::engine_session_id`],
    /// because the session lives in the old account's directory. See `crate::ai_accounts`.
    #[serde(default)]
    pub account_id: Option<String>,
    /// MCP servers switched on or off in this thread, as a JSON object by server name — empty for
    /// none. See `crate::chat_mcp`.
    #[serde(default)]
    pub mcp_overrides: String,
    /// When this thread was moved here from the assistant panel's repository chat — `None` for one
    /// that started here. See `chat_queries::move_from_panel`.
    #[serde(default)]
    pub moved_at: Option<String>,
    /// The last turn it brought with it, under which the transcript says where it came from.
    #[serde(default)]
    pub moved_through_turn: Option<i64>,
    /// Where the engine's context started again in the assistant, for a thread moved from there —
    /// a `/clear`, or a turn that ran as another account. Nothing before the last is replayed; the
    /// transcript draws each where it happened.
    #[serde(default)]
    pub context_resets: Vec<ContextReset>,
    /// The thread this one continues, for one started with "continuar en un hilo nuevo": all it
    /// knows of that thread is the summary in here. `None` on every other thread. See
    /// `chat_cmd::chat_continue_in_new_thread`.
    #[serde(default)]
    pub continued_from: Option<Continuation>,
    /// A workspace chat of the assistant panel rather than a thread of the chat workspace: it talks
    /// to every repository of `workspace_id`, and the chat workspace's list never shows it. See
    /// `crate::workspace_chat`.
    #[serde(default)]
    pub workspace_scope: bool,
    /// The SDD/Harness agent answering it (`workspace_agents.id`), `""` for none.
    #[serde(default)]
    pub agent_id: String,
    /// The chain it was opened to carry on, `""` for none.
    #[serde(default)]
    pub focus_chain_id: String,
    /// Its last turn was paused, to carry on with «Continuar» (`crate::chat_pause`); `None` otherwise.
    #[serde(default)]
    pub paused: Option<crate::chat_pause::Pause>,
}

/// What a thread started from another carries of it — see [`ChatConversation::continued_from`].
///
/// **Text only** (the user's rule, 2026-10-01): no file, image or attachment of the other thread is
/// copied, so deleting either thread leaves the other whole. Everything here is frozen when the
/// thread starts — the other one may be renamed or deleted since, and the legend still says where
/// this came from. `conversation_id` may therefore name a thread that no longer exists.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Continuation {
    pub conversation_id: String,
    /// Its title at the time.
    pub title: String,
    /// The engine that wrote the summary — the other thread's own.
    pub provider: String,
    pub model: String,
    /// How many of its turns the summary covers.
    pub turns: i64,
    /// What this thread's engine is handed in place of those turns: the only copy, and what the
    /// legend shows.
    pub summary: String,
}

/// One place a moved thread's context started again — see [`ChatConversation::context_resets`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextReset {
    /// The turn it starts again at: the line is drawn above that turn's question, or at the end
    /// when that turn has not been asked yet.
    pub turn: i64,
    /// `"clear"` — the user's `/clear` — or `"account"`, a turn that ran as another account and so
    /// could not resume the session before it.
    pub reason: String,
    /// For `"account"`: the engine and the account that answered from there on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_id: Option<String>,
}

/// A folder in the chat sidebar.
///
/// Global, like the conversation list it organises: a chat is filed by what it is about, not by
/// which workspace was open when it started. `collapsed` is stored rather than kept in frontend
/// state so the shape of the sidebar survives a restart and is the same in a detached window.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatGroup {
    pub id: String,
    pub name: String,
    /// Empty means "no colour" — the row renders with the default dot rather than a chosen one.
    pub color: String,
    pub sort_order: i64,
    pub collapsed: bool,
    /// When it was pinned, or `None`. Pinned folders sort above the rest regardless of
    /// `sort_order`, which stays the user's own arrangement within each half.
    #[serde(default)]
    pub pinned_at: Option<String>,
    /// When it was archived, or `None`. An archived folder keeps its conversations and its
    /// instructions; it is only hidden from the list until the user asks to see the shelf.
    #[serde(default)]
    pub archived_at: Option<String>,
    /// Standing instructions for every conversation in this project. Empty is the ordinary state.
    #[serde(default)]
    pub instructions: String,
    pub created_at: String,
    /// How many conversations are filed here, counted by the listing query. Not a column: it would
    /// be a denormalised number four writers would have to remember to keep in step.
    #[serde(default)]
    pub conversation_count: i64,
}

/// One message — a user's or a model's, never both. See the `chat_messages` table comment for why
/// this is not the (question, answer) pair `activity_log` stores.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessageRow {
    pub id: String,
    pub conversation_id: String,
    pub turn: i64,
    /// `"user"` | `"assistant"`.
    pub role: String,
    pub content: String,
    /// Stamped per message, not read off the conversation: a thread whose provider changed mid-way
    /// must not relabel the answers written before the change.
    pub provider: Option<String>,
    pub model: Option<String>,
    pub engine_version: Option<String>,
    pub response_time_ms: Option<i64>,
    pub is_error: bool,
    pub is_cancelled: bool,
    /// The run's captured output, as the **raw JSON string** it is stored as — a serialised array
    /// of `{stream, line}`, left opaque here exactly as `Service::env` and `notes::tags` are.
    ///
    /// Opaque because the frontend does not want it verbatim: `chatStore::parseTrace` runs every
    /// line through `formatAgentLogLine`, which drops the ones that render as nothing, and a
    /// reopened turn has to read identically to a live one. Parsing it into a typed array here
    /// would mean re-implementing that filter in Rust and keeping the two in step forever.
    ///
    /// Read without traces ([`super::chat_queries::list_messages`] with `with_trace` off), this is
    /// `Some("")` for a message that has one — present, not sent; fetched by id through
    /// `queries::get_turn_trace` when its disclosure is opened — and `None` for one that has none.
    pub trace: Option<String>,
    /// Paths, relative to the conversation's working directory, of the files **this turn** left
    /// behind — a JSON array of strings, or `None` for the overwhelming majority of messages that
    /// produced nothing.
    ///
    /// Only the paths. Size and existence stay with the directory, which is the record for both, so
    /// a spreadsheet the user deleted from disk does not leave a row claiming it is still there and
    /// a file a later turn overwrote reports its new size rather than the one it had here.
    pub outputs: Option<String>,
    pub created_at: String,
    /// The engine's own compaction in this turn, as JSON `ai::EngineCompaction`
    /// (`{trigger, preTokens, postTokens}`): Claude summarised its session — by `/compact` or because
    /// it filled — and the context after it is `postTokens`, not the transcript. `None` for every
    /// other turn.
    #[serde(default)]
    pub engine_compaction: Option<String>,
}

/// A conversation whose title or whose message bodies matched a search, with the stretch that hit.
///
/// One hit per *conversation*, not per message: the sidebar's result list navigates to threads, and
/// five rows for one thread that says "deploy" five times is a worse answer than one.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatSearchHit {
    pub conversation_id: String,
    pub title: String,
    /// A window of whatever matched — the title itself, or the body around the first match in it.
    pub snippet: String,
}
