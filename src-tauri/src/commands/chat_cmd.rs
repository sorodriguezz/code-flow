//! Tauri commands for the `chat` workspace — the full-window, ChatGPT-shaped conversation list
//! that lives beside the repository tools rather than inside one.
//!
//! This is the successor to [`crate::commands::claude_cmd::send_chat_message`], not a second copy
//! of it, and the routing helpers are shared with it rather than duplicated ([`load_ai_config_in`],
//! [`load_ai_config_as`], [`AiTask`]). What is different here is everything that follows from one
//! premise: **a conversation does not have to be about a repository.** Three of this module's
//! decisions come straight out of that, and each is a decision rather than a default.
//!
//! # 1. A conversation with no repository writes only where it was told it may
//!
//! The panel's chat runs with edits auto-approved because it is always pointed at a checkout the
//! user is working in, wrapped in a checkpoint pair so anything it does is undoable. A conversation
//! about no repository has neither, and what it may do is the `chat_file_generation` setting's
//! call ([`CHAT_FILE_GENERATION_KEY`]):
//!
//! - **On** (the default): the turn runs with write access in a directory of its own
//!   ([`crate::paths::chat_conversation_outputs_dir`]), which is where the files it builds are found
//!   afterwards. That folder is where the engine *starts*, not a wall: an engine with a shell can
//!   reach outside it, and the settings copy says so rather than promising isolation.
//! - **Off**: the turn is **read-only** — [`chat_send`] passes `auto_approve_edits: false`, the
//!   engine's own read-only tool set, and `read_only: true`, which asks each engine for the
//!   strongest read-only mode its CLI really has (see `ai::AiInvocation::read_only`).
//!
//! **Whether "read-only" is a guarantee depends on the engine, and the UI says which.** Three of the
//! six enforce it, each verified against its own `--help`: Claude Code (`--tools` leaves the write
//! and shell tools out of the run, `--strict-mcp-config` loads no MCP server), Codex (its
//! `read-only` sandbox, which the operating system enforces) and grok (`--tools` with its own tool
//! ids, and MCP calls denied by rule). The other three cannot promise it: agy's permission system
//! soft-denies unapproved tools in print mode — so its brief now rides the command line wherever
//! it fits, without the bypass a file needed — but the user's own settings can pre-approve writes;
//! opencode has no flag for it; and Cline's plan mode can switch itself to act mode. For those the
//! whole protection is "not told to accept edits", and a CLI that writes anyway writes.
//! `ai::AiEngine::enforces_read_only` is the one place that answer lives, and
//! `claude_cmd::ai_read_only_engines` is how the composer and the settings learn it — so where it
//! is false they say that "text only" is a request, not a guarantee, instead of promising it.
//!
//! Each engine names its read-only tools in its own vocabulary (`AiEngine::read_only_tools`) —
//! Claude's `Read`/`Grep` are grok's `read_file`/`grep` — which is exactly why one hardcoded list
//! here was wrong, and why grok spent its first release running these conversations with its file
//! editor and its shell in hand.
//!
//! # 2. The lease is per conversation, not per path
//!
//! `ai_locks` keys on a filesystem path because until now every AI run was about a working copy.
//! A repo-less conversation has no path, and the scratch directory is shared by all of them, so
//! leasing *that* would serialise the entire workspace — asking a second question while the first
//! is still thinking would come back "busy" with no repository on screen to explain the word. The
//! unit that matters is the conversation: N of them run at once, one of them runs one turn at a
//! time, which is exactly what the composer already draws. See [`ai_locks::acquire_key`] for why
//! that lives in the same registry rather than a second one.
//!
//! A conversation that *is* bound to a repository takes the path lease as before. It is editing a
//! real checkout, and there the constraint that matters is still "one engine per working copy".
//!
//! # 3. A fresh engine session on a conversation that already has messages replays them
//!
//! No CLI here can be rewound, and three features in this workspace are shaped like a rewind:
//! branching a thread at turn N, switching provider mid-conversation, and regenerating an answer.
//! Each is really "start a new engine session and hand it what came before". That is one rule and
//! it is implemented once, in [`replayed_prefix`]: a turn that is opening a session on a
//! conversation that is not empty sends the stored transcript as context. It is cheap to store and
//! expensive to run — which is why §9 of the spec requires the UI to put a cost chip on the buttons
//! that cause it, rather than this layer pretending it is free.
//!
//! # A note on "only the main window runs anything"
//!
//! That invariant is real elsewhere in the app — `chainStore`, `servicesStore` and `gitActions` all
//! carry an `isMainWindow()` guard — and it is **not** enforced here, deliberately. Those guards
//! exist for things that *dispatch on their own*: a chain executor stepping through work on a timer
//! in three windows at once would run every step three times. A single AI turn is the opposite
//! shape. It is one user gesture, it takes a lease before it does anything (see above), and
//! `ai_runs` is process-global, so a turn started from the quick-ask satellite already shows up in
//! the main window's status bar and is stoppable from there — which is the property the invariant
//! was protecting in the first place.
//!
//! A window-label check *could* be added here. It would cost the quick-ask window a round trip
//! through the main window for every question, in return for nothing this layer needs.

use rusqlite::Connection;
use serde::Serialize;
use tauri::{AppHandle, State};

use crate::ai;
use crate::ai_locks;
use crate::ai_runs;
use crate::ai_accounts;
use crate::commands::claude_cmd::{load_ai_config_as, load_ai_config_in, AiConfig, AiTask};
use crate::commands::skills_cmd::sync_skills_into_project;
use crate::db::models::{ActivityLogEntry, ChatConversation, ChatGroup, ChatMessageRow, ChatSearchHit, ContextReset, Continuation};
use crate::db::{chat_queries, queries, Db};

/// What a finished turn answers with.
///
/// Field-for-field what [`crate::commands::claude_cmd::ChatReply`] carries, plus `message_id`.
/// Redeclared rather than extended because Rust has no struct inheritance and the alternative —
/// flattening the other one in — would put a `#[serde(flatten)]` between the frontend and a shape
/// it is typed on, for no gain: the two are the same seven fields and are meant to stay that way.
///
/// Snake case, like its sibling. The TS mirror in `chatCommands.ts` spells `message_id` the same
/// way for exactly this reason.
#[derive(Serialize)]
pub struct ChatReply {
    /// What the user wrote while this turn ran and the model read in it — already filed with the
    /// question; returned so the queue lets those messages go (`crate::steer`).
    steered: Vec<crate::steer::Steer>,
    text: String,
    session_id: Option<String>,
    model: Option<String>,
    provider: String,
    engine_version: Option<String>,
    created_at: String,
    response_time_ms: i64,
    /// The id of the row this answer was persisted as.
    ///
    /// The join between the streamed chunks and the finished message. `ai:chat-delta` carries it
    /// from the first chunk onward, long before this reply exists, so a transcript that has been
    /// growing a bubble can tell whether the answer that just landed is the one it was painting.
    /// Minted **before** the run starts, which is what makes that possible at all.
    message_id: String,
    /// Whether this turn compacted the conversation on its way past.
    ///
    /// Returned so the window that asked can say why it waited twice as long and paid for two runs.
    /// The transcript shows the summary on its own — the mark appears at the cut — but it appears
    /// silently, somewhere above the answer the user is reading, and an unexplained double wait
    /// reads as the app having stalled.
    compacted: bool,
    /// Relative paths of the files this turn wrote, already stored on the row above.
    ///
    /// Returned as well as persisted so the window that asked does not have to re-read the
    /// transcript to draw the chips. Without it the file would appear only on the next open — and
    /// on a provider whose answer is uncovered by the typewriter, `open` declines to re-read at
    /// all while the reveal is running, so "not until the next open" would sometimes mean "not
    /// until tomorrow".
    outputs: Vec<String>,
    /// The account that answered — `None` for the system account. Usually the thread's own; it
    /// differs only when that account was deleted and the turn fell back to resolution, which the
    /// row has now been re-stamped with.
    account_id: Option<String>,
    /// What a workspace chat's turn changed, per repository — JSON `[{"repo", "path", "id",
    /// "paths"}]`, as filed in `chat_turn_checkpoints`. `None` for every other turn.
    checkpoints: Option<String>,
    /// The prompt this turn's last step sent, in tokens, when the engine reports it (Claude, the
    /// «CodeFlow» provider) — what the context meter shows. `None` from an engine that says
    /// nothing. The row keeps the last figure there has ever been (`COALESCE` in `update_session`);
    /// this is the turn's own, and without it the meter could only ever read the row, so it stayed
    /// on whatever the last measured turn had said.
    context_tokens: Option<i64>,
    /// Claude compacted its own session in this turn (`/compact`, or because it filled): the
    /// transcript draws the mark, and `context_tokens` is what it kept.
    #[serde(skip_serializing_if = "Option::is_none")]
    engine_compaction: Option<crate::ai::EngineCompaction>,
    /// The memory a workspace chat's "recuerda que…" saved, and what saving it did — as the
    /// repository chat's reply says them (`claude_cmd::ChatResponse`).
    learned_memory: Option<String>,
    learned_outcome: Option<crate::ai_memory::Remembered>,
    /// What CodeFlow put in front of the engine besides the question — «Contexto usado», as the
    /// repository chat's reply says it (`claude_cmd::ChatReply::context`): the `@` mentions, the
    /// notes cited as `[[Título]]`, the memories, and the knowledge passages that rode the message
    /// on an engine that cannot call `search_knowledge`. Empty when nothing besides the question
    /// went (and for every non-workspace turn).
    context: Vec<crate::context::ContextSource>,
    /// What the turn spent, as the engine itself reported it — `None` when it reported nothing
    /// (which is not "free"). One turn's figure, not the conversation's.
    usage: Option<ai::AiUsage>,
    /// Workspace chat: folders the engine was handed that are not git repositories, so this turn
    /// had no restore point there and edits in them cannot be undone from CodeFlow. Absolute
    /// paths, as the live block names them; empty when every folder is protected.
    unprotected_dirs: Vec<String>,
}

/// A slash command the composer's `/` menu can offer for a provider. See
/// [`chat_provider_commands`].
#[derive(Serialize)]
pub struct ProviderCommand {
    /// With its leading slash, as the user would type it — `"/model"`.
    pub name: String,
    pub description: String,
    /// A translation key for the description, for the commands this app describes itself (Claude's
    /// verified built-ins) — the frontend renders it in the reader's language. `None` when the
    /// description came from the command's own file.
    pub description_key: Option<String>,
    /// `"builtin"` (verified here against the CLI) | `"user"` | `"project"` | `"plugin"` (a custom
    /// command on disk) | `"documented"` (read from a docs page) | `"cli-reported"` | `"app"`.
    ///
    /// Shown to the user, and not decoration: "cli-reported" means this came out of that binary's
    /// own handshake on this machine and is therefore true of the *installed* version, while
    /// "documented" means the app read a list and never asked the binary. Collapsing the two would
    /// put a command that may not exist next to one that certainly does.
    pub source: String,
}

/// What a repo-less conversation's model is told it is doing.
///
/// Its own prompt rather than `ai.rs`'s, which opens by telling the model it is talking about "the
/// repository the user has open". Handing that to a conversation with no repository is an
/// invitation to go and find one — and with `Read`/`Glob` in hand it would find the scratch
/// directory, or whatever the process happens to be sitting in.
///
/// # Why it defines no role
///
/// It used to open with "eres el asistente de IA integrado en CodeFlow, un cliente Git de
/// escritorio", and the models took that for a job description rather than a setting: asked for a
/// short story, Claude answered that stories fell outside its role and offered to help with Git
/// instead. That is the wrong trade. The agents console is where this app runs work with a defined
/// scope; this chat is the one surface that is supposed to be general, and a user who opens it to
/// draft an email or think through a decision is using it correctly.
///
/// So what is left is the two things that are *true about the environment* — the language to reply
/// in, and the fact that there is no repository in reach — plus a sentence saying in as many words
/// that the absence of a repository is not a restriction on subject matter. That last sentence
/// looks redundant and is not: without it the model infers a coding role from the surrounding
/// tooling anyway, which is exactly the behaviour this prompt now exists to stop.
/// The half that is true whichever mode the conversation is in: what language to answer in, and
/// that there is no assigned role. Composed with one of the two notes below by [`repo_less_prompt`].
const REPO_LESS_PREAMBLE: &str =
    "Responde en el mismo idioma en el que te escribe el usuario. Sé conciso y directo: esto es \
     una conversación, no un reporte formal.\n\n\
     No tienes ningún rol asignado ni ningún tema vedado: responde lo que te pregunten, sea de \
     programación o no. Escribir, explicar, opinar, traducir, hacer cuentas o contar un cuento son \
     todos usos válidos de esta conversación.";

/// The note for a conversation that may not write anything.
///
/// A prohibition on its own is what produced the bug this paragraph was rewritten for: told only
/// that it could not create files, an engine reached for a tool from a different product
/// (`Artifact`), had it refused along with `Write`, and then described to the user an interactive
/// generator that had never existed. A model given only a "no" will look for a loophole, so this
/// names the way that *does* work — the code block, which the UI puts a save button on.
const REPO_LESS_READONLY_NOTE: &str =
    "Nota técnica, no una restricción temática: esta conversación no tiene ningún repositorio \
     abierto, así que no tienes el código del usuario a tu alcance y no puedes escribir archivos \
     en disco. Si algo concreto requiere mirar un repositorio, dilo en lugar de suponer.\n\n\
     Aquí no hay lienzo, artefactos ni paneles interactivos: esta superficie solo muestra texto. \
     No ofrezcas botones, formularios ni herramientas, y no des por hecho que una llamada a una \
     herramienta funcionó — si falla o no existe, dilo en lugar de narrar que salió bien.\n\n\
     Cuando te pidan un archivo —un CSV, un JSON, un Markdown, un script, una consulta SQL—, la \
     forma de entregarlo es escribir su contenido completo dentro de un bloque de código con el \
     lenguaje correcto. La aplicación pone un botón de guardar en cada bloque, así que eso es \
     exactamente lo que el usuario necesita para descargarlo: no digas que no puedes darle el \
     archivo, porque así sí puedes. Pon además el nombre del archivo como comentario en la primera \
     línea del bloque (por ejemplo `# usuarios.csv`): la aplicación lo usa como nombre al guardar, \
     y lo retira del archivo cuando el formato no admite comentarios.\n\n\
     Lo que no cabe en un bloque de texto —Excel, PowerPoint, Word, PDF, imágenes— no puedes \
     entregarlo en esta conversación. Dilo claramente y ofrece la alternativa que sí cabe (un CSV \
     en vez de un .xlsx, por ejemplo) en lugar de fingir que lo creaste.";

/// The note for a conversation that may produce files.
///
/// It says **where**, and it says it twice on purpose. An engine told merely that it may write
/// files writes them wherever its own habits suggest — `~/Desktop`, an absolute path it invented,
/// the last repository it remembers — and for a turn allowed to write, the working directory is
/// where it starts rather than a wall (an engine with a shell can leave it). A file written outside
/// it is a file the user is never offered and never told about, which is the one outcome worse
/// than not writing it at all.
///
/// It also keeps steering plain text back to the code block. A `.xlsx` holding two columns of data
/// is worse for the user than a CSV they can see in the transcript before they save it, and an
/// engine handed a writable directory will otherwise reach for a file every time.
const REPO_LESS_WRITABLE_NOTE: &str =
    "Nota técnica, no una restricción temática: esta conversación no tiene ningún repositorio \
     abierto, así que no tienes el código del usuario a tu alcance. Si algo concreto requiere \
     mirar un repositorio, dilo en lugar de suponer.\n\n\
     Aquí no hay lienzo, artefactos ni paneles interactivos: esta superficie solo muestra texto y \
     archivos. No ofrezcas botones ni formularios, y no des por hecho que una llamada a una \
     herramienta funcionó — si falla o no existe, dilo en lugar de narrar que salió bien.\n\n\
     Sí puedes crear archivos, y esta es la única forma en que llegan al usuario: escríbelos en tu \
     directorio de trabajo actual, con rutas relativas y nunca fuera de él. La aplicación lista lo \
     que aparezca ahí y le ofrece un botón para descargarlo. Un archivo escrito en cualquier otro \
     sitio no se lo ofrecemos y el usuario no se entera de que existe.\n\n\
     Para lo que se puede escribir como texto plano —CSV, JSON, Markdown, un script, SQL— basta un \
     bloque de código en la respuesta: cada bloque lleva su propio botón de guardar y el usuario ve \
     el contenido antes de guardarlo, así que es mejor que crear un archivo. Crea archivos de \
     verdad para lo que no cabe en un bloque: Excel, PowerPoint, Word, PDF, imágenes. Di al final \
     qué archivos dejaste y para qué sirve cada uno.\n\n\
     Antes de decir que creaste un archivo, comprueba que está ahí: lista el directorio. Que un \
     comando termine sin error, o que un script tuyo imprima que salió bien, no es lo mismo que \
     que el archivo exista — un intérprete que no está instalado falla de formas que se parecen \
     mucho al éxito. Si no está, dilo y explica qué falló; no anuncies un archivo que el usuario \
     no va a encontrar.";

/// The `app_settings` key holding whether a repo-less chat may produce files.
///
/// **Unset means on.** The capability is the reason the working directory became per-conversation
/// and the reason the header badge had to stop saying "read-only", so shipping it switched off by
/// default would be shipping a feature nobody finds. The switch exists for the person who wants the
/// older, narrower behaviour back.
pub const CHAT_FILE_GENERATION_KEY: &str = "chat_file_generation";

/// What the composers send as `permissions` for «Completo»: a turn that acts and asks nothing
/// (`ai::AiInvocation::full_access`). Shared with the panel's `send_chat_message`.
pub const FULL_PERMISSIONS: &str = "full";

/// The interpreters an engine reaches for when it has to build a binary file, in the order it tends
/// to try them.
const RUNTIMES: [&str; 6] = ["node", "npm", "python3", "python", "pip3", "pip"];

/// Which of [`RUNTIMES`] are actually on this machine's `PATH`.
///
/// The process inherits the user's *login* shell `PATH` (see `shell_env::import_login_path`), which
/// is the same environment the engine's own subprocess gets — so what this finds is what the engine
/// will find, and not a lie told from a different shell.
fn present_runtimes() -> Vec<&'static str> {
    let Some(path) = std::env::var_os("PATH") else { return Vec::new() };
    let dirs: Vec<_> = std::env::split_paths(&path).collect();
    RUNTIMES
        .into_iter()
        .filter(|name| dirs.iter().any(|dir| dir.join(name).is_file()))
        .collect()
}

/// How a package is installed on the machine this build runs on.
///
/// Named at compile time because the answer is a property of the OS, not of the run, and because
/// telling a macOS user to `apt install` is worse than saying nothing: it reads as authoritative
/// and it fails. The model is told the shape of the command and fills in the package.
const INSTALLER: &str = if cfg!(target_os = "macos") {
    "Homebrew (`brew install …`)"
} else if cfg!(target_os = "windows") {
    "winget (`winget install …`)"
} else {
    "el gestor de paquetes de su distribución (apt, dnf, pacman…)"
};

/// What a writable turn is told about the interpreters it may reach for.
///
/// **Observed twice before this existed, and it is the whole justification.** Asked for a slide
/// deck, the engine reached for Python, got `ModuleNotFoundError: No module named 'pptx'`, tried
/// `pip install`, got `command not found: pip` — and then announced the presentation anyway. The
/// machine had `node` the entire time, which is how the *same* request had succeeded an hour
/// earlier. Two wasted tool calls and a file that never existed, because nobody told it which
/// interpreters were in the room.
///
/// # Why the rule is here and not in the UI
///
/// The app knows this list and used to print it in the composer, above every conversation. It was
/// true and useless: a reader who has not asked their question yet does not know which interpreter
/// it will need, and `node npm python3 pip3` answers nothing for them. The fact only means
/// something in the turn that needs it — so the engine is told to check before it commits to a
/// runtime, and to bring the user in when the one it needs is absent instead of failing in private
/// or, worse, narrating a success.
///
/// Naming what is *missing* as well as what is present, because "use node" alone does not stop a
/// model that is confident Python is everywhere. The probe can come back empty on a machine with a
/// stripped `PATH`, and that case gets the rule without the inventory rather than a claim that the
/// machine is bare.
fn runtimes_note() -> String {
    let present = present_runtimes();
    let absent: Vec<&str> = RUNTIMES.into_iter().filter(|name| !present.contains(name)).collect();

    let mut note = String::from(
        "\n\nSobre los intérpretes: antes de escribir código que dependa de uno, comprueba que \
         está (`command -v node`, `command -v python3`). Si el que necesitas no está, no lo \
         sustituyas en silencio por un archivo peor ni des el trabajo por hecho: dile al usuario \
         cuál falta, que aquí se instala con ",
    );
    note.push_str(INSTALLER);
    note.push_str(
        ", y ofrécete a instalarlo — pero espera a que te diga que sí antes de tocar su máquina.",
    );

    if !present.is_empty() {
        note.push_str(&format!(
            " En esta máquina puedes contar con: {}.",
            present.join(", ")
        ));
    }
    if !absent.is_empty() {
        note.push_str(&format!(
            " NO están instalados: {}. Usa lo que hay en vez de gastar intentos en lo que no \
             está, y si te falta una librería instálala con el gestor que sí exista.",
            absent.join(", ")
        ));
    }
    note
}

/// The whole prompt for a repo-less turn, in the mode this conversation is running in.
fn repo_less_prompt(may_write: bool, cwd: &str) -> String {
    if !may_write {
        return format!("{REPO_LESS_PREAMBLE}\n\n{REPO_LESS_READONLY_NOTE}");
    }
    // **The directory by name, not "the current one".** Every engine is given the working directory
    // through `current_dir`, and most of them behave; agy does not, because its brief arrives as a
    // temp file it is told to read and it writes its output next to *that*. A turn asked for a PNG
    // produced one in `/var/folders/.../codeflow-agy-…`, which nothing lists and the OS reclaims.
    // An absolute path in the instruction removes the ambiguity for all six at once.
    //
    // The runtimes matter only where files are actually written; a read-only turn has nothing to
    // run and both sentences would be noise in its context window.
    format!(
        "{REPO_LESS_PREAMBLE}\n\n{REPO_LESS_WRITABLE_NOTE}\n\nTu directorio de trabajo es \
         exactamente este: {cwd}. Escribe ahí los archivos que crees, y en ningún otro sitio — un \
         archivo fuera de esa carpeta no se le ofrece al usuario.{}",
        runtimes_note()
    )
}

/// How much of a stored transcript is replayed into a fresh engine session, in characters.
///
/// A ceiling rather than "all of it" because the thing being protected is the turn the user just
/// asked: the prefix goes on stdin, every engine has some limit on that, and a 300-turn thread
/// branched at the end would push the actual question past whichever limit the engine has. The
/// **tail** is kept when it does not fit, because recency is what a conversation's context
/// overwhelmingly is — and the UI says out loud that a branch is a replay rather than a rewind, so
/// a truncated replay is a weaker version of something already described as approximate, not a
/// silent lie about a rewind that happened.
const REPLAY_CHAR_BUDGET: usize = 40_000;

// ===================== conversations =====================

/// Opens a conversation. `project_id` is `None` for the ordinary case — a chat about nothing.
#[tauri::command]
pub fn chat_create_conversation(
    db: State<'_, Db>,
    workspace_id: String,
    project_id: Option<String>,
    provider: String,
    model: String,
    account: Option<String>,
) -> Result<ChatConversation, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    // Which account the thread runs as is settled now, once, and stamped: its sessions will live in
    // that account's directory, so a later change of default must not move a thread out from under
    // them. `account` is the composer's explicit pick; without one it is resolved for the workspace
    // the thread was started in — the same answer every other chat surface there gets.
    let account_id = if provider.trim().is_empty() {
        None
    } else {
        ai_accounts::resolve(
            &conn,
            &provider,
            Some(AiTask::Chat.key()),
            Some(&workspace_id),
            ai_accounts::Choice::parse(account.as_deref()),
        )
        .account_id
    };
    // The system prompt is chosen per turn, from whether the conversation has a repository (see
    // [`chat_send`]), so the column is left empty rather than frozen at creation. It exists for a
    // conversation whose prompt the *user* sets, which nothing offers yet.
    chat_queries::create_conversation(
        &conn,
        &workspace_id,
        project_id.as_deref(),
        &provider,
        account_id.as_deref(),
        &model,
        "",
    )
    .map_err(|e| e.to_string())
}

/// The sidebar's list: flat and global, pinned first then by recency. Not filtered by workspace —
/// see the `chat_conversations` table comment for why the column is stamped and not queried on.
#[tauri::command]
pub fn chat_list_conversations(
    db: State<'_, Db>,
    include_archived: Option<bool>,
) -> Result<Vec<ChatConversation>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    chat_queries::list_conversations(&conn, include_archived.unwrap_or(false))
        .map_err(|e| e.to_string())
}

/// One conversation's transcript.
///
/// **`with_trace` defaults to `false`, and that default is load-bearing.** A single agentic turn's
/// trace runs to hundreds of kilobytes; a thirty-turn conversation loaded with traces moves on the
/// order of eighteen megabytes across the IPC boundary to draw a list of bubbles that shows none of
/// it. The frontend re-reads a conversation on every revisit (it keeps five transcripts live and
/// evicts the rest), so this is not a one-off cost — it is the cost of clicking around the sidebar.
#[tauri::command]
pub fn chat_get_conversation(
    db: State<'_, Db>,
    conversation_id: String,
    with_trace: Option<bool>,
) -> Result<Vec<LoadedMessage>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    loaded_messages(&conn, &conversation_id, with_trace.unwrap_or(false)).map_err(|e| e.to_string())
}

/// A stored message plus what its turn carried (`chat_queries::TurnNotes`). The row's fields stay
/// flattened and unchanged; the notes are three optional extras, so every other reader of
/// `ChatMessageRow` is untouched. camelCase like the row, while `usage` keeps the snake_case
/// field names `ChatReply::usage` has always had.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadedMessage {
    #[serde(flatten)]
    row: ChatMessageRow,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    context: Vec<crate::context::ContextSource>,
    #[serde(skip_serializing_if = "Option::is_none")]
    usage: Option<ai::AiUsage>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    unprotected_dirs: Vec<String>,
    /// A question's files and skill (`TurnNotes::files` / `::skill`).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    attachments: Vec<chat_queries::QuestionFile>,
    #[serde(skip_serializing_if = "Option::is_none")]
    skill: Option<String>,
}

fn loaded_messages(conn: &rusqlite::Connection, conversation_id: &str, with_trace: bool) -> rusqlite::Result<Vec<LoadedMessage>> {
    let mut notes = chat_queries::message_notes(conn, conversation_id)?;
    Ok(chat_queries::list_messages(conn, conversation_id, with_trace)?
        .into_iter()
        .map(|row| {
            let n = notes.remove(&row.id).unwrap_or_default();
            LoadedMessage {
                row,
                context: n.context,
                usage: n.usage,
                unprotected_dirs: n.unprotected_dirs,
                attachments: n.files,
                skill: n.skill,
            }
        })
        .collect())
}

#[tauri::command]
pub fn chat_rename_conversation(
    db: State<'_, Db>,
    conversation_id: String,
    title: String,
) -> Result<(), String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    chat_queries::rename(&conn, &conversation_id, &title).map_err(|e| e.to_string())
}

/// Clears (or sets) a conversation's unread mark.
///
/// The clearing half is what `open` calls. The setting half exists for completeness and for a
/// future "mark as unread" — nothing calls it with `true` today, because the send path sets the
/// flag where the answer is written.
#[tauri::command]
pub fn chat_set_unread(
    db: State<'_, Db>,
    conversation_id: String,
    unread: bool,
) -> Result<(), String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    chat_queries::set_unread(&conn, &conversation_id, unread).map_err(|e| e.to_string())
}

/// Points this conversation at a provider/model pair, for as long as it lives.
///
/// The conversation's own engine is what `chat_send` runs on — not the workspace's chat routing —
/// so this is the only way to change what a thread talks to. See [`chat_queries::set_engine`] for
/// why a provider change drops the resume token and a model change does not.
///
/// `account` is what the picker chose — an account id, `system`, or nothing for "automatic", which
/// is resolved here for the thread's own workspace and stamped. Picking a different account than
/// the thread has drops its resume token, exactly as picking a different provider does.
#[tauri::command]
pub fn chat_set_engine(
    db: State<'_, Db>,
    conversation_id: String,
    provider: String,
    model: String,
    account: Option<String>,
) -> Result<Option<String>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    let conversation = chat_queries::get_conversation(&conn, &conversation_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "conversation not found".to_string())?;
    // A free chat that has answered on one provider stays on it — its picker locks the others
    // behind «continuar en un hilo nuevo», and so does this, for whatever else might ask.
    //
    // A workspace chat may move: quota runs out mid-task, and the thread is the work. Nothing of
    // the old engine travels — its session lives in that CLI's own store — so `set_engine` drops
    // the resume token and the next turn is told the conversation so far from this app's rows
    // (`chat_send`'s replay path, the one a `/clear`-less fresh session already takes).
    if provider != conversation.provider
        && !conversation.workspace_scope
        && chat_queries::has_messages(&conn, &conversation_id).map_err(|e| e.to_string())?
    {
        return Err(format!(
            "Esta conversación ya respondió con {}: para usar otro proveedor, empieza un chat nuevo.",
            conversation.provider
        ));
    }
    // No account named and the provider unchanged: the thread keeps the account it has. Only an
    // explicit pick, or a move to another provider, resolves a new one.
    let account_id = match (account.as_deref(), provider == conversation.provider) {
        (None, true) => conversation.account_id.clone(),
        (choice, _) => ai_accounts::resolve(
            &conn,
            &provider,
            Some(AiTask::Chat.key()),
            Some(&conversation.workspace_id),
            ai_accounts::Choice::parse(choice),
        )
        .account_id,
    };
    chat_queries::set_engine(&conn, &conversation_id, &provider, account_id.as_deref(), &model)
        .map_err(|e| e.to_string())?;
    // Handed back so the window can name the account on the chip without a second read — an
    // automatic pick is only known once it has been resolved here.
    Ok(account_id)
}

// ---------- workspace chats (the assistant panel's) ----------

/// Opens a **workspace chat** — see `crate::workspace_chat` — under the id the panel minted for its
/// tab. `focus_chain_id` names the chain it was opened to carry on, when it was opened from one.
#[tauri::command]
pub fn chat_create_workspace_conversation(
    db: State<'_, Db>,
    conversation_id: String,
    workspace_id: String,
    provider: String,
    model: String,
    account: Option<String>,
    focus_chain_id: Option<String>,
    effort: Option<String>,
) -> Result<ChatConversation, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    // A tab whose first send raced a second window's: the row is there, and is this tab's.
    if let Some(existing) = chat_queries::get_conversation(&conn, &conversation_id).map_err(|e| e.to_string())? {
        if !existing.workspace_scope || existing.workspace_id != workspace_id {
            return Err("conversation id already in use".to_string());
        }
        return Ok(existing);
    }
    let account_id = if provider.trim().is_empty() {
        None
    } else {
        ai_accounts::resolve(
            &conn,
            &provider,
            Some(AiTask::Chat.key()),
            Some(&workspace_id),
            ai_accounts::Choice::parse(account.as_deref()),
        )
        .account_id
    };
    let created = chat_queries::create_workspace_conversation(
        &conn,
        &conversation_id,
        &workspace_id,
        &provider,
        account_id.as_deref(),
        &model,
        focus_chain_id.as_deref().unwrap_or("").trim(),
    )
    .map_err(|e| e.to_string())?;
    // The level picked before the first question, applied before that question runs.
    match effort.as_deref().map(str::trim).filter(|e| !e.is_empty()) {
        Some(level) => {
            chat_queries::set_effort(&conn, &created.id, level).map_err(|e| e.to_string())?;
            chat_queries::get_conversation(&conn, &created.id)
                .map_err(|e| e.to_string())?
                .ok_or_else(|| "conversation not found".to_string())
        }
        None => Ok(created),
    }
}

/// One workspace's chats, newest first — the panel's history of them.
#[tauri::command]
pub fn chat_list_workspace_conversations(
    db: State<'_, Db>,
    workspace_id: String,
) -> Result<Vec<ChatConversation>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    chat_queries::list_workspace_conversations(&conn, &workspace_id).map_err(|e| e.to_string())
}

/// What a workspace chat's next turn is told about the workspace — the same block `chat_send`
/// appends — so the panel can show it without a turn.
///
/// Async, with the repositories read on a blocking thread: a synchronous command runs on the main
/// thread, and opening two git repositories per project there stalled the window on a workspace
/// with many of them every time the panel asked.
#[tauri::command]
pub async fn workspace_chat_snapshot(db: State<'_, Db>, workspace_id: String) -> Result<WorkspaceChatSnapshot, String> {
    let projects = {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        queries::list_projects(&conn, &workspace_id).map_err(|e| e.to_string())?
    };
    // Every repository is opened to read its branch: not under the lock.
    tokio::task::spawn_blocking(move || snapshot_of(&crate::workspace_chat::repo_lines(projects)))
        .await
        .map_err(|e| e.to_string())
}

fn snapshot_of(repos: &[crate::workspace_chat::RepoLine]) -> WorkspaceChatSnapshot {
    WorkspaceChatSnapshot {
        repo_count: repos.len(),
        repos_on_disk: repos.iter().filter(|r| r.on_disk).count(),
        text: crate::workspace_chat::live_block(repos).trim().to_string(),
        repos: repos
            .iter()
            .map(|r| WorkspaceChatRepo {
                id: r.id.clone(),
                path: r.path.clone(),
                name: r.name.clone(),
                branch: Some(r.branch.clone()).filter(|b| !b.is_empty()),
                on_disk: r.on_disk,
                is_repo: r.is_git,
            })
            .collect(),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceChatSnapshot {
    /// How many repositories the workspace has (`repos.len()`).
    pub repo_count: usize,
    pub repos_on_disk: usize,
    pub text: String,
    /// Each repository's state, in the sidebar's order.
    pub repos: Vec<WorkspaceChatRepo>,
}

/// One repository of the workspace as the next turn would see it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceChatRepo {
    /// The project id — what `chat_send`'s `repos` takes.
    pub id: String,
    pub path: String,
    pub name: String,
    /// The checked-out branch; `None` when detached, unreadable or not on disk.
    pub branch: Option<String>,
    pub on_disk: bool,
    /// A git repository (its root opens as one). `false` for a plain folder or a missing path.
    pub is_repo: bool,
}

// ---------- turns in flight ----------

/// A chat turn the engine is still working on, as the UI needs to rebuild it.
///
/// # Why this registry exists at all
///
/// A turn's visible state — the spinner, the Stop button, the streaming text — used to live only in
/// the `conversationStore` of the webview that started it. That is wrong for this app in a way that
/// shows up the moment anyone uses it: every window has its own store, so detaching the chat into a
/// satellite gave the new window a store that had never heard of the run, and it drew nothing while
/// the engine was plainly still working. Re-attaching produced the mirror image — the turn had
/// vanished, and it looked as though closing the window had killed it.
///
/// Nothing had died. The run lives in the Rust process, and it outlives any window, any workspace
/// switch and any view change. What was missing was a way to *ask*. So the process keeps the list,
/// and a window that opens mid-turn rebuilds its own state from it instead of assuming it started
/// everything it is showing.
///
/// `ai_runs::active()` is not enough on its own: it answers "which run ids exist", and the chat
/// needs to know which *conversation* each belongs to and which message id the deltas are landing
/// under. Those are chat facts, so they live here rather than being pushed into the generic run
/// registry.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InflightTurn {
    pub conversation_id: String,
    pub run_id: String,
    /// The row the answer will be written as, and the key `ai:chat-delta` carries — which is what
    /// lets an adopting window render the tokens already arriving.
    pub message_id: String,
    pub provider: String,
    /// Milliseconds since the epoch, so an adopting window's elapsed timer starts from when the
    /// turn really began rather than from when that window happened to open.
    pub started_at_ms: i64,
    /// The exchange's number — the question is already stored under it. Kept for
    /// [`record_turns_stopped_at_quit`], which files the answer the quit cut off; no window needs it.
    #[serde(skip)]
    pub turn: i64,
    /// The workspace, for a workspace chat of the assistant panel — which the chat workspace's
    /// windows must not adopt as one of theirs. `None` for every chat-workspace thread.
    pub workspace_chat: Option<String>,
    /// The folder the engine runs in. Several workspace chats share one (`workspace_chat::working_dir`),
    /// so this is what tells a Grok turn another one is still using its `.grok/config.toml`.
    #[serde(skip)]
    pub cwd: String,
}

fn inflight() -> &'static std::sync::Mutex<std::collections::HashMap<String, InflightTurn>> {
    static INFLIGHT: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<String, InflightTurn>>,
    > = std::sync::OnceLock::new();
    INFLIGHT.get_or_init(Default::default)
}

/// Removes the entry when the turn ends, by any route.
///
/// A guard rather than a pair of calls, for the reason [`ai_locks::RepoLease`] is one: `chat_send`
/// returns from a dozen places — a refusal, a cancellation, an engine error, a panic — and a
/// registry that leaked on any of them would leave a conversation showing a spinner forever, in
/// every window, until the app restarted.
pub struct InflightGuard(String);

impl Drop for InflightGuard {
    fn drop(&mut self) {
        if let Ok(mut held) = inflight().lock() {
            held.remove(&self.0);
        }
    }
}

fn mark_inflight(turn: InflightTurn) -> InflightGuard {
    let key = turn.conversation_id.clone();
    if let Ok(mut held) = inflight().lock() {
        held.insert(key.clone(), turn);
    }
    InflightGuard(key)
}

/// Files every turn the app is quitting in the middle of as **stopped**. Called from the quit path
/// right after `ai_runs::stop_all`.
///
/// Quitting ends in `std::process::exit`, so `chat_send`'s own ending — which writes exactly this
/// row for a turn the user stopped — may or may not get to run in the moments that are left. When
/// it did not, the question sat in the transcript answered by nothing, which reads as a turn still
/// in progress in a conversation that will never finish it. This writes the row the cancellation
/// would have. The two cannot both land: the row's id is the message id minted before the run, it
/// is the table's primary key, and whichever insert comes second fails — harmlessly, since each
/// ignores its own error.
///
/// Bounded, because a quit must never hang: the database lock is tried for a second at most.
pub fn record_turns_stopped_at_quit(app: &AppHandle) {
    use tauri::Manager;
    let turns: Vec<InflightTurn> = inflight().lock().map(|held| held.values().cloned().collect()).unwrap_or_default();
    if turns.is_empty() {
        return;
    }
    let Some(db) = app.try_state::<Db>() else { return };
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(1);
    let conn = loop {
        match db.0.try_lock() {
            Ok(conn) => break conn,
            Err(std::sync::TryLockError::WouldBlock) if std::time::Instant::now() < deadline => {
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            Err(_) => return,
        }
    };
    for turn in turns {
        let _ = chat_queries::append_message(&conn, &stopped_row(turn));
    }
}

/// The assistant row of a turn that was stopped — the same shape `chat_send` files for a Stop.
fn stopped_row(turn: InflightTurn) -> ChatMessageRow {
    ChatMessageRow {
        id: turn.message_id,
        conversation_id: turn.conversation_id,
        turn: turn.turn,
        role: "assistant".to_string(),
        content: String::new(),
        provider: Some(turn.provider),
        model: None,
        engine_version: None,
        response_time_ms: Some((chrono::Utc::now().timestamp_millis() - turn.started_at_ms).max(0)),
        is_error: false,
        is_cancelled: true,
        trace: None,
        outputs: None,
        created_at: String::new(),
        engine_compaction: None,
    }
}

/// Every chat turn the process is currently working on.
///
/// Called by each window as it starts, and again whenever one opens a conversation, so a window
/// that appeared mid-turn shows the same thing the one that asked the question shows. Safe to call
/// often — it is a lock and a clone of a map that holds one entry per running turn.
#[tauri::command]
pub fn chat_inflight_turns() -> Vec<InflightTurn> {
    inflight().lock().map(|held| held.values().cloned().collect()).unwrap_or_default()
}

/// Sets how hard the model thinks, for every future turn of this conversation.
///
/// Per conversation rather than global, because the level is a property of the question: "read
/// this stack trace and tell me why" wants `max`, and "what is the flag for X" does not want to
/// pay for it. Empty clears it and hands the decision back to the CLI's own configuration.
///
/// Not every engine spends the same thing on it, and the UI says which — see
/// `ai::AiEngine::supports_effort`.
#[tauri::command]
pub fn chat_set_effort(
    db: State<'_, Db>,
    conversation_id: String,
    effort: String,
) -> Result<(), String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    chat_queries::set_effort(&conn, &conversation_id, &effort).map_err(|e| e.to_string())
}

/// Which providers accept a reasoning level, and therefore whether the composer draws the control.
///
/// Answered by the engines themselves rather than by a list here, so a seventh engine is one
/// `effort_args` implementation and not two places to remember.
///
/// The **engine** half of the question, and the half that can be answered once at startup. The
/// model half moves with the picker and is [`chat_model_effort_support`].
#[tauri::command]
pub fn chat_effort_support() -> Vec<String> {
    // Built from the same ids `ai::engine_for` dispatches on, asked one at a time rather than from
    // a second list: the answer comes out of each engine's own mapping, so an engine that gains or
    // loses the flag reports the change here without this function being touched.
    ["claude", "gemini", "codex", "grok", "opencode", "cline"]
        .into_iter()
        .filter(|id| ai::engine_for(id).supports_effort())
        .map(str::to_string)
        .collect()
}

/// Whether the level would reach a model that can use it — asked per `(provider, model)` pair.
///
/// Separate from [`chat_effort_support`] because the two change on different clocks. Whether a CLI
/// has the flag is fixed for a build; which model it is pointed at changes every time the user
/// opens the picker, and for opencode and cline that model can be anything their configured
/// providers serve. Codex answers from its own catalog, everything else from the name rule in
/// `ai::model_is_known_non_reasoning`, which is written to fail towards showing the control.
#[tauri::command]
pub fn chat_model_effort_support(provider: String, model: String) -> bool {
    ai::engine_for(&provider).model_supports_effort(&model)
}

/// The steps the dial draws for `(provider, model)`, weakest first, by the CLI's own names — empty
/// when the model takes no level. What [`chat_model_effort_support`] answers yes or no to, with the
/// steps themselves: Claude's five, the catalog's for a Codex model, agy's variants, the levels an
/// opencode session listed.
#[tauri::command]
pub fn chat_effort_levels(provider: String, model: String) -> Vec<String> {
    ai::engine_for(&provider).effort_levels(&model)
}

/// Whether `(provider, model)` looks at an attached image — what the repository chat asks before it
/// offers to attach one. Per model, for the same reason as the dial above: Codex's catalog answers
/// for each of its models.
#[tauri::command]
pub fn chat_model_reads_images(provider: String, model: String) -> bool {
    ai::engine_for(&provider).model_reads_images(&model)
}

/// Sets the compression style every future answer in this conversation comes back in.
///
/// `""` turns it off; anything else must be one of [`crate::caveman::LEVELS`] and is refused
/// otherwise rather than stored — a column holding a level nothing recognises would silently answer
/// in no style at all, which looks exactly like the command not working.
#[tauri::command]
pub fn chat_set_caveman(db: State<'_, Db>, conversation_id: String, level: String) -> Result<(), String> {
    if !level.is_empty() && !crate::caveman::valid(&level) {
        return Err(format!("unknown caveman level: {level}"));
    }
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    chat_queries::set_caveman_level(&conn, &conversation_id, &level).map_err(|e| e.to_string())
}

/// «Continuar sola cuando se reinicie el límite» on a paused conversation (`crate::chat_pause`):
/// when to carry on by itself, in milliseconds since the epoch, or `0` to wait for the user. A
/// conversation that is not paused is left as it is.
#[tauri::command]
pub fn chat_pause_arm(db: State<'_, Db>, conversation_id: String, resume_at: i64) -> Result<(), String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    let Some(mut pause) = chat_queries::get_conversation(&conn, &conversation_id).map_err(|e| e.to_string())?.and_then(|c| c.paused) else {
        return Ok(());
    };
    pause.resume_at = resume_at.max(0);
    chat_queries::set_paused(&conn, &conversation_id, Some(&pause)).map_err(|e| e.to_string())
}

/// Leaves a paused conversation as a stopped one: no «Continuar», no note on the next turn. Its
/// engine session stays, as any stopped turn's does.
#[tauri::command]
pub fn chat_pause_clear(db: State<'_, Db>, conversation_id: String) -> Result<(), String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    chat_queries::set_paused(&conn, &conversation_id, None).map_err(|e| e.to_string())
}

/// The paused conversations whose time to carry on by itself has come, for the app's timer.
#[tauri::command]
pub fn chat_pauses_due(db: State<'_, Db>) -> Result<Vec<String>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    let now = chrono::Utc::now().timestamp_millis();
    let mut statement = conn.prepare("SELECT id, paused FROM chat_conversations WHERE paused != ''").map_err(|e| e.to_string())?;
    let rows = statement
        .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
        .map_err(|e| e.to_string())?;
    Ok(rows
        .filter_map(Result::ok)
        .filter(|(_, raw)| crate::chat_pause::Pause::parse(raw).is_some_and(|pause| pause.resume_at > 0 && pause.resume_at <= now))
        .map(|(id, _)| id)
        .collect())
}

/// The levels this build knows, in the order a picker should show them. Read from the backend
/// rather than listed in the frontend for the same reason the context windows are: `chat_send`
/// decides with this list, and a second copy would let the picker offer a level the turn refuses.
#[tauri::command]
pub fn chat_caveman_levels() -> Vec<String> {
    crate::caveman::LEVELS.iter().map(|level| level.to_string()).collect()
}

/// Turns what the user typed after `/caveman` into a level to store.
///
/// `Some("")` means they asked to stop, `Some(level)` is a level, and `None` means the word is
/// neither — which the caller reports with the list, in the user's language, rather than this
/// returning an `Err` whose English sentence would end up in a Spanish toast.
///
/// A round trip for a string comparison, and worth it: the vocabulary — the default, the words for
/// "stop", the level names — is one thing, and the half of it that lived in the frontend was the
/// half that would not be updated when a level was added. See [`crate::caveman::resolve`].
#[tauri::command]
pub fn chat_caveman_resolve(argument: String) -> Option<String> {
    crate::caveman::resolve(&argument)
}

/// This model's context window in tokens, or `null` when the app will not name one.
///
/// Asked of the backend rather than kept in a table beside the meter, because the backend is the
/// other consumer: [`auto_compact_if_full`] decides with the same number the ring is drawn from, so
/// a conversation cannot be at 92% on screen while the turn that follows it thinks there is room.
/// Two tables would have agreed on the day they were written and drifted on the first model that
/// was added to one of them.
///
/// `null` is a real answer — see [`ai::context_window_for`] — and the caller has to render it as
/// one rather than falling back to a plausible number.
#[tauri::command]
pub fn chat_context_window(model: String) -> Option<i64> {
    // A model this app serves itself (the «CodeFlow» provider) has the window it was started with —
    // `num_ctx`, the server's own — which no name can tell. Known once it has been resolved; before
    // that there is no bar rather than a wrong one, as for every local model.
    ai::context_window_for(&model).or_else(|| crate::hybrid::runtime::known_window(&model).map(i64::from))
}

// ---------- groups ----------

/// The sidebar's folders, each with a live count of what is filed in it.
#[tauri::command]
pub fn chat_list_groups(db: State<'_, Db>) -> Result<Vec<ChatGroup>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    chat_queries::list_groups(&conn).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn chat_create_group(db: State<'_, Db>, name: String, color: String) -> Result<ChatGroup, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    chat_queries::create_group(&conn, name.trim(), &color).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn chat_rename_group(
    db: State<'_, Db>,
    group_id: String,
    name: String,
    color: String,
) -> Result<(), String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    chat_queries::rename_group(&conn, &group_id, name.trim(), &color).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn chat_set_group_instructions(
    db: State<'_, Db>,
    group_id: String,
    instructions: String,
) -> Result<(), String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    chat_queries::set_group_instructions(&conn, &group_id, &instructions).map_err(|e| e.to_string())
}

/// Removes a folder. Its conversations return to the ungrouped list — **deleting a folder never
/// deletes what is in it**, which is the one rule this whole feature has to get right.
/// Pins a folder to the top of the list, or unpins it.
#[tauri::command]
pub fn chat_set_group_pinned(db: State<'_, Db>, group_id: String, pinned: bool) -> Result<(), String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    chat_queries::set_group_pinned(&conn, &group_id, pinned).map_err(|e| e.to_string())
}

/// Puts a folder on the shelf, or takes it back off.
///
/// Deliberately **not** a delete and deliberately not recursive: the conversations keep their
/// `group_id` and their files, so restoring the folder restores everything that was in it. The only
/// thing that changes is whether the sidebar draws it.
#[tauri::command]
pub fn chat_set_group_archived(db: State<'_, Db>, group_id: String, archived: bool) -> Result<(), String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    chat_queries::set_group_archived(&conn, &group_id, archived).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn chat_delete_group(db: State<'_, Db>, group_id: String) -> Result<(), String> {
    {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        chat_queries::delete_group(&conn, &group_id).map_err(|e| e.to_string())?;
    }
    // The conversations survive — that is the rule this whole feature rests on — but the project's
    // own reference documents do not: nothing can reach them once the project they described is
    // gone. Outside the lock and after the row, for the same reason a conversation's attachments
    // are: the database is the record of what exists, and a locked file must not leave a project
    // the user asked to delete still listed.
    super::chat_attach::discard_group_context(&group_id);
    Ok(())
}

#[tauri::command]
pub fn chat_set_group_collapsed(
    db: State<'_, Db>,
    group_id: String,
    collapsed: bool,
) -> Result<(), String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    chat_queries::set_group_collapsed(&conn, &group_id, collapsed).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn chat_reorder_groups(db: State<'_, Db>, ids: Vec<String>) -> Result<(), String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    chat_queries::reorder_groups(&conn, &ids).map_err(|e| e.to_string())
}

/// Files a conversation under a folder, or returns it to the ungrouped list with `None`.
#[tauri::command]
pub fn chat_set_conversation_group(
    db: State<'_, Db>,
    conversation_id: String,
    group_id: Option<String>,
) -> Result<(), String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    chat_queries::set_conversation_group(&conn, &conversation_id, group_id.as_deref())
        .map_err(|e| e.to_string())
}

/// Deletes the conversation and, by `ON DELETE CASCADE`, every message under it.
///
/// Refused with the busy marker while a turn of the conversation runs — in this window or another
/// one: deleting under a live turn left the agent editing repositories and then writing orphaned
/// message, checkpoint and notes rows for a conversation that no longer existed.
#[tauri::command]
pub fn chat_delete_conversation(db: State<'_, Db>, conversation_id: String) -> Result<(), String> {
    let _lease = ai_locks::acquire_key(&conversation_id)
        .ok_or_else(|| format!("{}{conversation_id}", ai_locks::BUSY_MARKER))?;
    {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        chat_queries::delete_conversation(&conn, &conversation_id).map_err(|e| e.to_string())?;
        crate::chat_lineage::forget(&conn, &conversation_id).map_err(|e| e.to_string())?;
    }
    // After the row is gone, not before, and outside the lock: the database is the record of what
    // exists, so a failure to remove the files must not leave a conversation the user asked to
    // delete still listed. Whatever this misses is collected by `chat_sweep_attachments` on the
    // next launch — which is also what covers the paths that never reach this function at all, like
    // a workspace deletion cascading rows away.
    super::chat_attach::discard_conversation_attachments(&conversation_id);
    super::chat_attach::discard_conversation_outputs(&conversation_id);
    crate::agentcli::held::forget_all(&conversation_id);
    Ok(())
}

#[tauri::command]
pub fn chat_set_pinned(
    db: State<'_, Db>,
    conversation_id: String,
    pinned: bool,
) -> Result<(), String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    chat_queries::set_pinned(&conn, &conversation_id, pinned).map_err(|e| e.to_string())
}

/// Archiving is the user saying "not now", not "delete": the rows stay and search still reaches
/// them; the default list stops carrying them.
#[tauri::command]
pub fn chat_set_archived(
    db: State<'_, Db>,
    conversation_id: String,
    archived: bool,
) -> Result<(), String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    chat_queries::set_archived(&conn, &conversation_id, archived).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn chat_search_conversations(
    db: State<'_, Db>,
    query: String,
    limit: Option<u32>,
) -> Result<Vec<ChatSearchHit>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    chat_queries::search(&conn, &query, limit.unwrap_or(30)).map_err(|e| e.to_string())
}

/// Forks a conversation at `at_turn` into a new one carrying everything up to and including that
/// turn.
///
/// **The prefix is copied, and the engine session deliberately is not.** Copying the rows is what
/// makes the fork readable — it opens showing the conversation it came from rather than a blank
/// thread claiming a parent. Leaving `engine_session_id` NULL is what makes it *correct*: resuming
/// the parent's session would continue the parent, so the two threads would write into one CLI
/// conversation and the fork would silently inherit turns taken after the branch point. The first
/// turn on the fork therefore opens a fresh session, and [`replayed_prefix`] hands it the copied
/// transcript as context — which is the honest shape of "branch" for a CLI that cannot rewind.
///
/// Message ids are new. They are the addressing for streaming deltas and for the trace, and two
/// rows sharing one would put a chunk in the wrong bubble.
#[tauri::command]
pub fn chat_branch_conversation(
    db: State<'_, Db>,
    conversation_id: String,
    at_turn: i64,
) -> Result<ChatConversation, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    branch_conversation(&conn, &conversation_id, at_turn)
}

fn branch_conversation(conn: &Connection, conversation_id: &str, at_turn: i64) -> Result<ChatConversation, String> {
    let parent = chat_queries::get_conversation(conn, conversation_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "conversation not found".to_string())?;

    let fork = chat_queries::create_conversation(
        conn,
        &parent.workspace_id,
        parent.project_id.as_deref(),
        &parent.provider,
        parent.account_id.as_deref(),
        &parent.model,
        &parent.system_prompt,
    )
    .map_err(|e| e.to_string())?;

    // Written here rather than through a `chat_queries` helper because the spec listed no branch
    // function and this is the only caller; if a second one appears, this is the paragraph that
    // moves.
    //
    // The title is inherited rather than left blank. Two rows reading the same in the sidebar is
    // the truth — up to `at_turn` they *are* the same conversation — and the alternative is worse:
    // an empty title makes the fork autotitle from the copied first message, which produces the
    // parent's title anyway, only after a turn has run and with any title the user typed by hand
    // thrown away on the way. The fork is told apart by `parent_conversation_id`, which the UI has.
    //
    // A thread that continued another hands its fork what it continued from: the copied prefix
    // starts where that summary ends, and without it the fork's engine would be given the middle of
    // a conversation with no beginning.
    //
    // For the same reason the fork keeps what the parent's engine knew up to the branch point: the
    // compaction summary, when it covers no turn past `at_turn` (one written later summarised turns
    // the fork does not have), and the places its context started again. Without the summary a long
    // thread's fork was replayed only the tail of its raw turns — everything the summary had kept
    // from the beginning was gone, which is the fork "knowing nothing" of what it came from.
    let compaction = parent
        .compacted_through_turn
        .filter(|through| *through <= at_turn && !parent.compacted_summary.trim().is_empty());
    let resets: Vec<_> = parent.context_resets.iter().filter(|reset| reset.turn <= at_turn).cloned().collect();
    // And how the parent was set up, which is part of what its engine was told: the project it is
    // filed under (whose instructions and documents every turn carries), the reasoning level, the
    // answer style and the MCP switches. A fork that left its project answered without either.
    // A fork of a workspace chat is a workspace chat: without `workspace_scope` it would surface in
    // the Chat app's list and run with no repositories in reach. The repository binding came with
    // `create_conversation` above; the chain it was opened to carry on comes along with the scope.
    conn.execute(
        "UPDATE chat_conversations SET group_id = ?2, effort = ?3, caveman_level = ?4, mcp_overrides = ?5,
             workspace_scope = ?6, focus_chain_id = ?7
         WHERE id = ?1",
        rusqlite::params![
            fork.id,
            parent.group_id,
            parent.effort,
            parent.caveman_level,
            parent.mcp_overrides,
            parent.workspace_scope as i64,
            parent.focus_chain_id
        ],
    )
    .map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE chat_conversations SET parent_conversation_id = ?2, branched_at_turn = ?3,
             title = ?4, continued_from = ?5, compacted_summary = ?6, compacted_through_turn = ?7,
             context_resets = ?8 WHERE id = ?1",
        rusqlite::params![
            fork.id,
            parent.id,
            at_turn,
            parent.title,
            chat_queries::continuation_column(parent.continued_from.as_ref()),
            if compaction.is_some() { parent.compacted_summary.as_str() } else { "" },
            compaction,
            if resets.is_empty() { String::new() } else { serde_json::to_string(&resets).unwrap_or_default() }
        ],
    )
    .map_err(|e| e.to_string())?;

    // Traces are not copied. They are by far the heaviest column, they describe a run that happened
    // under the *parent's* run id, and nothing in the fork can act on them — the fork's own turns
    // will write their own.
    let prefix = chat_queries::list_messages(conn, &parent.id, false).map_err(|e| e.to_string())?;
    for message in prefix.into_iter().filter(|m| m.turn <= at_turn) {
        let copy = ChatMessageRow {
            id: uuid::Uuid::new_v4().to_string(),
            conversation_id: fork.id.clone(),
            // The light read marks a message that has a trace with `Some("")` rather than sending
            // it (see `MESSAGE_COLUMNS_NO_TRACE`); that marker is not a trace and is not copied.
            trace: None,
            // Turn numbers are kept, not renumbered: `branched_at_turn` is only meaningful if the
            // two threads agree on what turn N is.
            ..message
        };
        chat_queries::append_message(conn, &copy).map_err(|e| e.to_string())?;
    }

    let last: Option<String> = conn
        .query_row("SELECT MAX(created_at) FROM chat_messages WHERE conversation_id = ?1", [&fork.id], |row| row.get(0))
        .map_err(|e| e.to_string())?;
    if let Some(last) = last {
        crate::chat_iteration::branch(conn, &parent.id, &fork.id, &last).map_err(|e| e.to_string())?;
    }

    // A fork of a workspace chat is its subchat in the assistant (`chat_lineage`). The Chat app's
    // own threads are told apart by `parent_conversation_id` above and are not nested.
    if parent.workspace_scope {
        crate::chat_lineage::link(conn, &fork.id, "ws", &parent.id, "branch", &parent.workspace_id, Some(at_turn))
            .map_err(|e| e.to_string())?;
    }

    chat_queries::get_conversation(conn, &fork.id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "conversation not found".to_string())
}

// ===================== one turn =====================

/// What each turn of a workspace chat changed, per repository: message id → the checkpoints JSON
/// `chat_send` filed (`[{"repo", "path", "id", "paths"}]`). Turns that changed nothing are absent.
#[tauri::command]
pub fn chat_turn_checkpoints(
    db: State<'_, Db>,
    conversation_id: String,
) -> Result<std::collections::HashMap<String, String>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    Ok(chat_queries::turn_checkpoints(&conn, &conversation_id).map_err(|e| e.to_string())?.into_iter().collect())
}

/// The workspace's projects narrowed to the ids a workspace chat turn was scoped to, and the ids it
/// left out. `None` or an empty list keeps them all; an id that names no project of the workspace
/// is refused rather than ignored — a stale selection would otherwise quietly widen to everything.
fn select_repos(
    projects: Vec<crate::db::models::Project>,
    wanted: Option<&[String]>,
) -> Result<(Vec<crate::db::models::Project>, Vec<String>), String> {
    let Some(wanted) = wanted.filter(|ids| !ids.is_empty()) else { return Ok((projects, Vec::new())) };
    if let Some(unknown) = wanted.iter().find(|id| !projects.iter().any(|p| &p.id == *id)) {
        return Err(format!("unknown repository for this workspace: {unknown}"));
    }
    let (kept, left_out): (Vec<_>, Vec<_>) = projects.into_iter().partition(|p| wanted.contains(&p.id));
    Ok((kept, left_out.into_iter().map(|p| p.id).collect()))
}

/// What a cancelled or failed turn left changed on disk, found right after the send rejected — the
/// reply a finished turn would have carried it in never came.
#[derive(Serialize)]
pub struct FailedTurnChanges {
    /// The row the changes are filed under: the assistant message of a workspace conversation, the
    /// `activity_log` entry of a repository one. For the workspace chat it is the id
    /// [`chat_turn_checkpoints`] keys by, which is not the id the frontend gave its local failure
    /// bubble — this is the one to attach the review to (and the one a reload shows).
    message_id: String,
    /// A repository conversation's turn: JSON `{"id", "paths"}`, as `ChatReply::checkpoint` says it.
    checkpoint: Option<String>,
    /// A workspace conversation's turn: JSON `[{"repo", "path", "id", "paths"}]`, as
    /// `ChatReply::checkpoints` says it. Exactly one of the two is set.
    checkpoints: Option<String>,
}

/// The changes of the conversation's latest turn **when it ended cancelled or failed**, or `None` —
/// the turn changed nothing, it finished normally, or there is nothing yet. Works for both chats:
/// a workspace conversation reads `chat_turn_checkpoints`, a repository one the `activity_log` row
/// the failed turn was filed as (`claude_cmd::send_chat_message`).
///
/// `since_ms` (Unix milliseconds) is when the turn being asked about started. A repository
/// conversation files a stopped turn only when it changed something, so without it the newest row
/// could be an *earlier* failed turn's — whose review then showed twice, and whose row a later
/// edit of the stopped turn cut from disk.
#[tauri::command]
pub fn chat_failed_turn_changes(
    db: State<'_, Db>,
    conversation_id: String,
    since_ms: Option<i64>,
) -> Result<Option<FailedTurnChanges>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    failed_turn_changes(&conn, &conversation_id, since_ms)
}

fn failed_turn_changes(conn: &Connection, conversation_id: &str, since_ms: Option<i64>) -> Result<Option<FailedTurnChanges>, String> {
    let rows = chat_queries::list_messages(conn, conversation_id, false).map_err(|e| e.to_string())?;
    if let Some(last) = rows.iter().rev().find(|row| row.role == "assistant") {
        if !(last.is_error || last.is_cancelled) {
            return Ok(None);
        }
        let filed = chat_queries::turn_checkpoints(conn, conversation_id).map_err(|e| e.to_string())?;
        return Ok(filed
            .into_iter()
            .find(|(message_id, _)| message_id == &last.id)
            .map(|(message_id, checkpoints)| FailedTurnChanges { message_id, checkpoint: None, checkpoints: Some(checkpoints) }));
    }
    let latest: Option<(String, Option<String>, bool, String)> = conn
        .query_row(
            "SELECT id, checkpoint, is_error, created_at FROM activity_log WHERE session_id = ?1 ORDER BY created_at DESC, rowid DESC LIMIT 1",
            rusqlite::params![conversation_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .ok();
    Ok(latest.and_then(|(message_id, checkpoint, is_error, created_at)| {
        // Filed before this turn started: it is another turn's. A row is written when its turn
        // ends, so this turn's own is never older than its start.
        if let Some(since) = since_ms {
            let filed_ms = chrono::DateTime::parse_from_rfc3339(&created_at).map(|at| at.timestamp_millis()).ok()?;
            if filed_ms < since {
                return None;
            }
        }
        let checkpoint = checkpoint.filter(|json| is_error && !json.trim().is_empty())?;
        Some(FailedTurnChanges { message_id, checkpoint: Some(checkpoint), checkpoints: None })
    }))
}

/// `/clear` for a workspace chat: the next turn starts without any of the earlier history, and the
/// transcript draws a «contexto reiniciado» line above it.
///
/// What it changes is what the next turn sends. `chat_send` resumes the engine session when the row
/// has one and otherwise replays the stored transcript (`replayed_prefix`), so this does both halves:
/// it appends `{turn: <the next question's turn>, reason: "clear"}` to `context_resets` (the replay
/// skips every message before the latest reset, and the legend is drawn from it) and it drops the
/// engine session, the compaction summary and the measured context. Messages stay in the transcript.
/// The panel's `reset_chat_context` is for the repository chat (`conversation_resets`, keyed by
/// project and session); it does not touch a `chat_conversations` row, so it would change nothing here.
///
/// Refused with the busy marker while a turn of the conversation runs, like any other change to a
/// live thread. Clearing twice with no question in between records one reset.
#[tauri::command]
pub fn chat_clear_context(db: State<'_, Db>, conversation_id: String) -> Result<ChatConversation, String> {
    let _lease = ai_locks::acquire_key(&conversation_id)
        .ok_or_else(|| format!("{}{conversation_id}", ai_locks::BUSY_MARKER))?;
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    clear_context(&conn, &conversation_id)
}

fn clear_context(conn: &Connection, conversation_id: &str) -> Result<ChatConversation, String> {
    let conversation = chat_queries::get_conversation(conn, conversation_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "conversation not found".to_string())?;
    let turn = chat_queries::next_turn(conn, conversation_id).map_err(|e| e.to_string())?;
    let mut resets = conversation.context_resets;
    if !resets.iter().any(|reset| reset.turn == turn && reset.reason == "clear") {
        resets.push(crate::db::models::ContextReset { turn, reason: "clear".to_string(), provider: None, account_id: None });
    }
    conn.execute(
        "UPDATE chat_conversations SET context_resets = ?2, engine_session_id = NULL, context_tokens = NULL,
             compacted_summary = '', compacted_through_turn = NULL WHERE id = ?1",
        rusqlite::params![conversation_id, serde_json::to_string(&resets).unwrap_or_default()],
    )
    .map_err(|e| e.to_string())?;
    chat_queries::get_conversation(conn, conversation_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "conversation not found".to_string())
}

/// «Editar y reenviar»: removes the question `message_id` belongs to (either of its two messages),
/// its answer and every turn after it, so the question asked in its place continues the thread from
/// what precedes it — like ChatGPT's edit, not an append.
///
/// The model's memory is the part that has to be right: the engine session holds the removed turns
/// and no CLI can rewind it, so [`chat_queries::truncate_from_turn`] drops it (and a compaction that
/// summarised them). With no session, `chat_send` replays the surviving rows (`replayed_prefix`) —
/// the same path that serves a thread after `/clear` or a branch. File edits the removed turns made
/// are NOT reverted, and their per-turn review (`chat_turn_checkpoints`) goes with them.
///
/// Refused with the busy marker while a turn of the conversation runs, like `chat_clear_context`.
#[tauri::command]
pub fn chat_truncate_from(db: State<'_, Db>, conversation_id: String, message_id: String) -> Result<ChatConversation, String> {
    let _lease = ai_locks::acquire_key(&conversation_id)
        .ok_or_else(|| format!("{}{conversation_id}", ai_locks::BUSY_MARKER))?;
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    truncate_from(&conn, &conversation_id, &message_id)
}

fn truncate_from(conn: &Connection, conversation_id: &str, message_id: &str) -> Result<ChatConversation, String> {
    let turn = chat_queries::message_turn(conn, conversation_id, message_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "message not found".to_string())?;
    chat_queries::truncate_from_turn(conn, conversation_id, turn).map_err(|e| e.to_string())?;
    chat_queries::get_conversation(conn, conversation_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "conversation not found".to_string())
}

/// Runs one turn of a conversation and resolves when it is over.
///
/// The ordering here is the whole design, and each step is where it is for a reason:
///
/// 1. **The lease first**, before any work — so a conversation that is already running costs no
///    checkpoint and records no row, and a refusal is a free retry.
/// 2. **The user's message is persisted before the engine starts.** A run that is cancelled, that
///    fails, or that takes four minutes must not be able to lose the question that caused it. It
///    also means the thread is titled ([`chat_queries::autotitle_from_first_message`]) and sorted
///    to the top of the sidebar from the moment the user presses send, rather than when the answer
///    lands.
/// `attachments` carries attachment **ids** — the file names under this conversation's own
/// directory, as `commands::chat_attach` reported them — and deliberately not paths. The frontend
/// therefore never gets to name a file outside the folder the app owns, which is the difference
/// between attaching a document and handing an engine an arbitrary path to go and read.
///
/// 3. **The assistant's message id is minted before the run**, because it is the address the
///    streamed chunks carry. Handing it back at the end would make it useless to the one consumer
///    that needs it during.
/// 4. The reply — or the cancellation, or the error — is persisted after, with `is_cancelled` /
///    `is_error` set. This is a deliberate difference from `send_chat_message`, which files errors
///    and drops cancellations: `activity_log` had no column to say "the user stopped this", so a
///    cancelled turn there could only be recorded as a permanent-looking failure. `chat_messages`
///    has the column, and a transcript that quietly loses the turn you stopped is a transcript with
///    a hole in it — the question is still above it, now answered by nothing.
#[tauri::command]
pub async fn chat_send(
    app: AppHandle,
    db: State<'_, Db>,
    conversation_id: String,
    message: String,
    run_id: Option<String>,
    provider: Option<String>,
    model: Option<String>,
    stream: Option<bool>,
    attachments: Option<Vec<String>>,
    skill: Option<crate::provider_skills::SkillPick>,
    // The workspace chat's plan mode: this turn is read-only and answers with a plan — see
    // `ai::PLAN_MODE_NOTE`.
    plan: Option<bool>,
    // The composer's guide mode: read-only like plan mode (`plan` is sent with it, and is taken as
    // set either way), but answered as a walkthrough for the person — see `ai::GUIDE_MODE_NOTE`.
    guide: Option<bool>,
    // The workspace chat's scope: the project ids of the repositories this turn may reach. `None` or
    // empty is all of them, as before; an id that is not a repository of the conversation's own
    // workspace refuses the turn. Ignored by every other conversation.
    repos: Option<Vec<String>>,
    // The composer's permissions: `"full"` («Completo») runs a turn that may act without asking for
    // anything — see `ai::AiInvocation::full_access`. Anything else, or none, is «Restringido»: the
    // destructive command, the saved credential and the destructive app action are each asked.
    permissions: Option<String>,
    // The workspace chat, with the Editor on screen: which repository it shows and what is open in
    // it — see `workspace_chat_code`. Ignored by every other conversation.
    editor: Option<crate::workspace_chat_code::EditorAt>,
    // The composer's «Subagentes»: their model and how many at once for this turn; what it leaves
    // unchosen is Settings' — see `subagent_gate::TurnChoice`.
    subagents: Option<crate::subagent_gate::TurnChoice>,
) -> Result<ChatReply, String> {
    let guide = guide.unwrap_or(false);
    let plan = plan.unwrap_or(false) || guide;
    let full_access = !plan && permissions.as_deref() == Some(FULL_PERMISSIONS);
    let conversation = {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        chat_queries::get_conversation(&conn, &conversation_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "conversation not found".to_string())?
    };

    // Resolved from ids to real files before anything else touches them. An id that no longer names
    // a file is dropped silently rather than failing the turn: the copy may have been removed by
    // the sweep or by the user between composing and sending, and refusing to answer a question
    // because one of three attachments went missing helps nobody. What the model is told about is
    // exactly what is on disk at this moment.
    let attachments: Vec<ai::AiAttachment> = attachments
        .unwrap_or_default()
        .iter()
        .filter_map(|id| {
            let listed = super::chat_attach::chat_list_attachments(conversation_id.clone()).ok()?;
            let found = listed.into_iter().find(|a| &a.id == id)?;
            Some(ai::AiAttachment { path: found.path, name: found.name, is_image: found.is_image })
        })
        .collect();

    // The universal channel, and the reason attachments work on all six engines rather than on the
    // two with a flag: the message itself names the absolute paths. Every one of these CLIs is an
    // agent with a file-reading tool, so "attaching" a document to one is telling it where the
    // document is. The engines that can do better also get `attachment_args`; this line is what
    // makes the feature exist for the rest.
    // The user's own words, kept for the conversation's title: the note below names files, not the
    // topic.
    let asked = message.clone();
    // A flow that answers in the chat («Asistente del Chat»): no engine and no session — the flow
    // runs with the message and the conversation so far, and its last node's text is the answer.
    let chosen = provider.clone().unwrap_or_else(|| conversation.provider.clone());
    if chosen == "flow" {
        let flow_id = model.clone().filter(|m| !m.trim().is_empty()).unwrap_or_else(|| conversation.model.clone());
        return flow_turn(&app, &db, &conversation, &flow_id, &asked, run_id).await;
    }
    let message = if attachments.is_empty() {
        message
    } else {
        format!("{message}{}", ai::attachment_note(&attachments))
    };

    /*
     * The compression style, if this conversation is in one.
     *
     * Read here and appended **only to what the engine receives**, further down — never to the row
     * that goes in the transcript. Two reasons, and the second is the one that would bite: the
     * bubbles have to keep the user's own words, and `replayed_prefix` replays those rows, so a
     * stored instruction would be re-sent once per past turn on the next fresh session. Twelve
     * turns in, the context would be mostly copies of a rule about brevity.
     *
     * On every turn rather than in the system prompt, because a resumed session is never sent one
     * — see `crate::caveman` for the whole argument.
     */
    let caveman = crate::caveman::instruction(&conversation.caveman_level);

    // Everything this turn is filed against — the conversation id, and the `workspace_id` on the row
    // just read — is captured here, before the first await, and never read back afterwards. That is
    // the run-isolation rule, and the failure it prevents is specific: a workspace re-read after a
    // four-minute run describes whichever workspace the user has switched to since, so the turn
    // would be filed against the wrong one. The row is the capture; nothing below re-queries it.

    // A repository, if this conversation has one. Resolved before the lease so a conversation
    // pointing at a project that no longer exists fails on the project rather than on the lock.
    let project = match conversation.project_id.as_deref() {
        Some(project_id) => {
            let conn = db.0.lock().map_err(|e| e.to_string())?;
            queries::get_project(&conn, project_id).map_err(|e| e.to_string())?
        }
        None => None,
    };

    // A workspace chat of the assistant panel: no repository of its own and every repository of the
    // workspace in reach. See `crate::workspace_chat`. Read now, with the rest of what this turn is
    // filed against.
    let workspace_scope = conversation.workspace_scope;
    let (ws_projects, ws_name) = if workspace_scope {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        let projects = queries::list_projects(&conn, &conversation.workspace_id).map_err(|e| e.to_string())?;
        let name = queries::list_workspaces(&conn)
            .map_err(|e| e.to_string())?
            .into_iter()
            .find(|w| w.id == conversation.workspace_id)
            .map(|w| w.name)
            .unwrap_or_default();
        (projects, name)
    } else {
        (Vec::new(), String::new())
    };
    // Only the repositories this turn was scoped to — before anything is derived from the list, so
    // the live block, `--add-dir`, the presence locks, the restore points, the knowledge and the
    // `@` mentions all see the same set.
    let all_paths: Vec<(String, String)> = ws_projects.iter().map(|p| (p.id.clone(), p.local_path.clone())).collect();
    let (ws_projects, ws_excluded) = select_repos(ws_projects, repos.as_deref().filter(|_| workspace_scope))?;
    // Where the left-out repositories live: the turn's file tools may not write there (`codemap::mcp`).
    let ws_excluded_roots: Vec<String> =
        all_paths.into_iter().filter(|(id, _)| ws_excluded.contains(id)).map(|(_, path)| path).collect();
    // A shared chat (`crate::collab`) works in this person's session worktrees, and only in the
    // repositories of the session, never in their own checkouts.
    let shared = if workspace_scope { crate::collab::chat::session_of(db.inner(), &conversation_id)? } else { None };
    let ws_projects = match &shared {
        Some((_, session_repos)) => crate::collab::chat::in_session(ws_projects, session_repos),
        None => ws_projects,
    };
    // Outside the lock: every repository is opened to read its branch.
    let ws_repos = crate::workspace_chat::repo_lines(ws_projects);
    let ws_extra_dirs = crate::workspace_chat::extra_dirs(&ws_repos);
    let ws_unprotected = crate::workspace_chat::unprotected_dirs(&ws_repos);

    // See the module note. One unit of exclusion: a conversation from a second turn of its own. A
    // repository, when there is one, is shared — this turn is only listed in it, and told below who
    // else is there (see `ai_locks`).
    //
    // The refusal carries [`ai_locks::BUSY_MARKER`], which the frontend already knows how to tell
    // apart from a genuine engine failure — a refused turn never reached an engine, so filing it as
    // a red bubble would be a lie about something that did not happen. The marker's name is the
    // thread's own title: one marker means one branch on the frontend rather than two, and this path
    // is a backstop in the first place (the composer's own Send/Stop state holds the ordinary case;
    // what gets here is a second *window* — the quick-ask box and the main sidebar pointed at the
    // same thread).
    let _lease = ai_locks::acquire_key(&conversation_id).ok_or_else(|| {
        // An untitled thread is the common case for the first few seconds of its life — the title is
        // written from the first message — so the id stands in rather than leaving the toast naming
        // nothing at all.
        let name = if conversation.title.trim().is_empty() { &conversation_id } else { &conversation.title };
        format!("{}{name}", ai_locks::BUSY_MARKER)
    })?;
    // The run is cancellable from here on, through every step before the engine and across the
    // compaction that may precede it — see `ai_runs::Reservation`. Its `ai:done` is sent when this
    // turn returns, not when the first of its scopes does.
    let reservation = ai_runs::reserve(&app, run_id.as_deref());
    // The id itself moves into the run's scope; its failed-turn cost is looked up by it afterwards.
    let run_key = run_id.clone();
    let stopped = || reservation.as_ref().is_some_and(ai_runs::Reservation::cancelled);
    // A shared turn takes its repositories for everyone (one turn at a time per repository), hears
    // what the others did since this machine's last turn, and posts the question to the thread.
    // Dropped without `finish` (an early return), it releases its locks on its own.
    let mut shared_turn = match shared {
        Some((session, session_repos)) => {
            let keys: Vec<String> = session_repos
                .iter()
                .filter(|r| ws_repos.iter().any(|line| line.id == r.project_id))
                .map(|r| r.repo_key.clone())
                .collect();
            let turn_id = uuid::Uuid::new_v4().to_string();
            Some(crate::collab::chat::begin(db.inner(), session, keys, &turn_id, &message).await?)
        }
        None => None,
    };
    let presence = project.as_ref().map(|project| ai_locks::enter(&project.local_path, &ai::chat_presence_label(&message)));
    // A workspace chat is listed in every repository it can reach, so the turns working in any of
    // them know it is there — and it hears who else is in them.
    let ws_presence = ai_locks::enter_all(&ws_extra_dirs, &ai::chat_presence_label(&message));
    // With «un turno que escribe por repositorio» on, a writing turn holds every working copy it may
    // write in until it ends — all of them or none; a second one waits on the busy marker
    // (`ai_locks::writers`). Here, before the question is written down, so a refused turn leaves
    // nothing behind: no question without an answer, no restore point to settle.
    let writer_paths: Vec<String> = project.iter().map(|p| p.local_path.clone()).chain(ws_extra_dirs.iter().cloned()).collect();
    let _writer = ai_locks::writers(&writer_paths, !plan && (project.is_some() || workspace_scope))?;

    // Routing, most specific first: what this turn asked for, then what the conversation was
    // opened on, then the global `chat` route. The middle step is what keeps a reopened
    // conversation answering on the engine that wrote it after the user has changed their default —
    // the alternative is a thread whose second half is a different model with no record of why.
    //
    // Read on its own, ahead of everything else, because the automatic compaction below runs *this*
    // engine and has to know which one it is before the turn's context is assembled.
    let config = {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        conversation_config(&conn, &conversation, provider.as_deref(), model.as_deref())?
    };
    // «Pausar antes de agotar la sesión»: this turn is one the session guard may pause.
    let _session_watch = crate::session_guard::watch(run_key.as_deref(), &conversation_id, &config.provider, &config.model, &config.account.key());

    // A resume token minted by a different engine — or by another account of the same one — is
    // not portable: see `claude_cmd::session_for_engine` for the full argument. Here the pair that
    // minted it is on the conversation row itself rather than needing a query.
    let session_id = conversation
        .engine_session_id
        .clone()
        .filter(|_| conversation.provider == config.provider)
        .filter(|_| conversation.account_id.as_deref() == config.account_id());

    /*
     * Compacting *before* the question rather than leaving it to the user to notice.
     *
     * The thing being prevented is a turn that does not fit, and its two shapes are both silent.
     * On the replay path this app quietly drops the oldest turns at `REPLAY_CHAR_BUDGET` and
     * answers anyway, from a conversation whose beginning is gone; on a resumed session the CLI
     * either refuses the prompt or does its own truncation, which the user sees as the model
     * becoming forgetful rather than as a limit being reached.
     *
     * Here rather than in the frontend for three reasons: this is where the prefix is actually
     * built, so "how big is what we are about to send" is a measurement instead of an estimate;
     * the lease is already held, so compact-then-send is one indivisible operation rather than two
     * calls another window can slip between; and every caller gets it — the quick-ask box and the
     * satellites go through this function too, and none of them draws a meter.
     *
     * It happens before the user's message is appended, so the summary covers the conversation as
     * it was *asked about*, and the question that triggered it is sent verbatim on top.
     */
    let auto_compacted = auto_compact_if_full(
        &app,
        &db,
        &conversation,
        &config,
        session_id.as_deref(),
        run_id.as_deref(),
    )
    .await;
    // Cleared by `set_compaction`, and the local copy has to follow it: the row was read before the
    // compaction, so its token is still in this variable and resuming it would continue the very
    // session whose contents were just replaced with a summary.
    let session_id = session_id.filter(|_| !auto_compacted);
    // Stopped while preparing or compacting: nothing of this turn is on disk yet (the question is
    // written below), so it ends here — the way a stop that reached the engine ends, as cancelled.
    if stopped() {
        return Err(ai_runs::CANCELLED_MARKER.to_string());
    }

    // Before the lock below, never inside it: for most engines this reads a setting through
    // `ai_usage::setting`, which takes the same `Db` mutex — and a `std` mutex locked twice from one
    // thread waits forever. That hung the turn holding `Db`, and with it every sync command on the
    // main thread: the whole app "not responding" until killed (2026-10-26).
    let reaches_tools = if workspace_scope {
        crate::context::need::reaches_workspace_tools(&config.provider)
    } else {
        crate::context::need::reaches_tools(&config.provider, plan)
    };
    let (contexts, skills) = {
        let conn = db.0.lock().map_err(|e| e.to_string())?;

        // The workspace's review contexts describe how this team's *repositories* should be read.
        // A conversation about no repository is not that, so it gets none — and gets, instead,
        // whatever transcript it already has (see `replayed_prefix`).
        let mut contexts: Vec<(String, String)> = Vec::new();
        if session_id.is_none() {
            if let Some(prefix) = replayed_prefix(&conn, &conversation_id) {
                contexts.push(("Conversation so far".to_string(), prefix));
                // What travels with the conversation besides what was said: the messages still queued
                // (told as coming, never sent from here) and the files it carries, by name and place.
                contexts.extend(carried_context(&conn, &conversation_id, &asked, config.provider != crate::local_agent::PROVIDER_ID));
            }
        }
        if project.is_some() || workspace_scope {
            let workspace_contexts =
                queries::list_review_contexts(&conn, &conversation.workspace_id)
                    .map_err(|e| e.to_string())?;
            // The on-demand ones are listed for the model to read when it needs them, where the
            // engine can call the reader (`context::on_demand`).
            contexts.extend(crate::context::on_demand::for_chat(workspace_contexts, reaches_tools));
        }
        // The chain this chat was opened to carry on, when it was opened from one: all of it, once
        // per session.
        if workspace_scope && !conversation.focus_chain_id.is_empty() {
            if let Ok(Some(brief)) = crate::workspace_chat::chain_brief(&conn, &conversation.focus_chain_id) {
                contexts.push(("Trabajo a retomar".to_string(), brief));
            }
        }

        // The project's shared context files, if this conversation is filed under one. They ride
        // `contexts` rather than `attachments` for one reason, and it is the reason `contexts`
        // exists: `chat_turn` sends these **once per engine session** and an attachment is named on
        // every turn. A project's reference documents are established facts about the conversation,
        // not something handed over with a particular question, so repeating them in message after
        // message would be both noise and money.
        //
        // The content is the path, not the file: these are PDFs and documents, and every engine
        // here has a tool that reads one. Inlining them would put a megabyte of extracted text in
        // front of a model that may not need any of it.
        if let Some(group_id) = conversation.group_id.as_deref() {
            for file in super::chat_attach::group_context_files(group_id) {
                contexts.push((
                    format!("Documento del proyecto — {}", file.name),
                    format!("está en {}; léelo con tu herramienta de lectura de archivos cuando lo necesites", file.path),
                ));
            }
        }

        // The workspace's skills, with or without a repository. This used to be empty whenever the
        // conversation had no project — which is every conversation here — so the sync below into
        // the chat's own folder copied nothing, ever, and the skills a user installed for the
        // workspace never reached a single chat turn.
        let skills = queries::list_workspace_skills(&conn, &conversation.workspace_id)
            .map_err(|e| e.to_string())?;

        (contexts, skills)
    };

    if let Some(project) = project.as_ref() {
        let _ = sync_skills_into_project(&skills, &conversation.workspace_id, &project.local_path);
    }

    // Both ids exist before anything can await, for the two different reasons in the doc above.
    let assistant_message_id = uuid::Uuid::new_v4().to_string();
    let (turn, question_id) = {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        let turn = chat_queries::next_turn(&conn, &conversation_id).map_err(|e| e.to_string())?;
        let question_id = uuid::Uuid::new_v4().to_string();
        chat_queries::append_message(
            &conn,
            &ChatMessageRow {
                id: question_id.clone(),
                conversation_id: conversation_id.clone(),
                turn,
                role: "user".to_string(),
                content: message.clone(),
                // Stamped on the question too, not only on the answer: which engine a question was
                // *asked of* is what makes a thread whose provider changed mid-way readable.
                provider: Some(config.provider.clone()),
                model: None,
                engine_version: None,
                response_time_ms: None,
                is_error: false,
                is_cancelled: false,
                trace: None,
                // A question writes nothing; only the answer can.
                outputs: None,
                created_at: String::new(),
                engine_compaction: None,
            },
        )
        .map_err(|e| e.to_string())?;
        // What the question carried, on the question — the chips a reload draws under it.
        let _ = chat_queries::set_message_notes(
            &conn,
            &question_id,
            &chat_queries::TurnNotes {
                files: attachments
                    .iter()
                    .map(|file| chat_queries::QuestionFile {
                        id: std::path::Path::new(&file.path).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
                        name: file.name.clone(),
                        path: file.path.clone(),
                        is_image: file.is_image,
                    })
                    .collect(),
                skill: skill.as_ref().map(|pick| pick.name.clone()),
                ..Default::default()
            },
        );
        // A no-op once the thread has any title, including one the user typed, so calling it every
        // turn is both safe and intended. It does not bump `updated_at` — the append above already
        // did.
        let _ = chat_queries::autotitle_from_first_message(&conn, &conversation_id);
        (turn, question_id)
    };

    // Asked for whenever the caller asked, without checking the provider: the engine's own
    // `streams_partial()` decides whether a sink is honoured, so a sink set for a CLI that cannot
    // type is ignored rather than misread. See `ai::AiInvocation::stream_deltas`.
    let stream_deltas = stream.unwrap_or(false).then(|| ai::DeltaSink {
        conversation_id: conversation_id.clone(),
        message_id: assistant_message_id.clone(),
    });

    /*
     * Whether a repo-less turn may produce files, read per turn rather than held.
     *
     * Per turn because the switch is in settings and the conversation on screen is the one that
     * has to obey it immediately — a flag captured when the conversation was created would mean
     * turning the capability off leaves the chats you already have still writing.
     *
     * Unset is on; see `CHAT_FILE_GENERATION_KEY`. A database that will not answer falls back to
     * on as well, which is the direction that keeps a broken read from silently removing a
     * capability the user configured.
     */
    let may_generate_files = project.is_none()
        && !workspace_scope
        && db
            .0
            .lock()
            .ok()
            .and_then(|conn| queries::get_setting(&conn, CHAT_FILE_GENERATION_KEY).ok().flatten())
            .map(|raw| raw != "false")
            .unwrap_or(true);

    // Whether this turn may write at all: plan mode is the promise not to, asked for by the user.
    let may_write = (project.is_some() || may_generate_files || workspace_scope) && !plan;
    let allowed_tools: Vec<String> = if plan { config.engine.read_only_tools() } else { match project.as_ref() {
        // A repo-bound conversation keeps today's behaviour: the user's configured tool list, and
        // edits auto-approved, wrapped in a checkpoint.
        Some(_) => config.tools.clone(),
        // A workspace chat works in its repositories exactly as the repository chat does in its one.
        None if workspace_scope => config.tools.clone(),
        // A repo-less conversation that may generate files needs the same list, and for the
        // obvious reason: a spreadsheet is produced by writing a script and running it, so
        // stripping `Write` and `Bash` is stripping the feature. What keeps this bounded is not
        // the list — four of the six engines ignore it — it is the working directory below, which
        // holds nothing of the user's.
        None if may_generate_files => config.tools.clone(),
        // Asked of the engine, in its own vocabulary. This used to be one hardcoded list in Claude
        // Code's names, which meant grok — whose tools are called `read_file` and `list_dir` —
        // received nothing it recognised and ran a read-only conversation with its full agent
        // profile, `write_file` and `bash` included.
        None => config.engine.read_only_tools(),
    } };
    // Claude Code denies, in `-p`, any tool nobody pre-approved — and `Skill` is the tool that opens
    // one. Every chat turn gets it, in both modes: with no shell and no writer in a read-only tool
    // set, all a skill can do there is guide the answer. Added here and not in the engine's generic
    // read-only set, because compaction and story analysis share that set and have no use for a
    // skills listing in every one of their fresh sessions.
    let mut allowed_tools = allowed_tools;
    if config.provider == "claude" && !allowed_tools.iter().any(|tool| tool == "Skill") {
        allowed_tools.push("Skill".to_string());
    }
    // The user's own MCP servers, as this conversation switched them — see `crate::chat_mcp`. Not
    // for a turn that may not write: that one loads no server at all.
    let env = config.engine.account().cloned().unwrap_or_else(|| ai_accounts::AccountEnv::system(&config.provider));
    let mut turn_mcp = if may_write {
        mcp_plan(&db, &conversation.workspace_id, &config.provider, &config.binary, &env, &conversation.mcp_overrides).await
    } else if config.provider == "codex" {
        // Text only, on Codex: what makes that promise true is switching its own servers off too.
        crate::chat_mcp::TurnMcp {
            block: crate::chat_mcp::codex_read_only_block(&config.binary, &env).await,
            ..Default::default()
        }
    } else {
        crate::chat_mcp::TurnMcp::default()
    };
    allowed_tools.extend(turn_mcp.allow_rules.iter().cloned());
    // The chat's execution policy (`crate::chat_exec`): every shell command reaches CodeFlow's
    // permission prompt, which runs it unasked unless it is destructive (or, in plan mode, unless it
    // changes something) — so a blanket `Bash` the user's tool list pre-approves is taken out, or it
    // would let a destructive one through unasked.
    if config.provider == "claude" {
        allowed_tools.retain(|tool| tool != "Bash" && tool != "Bash(*)" && tool != "Bash(*:*)");
    }
    // A headless browser, for Claude: its calls go through the same prompt (`chat_exec::browser_allows`).
    // Not when the user's own Claude Code has a server of that name: theirs stands, switched as they set it.
    let theirs = turn_mcp.block.iter().any(|s| s == crate::chat_exec::BROWSER_SERVER)
        || turn_mcp.allow_rules.contains(&crate::claude::mcp_rule(crate::chat_exec::BROWSER_SERVER))
        || turn_mcp.app.iter().any(|s| s.name == crate::chat_exec::BROWSER_SERVER);
    let browser = if config.provider == "claude" && !theirs {
        crate::chat_exec::browser_server()
    } else {
        None
    };
    // The workspace chat's knowledge — every repository's files and docs, the workspace's folders,
    // notes and memories — through the map's server, on the engines that take the app's servers per
    // run. Queries only, so a read-only turn has it too — plus a database write, approved statement by
    // statement, on a turn that may write. Held until the turn ends: dropping the grant
    // revokes its token. Agy and Grok take it over ACP — for the app's tools and the accounts the
    // user connected — and still get the best passages with the question, below.
    let takes_servers = matches!(config.provider.as_str(), "claude" | "codex" | "opencode" | "cline")
        || (matches!(config.provider.as_str(), "gemini" | "grok") && crate::acp::enabled_for(&config.provider));
    let ws_knowledge = if workspace_scope && takes_servers {
        crate::codemap::mcp::for_workspace_chat_without(&conversation.workspace_id, may_write, full_access, &ws_excluded, &ws_excluded_roots, &ws_extra_dirs).inspect(|(_, grant)| grant.for_provider(&config.provider))
    } else {
        None
    };

    // Auto-approval, not "may write": an engine that has to ask permission it has no way to be
    // granted is an engine that stops halfway and narrates a file it never created — which is
    // exactly what this conversation's first attempt at a spreadsheet did.
    let mut write_access = may_write;

    // The turn's working directory. Created lazily, here, because this is the first moment anyone
    // needs it to exist — and if it cannot be created there is still somewhere to run: the failure
    // is reported rather than silently falling back to the process's own cwd, which is exactly the
    // tree this directory exists to keep an engine out of.
    //
    // Per conversation, and that is what makes the files findable afterwards: everything the turn
    // leaves here belongs to this chat and to no other, so listing the directory *is* the answer
    // to "what did this conversation make?" with no second record to keep in step. See
    // `paths::chat_conversation_outputs_dir`.
    let cwd = match project.as_ref() {
        Some(project) => project.local_path.clone(),
        None if workspace_scope => {
            let dir = crate::workspace_chat::working_dir(&conversation.workspace_id);
            std::fs::create_dir_all(&dir).map_err(|e| {
                format!("could not create the workspace chat's working directory ({}): {e}", dir.display())
            })?;
            dir.to_string_lossy().to_string()
        }
        None => {
            let dir = crate::paths::chat_conversation_outputs_dir(&conversation_id);
            std::fs::create_dir_all(&dir).map_err(|e| {
                format!("could not create the chat working directory ({}): {e}", dir.display())
            })?;
            dir.to_string_lossy().to_string()
        }
    };
    // The standards: the state of a repository's files as the turn starts, to tell afterwards
    // whether it changed any (a workspace chat has no single repository: it is not tracked).
    if project.is_some() {
        crate::harness::evidence::turn_start(&conversation_id, &cwd).await;
    }

    // Skills, for a repo-less turn, in either mode — a skill is instructions, and a read-only turn
    // can follow instructions. `sync_skills_into_project` above covers the repository case; this is
    // the chat's own folder, mirrored under the root *this* engine reads by itself (Codex's is not
    // Claude's), so a switch of engine mid-conversation moves the copies rather than doubling them.
    // Best-effort: a skill that fails to copy is a capability the turn does not have, not a turn
    // that must not run.
    if project.is_none() {
        let root = config.engine.native_skills_dir().unwrap_or(".claude/skills");
        let _ = crate::commands::skills_cmd::mirror_skills_into_workdir(
            &skills,
            &conversation.workspace_id,
            std::path::Path::new(&cwd),
            root,
        );
    }
    // Grok's only per-run channel is a config file in its working directory, which here is the
    // chat's own folder. Written for a Grok turn, removed when there is nothing to hand it — and
    // only ever servers with no secrets in them, since the model can read the file.
    if project.is_none() && config.provider == "grok" {
        // The registry is read before this turn registers itself (`mark_inflight` below), so it
        // lists only the others.
        let live: Vec<InflightTurn> = inflight().lock().map(|held| held.values().cloned().collect()).unwrap_or_default();
        write_grok_mcp(std::path::Path::new(&cwd), &turn_mcp.app, other_grok_turn_live(&live, &cwd, &conversation_id));
    }

    // The system prompt for this turn: the base one, plus the project's standing instructions when
    // the conversation is filed under one.
    //
    // **Appended, never substituted.** The base prompt is what tells a repo-less engine that it has
    // no repository in reach and must not create files; a user who wrote "answer in English" in a
    // project has not asked to have that lifted. Read fresh from the group on every turn rather
    // than copied onto the conversation when it was created, so editing a project's instructions
    // changes what its existing chats are told next time they run — which is what the word
    // implies, and what a snapshot would quietly fail to do.
    let system_prompt: Option<String> = {
        let base = if workspace_scope {
            Some(crate::workspace_chat::system_prompt(&ws_name, &cwd, config.engine.supports_extra_dirs()))
        } else {
            project.is_none().then(|| repo_less_prompt(may_generate_files, &cwd))
        };
        let project_instructions = conversation
            .group_id
            .as_deref()
            .and_then(|group_id| {
                let conn = db.0.lock().ok()?;
                chat_queries::get_group(&conn, group_id).ok().flatten()
            })
            .map(|group| group.instructions)
            .filter(|text| !text.trim().is_empty());
        match (base, project_instructions) {
            (Some(base), Some(extra)) => Some(format!("{base}\n\nINSTRUCCIONES DEL PROYECTO:\n{extra}")),
            (Some(base), None) => Some(base.to_string()),
            // A repo-bound conversation keeps `ai.rs`'s own default, which is what `None` selects —
            // so a project's instructions are added to it there rather than replacing it here.
            (None, Some(extra)) => Some(format!("INSTRUCCIONES DEL PROYECTO:\n{extra}")),
            (None, None) => None,
        }
    };

    // What the working directory held *before* this turn, so the diff afterwards can say which
    // files are this answer's rather than the conversation's. Empty for a repo-bound turn, which
    // writes into a checkout and has a checkpoint rather than chips.
    let outputs_before = if may_generate_files {
        super::chat_attach::snapshot_outputs(&conversation_id)
    } else {
        Default::default()
    };

    /*
     * A slash command is sent **exactly as written**, with none of the notes below.
     *
     * The CLIs read a prompt as one of their own commands only when the prompt *is* that command.
     * Everything this function appends — the style rules, the workspace's live block, the presence
     * note — turned `/compact` into a long piece of text that merely began with the word, so the
     * CLI passed it to the model, which answered it as the question it then looked like ("`/compact`
     * es un comando del propio Claude Code y no lo puedo ejecutar desde aquí" — user report,
     * 2026-10-19). Long enough, and it stopped even being the `-p` argument (`INLINE_ASK_LIMIT`),
     * which made it certain.
     */
    let is_cli_command = is_cli_command(&asked);

    // What the engine is actually asked, which is the user's question plus the style rules when the
    // conversation is in a mode. Built here, after the question has been persisted above, so the
    // two can never be confused: `message` is what was asked, `engine_message` is what was sent.
    let mut learned_memory: Option<String> = None;
    let mut learned_outcome: Option<crate::ai_memory::Remembered> = None;
    // The blocks below that are not this turn's own — rules, the workspace's state, memories — are
    // said to a resumed session only when it does not already hold them (`context::said`).
    let mut hdp_prepared = None;
    let mut hdp_inputs = None;
    let mut said = crate::context::said::Blocks::new(&conversation_id, session_id.as_deref().filter(|_| config.engine.resumes_sessions()));
    // Every block below is offered to the turn's compiler (`context::compiler`), which decides once
    // all are in: destination, what the session holds, repeats across sources, and the budget.
    use crate::context::compiler::{Origin, Permission, Piece, Scope, Tier};
    let mut compiler = crate::context::compiler::Compiler::new(
        config.provider != crate::local_agent::PROVIDER_ID,
        crate::context::compiler::Budget::for_engine(&config.provider, &config.model, || {
            db.0.lock().ok().and_then(|conn| crate::hybrid::config::read(&conn).ok()).and_then(|settings| settings.ctx)
        }),
    );
    // The question's judgement (`context::need`), for a workspace chat: what goes with it, and — for
    // the in-process agent, which reads it inside the run — whether passages do.
    let mut judgement: Option<crate::context::need::Turn> = None;
    // «Contexto usado»: what rode the message besides the question, for the reply.
    let mut context_sources: Vec<crate::context::ContextSource> = Vec::new();
    let mut engine_message = match caveman.as_deref() {
        Some(rules) => format!("{message}\n\n{rules}"),
        None => message.clone(),
    };
    // What the others in a shared chat did since this engine last heard (`collab::chat`).
    if let Some(block) = shared_turn.as_ref().and_then(|t| t.context.clone()) {
        engine_message = format!("{block}

{engine_message}");
    }
    // How long to answer, and how to ask the user something back — `ai::chat_turn_rules`.
    if let Ok(conn) = db.0.lock() {
        compiler.add(Piece::new("rules", Origin::AppRules, Tier::Mandatory, ai::chat_turn_rules(&conn)).said(Scope::Global));
        // Which of the user's accounts this turn runs as — said once per session, again if it changes.
        compiler.add(
            Piece::new("account", Origin::Account, Tier::Essential, crate::ai_accounts::turn_note(&conn, &config.provider, config.account_id())).said(Scope::Conversation),
        );
        let (hdp_home, hdp_repos) = if workspace_scope {
            let mut enabled = crate::harness::enabled_projects(&conn, &conversation.workspace_id);
            enabled.retain(|project| ws_repos.iter().any(|line| line.id == project.id && line.on_disk));
            (None, enabled)
        } else {
            let enabled = project.as_ref().filter(|project| crate::harness::enabled_for(&conn, project));
            (enabled, Vec::new())
        };
        let hdp_target = hdp_home.or_else(|| {
            let editor_project = editor.as_ref().map(|editor| editor.project_id.as_str());
            let active = editor_project.and_then(|id| hdp_repos.iter().find(|project| project.id == id));
            let single = hdp_repos.len() == 1;
            active.or_else(|| if single { hdp_repos.first() } else { None })
        });
        let standards = crate::standards::chat_brief(&conn, hdp_home, &hdp_repos, reaches_tools);
        hdp_prepared = crate::standards::selection::Prepared::for_project(&conn, hdp_target, write_access);
        hdp_inputs = hdp_target.and_then(|target| crate::standards::active::Inputs::load(&conn, &conversation.workspace_id, &conversation_id, target, Some(&target.local_path)));
        compiler.add(Piece::new("standards", Origin::Hdp, Tier::Mandatory, standards).said(Scope::Workspace));
        // What the user pinned to this conversation (`context::pinned`): a file of a repository the
        // turn reaches, a note, a few lines of instructions — each said once to a session.
        let pins = crate::context::pinned::load(&conn, &conversation_id);
        if !pins.is_empty() {
            let roots: Vec<crate::context::pinned::Root<'_>> = if workspace_scope {
                ws_repos.iter().filter(|repo| repo.on_disk).map(|repo| crate::context::pinned::Root { id: &repo.id, name: &repo.name, path: &repo.path }).collect()
            } else {
                project.iter().map(|p| crate::context::pinned::Root { id: &p.id, name: &p.name, path: &p.local_path }).collect()
            };
            let cloud = config.provider != crate::local_agent::PROVIDER_ID;
            let blocks = crate::context::pinned::blocks(&conn, &conversation.workspace_id, &roots, &pins, cloud, workspace_scope);
            for piece in crate::context::pinned::pieces(blocks) {
                compiler.add(piece);
            }
        }
    }
    // A skill picked in the composer, said to the engine and not to the transcript — the same split
    // as the style rules above. An app skill is pointed at the copy synced into this very folder,
    // under the root this engine reads (see `mirror_skills_into_workdir` above).
    if let Some(pick) = skill.as_ref().filter(|pick| !pick.name.trim().is_empty()) {
        let root = config.engine.native_skills_dir().unwrap_or(".claude/skills");
        let local = (pick.source == "app").then(|| format!("{root}/{}/SKILL.md", pick.name.trim()));
        let instruction = format!("\n\n{}", crate::provider_skills::instruction(&config.provider, pick, local.as_deref()));
        compiler.add(Piece::new("skill", Origin::Skill, Tier::Mandatory, instruction).permission(Permission::Any));
    }
    // Notes cited as `[[Título]]`, read in full under the knowledge rules. These chats run on CLI
    // engines — or on the local one, which may see a local-only book.
    let mut noted = false;
    if let Ok(conn) = db.0.lock() {
        let cloud = config.provider != crate::local_agent::PROVIDER_ID;
        if let Some((note, sources)) = ai::note_mention_note(&conn, Some(&conversation.workspace_id), &asked, cloud) {
            compiler.add(Piece::new("notes", Origin::Knowledge, Tier::Essential, note).sources(sources));
            noted = true;
        }
        // Other chats and artifacts cited as `@chat:` / `@artefacto:` (`chat_refs::refs`).
        let cited = crate::chat_refs::refs::mention_notes(&conn, &conversation.workspace_id, &asked, Some(&conversation_id), reaches_tools);
        if !cited.is_empty() {
            let cited = if cloud { crate::secret_scan::redact(&cited).0 } else { cited };
            context_sources.push(crate::context::ContextSource::new(crate::context::SourceKind::Mention, "@chat / @artefacto", None));
            compiler.add(Piece::new("thread", Origin::Thread, Tier::Essential, cited));
            noted = true;
        }
        // Tickets, pull requests, pipeline runs and saved requests cited with `@` (`links::cite`),
        // read as this engine may read them.
        let linked = crate::links::cite::notes(&conn, &conversation.workspace_id, &asked, cloud);
        if !linked.is_empty() {
            let linked = if cloud { crate::secret_scan::redact(&linked).0 } else { linked };
            context_sources.push(crate::context::ContextSource::new(crate::context::SourceKind::Mention, "@ticket / @pr / @pipeline / @request", None));
            compiler.add(Piece::new("links", Origin::Thread, Tier::Essential, linked));
            noted = true;
        }
    }
    // The standards: what CodeFlow found in the last turn's change, said once to the agent.
    if let Some(note) = crate::harness::evidence::turn_note(&conversation_id) {
        compiler.add(Piece::new("evidence", Origin::Evidence, Tier::Mandatory, note));
    }
    // The message was already handed to an engine mid-turn and never confirmed (`crate::steer`): this
    // one may have read it, and is asked to look before it repeats anything.
    if let Some(note) = db.0.lock().ok().and_then(|conn| crate::steer::uncertain_note(&conn, &conversation_id, &asked)) {
        compiler.add(Piece::new("steer", Origin::Steering, Tier::Mandatory, note));
    }
    // The turn before this one was paused (`crate::chat_pause`): said once, then the mark is gone —
    // «Continuar» or anything else the user writes next is what carries on.
    if let Some(pause) = conversation.paused.as_ref() {
        let resumed = session_id.is_some() && config.engine.resumes_sessions();
        engine_message = format!("{}\n\n{engine_message}", crate::chat_pause::continuation_note(pause, resumed));
        if let Ok(conn) = db.0.lock() {
            let _ = chat_queries::set_paused(&conn, &conversation_id, None);
        }
    }
    // Who else is working in this conversation's repository right now, if it has one — the same
    // invisible note the repository chat sends (see `ai::parallel_work_note`).
    if let Some(note) = presence.as_ref().and_then(|presence| ai::parallel_work_note(&presence.others())) {
        compiler.add(Piece::new("presence", Origin::Workspace, Tier::Essential, note));
    }
    if workspace_scope {
        let mut others: Vec<String> = ws_presence.iter().flat_map(|presence| presence.others()).collect();
        others.sort();
        others.dedup();
        if let Some(note) = ai::parallel_work_note(&others) {
            compiler.add(Piece::new("presence", Origin::Workspace, Tier::Essential, note));
        }
        // The workspace's repositories as they are right now — paths, branches, specification
        // folders — on every turn, since a resumed session is never sent a system prompt again. Said
        // to the engine and never stored as the question, like the style rules above.
        compiler.add(Piece::new("workspace", Origin::Workspace, Tier::Essential, crate::workspace_chat::live_block(&ws_repos)).said(Scope::Workspace));
        // `@repo/path` in the question: the engine is told to read them, as the repository chat's.
        let named: Vec<(String, String)> =
            ws_repos.iter().filter(|repo| repo.on_disk).map(|repo| (repo.name.clone(), repo.path.clone())).collect();
        let mentioned = ai::workspace_mentioned_paths(&asked, &named);
        context_sources.extend(crate::context::mention_sources(&mentioned));
        if let Some(note) = ai::workspace_mention_note(&mentioned) {
            compiler.add(Piece::new("mention", Origin::Mention, Tier::Essential, note));
        }
        // The code this turn was pointed at (`workspace_chat_code`): the diffs the question names
        // (`@repo:cambios`, `@repo:rama`, `@commit:<hash>`) and the editor's state, part by part —
        // each part said when the session does not hold that exact text. What leaves for a cloud
        // engine leaves without the keys in it, as in the repository chat.
        let code_cloud = config.provider != crate::local_agent::PROVIDER_ID;
        let code_scrub = |text: String| if code_cloud { crate::secret_scan::redact(&text).0 } else { text };
        let code_diffs = code_scrub(crate::workspace_chat_code::diff_notes(&asked, &ws_repos));
        let mut code_pointed = !code_diffs.is_empty();
        if code_pointed {
            context_sources.push(crate::context::ContextSource::new(crate::context::SourceKind::Diff, "diff", None));
            compiler.add(Piece::new("diff", Origin::Mention, Tier::Essential, code_diffs.clone()));
        }
        if let Some(editor) = editor.as_ref() {
            let (editor_parts, editor_sources) = crate::workspace_chat_code::editor_parts(editor, &ws_repos);
            for piece in crate::context::compiler::editor_pieces(editor_parts) {
                compiler.add(piece);
            }
            context_sources.extend(editor_sources);
            // A selection is the user pointing at code: the turn is about it.
            code_pointed |= editor.context.selection.as_ref().is_some_and(|selection| !selection.text.trim().is_empty());
        }
        // What the knowledge search may look at, read once under a short lock: the search itself
        // (the index, the map) runs with none held, so a slow one never stalls the commands that
        // need the connection. Only the vetting of private notes goes back under it, for a few rows.
        let ws_scope = db
            .0
            .lock()
            .ok()
            .and_then(|conn| crate::knowledge::scope_for_workspace(&conn, &conversation.workspace_id, true))
            .map(|scope| scope.without_projects(&ws_excluded));
        // The passages the judgement's vocabulary check found, kept for the message when it needs them.
        let mut passages: Option<crate::knowledge::Candidates> = None;
        // Whether this question needs the workspace attached at all (`context::need`): a follow-up
        // or a general question goes with the standing rules alone.
        if !is_cli_command {
            let pointed = !mentioned.is_empty() || noted || !attachments.is_empty() || code_pointed;
            let mode = db.0.lock().ok().map(|conn| crate::context::need::Mode::read(&conn));
            judgement = mode.map(|mode| {
                let maps: Vec<_> = named.iter().filter_map(|(_, path)| crate::codemap::snapshot_if_built(path)).collect();
                crate::context::need::judge(
                    mode,
                    &asked,
                    crate::context::need::Signals {
                        pointed,
                        declared: |name: &str| maps.iter().any(|map| map.declares(name)),
                        vocabulary: || {
                            let Some(scope) = ws_scope.clone() else { return false };
                            let found = crate::knowledge::candidates(scope, &asked);
                            let shares = db.0.lock().is_ok_and(|conn| found.shares_vocabulary(&conn, &asked));
                            passages = Some(found);
                            shares
                        },
                    },
                )
            });
        }
        let push = judgement
            .as_ref()
            .map_or(crate::context::need::Push::All, |turn| turn.push_for(crate::context::need::reaches_workspace_tools(&config.provider)));
        // The workspace's and the global memories the user approved (`crate::ai_memory`). This chat
        // runs on CLI engines, so the local-only ones stay out. A "recuerda que…" in the question
        // becomes one first — of the workspace, since this chat speaks for all its repositories —
        // so the rule already holds for the turn that stated it.
        if let Ok(conn) = db.0.lock() {
            if let Some(rule) = crate::ai_memory::remember_request(&asked) {
                if let Ok((memory, outcome)) = crate::ai_memory::remember(
                    &conn,
                    crate::ai_memory::NewMemory {
                        scope: Some(crate::ai_memory::Scope::Workspace),
                        workspace_id: Some(conversation.workspace_id.clone()),
                        kind: Some(crate::ai_memory::Kind::Preference),
                        title: rule,
                        source: Some("user".into()),
                        ..Default::default()
                    },
                ) {
                    learned_memory = Some(memory.title);
                    learned_outcome = Some(outcome);
                    crate::ai_memory::notify_changed();
                }
            }
            let cloud = config.provider != crate::local_agent::PROVIDER_ID;
            if let Ok(found) = crate::ai_memory::relevant_with(&conn, Some(&conversation.workspace_id), None, &asked, cloud, 3_000, push.memories()) {
                if let Some((note, sources)) = crate::ai_memory::note(&found) {
                    compiler.add(Piece::new("memories", Origin::Memory, Tier::Relevant, note).said(Scope::Workspace).sources(sources).refs(crate::ai_memory::ids(&found)));
                }
            }
            if let Ok(catalog) = crate::ai_memory::tools::catalog(&conn, Some(&conversation.workspace_id), None, cloud) {
                compiler.add(Piece::new("memory_catalog", Origin::Tools, Tier::Complementary, catalog).said(Scope::Workspace));
            }
        }
        // The engines that take no server for the knowledge — agy, Grok, and any of the others when
        // the map is switched off (`ws_knowledge` is `None`) — get the passages that clear the bar
        // with the question instead, unless it is a follow-up, which the conversation answers. The
        // in-process agent reads them itself (`judgement`).
        let reads_by_server = matches!(config.provider.as_str(), "claude" | "codex" | "opencode" | "cline");
        let passages_ride = matches!(config.provider.as_str(), "gemini" | "grok") || (reads_by_server && ws_knowledge.is_none());
        if passages_ride && push.attaches() {
            let strict = push == crate::context::need::Push::Relevant;
            let found = match (passages.take(), ws_scope.clone()) {
                (Some(found), _) => Some(found),
                (None, Some(scope)) => {
                    let question = asked.clone();
                    tokio::task::spawn_blocking(move || crate::knowledge::candidates(scope, &question)).await.ok()
                }
                (None, None) => None,
            };
            if let Some(found) = found {
                if let Ok(conn) = db.0.lock() {
                    if let Some((note, sources)) = found.prompt_note(&conn, &asked, strict) {
                        compiler.add(Piece::new("knowledge", Origin::Knowledge, Tier::Relevant, note).sources(sources));
                    }
                }
            }
        }
    }
    // Repository-bound conversations in the Chat app need the same live memory state as the
    // repository panel (`claude_cmd`), including an empty catalog after the last deletion.
    if let Some(project) = project.as_ref().filter(|_| !workspace_scope) {
        if let Ok(conn) = db.0.lock() {
            let cloud = config.provider != crate::local_agent::PROVIDER_ID;
            if let Ok(found) = crate::ai_memory::relevant(&conn, Some(&conversation.workspace_id), Some(&project.id), &asked, cloud, 3_000) {
                if let Some((note, sources)) = crate::ai_memory::note(&found) {
                    compiler.add(Piece::new("memories", Origin::Memory, Tier::Relevant, note).said(Scope::Project).sources(sources).refs(crate::ai_memory::ids(&found)));
                }
            }
            if let Ok(catalog) = crate::ai_memory::tools::catalog(&conn, Some(&conversation.workspace_id), Some(&project.id), cloud) {
                compiler.add(Piece::new("memory_catalog", Origin::Tools, Tier::Complementary, catalog).said(Scope::Project));
            }
        }
    }
    if plan {
        compiler.add(Piece::new("plan", Origin::UserInstruction, Tier::Mandatory, if guide { ai::GUIDE_MODE_NOTE } else { ai::PLAN_MODE_NOTE }).permission(Permission::Any));
    }
    // How to write the plan and the alternatives, and what was decided here (`chat_iteration`).
    if let Ok(conn) = db.0.lock() {
        for piece in crate::chat_iteration::pieces(&conn, &conversation_id, &asked, plan && !guide) {
            compiler.add(piece);
        }
    }
    let hdp_path = editor.as_ref().and_then(|editor| editor.context.active_path.as_deref());
    let local_hdp = config.provider == crate::local_agent::PROVIDER_ID;
    let hdp_note = match hdp_prepared {
        Some(prepared) => prepared.note(&asked, hdp_path, !reaches_tools).await,
        None => String::new(),
    };
    // The obligations of the HDP normative profile (`standards::active`), compiled for what this
    // turn is about and said in full, as a delta or not at all, by what the resumed session holds.
    let hdp_resumed = session_id.clone().filter(|_| config.engine.resumes_sessions());
    let mut hdp_planned = match hdp_inputs.filter(|_| !is_cli_command) {
        Some(inputs) => {
            let question = asked.clone();
            let active_path = hdp_path.map(str::to_string);
            let model = config.model.clone();
            let provider = config.provider.clone();
            let account = config.account_id().unwrap_or_default().to_string();
            let resumed = hdp_resumed.clone();
            let writes = write_access;
            tokio::task::spawn_blocking(move || {
                let turn = crate::standards::active::Turn { question: &question, active_path: active_path.as_deref(), model: &model, provider: &provider, account: &account, resumed: resumed.as_deref(), writes };
                let mut profile = crate::standards::active::compile(&inputs, &turn);
                let limits = crate::standards::active::Limits::for_turn(&provider, &model, &inputs.conversation_id, resumed.as_deref());
                crate::standards::active::plan(&inputs, &turn, &mut profile, limits)
            })
            .await
            .ok()
        }
        None => None,
    };
    // Not every obligation fitted and the repository is strict: the turn explains, it does not write.
    // On an engine whose read-only mode is only a request, it runs without the repository at all,
    // and on Codex the user's own MCP servers, which its sandbox does not confine, are switched off.
    let hdp_held = hdp_planned.as_mut().and_then(|planned| crate::standards::active::held_access(planned, &*config.engine));
    let hdp_text_only = hdp_held.as_ref().is_some_and(|held| held.text_only);
    if let Some(held) = hdp_held {
        write_access = false;
        allowed_tools = held.allowed_tools;
        turn_mcp = if config.provider == "codex" {
            crate::chat_mcp::TurnMcp { block: crate::chat_mcp::codex_read_only_block(&config.binary, &env).await, ..Default::default() }
        } else {
            crate::chat_mcp::TurnMcp::default()
        };
    }
    let hdp_profile = hdp_planned.as_ref().map(|planned| planned.text.clone()).unwrap_or_default();
    if let Some(planned) = hdp_planned.as_ref() {
        let profile_chars = planned.text.chars().count();
        said.note(crate::standards::active::PROFILE_BLOCK, profile_chars, !planned.text.is_empty());
    }
    let protected_hdp = if is_cli_command {
        String::new()
    } else if local_hdp {
        // It rides the local agent's system prompt, outside the block: the block gets what it leaves.
        let protected = format!("{hdp_profile}{hdp_note}");
        compiler.reserve(protected.chars().count());
        protected
    } else {
        compiler.add(Piece::new("hdp_profile", Origin::Hdp, Tier::Mandatory, hdp_profile.clone()));
        compiler.add(Piece::new("hdp_guidance", Origin::Hdp, Tier::Essential, hdp_note.clone()));
        String::new()
    };
    // Everything offered above, decided at once (`context::compiler`).
    let mut manifest = None;
    // Everything appended above is addressed to a model answering a question. A command is not one
    // — see the note where `is_cli_command` is decided — so it goes as the user wrote it, and the
    // CLI can recognise it. Last, so no note added later can quietly re-break this.
    if is_cli_command {
        engine_message = asked.clone();
        said = crate::context::said::Blocks::new(&conversation_id, None);
    } else {
        let (compiled, sources) = compiler.finish(&mut engine_message, &mut said);
        context_sources.extend(sources);
        manifest = Some(compiled);
    }

    let started = std::time::Instant::now();

    // Published to the whole process before the engine is launched, and dropped by the guard on
    // every route out of this function. This is what lets a window that opened *after* the question
    // was asked — a detached satellite, a re-attached main window, a workspace the user came back
    // to — rebuild the spinner, the Stop button and the delta target instead of showing a
    // conversation that looks idle while the CLI is plainly still working. See `InflightTurn`.
    let _inflight = mark_inflight(InflightTurn {
        conversation_id: conversation_id.clone(),
        run_id: run_id.clone().unwrap_or_default(),
        message_id: assistant_message_id.clone(),
        provider: config.provider.clone(),
        started_at_ms: chrono::Utc::now().timestamp_millis(),
        turn,
        workspace_chat: workspace_scope.then(|| conversation.workspace_id.clone()),
        cwd: cwd.clone(),
    });

    // Only where there is a working copy to snapshot. A repo-less turn writes nothing by design,
    // and a checkpoint of an empty scratch directory would be an undo button for nothing. A plan
    // turn on an engine that enforces read-only writes nothing either — no snapshot at all.
    let snapshot = !(plan && config.engine.enforces_read_only());
    // A workspace chat may write in any of its repositories: one restore point in each. All of them
    // — the bound repository's too — are taken in parallel and off the async thread, and none is
    // pruned yet: only a turn that changed files keeps its checkpoint, and only then does the cap
    // apply (`checkpoint::settle_turn`), so a read-only question never evicts a real one.
    let mut snapshot_paths: Vec<String> = project.iter().map(|p| p.local_path.clone()).collect();
    snapshot_paths.extend(ws_extra_dirs.iter().cloned());
    // Not for a turn already stopped: snapshotting every repository of a workspace is the slowest
    // step before the engine, and the engine call below ends at once as cancelled.
    let taken: Vec<(String, Option<String>)> = if snapshot && !stopped() {
        let ids = crate::git::checkpoint::snapshot_turn(&snapshot_paths, "chat").await;
        snapshot_paths.into_iter().zip(ids).collect()
    } else {
        Vec::new()
    };
    // A conversation about no repository: the accounts the user connected and the box a credential is
    // typed in. A repository's chat gets its own server where the run starts (`ai::run`).
    let own_tools = if write_access && project.is_none() && !workspace_scope && takes_servers {
        crate::codemap::mcp::for_repo_less_chat(&cwd, full_access).inspect(|(_, grant)| grant.for_provider(&config.provider))
    } else {
        None
    };
    // Kept for the title run below; `app` moves into the run's scope.
    let title_app = app.clone();
    // Which chat this run is a turn of, for the chat tools it may call (`chat_refs`).
    let _run_mark = run_id
        .as_deref()
        .map(|run| crate::chat_refs::delegate::mark_run(run, &conversation_id, &conversation.workspace_id));
    // Boxed for the reason the repository chat's is (`send_chat_message`): the wrappers' by-value
    // moves are stack copies in a debug build.
    // Which chat a question of this turn comes from (`agentcli::origin`), so an approval names it and
    // is shown where it is. A workspace's chats share one folder: the session of this turn's own
    // grant is what tells them apart.
    let asking_session = ws_knowledge.as_ref().or(own_tools.as_ref()).map(|(_, grant)| grant.session());
    let _asking = crate::agentcli::origin::Asking::turn(
        &cwd,
        asking_session.as_deref(),
        crate::agentcli::origin::AskChat {
            kind: if workspace_scope { "workspace" } else { "chat" },
            conversation_id: conversation_id.clone(),
            workspace_id: conversation.workspace_id.clone(),
            project_id: project.as_ref().map(|p| p.id.clone()),
        },
    );
    // What this turn carries besides the question, for «Ver lo enviado» (`ai_sent`).
    let memories = crate::ai_sent::Ledger::memories_of(manifest.as_ref(), Vec::new());
    let ledger = crate::ai_sent::Ledger { conversation: conversation_id.clone(), asked_chars: asked.chars().count(), said: said.tally(), manifest, memories };
    let (result, mut trace) = ai_runs::scoped_with_trace(app, run_id, crate::context::need::within(judgement, crate::standards::selection::within(protected_hdp, async {
        // The token was made before the run began: from here its `app_run` steps land in this turn's log.
        if let Some((_, grant)) = &ws_knowledge {
            grant.attach_current_run();
        }
        crate::subagent_gate::within(subagents, crate::ai_sent::with_ledger(ledger, Box::pin(ai::chat_turn(
            &*config.engine,
            &config.binary,
            &config.model,
            ai::ChatTurn {
                contexts: &contexts,
                message: &engine_message,
                session_id: session_id.as_deref(),
                allowed_tools: &allowed_tools,
                cwd: &cwd,
                system_prompt: system_prompt.as_deref(),
                auto_approve_edits: write_access,
                stream_deltas,
                // Empty means the conversation never touched the control, which is not the same as
                // "medium": it leaves whatever the user configured in the CLI itself in charge.
                effort: (!conversation.effort.is_empty()).then_some(conversation.effort.as_str()),
                attachments: &attachments,
                // A turn that may not write asks its engine for the strongest read-only mode that
                // engine's CLI enforces — see the module docs, §1, for which ones that is.
                read_only: !write_access,
                mcp_block: crate::standards::tools::without_standalone(turn_mcp.block.clone(), &cwd),
                app_mcp: turn_mcp.app.iter().cloned().chain(ws_knowledge.as_ref().or(own_tools.as_ref()).map(|(server, _)| server.clone())).chain(browser.clone()).collect(),
                json_schema: None,
                extra_dirs: &ws_extra_dirs,
                text_only: hdp_text_only,
                asks_tool_permissions: true,
                // «Completo» in the composer: this turn asks nothing (`AiInvocation::full_access`).
                // A turn that may not write keeps every question it has.
                full_access: full_access && write_access,
            },
        ))))
        .await
    })))
    .await;
    let response_time_ms = started.elapsed().as_millis() as i64;
    // Each restore point is kept, with the files it differs in, when the turn changed something
    // there — the per-turn review under the answer reads them. The rest are dropped. A cancelled or
    // failed turn is settled the same way: whatever it managed to write stays reviewable.
    let mut ws_changes: Vec<serde_json::Value> = Vec::new();
    let mut hdp_changed: Vec<String> = Vec::new();
    for change in crate::git::checkpoint::settle_turn(taken).await {
        // The bound repository's checkpoint is kept in its list; only a workspace chat files it
        // against the row.
        hdp_changed.extend(change.paths.iter().cloned());
        if project.as_ref().is_some_and(|p| p.local_path == change.path) {
            continue;
        }
        let repo = ws_repos.iter().find(|repo| repo.path == change.path).map(|repo| repo.name.clone()).unwrap_or_default();
        ws_changes.push(serde_json::json!({ "repo": repo, "path": change.path, "id": change.id, "paths": change.paths }));
    }
    let turn_checkpoints = (!ws_changes.is_empty()).then(|| serde_json::Value::Array(ws_changes).to_string());
    // After the run, not before: it is cached per binary, so only the first turn of an app session
    // pays for the probe and it never sits between send and the engine starting.
    let engine_version = ai::engine_version(&config.binary).await;
    let interrupted_session = crate::chat_pause::session_of(&trace);
    trace.retain(|line| line.stream != crate::chat_pause::SESSION_TRACE_STREAM);
    let trace_json = (!trace.is_empty()).then(|| serde_json::to_string(&trace).unwrap_or_default());
    // What the user wrote while the turn ran and the model read in it (`crate::steer`): filed with
    // the question it joined, answered or failed alike — the row was written before the run.
    let steered = run_key.as_deref().map(crate::steer::take_absorbed).unwrap_or_default();
    if !steered.is_empty() {
        if let Ok(conn) = db.0.lock() {
            let _ = conn.execute(
                "UPDATE chat_messages SET content = ?1 WHERE id = ?2",
                rusqlite::params![crate::steer::with_steers(&message, &steered), question_id],
            );
        }
    }

    // The files this turn produced, as a JSON array of relative paths — or `None`, which is what
    // the overwhelming majority of turns write, so the column stays empty rather than holding two
    // characters on every row ever stored.
    //
    // Computed here rather than at either call site because **both** of them need it: a turn that
    // failed halfway may still have left a file behind, and the user is entitled to whatever it
    // managed to write. Losing it because the run ended badly would be the app throwing away work
    // that exists on disk.
    let produced_paths = if may_generate_files {
        super::chat_attach::outputs_since(&conversation_id, &outputs_before)
    } else {
        Vec::new()
    };
    let produced = || {
        (!produced_paths.is_empty()).then(|| serde_json::to_string(&produced_paths).unwrap_or_default())
    };

    // A held turn that changed files anyway: the hold did not hold, and the banner says so.
    if let Some(planned) = hdp_planned.as_mut().filter(|_| !hdp_changed.is_empty()) {
        planned.note_breach(hdp_changed.clone());
    }
    // The standards (`crate::standards`): a turn that changed files is checked by CodeFlow — the
    // layout of new files, the approved checks and the HDP rules — and the next turn is told once.
    // After the delivery is settled, so the check names the profile this turn was given; and for a
    // turn that stopped or failed too, since what it wrote before stopping is part of the work.
    let mut hdp_rebuild = false;
    let run = match result {
        Ok(run) => {
            let settled = said.settle_with(run.session_id.as_deref(), run.context_tokens);
            if let Some(planned) = hdp_planned.take() {
                hdp_rebuild = planned.rebuild_session;
                crate::standards::active::settle(planned.pending, run.session_id.as_deref(), settled);
            }
            crate::harness::evidence::after_turn(&conversation_id);
            run
        }
        Err(e) => {
            if let Some(planned) = hdp_planned.take() {
                crate::standards::active::abandon(planned.pending);
            }
            crate::harness::evidence::after_turn(&conversation_id);
            let cancelled = e.starts_with(ai_runs::CANCELLED_MARKER);
            // The session this turn resumed is gone from the CLI's own store: every later turn
            // would fail the same way while the row keeps naming it. Dropped below, so the next
            // question opens a fresh session and is handed the transcript (`replayed_prefix`).
            let stale = !cancelled && session_id.is_some() && ai::is_stale_session_error(&e);
            let e = if stale { ai::stale_session_note(&e) } else { e };
            if let Ok(conn) = db.0.lock() {
                if stale {
                    let _ = conn.execute(
                        "UPDATE chat_conversations SET engine_session_id = NULL, context_tokens = NULL WHERE id = ?1",
                        rusqlite::params![conversation_id],
                    );
                }
                // A failure is worth a mark too — arguably more than an answer is. A run that died
                // while the user was in another conversation is exactly the thing that otherwise
                // goes unnoticed until they wonder why a thread never replied. A turn the user
                // *stopped* is not: they were there, they did it, and there is nothing new to see.
                if !cancelled {
                    let _ = chat_queries::set_unread(&conn, &conversation_id, true);
                }
                let _ = chat_queries::append_message(
                    &conn,
                    &ChatMessageRow {
                        id: assistant_message_id.clone(),
                        conversation_id: conversation_id.clone(),
                        turn,
                        role: "assistant".to_string(),
                        // A cancelled turn has no content to keep — the user stopped it, and
                        // storing the marker string would put "RUN_CANCELLED::" in a bubble. A
                        // failed one keeps the error, because days later that sentence is the only
                        // thing that explains why a run died (out of credit, CLI gone).
                        content: if cancelled { String::new() } else { e.clone() },
                        provider: Some(config.provider.clone()),
                        // No model: the CLI never got far enough to report one. *Which* engine and
                        // version failed is what makes it diagnosable, and both are recorded.
                        model: None,
                        engine_version: engine_version.clone(),
                        response_time_ms: Some(response_time_ms),
                        is_error: !cancelled,
                        is_cancelled: cancelled,
                        trace: trace_json.clone(),
                        // A turn that failed may still have written something before it did, and
                        // the user is entitled to whatever that was.
                        outputs: produced(),
                        created_at: String::new(),
                        engine_compaction: None,
                    },
                );
                // A turn that failed halfway may have changed files all the same.
                if let Some(checkpoints) = turn_checkpoints.as_deref() {
                    let _ = chat_queries::set_turn_checkpoints(&conn, &assistant_message_id, &conversation_id, checkpoints);
                }
                // «Pausar» (`crate::chat_pause`): what a stop drops, a pause keeps — the session the
                // turn ran in, so «Continuar» resumes it with everything done up to the cut, and the
                // sub-agents it left half done, for the next turn's note.
                if cancelled && run_key.as_deref().is_some_and(ai_runs::take_paused) {
                    let pause = crate::chat_pause::Pause {
                        at: chrono::Utc::now().to_rfc3339(),
                        pending: crate::chat_pause::unfinished(&trace),
                        resume_at: 0,
                        // The row's `engine_session_id` holds it here, below.
                        session: None,
                        limit: run_key.as_deref().and_then(crate::session_guard::take_limit),
                    };
                    let _ = chat_queries::set_paused(&conn, &conversation_id, Some(&pause));
                    if let Some(session) = interrupted_session.filter(|_| config.engine.resumes_sessions()) {
                        let _ = conn.execute(
                            "UPDATE chat_conversations SET engine_session_id = ?2 WHERE id = ?1",
                            rusqlite::params![conversation_id, session],
                        );
                    }
                }
                let _ = chat_queries::set_message_notes(
                    &conn,
                    &assistant_message_id,
                    &chat_queries::TurnNotes {
                        context: context_sources.clone(),
                        // What it spent before it failed or was stopped, when the CLI said.
                        usage: run_key.as_deref().and_then(ai::take_failed_usage).filter(|usage| !usage.is_empty()),
                        unprotected_dirs: ws_unprotected.clone(),
                        ..Default::default()
                    },
                );
            }
            if let Some(t) = shared_turn.take() {
                crate::collab::chat::finish(t, None, &config.provider, serde_json::Value::Null).await;
            }
            return Err(e);
        }
    };

    let (created_at, wants_title) = {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        let row = ChatMessageRow {
            id: assistant_message_id.clone(),
            conversation_id: conversation_id.clone(),
            turn,
            role: "assistant".to_string(),
            content: run.text.clone(),
            provider: Some(config.provider.clone()),
            model: run.model.clone(),
            engine_version: engine_version.clone(),
            response_time_ms: Some(response_time_ms),
            is_error: false,
            is_cancelled: false,
            trace: trace_json.clone(),
            outputs: produced(),
            created_at: String::new(),
            engine_compaction: run.compaction.as_ref().and_then(|c| serde_json::to_string(c).ok()),
        };
        match chat_queries::append_message(&conn, &row) {
            Ok(()) => {
                // The artifacts the answer carries, filed by name (`chat_refs::artifacts`).
                crate::chat_refs::file_and_announce(
                    &title_app,
                    &conn,
                    &crate::chat_refs::artifacts::Origin {
                        workspace_id: &conversation.workspace_id,
                        surface: if conversation.workspace_scope { "ws" } else { "chat" },
                        conversation_id: &conversation_id,
                        project_id: conversation.project_id.as_deref(),
                        message_id: &assistant_message_id,
                    },
                    &run.text,
                );
                // What the question cited (`links::capture`): «this chat mentions that».
                crate::links::capture::record_and_announce(
                    &title_app,
                    &conn,
                    &crate::chat_refs::artifacts::Origin {
                        workspace_id: &conversation.workspace_id,
                        surface: if conversation.workspace_scope { "ws" } else { "chat" },
                        conversation_id: &conversation_id,
                        project_id: conversation.project_id.as_deref(),
                        message_id: &assistant_message_id,
                    },
                    &asked,
                );
                if let Some(checkpoints) = turn_checkpoints.as_deref() {
                    let _ = chat_queries::set_turn_checkpoints(&conn, &assistant_message_id, &conversation_id, checkpoints);
                }
                let _ = chat_queries::set_message_notes(
                    &conn,
                    &assistant_message_id,
                    &chat_queries::TurnNotes {
                        context: context_sources.clone(),
                        usage: run.usage.clone().filter(|usage| !usage.is_empty()),
                        unprotected_dirs: ws_unprotected.clone(),
                        ..Default::default()
                    },
                );
                // An answer has landed. Marked unread here rather than left to the frontend,
                // because the window that asked the question is not necessarily the one looking at
                // it — a turn started in the quick-ask box, or in a detached window, lands in a
                // conversation the main sidebar is also drawing. Whichever window *is* showing this
                // conversation clears the flag as the reply arrives, so it never flashes there.
                let _ = chat_queries::set_unread(&conn, &conversation_id, true);
                // Written back so the next turn resumes this session, and so the transcript can say
                // which model answered when the engine picked for itself.
                // An engine the user re-picked while this turn ran (`chat_set_engine` takes no
                // lease, on purpose: the picker must not freeze during a long answer) is theirs and
                // stays. Writing this turn's provider, model and account over it reverted the pick
                // without a word. A provider or account switch also dropped the session — the one
                // this turn reports belongs to the engine that was replaced, so it is not kept.
                let now_row = chat_queries::get_conversation(&conn, &conversation_id).ok().flatten();
                let repicked = now_row.as_ref().filter(|row| {
                    row.provider != conversation.provider
                        || row.account_id != conversation.account_id
                        || row.model != conversation.model
                });
                let switched = repicked.is_some_and(|row| {
                    row.provider != conversation.provider || row.account_id != conversation.account_id
                });
                let (kept_provider, kept_account, kept_model) = match repicked {
                    Some(row) => (row.provider.clone(), row.account_id.clone(), Some(row.model.clone())),
                    None => (config.provider.clone(), config.account_id().map(str::to_string), None),
                };
                let _ = chat_queries::update_session(
                    &conn,
                    &conversation_id,
                    // A run that reported no session (some engines, some exits) keeps the one the
                    // row had: writing NULL over it made the next turn forget the whole thread.
                    // A rule of the profile flipped (MUST ↔ MUST NOT): the session that holds the old
                    // one is not resumed, the next turn opens a fresh one with the transcript.
                    if switched || hdp_rebuild {
                        None
                    } else {
                        run.session_id.as_deref().or(now_row.as_ref().and_then(|row| row.engine_session_id.as_deref()))
                    },
                    &kept_provider,
                    kept_account.as_deref(),
                    kept_model.as_deref().unwrap_or_else(|| run.model.as_deref().unwrap_or(&config.model)),
                    // The engine's own figure for what it was holding on the last step of this
                    // turn — see `AiRun::context_tokens` for why that is a different number from
                    // `usage.input_tokens` and why the meter must not use the latter. `None` from
                    // every engine but Claude today, and `None` leaves whatever was measured last
                    // standing rather than emptying the gauge.
                    run.context_tokens,
                );
                // The engine compacted and did not say how much it kept: the figure from before is
                // the session it threw away, and leaving it standing would have the meter (and the
                // 80 % check before the next turn) compact a session that is already small.
                if run.compaction.is_some() && run.context_tokens.is_none() {
                    let _ = conn.execute(
                        "UPDATE chat_conversations SET context_tokens = NULL WHERE id = ?1",
                        rusqlite::params![conversation_id],
                    );
                }
                let created_at = chat_queries::list_messages(&conn, &conversation_id, false)
                    .ok()
                    .and_then(|rows| {
                        rows.into_iter().find(|m| m.id == assistant_message_id).map(|m| m.created_at)
                    })
                    .unwrap_or_else(|| chrono::Utc::now().to_rfc3339());
                // Its first answer: the thread is named after what was asked — see `chat_title`.
                (created_at, chat_queries::awaits_written_title(&conn, &conversation_id).unwrap_or(false))
            }
            // The reply is already in hand; a failed *write* must not cost the user their answer.
            // It is returned anyway, stamped with the time it arrived rather than the time it was
            // filed.
            Err(_) => (chrono::Utc::now().to_rfc3339(), false),
        }
    };
    if wants_title {
        crate::chat_title::spawn(
            &title_app,
            Some(conversation.workspace_id.clone()),
            asked,
            crate::chat_title::Target::Chat { conversation_id: conversation_id.clone() },
        );
    }
    if let Some(t) = shared_turn.take() {
        let changes = crate::collab::chat::changes_of(turn_checkpoints.as_deref());
        crate::collab::chat::finish(t, Some(&run.text), &config.provider, changes).await;
    }

    Ok(ChatReply {
        steered,
        account_id: config.account_id().map(str::to_string),
        text: run.text,
        session_id: run.session_id,
        model: run.model,
        provider: config.provider,
        engine_version,
        created_at,
        response_time_ms,
        message_id: assistant_message_id,
        compacted: auto_compacted,
        // Re-derived from the JSON that was stored, so the reply and the row can never disagree
        // about what this turn made.
        outputs: produced_paths,
        checkpoints: turn_checkpoints,
        context_tokens: run.context_tokens,
        engine_compaction: run.compaction.clone(),
        learned_memory,
        learned_outcome,
        context: context_sources,
        usage: run.usage.filter(|usage| !usage.is_empty()),
        unprotected_dirs: ws_unprotected,
    })
}

/// One turn answered by a flow — see the branch at the top of [`chat_send`]. The question and the
/// answer are filed like any engine's, so the transcript, the unread mark and the title behave the
/// same; a failed run is an error bubble with the flow's own reason.
async fn flow_turn(
    app: &AppHandle,
    db: &State<'_, Db>,
    conversation: &crate::db::models::ChatConversation,
    flow_id: &str,
    message: &str,
    run_id: Option<String>,
) -> Result<ChatReply, String> {
    let conversation_id = conversation.id.clone();
    let _lease = ai_locks::acquire_key(&conversation_id).ok_or_else(|| {
        let name = if conversation.title.trim().is_empty() { &conversation_id } else { &conversation.title };
        format!("{}{name}", ai_locks::BUSY_MARKER)
    })?;
    let (turn, history) = {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        // The whole thread, every message whole: a flow keeps no session, and what it is not handed
        // here it does not know.
        let history: Vec<serde_json::Value> = chat_queries::list_messages(&conn, &conversation_id, false)
            .map_err(|e| e.to_string())?
            .into_iter()
            .filter(|row| !row.is_error && !row.is_cancelled && !row.content.trim().is_empty())
            .map(|row| serde_json::json!({ "role": row.role, "text": row.content }))
            .collect();
        let turn = chat_queries::next_turn(&conn, &conversation_id).map_err(|e| e.to_string())?;
        chat_queries::append_message(
            &conn,
            &ChatMessageRow {
                id: uuid::Uuid::new_v4().to_string(),
                conversation_id: conversation_id.clone(),
                turn,
                role: "user".to_string(),
                content: message.to_string(),
                provider: Some("flow".to_string()),
                model: None,
                engine_version: None,
                response_time_ms: None,
                is_error: false,
                is_cancelled: false,
                trace: None,
                outputs: None,
                created_at: String::new(),
                engine_compaction: None,
            },
        )
        .map_err(|e| e.to_string())?;
        let _ = chat_queries::autotitle_from_first_message(&conn, &conversation_id);
        (turn, history)
    };
    let started = std::time::Instant::now();
    // Under the run id the composer's Stop cancels, like an engine's turn: stopping cancels the
    // flow's run too, rather than leaving the thread locked until the flow finishes on its own.
    let answer = ai_runs::scoped(app.clone(), run_id.clone(), async {
        let mut stop = run_id.as_deref().and_then(ai_runs::subscribe);
        crate::flows::triggers::chat_turn(app, flow_id, message, history, &conversation_id, &conversation.workspace_id, async move {
            ai_runs::cancelled(&mut stop).await
        })
        .await
    })
    .await;
    let response_time_ms = started.elapsed().as_millis() as i64;
    let assistant_message_id = uuid::Uuid::new_v4().to_string();
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    let (text, name) = match answer {
        Ok(value) => (
            value.get("text").and_then(serde_json::Value::as_str).unwrap_or_default().to_string(),
            value.get("name").and_then(serde_json::Value::as_str).unwrap_or_default().to_string(),
        ),
        Err(error) => {
            // Filed as an engine turn's failure or Stop is (see `chat_send`): a stopped turn has no
            // content and no unread mark — the person was there and did it.
            let cancelled = error.starts_with(ai_runs::CANCELLED_MARKER);
            if !cancelled {
                let _ = chat_queries::set_unread(&conn, &conversation_id, true);
            }
            let _ = chat_queries::append_message(
                &conn,
                &ChatMessageRow {
                    id: assistant_message_id,
                    conversation_id: conversation_id.clone(),
                    turn,
                    role: "assistant".to_string(),
                    content: if cancelled { String::new() } else { error.clone() },
                    provider: Some("flow".to_string()),
                    model: None,
                    engine_version: None,
                    response_time_ms: Some(response_time_ms),
                    is_error: !cancelled,
                    is_cancelled: cancelled,
                    trace: None,
                    outputs: None,
                    created_at: String::new(),
                    engine_compaction: None,
                },
            );
            return Err(error);
        }
    };
    chat_queries::append_message(
        &conn,
        &ChatMessageRow {
            id: assistant_message_id.clone(),
            conversation_id: conversation_id.clone(),
            turn,
            role: "assistant".to_string(),
            content: text.clone(),
            provider: Some("flow".to_string()),
            model: Some(name.clone()),
            engine_version: None,
            response_time_ms: Some(response_time_ms),
            is_error: false,
            is_cancelled: false,
            trace: None,
            outputs: None,
            created_at: String::new(),
            engine_compaction: None,
        },
    )
    .map_err(|e| e.to_string())?;
    let _ = chat_queries::set_unread(&conn, &conversation_id, true);
    let _ = chat_queries::update_session(&conn, &conversation_id, None, "flow", None, flow_id, None);
    let created_at = chat_queries::list_messages(&conn, &conversation_id, false)
        .ok()
        .and_then(|rows| rows.into_iter().find(|m| m.id == assistant_message_id).map(|m| m.created_at))
        .unwrap_or_else(|| chrono::Utc::now().to_rfc3339());
    Ok(ChatReply {
        steered: Vec::new(),
        account_id: None,
        text,
        session_id: None,
        model: Some(name),
        provider: "flow".to_string(),
        engine_version: None,
        created_at,
        response_time_ms,
        message_id: assistant_message_id,
        compacted: false,
        engine_compaction: None,
        outputs: Vec::new(),
        checkpoints: None,
        // A flow is no model with a window to fill.
        context_tokens: None,
        learned_memory: None,
        learned_outcome: None,
        context: Vec::new(),
        usage: None,
        unprotected_dirs: Vec::new(),
    })
}

/// The engine a repository conversation's next turn would have run on in the panel, when its chip
/// picked one — `chatStore.engineFor`'s `picked`. Absent: the last turn's engine, as there.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PickedEngine {
    provider: String,
    #[serde(default)]
    model: String,
    #[serde(default)]
    account: Option<String>,
}

/// Moves a conversation from the assistant panel's repository chat into this workspace, for good —
/// see `chat_queries::move_from_panel` for what it brings and why it keeps its repository.
///
/// It runs on the engine the panel would have answered its next question on: `picked` when the chip
/// picked one, else the last turn's engine, with the account resolved the way the panel resolves it.
/// The engine's session comes along only when that engine and account are the ones it lives under,
/// and not when a `/clear` is still waiting for its question (`conversation_resets`): that promised a
/// fresh start, and the thread's `context_resets` keeps the promise here — nothing before it is
/// replayed. Without a session for any other reason, the first turn here starts one and is handed the
/// transcript since the last `/clear`, as a change of account does.
///
/// Takes the conversation's own lease first, the one a panel turn takes: a turn running in it — from
/// this desk or a phone — refuses the move instead of being cut in half, and none starts while it
/// happens. The images change folders before the rows do and go back if the rows could not move.
#[tauri::command]
pub fn chat_move_from_panel(
    db: State<'_, Db>,
    project_id: String,
    conversation_id: String,
    picked: Option<PickedEngine>,
) -> Result<ChatConversation, String> {
    let _lease = ai_locks::acquire_key(&format!("panel::{conversation_id}"))
        .ok_or_else(|| "Hay una respuesta en curso en esta conversación: muévela cuando termine.".to_string())?;

    let (project, turns, resets, title, overrides, config) = {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        if chat_queries::get_conversation(&conn, &conversation_id).map_err(|e| e.to_string())?.is_some() {
            return Err("Esta conversación ya está en el Chat.".to_string());
        }
        let project = queries::get_project(&conn, &project_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Project not found".to_string())?;
        let turns = queries::get_conversation_messages(&conn, &project_id, &conversation_id).map_err(|e| e.to_string())?;
        let title = queries::conversation_title(&conn, &conversation_id).map_err(|e| e.to_string())?;
        let resets = queries::conversation_resets(&conn, &conversation_id).map_err(|e| e.to_string())?;
        let overrides = queries::get_setting(&conn, &crate::chat_mcp::panel_setting_key(&project_id))
            .map_err(|e| e.to_string())?
            .unwrap_or_default();
        // `chatStore.engineFor`, then `send_chat_message`'s resolution of it.
        let last = turns.iter().rev().find(|turn| turn.provider.is_some());
        let config = match (&picked, last) {
            (Some(engine), _) => load_ai_config_as(
                &conn,
                &engine.provider,
                engine.model.trim(),
                ai_accounts::Choice::parse(engine.account.as_deref()),
                Some(AiTask::Chat),
                Some(&project.workspace_id),
            )?,
            (None, Some(turn)) => load_ai_config_as(
                &conn,
                turn.provider.as_deref().unwrap_or_default(),
                turn.model.as_deref().unwrap_or_default(),
                ai_accounts::Choice::Auto,
                Some(AiTask::Chat),
                Some(&project.workspace_id),
            )?,
            (None, None) => load_ai_config_in(&conn, AiTask::Chat, Some(&project.workspace_id))?,
        };
        (project, turns, resets, title, overrides, config)
    };
    if turns.is_empty() {
        return Err("Esta conversación todavía no tiene nada que mover.".to_string());
    }

    // Where its context started again in the panel, as turn numbers here: each `/clear` before the
    // turn it started over at (a waiting one at the turn not asked yet), and each turn that ran as
    // another account — the panel drew a line there too, and resumed nothing across it.
    let placed = queries::place_context_resets(&turns, &resets);
    let clear = |turn: usize| ContextReset { turn: turn as i64, reason: "clear".into(), provider: None, account_id: None };
    let mut context_resets: Vec<ContextReset> = placed.turns.iter().map(|&turn| clear(turn)).collect();
    if placed.pending {
        context_resets.push(clear(turns.len()));
    }
    context_resets.extend(queries::account_breaks(&turns).into_iter().map(|(turn, provider, account_id)| ContextReset {
        turn: turn as i64,
        reason: "account".into(),
        provider: Some(provider),
        account_id,
    }));
    context_resets.sort_by_key(|reset| reset.turn);
    // The session lives under the engine and the account of the turn that last reported one.
    let last_session = turns.iter().rev().find(|turn| turn.engine_session_id.is_some());
    let engine_session_id = last_session
        .filter(|turn| {
            !placed.pending
                && turn.provider.as_deref() == Some(config.provider.as_str())
                && turn.account_id.as_deref() == config.account_id()
        })
        .and_then(|turn| turn.engine_session_id.clone());

    let moved_images = super::chat_attach::move_repo_attachments_to_chat(&conversation_id)?;
    let turns: Vec<ActivityLogEntry> = match &moved_images {
        Some((from, to)) => turns
            .into_iter()
            .map(|turn| ActivityLogEntry { question: turn.question.replace(from.as_str(), to), ..turn })
            .collect(),
        None => turns,
    };
    let moved = {
        let conn = db.0.lock().map_err(|e| e.to_string());
        conn.and_then(|conn| {
            chat_queries::move_from_panel(
                &conn,
                &chat_queries::PanelMove {
                    conversation_id: &conversation_id,
                    project_id: &project_id,
                    workspace_id: &project.workspace_id,
                    title: title.as_deref(),
                    provider: &config.provider,
                    model: &config.model,
                    account_id: config.account_id(),
                    engine_session_id: engine_session_id.as_deref(),
                    mcp_overrides: &overrides,
                    context_resets: &context_resets,
                    turns: &turns,
                },
            )
            .map_err(|e| e.to_string())
        })
    };
    match &moved {
        Err(_) if moved_images.is_some() => super::chat_attach::return_moved_attachments(&conversation_id),
        // Images attached in the panel's box and never sent go: they belonged to a message nobody
        // wrote, in a composer that no longer exists — carried here they would turn up staged in
        // this workspace's box, unexplained.
        Ok(_) if moved_images.is_some() => {
            let questions: Vec<&str> = turns.iter().map(|turn| turn.question.as_str()).collect();
            super::chat_attach::drop_unsent_attachments(&conversation_id, &questions);
        }
        _ => {}
    }
    moved
}

/// What a compaction did, for the window that asked for it.
#[derive(Serialize)]
pub struct ChatCompaction {
    /// The summary as filed. Returned rather than merely stored because the transcript shows it:
    /// the user is entitled to read the thing the engine will be told their conversation said.
    summary: String,
    /// The last turn the summary covers. Every message at or below this is now replayed as the
    /// summary instead of verbatim.
    through_turn: i64,
    /// Characters the next turn would have replayed before this ran, and after. The honest measure
    /// of what was bought, and it is in characters rather than tokens because these two numbers are
    /// counted here, exactly, rather than reported by anybody.
    before_chars: i64,
    after_chars: i64,
}

/// Replaces the earlier turns of a conversation with a summary the model writes of them.
///
/// # Why this exists at all
///
/// Five of the six engines resume a session and the sixth replays the transcript, and *both* paths
/// grow without bound: the resuming ones grow inside the CLI where this app cannot see it, and the
/// replaying one grows in [`replayed_prefix`] where it can, up to [`REPLAY_CHAR_BUDGET`] and then
/// by silently dropping its own beginning. Neither is something the user can act on, and on a
/// local model — where the window is small and the machine is the one paying for it — the second
/// one is the difference between a conversation that answers and one that starts forgetting the
/// question.
///
/// So compaction is the user-facing version of the truncation this file was already doing behind
/// their back: same shape, except that what replaces the dropped turns is a summary the model
/// wrote rather than nothing at all, and it is visible in the transcript rather than invisible.
///
/// # It is a turn, and it is honest about that
///
/// This runs the engine. It takes the same lease `chat_send` takes, for the same reason (a
/// conversation can do one thing at a time), it costs what a turn costs, and it can fail. What it
/// must never do is destroy anything: **no message is deleted**. The transcript on screen is
/// unchanged, `clear_compaction` puts the full replay back, and the only thing that is really gone
/// afterwards is the engine's own session — which is not recoverable and never was, since the same
/// thing happens on a provider switch.
///
/// # Already-compacted threads compact again
///
/// The material handed to the model is [`replayed_prefix`]'s output, which for a thread that has
/// been compacted once is *its summary plus the turns since*. Summarising that produces a summary
/// of the whole conversation rather than of its most recent half, which is what makes this
/// repeatable instead of a one-shot that leaves the tail growing again.
#[tauri::command]
pub async fn chat_compact(
    app: AppHandle,
    db: State<'_, Db>,
    conversation_id: String,
    run_id: Option<String>,
    guidance: Option<String>,
) -> Result<ChatCompaction, String> {
    let conversation = {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        chat_queries::get_conversation(&conn, &conversation_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "conversation not found".to_string())?
    };

    // The same exclusion a turn takes — and it has to be the *same* lease, not merely one of its
    // own, or the two would happily run at once. Compacting while an answer is being written would
    // summarise a conversation one turn shorter than the one on screen and then clear the session
    // that answer is about to be written back into. That lease is the conversation's own, as in
    // `chat_send` — a repository is shared and excludes nobody (see `ai_locks`).
    let busy = || {
        let name = if conversation.title.trim().is_empty() {
            &conversation_id
        } else {
            &conversation.title
        };
        format!("{}{name}", ai_locks::BUSY_MARKER)
    };
    let _lease = ai_locks::acquire_key(&conversation_id).ok_or_else(busy)?;

    let config = {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        conversation_config(&conn, &conversation, None, None)?
    };

    run_compaction(app, &db, &conversation_id, &config, guidance.as_deref(), run_id).await
}

/// The engine a conversation's next turn runs on, most specific first: what this turn asked for,
/// then what the conversation was opened on, then the global `chat` route.
///
/// The middle step is what keeps a reopened conversation answering on the engine *and account*
/// that wrote it after the user has changed their defaults — a thread whose second half ran as
/// another account would also have lost its session to it. A stamp naming an account that has since
/// been removed resolves afresh for the thread's workspace, and the session rule in [`chat_send`]
/// then drops the token it can no longer resume.
fn conversation_config(
    conn: &Connection,
    conversation: &ChatConversation,
    provider: Option<&str>,
    model: Option<&str>,
) -> Result<AiConfig, String> {
    let workspace = Some(conversation.workspace_id.as_str());
    match (provider, model) {
        (Some(p), Some(m)) if !p.trim().is_empty() && !m.trim().is_empty() => {
            load_ai_config_as(conn, p, m, ai_accounts::Choice::Auto, Some(AiTask::Chat), workspace)
        }
        _ if !conversation.provider.trim().is_empty() => {
            let stamped = match conversation.account_id.as_deref() {
                Some(id) => ai_accounts::Choice::Account(id.to_string()),
                None => ai_accounts::Choice::System,
            };
            load_ai_config_as(
                conn,
                &conversation.provider,
                &conversation.model,
                stamped,
                Some(AiTask::Chat),
                workspace,
            )
        }
        _ => load_ai_config_in(conn, AiTask::Chat, workspace),
    }
}

/// How full a conversation has to be before a turn compacts it on the way past.
///
/// Not at the brim, and the gap is the point: the compaction is itself a turn, and it has to send
/// the whole conversation to the model that is about to summarise it. A trigger at 95% would be a
/// trigger that fires when the summarising turn can no longer fit either — a limit that only
/// announces itself once it is too late to do anything about it.
///
/// Below the frontend meter's `CONTEXT_FULL_AT` (85 %), deliberately: the compaction has to happen
/// while the summarising turn still fits, so it runs before the ring turns red rather than after.
const AUTO_COMPACT_AT: f64 = 0.8;

/// Whether a turn may compact its conversation before running. **Unset means on.**
///
/// The default is the direction that cannot lose work. Off, a conversation that fills up gets a
/// silently truncated context or a refused prompt; on, it costs one extra turn, once, and says so.
/// The switch exists because it is the user's money, and because a conversation being summarised
/// by a model is a judgement call some people would rather make themselves.
pub const CHAT_AUTO_COMPACT_KEY: &str = "chat_auto_compact";

/// Compacts this conversation if what it is about to send is close to a limit, and says whether it
/// did.
///
/// # The two limits, and why only one of them is ever a guess
///
/// **The replay path is measured.** When the next turn opens a fresh session — a thread that has
/// never run, one whose provider changed, a branch, or any turn on Cline, which has no resume at
/// all — this function builds the very prefix that turn will send and counts it against
/// [`REPLAY_CHAR_BUDGET`]. That is not an estimate of anything: the budget is this app's own, and
/// overshooting it means this app silently drops the oldest turns. This is also the path a local
/// model takes, which is the case the whole feature was asked for.
///
/// **The resume path is only sometimes knowable.** There the app sends one message and the CLI
/// holds the rest, so the only figures available are the last turn's reported occupancy and
/// [`ai::context_window_for`]. Both have to be present: an engine that reports no usage, or a model
/// whose window this app will not guess at, gets no automatic compaction — and that is the right
/// refusal, because the alternative is spending a turn on a conversation that may have had all the
/// room in the world. The meter still shows those conversations their size, and the button is still
/// there.
///
/// A failed compaction is not a failed turn. If the model cannot be reached, or answers with
/// nothing, the question the user actually asked is sent anyway on the context that already
/// existed — which is exactly what would have happened without this feature.
async fn auto_compact_if_full(
    app: &AppHandle,
    db: &State<'_, Db>,
    conversation: &ChatConversation,
    config: &crate::commands::claude_cmd::AiConfig,
    session_id: Option<&str>,
    run_id: Option<&str>,
) -> bool {
    let resuming = session_id.is_some() && config.engine.resumes_sessions();
    // A live session of a CLI that compacts by itself is that CLI's to compact (see `compacts_itself`).
    if resuming && compacts_itself(config.engine.id()) {
        return false;
    }

    let full = {
        let Ok(conn) = db.0.lock() else { return false };
        needs_compacting(&conn, conversation, &config.model, resuming, REPLAY_CHAR_BUDGET)
    };
    if !full {
        return false;
    }

    // Under the turn's own run id, so the whole thing is one stoppable unit in the status bar and
    // one trace. It is honestly part of what this turn did — the user pressed send once and is
    // paying for two runs, and hiding the first would make the turn look inexplicably slow.
    // Said while it happens: the summary prints nothing, and a turn that sits silent for a minute
    // before it starts reads as hung rather than as the conversation being made to fit.
    if let Some(run) = run_id {
        crate::ai_runs::emit_compacting(app, run, true);
    }
    let outcome = run_compaction(
        app.clone(),
        db,
        &conversation.id,
        config,
        None,
        run_id.map(str::to_string),
    )
    .await;
    if let Some(run) = run_id {
        crate::ai_runs::emit_compacting(app, run, false);
    }
    match outcome {
        Ok(_) => true,
        Err(e) => {
            // Said to the log and not to the user: they asked a question, and the answer to it is
            // still coming. A toast about a housekeeping step they never requested would read as
            // their question having failed.
            eprintln!("automatic compaction skipped: {e}");
            false
        }
    }
}

/// Engines whose CLI compacts a resumed session by itself when it fills, and says nothing about it
/// — Codex, OpenCode and agy. While their session is alive the CLI is the one that compacts: this
/// app sees only the transcript on disk, which keeps growing after the CLI has already summarised
/// its session, so measuring that would compact a second time (one more paid turn, a summary of a
/// summary, and the CLI's own compaction thrown away with its session). The app still compacts
/// whenever it builds the history itself — a fresh session, a branch, another engine — and `/compact`
/// and the meter's button still compact on request.
///
/// Claude also compacts itself, but it reports how full its session is: measured, the app's 80 %
/// comes first between turns, and Claude's own stays as the net for a turn that fills up midway.
pub(crate) fn compacts_itself(engine: &str) -> bool {
    matches!(engine, "codex" | "opencode" | "gemini")
}

/// Whether this conversation is close enough to a limit that the next turn should summarise it.
///
/// Split from [`auto_compact_if_full`] so the decision can be tested without an engine: everything
/// above is plumbing, and this is the part that decides whether the user pays for an extra turn.
/// The two branches are measured against completely different things — see the doc there.
/// Whether a question is really one of the engine CLI's own commands, and must therefore reach it
/// untouched (see where this is called, in `chat_send`).
///
/// The first character, not a list of known commands: a custom command is a prompt file the CLI
/// expands by name, so appending to one corrupts it exactly as much as appending to `/compact`, and
/// this app cannot enumerate what every engine's install happens to define. The cost is that a
/// question which genuinely begins with `/` — a bare absolute path — goes without the style rules
/// for that one turn.
pub(crate) fn is_cli_command(asked: &str) -> bool {
    // The first word is the command's name: `/compact`, `/mi-comando`, `/plugin:review`. One with a
    // second `/` or a dot in it is a path (`/Users/ana/app.ts falla`), which is a question.
    let first = asked.trim_start().split_whitespace().next().unwrap_or_default();
    let Some(name) = first.strip_prefix('/') else { return false };
    !name.is_empty() && name.chars().all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | ':'))
}

fn needs_compacting(
    conn: &Connection,
    conversation: &ChatConversation,
    model: &str,
    resuming: bool,
    // What a replayed prefix may weigh: [`REPLAY_CHAR_BUDGET`], whatever the engine.
    budget: usize,
) -> bool {
    // Unset is on; a database that will not answer also reads as on, which is the direction that
    // keeps a broken read from silently removing a protection the user configured.
    let enabled = queries::get_setting(conn, CHAT_AUTO_COMPACT_KEY)
        .ok()
        .flatten()
        .map(|raw| raw != "false")
        .unwrap_or(true);
    if !enabled {
        return false;
    }
    if resuming {
        // Measured occupancy against a window this app is willing to name. Either one missing and
        // there is no question to answer: an engine that reports nothing, or a model whose window
        // is anybody's guess, would otherwise have a turn spent on a conversation that may have had
        // all the room in the world.
        match (conversation.context_tokens, ai::context_window_for(model)) {
            (Some(tokens), Some(window)) if window > 0 => {
                tokens as f64 / window as f64 >= AUTO_COMPACT_AT
            }
            // An engine that reports nothing (every CLI but Claude) still holds at least the
            // conversation itself, which is on disk: counted at the meter's 3.5 characters a token,
            // it is a floor — the session also carries the agent's prompt and every file it read —
            // so this triggers late rather than early, and never on a guess about the window.
            (None, Some(window)) if window > 0 => {
                session_chars(conn, conversation) as f64 / CHARS_PER_TOKEN / window as f64 >= AUTO_COMPACT_AT
            }
            _ => false,
        }
    } else {
        // The prefix this turn would carry, counted. An already-compacted thread counts its summary
        // rather than the turns it replaced, which is what stops a conversation re-triggering the
        // moment after it was compacted.
        //
        // Read at the widest budget and measured against this engine's: what matters is how much
        // conversation there is, not how much of it survives the cut.
        replayed_prefix(conn, &conversation.id)
            .map(|prefix| prefix.chars().count() as f64 >= budget as f64 * AUTO_COMPACT_AT)
            .unwrap_or(false)
    }
}

/// The meter's characters per token (`lib/contextWindow.ts`), for the estimate in
/// [`needs_compacting`].
const CHARS_PER_TOKEN: f64 = 3.5;

/// How much of this conversation its current session holds as text: the turns since the last
/// reset and past the compaction cut, plus the summary that stands in for the rest — what
/// [`replayed_prefix`] would replay, without its budget.
fn session_chars(conn: &Connection, conversation: &ChatConversation) -> usize {
    let through = conversation.compacted_through_turn.filter(|_| !conversation.compacted_summary.trim().is_empty());
    let starts_at = conversation.context_resets.iter().map(|reset| reset.turn).max();
    let Ok(messages) = chat_queries::list_messages(conn, &conversation.id, false) else { return 0 };
    let turns: usize = messages
        .iter()
        .filter(|m| !m.is_cancelled && !m.is_error)
        .filter(|m| starts_at.is_none_or(|start| m.turn >= start))
        .filter(|m| through.is_none_or(|cut| m.turn > cut))
        .map(|m| m.content.chars().count())
        .sum();
    turns + if through.is_some() { conversation.compacted_summary.chars().count() } else { 0 }
}

/// The body of a compaction, with no lease of its own.
///
/// Split out because it has two callers that hold the lease differently: [`chat_compact`], which
/// takes it, and [`chat_send`], which is already holding it when it decides the conversation is too
/// full to send into. A version that took the lease itself would deadlock the second caller against
/// itself — the most confusing possible failure, since the app would simply stop answering.
async fn run_compaction(
    app: AppHandle,
    db: &State<'_, Db>,
    conversation_id: &str,
    config: &crate::commands::claude_cmd::AiConfig,
    guidance: Option<&str>,
    run_id: Option<String>,
) -> Result<ChatCompaction, String> {
    let Summary { text: summary, through_turn, before_chars } =
        summarize(app, db, conversation_id, config, guidance, run_id, true).await?;

    let conn = db.0.lock().map_err(|e| e.to_string())?;
    chat_queries::set_compaction(&conn, conversation_id, &summary, through_turn)
        .map_err(|e| e.to_string())?;
    let after_chars = replayed_prefix(&conn, conversation_id)
        .map(|prefix| prefix.chars().count() as i64)
        .unwrap_or(0);

    Ok(ChatCompaction { summary, through_turn, before_chars, after_chars })
}

/// What a conversation comes to when its engine summarises it — what a compaction and a thread
/// continued elsewhere are both made of.
struct Summary {
    text: String,
    /// The last turn it covers: every exchange on disk when it was asked for.
    through_turn: i64,
    /// How long the replay it stands in for was, in characters.
    before_chars: i64,
}

/// Asks `config`'s engine for a [`Summary`] of everything `conversation_id` would replay, in a fresh
/// session, and files it nowhere: [`run_compaction`] files it on the conversation itself,
/// [`chat_continue_in_new_thread`] on the thread it opens. No lease of its own — both callers hold
/// the conversation's.
///
/// The conversation's own model writes it: the summary is all the chat will know of those turns
/// from then on, and a weaker model's précis is a chat that knows less (it ran on the engine's fast
/// model first for a day, 2026-12-05, to cost less — the same tokens, a cheaper reader). `fast`
/// keeps that model (`AiEngine::commit_message_model`: Haiku on Claude) as the second try, so a
/// compaction the conversation's model could not write is still written. Continuing in a new
/// thread does not ask for it.
async fn summarize(
    app: AppHandle,
    db: &State<'_, Db>,
    conversation_id: &str,
    config: &crate::commands::claude_cmd::AiConfig,
    guidance: Option<&str>,
    run_id: Option<String>,
    fast: bool,
) -> Result<Summary, String> {
    let (material, through_turn) = {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        // Exactly what the next fresh session would be sent — summary already folded in if this
        // thread has been compacted before. Asking the model to compress *that* rather than the raw
        // message list is what makes a second compaction cover the whole conversation instead of
        // only the part since the first one.
        let material = replayed_prefix(&conn, conversation_id)
            .ok_or_else(|| "there is nothing to compact yet".to_string())?;
        // The highest turn on disk, so every exchange that exists right now is covered. `next_turn`
        // is the one after it; a conversation with no messages never reaches here because
        // `replayed_prefix` already returned `None`.
        let through_turn =
            chat_queries::next_turn(&conn, conversation_id).map_err(|e| e.to_string())? - 1;
        (material, through_turn)
    };

    // Somewhere to run that is not the user's repository. Compacting reads a transcript and writes
    // a paragraph; it has no business in a working copy even when the conversation has one, and
    // this directory is the one the app already owns for this thread.
    let cwd = crate::paths::chat_conversation_outputs_dir(conversation_id);
    let before_chars = material.chars().count() as i64;
    let text = summarize_material(app, config, material, &cwd, guidance, run_id, fast).await?;
    Ok(Summary { text, through_turn, before_chars })
}

/// The summary of `material` — a conversation as its next fresh session would be told it — written
/// by `config`'s engine in a session of its own, in `cwd`. What [`summarize`] is made of, and what
/// the repository chat compacts with (`claude_cmd::repo_chat_compact`): the same instructions and
/// the same model order, whichever transcript it is.
pub(crate) async fn summarize_material(
    app: AppHandle,
    config: &crate::commands::claude_cmd::AiConfig,
    material: String,
    cwd: &std::path::Path,
    guidance: Option<&str>,
    run_id: Option<String>,
    fast: bool,
) -> Result<String, String> {
    std::fs::create_dir_all(cwd)
        .map_err(|e| format!("could not create the chat working directory: {e}"))?;

    // What the user typed after `/compact`, if anything. Appended rather than substituted: the
    // base prompt is what keeps the summary usable as context — no greeting, no commentary, the
    // identifiers kept — and "conserva sobre todo lo del esquema" is a steer on top of that, not a
    // replacement for it. A user who writes something that contradicts the base gets the base
    // honoured for the parts they did not mention, which is the behaviour that cannot lose
    // information.
    let instructions = match guidance.as_deref().map(str::trim).filter(|g| !g.is_empty()) {
        Some(extra) => format!(
            "{COMPACT_PROMPT}\n\nAdemás, el usuario pide expresamente para este resumen: {extra}"
        ),
        None => COMPACT_PROMPT.to_string(),
    };

    let quick = config.engine.commit_message_model();
    let models: Vec<&str> =
        if fast && !quick.is_empty() && quick != config.model { vec![&config.model, quick] } else { vec![&config.model] };
    let contexts = [("Conversación a compactar".to_string(), material)];
    let mut result = Err("no model to compact with".to_string());
    for (index, model) in models.iter().enumerate() {
        let last = index + 1 == models.len();
        let (attempt, _trace) = ai_runs::scoped_with_trace(app.clone(), run_id.clone(), async {
        ai::chat_turn(
            &*config.engine,
            &config.binary,
            model,
            ai::ChatTurn {
                contexts: &contexts,
                message: &instructions,
                // Always a fresh session. Resuming the one being compacted would hand the model
                // the full conversation *and* ask it to summarise a copy of the same conversation
                // it is already holding — twice the context, to make it smaller.
                session_id: None,
                allowed_tools: &config.engine.read_only_tools(),
                cwd: &cwd.to_string_lossy(),
                system_prompt: Some(COMPACT_SYSTEM_PROMPT),
                auto_approve_edits: false,
                // Nothing is watching: this produces one paragraph the user reads afterwards, not
                // a bubble that grows. A sink here would stream a summary into the message id of
                // whatever turn happened to be on screen.
                stream_deltas: None,
                // Deliberately not the conversation's level. Summarising is not the task the user
                // set that dial for, and a thread pinned to "max" would spend a reasoning budget
                // on a précis.
                effort: None,
                attachments: &[],
                // It reads a transcript and writes a paragraph; nothing else is its business — not
                // a tool, not a server, not the agent's own prompt (see `AiInvocation::text_only`).
                read_only: true,
                mcp_block: Vec::new(),
                app_mcp: Vec::new(),
                json_schema: None,
                extra_dirs: &[],
                text_only: true,
                asks_tool_permissions: false,
                full_access: false,
            },
        )
        .await
        })
        .await;
        // An answer with nothing in it is no summary either: the next model is asked.
        let usable = attempt.as_ref().is_ok_and(|run| !run.text.trim().is_empty());
        // Stopped by the user: not a reason to start it again on another model.
        let stopped = attempt.as_ref().is_err_and(|error| error.contains(ai_runs::CANCELLED_MARKER));
        result = attempt;
        if usable || stopped || last {
            break;
        }
    }

    let text = result?.text.trim().to_string();
    if text.is_empty() {
        // An engine that answered with nothing has not summarised anything, and filing an empty
        // summary would be the worst of both: the turns would stop being replayed and nothing would
        // stand in for them.
        return Err("the model returned an empty summary".to_string());
    }
    Ok(text)
}

/// Starts a new thread from the whole of this one — the way to go on with another engine, since a
/// thread keeps the provider it first answered on (see [`chat_set_engine`]).
///
/// The summary is written by **this thread's own engine** (the user's call, 2026-10-01): the model
/// that held the conversation is the one that knows what in it mattered. Same instructions as
/// `/compact`, plus whatever the user asked it to keep; the same lease, so it cannot run beside a
/// turn of this thread. **Nothing is created unless the summary is**: an engine that fails — out of
/// quota, say, which is a common reason to switch — leaves no thread behind, only its error.
///
/// The new thread carries that summary and nothing else ([`chat_queries::continue_into`]): no
/// message, no session, no file. The legend at its top says where it came from; on disk the two
/// share nothing, so deleting either leaves the other whole. This thread is not touched — its own
/// compaction, if it has one, stays as it was.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn chat_continue_in_new_thread(
    app: AppHandle,
    db: State<'_, Db>,
    conversation_id: String,
    provider: String,
    model: String,
    account: Option<String>,
    guidance: Option<String>,
    run_id: Option<String>,
) -> Result<ChatConversation, String> {
    if provider.trim().is_empty() || model.trim().is_empty() {
        return Err("Elige el modelo del hilo nuevo.".to_string());
    }
    let origin = {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        let origin = chat_queries::get_conversation(&conn, &conversation_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "conversation not found".to_string())?;
        if !chat_queries::has_messages(&conn, &conversation_id).map_err(|e| e.to_string())? {
            return Err("Esta conversación todavía no tiene nada que continuar.".to_string());
        }
        origin
    };

    // The lease a turn and a compaction take: summarising while an answer is being written would
    // hand the new thread a conversation one exchange short of the one on screen.
    let busy = || {
        let name = if origin.title.trim().is_empty() { &conversation_id } else { &origin.title };
        format!("{}{name}", ai_locks::BUSY_MARKER)
    };
    let _lease = ai_locks::acquire_key(&conversation_id).ok_or_else(busy)?;

    let config = {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        conversation_config(&conn, &origin, None, None)?
    };
    let summary = summarize(app, &db, &conversation_id, &config, guidance.as_deref(), run_id, false).await?;

    let conn = db.0.lock().map_err(|e| e.to_string())?;
    // Settled now and stamped, as for any new thread (see `chat_create_conversation`): the account
    // picked, or the one the thread's workspace uses for that provider.
    let account_id = ai_accounts::resolve(
        &conn,
        &provider,
        Some(AiTask::Chat.key()),
        Some(&origin.workspace_id),
        ai_accounts::Choice::parse(account.as_deref()),
    )
    .account_id;
    let continuation = Continuation {
        conversation_id: origin.id.clone(),
        title: origin.title.clone(),
        provider: config.provider.clone(),
        model: config.model.clone(),
        turns: summary.through_turn + 1,
        summary: summary.text,
    };
    chat_queries::continue_into(&conn, &origin, &provider, account_id.as_deref(), &model, &continuation)
        .map_err(|e| e.to_string())
}

/// Throws a conversation's summary away, so the whole transcript is replayed again.
///
/// Free and instant — nothing was deleted when it was compacted, so this is a column going back to
/// empty. It is offered because compaction is a judgement call the model makes about what mattered,
/// and a user who reads the summary and finds it dropped the thing they were working on needs a way
/// back that is not "start again".
#[tauri::command]
pub fn chat_uncompact(db: State<'_, Db>, conversation_id: String) -> Result<(), String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    chat_queries::clear_compaction(&conn, &conversation_id).map_err(|e| e.to_string())
}

/// What the summarising turn is told it is.
///
/// In Spanish because every other prompt this file writes is — see `REPO_LESS_PREAMBLE`. The
/// instruction not to address the user is load-bearing: this text is filed as the model's *own*
/// memory of the conversation and is replayed as context on the next turn, so a summary that opens
/// with "claro, aquí tienes el resumen" becomes a sentence the model later reads as something it
/// said to the user, about a request the user never made.
const COMPACT_SYSTEM_PROMPT: &str = "Eres un compactador de contexto. Recibes una conversación y \
    devuelves el resumen que sustituirá a esa conversación en la memoria del modelo. No hablas con \
    nadie: no saludes, no te presentes, no comentes la tarea, no preguntes nada. Devuelves \
    únicamente el resumen.";

/// What it is asked to do.
///
/// The list is what separates a useful compaction from a blurb. A summary that keeps only the
/// *topics* is the failure mode — "hablamos de la migración y de los tests" — because everything
/// the next turn actually needs is in the specifics: the identifiers, the decisions and, above all,
/// what is still open. Those are named one by one rather than left to the model's judgement about
/// what is important, since its judgement is precisely what has no access to the turn that has not
/// been asked yet.
const COMPACT_PROMPT: &str = "Resume la conversación anterior para que otra instancia tuya pueda \
    continuarla sin haberla leído. Conserva, en este orden: (1) qué quiere conseguir el usuario y \
    en qué punto va; (2) las decisiones que ya se tomaron y por qué; (3) los datos concretos que \
    harían falta para seguir — nombres de archivo, rutas, identificadores, versiones, fragmentos de \
    código imprescindibles, valores acordados; (4) lo que quedó pendiente o sin resolver. Omite los \
    saludos, las disculpas, los rodeos y todo lo que ya se descartó. Escribe en el idioma de la \
    conversación, en prosa breve con listas cuando ayuden, y no inventes nada que no esté en el \
    texto.";

/// The stored transcript, rendered for an engine that is about to see this conversation for the
/// first time — a branch, a provider switch, a session the CLI lost.
///
/// `None` when there is nothing to replay, which is both the ordinary first turn of a new
/// conversation and the case where a read failed: a conversation opening its session with no
/// context is the correct thing to do when its history cannot be read, and failing the turn over it
/// would refuse to answer a question the engine is perfectly able to answer.
fn replayed_prefix(conn: &Connection, conversation_id: &str) -> Option<String> {
    replayed_prefix_within(conn, conversation_id, REPLAY_CHAR_BUDGET)
}

/// The queued messages and the files a conversation carries, as contexts for the session that takes
/// it over (`context::handoff`). Files are not named to a cloud provider when the conversation ran
/// on the local agent. Read from what the frontend persisted, so no new channel exists to lose.
fn carried_context(conn: &Connection, conversation_id: &str, current: &str, cloud: bool) -> Vec<(String, String)> {
    use crate::context::handoff;
    let mut out = Vec::new();
    let keys = [format!("panel:ws:{conversation_id}"), format!("chat:{conversation_id}")];
    let blob = queries::get_setting(conn, "chat_queues").ok().flatten().unwrap_or_default();
    let pending = handoff::pending_from_queues(&blob, &keys, current);
    out.extend(handoff::pending_note(&pending).map(|note| ("Queued messages".to_string(), note)));
    let files = crate::commands::chat_attach::chat_conversation_attachments(conversation_id);
    if !files.is_empty() {
        let local_agent = chat_queries::list_messages(conn, conversation_id, false)
            .map(|rows| rows.iter().any(|row| row.provider.as_deref() == Some(crate::local_agent::PROVIDER_ID)))
            .unwrap_or(false);
        let note = if handoff::files_may_travel(cloud, local_agent) {
            handoff::files_note(&files.iter().map(|f| handoff::Carried { name: f.name.clone(), path: f.path.clone(), image: f.is_image }).collect::<Vec<_>>())
        } else {
            Some(handoff::FILES_WITHHELD.to_string())
        };
        out.extend(note.map(|note| ("Conversation files".to_string(), if cloud { crate::secret_scan::redact(&note).0 } else { note })));
    }
    out
}

/// [`replayed_prefix`] cut to `budget` characters.
fn replayed_prefix_within(conn: &Connection, conversation_id: &str, budget: usize) -> Option<String> {
    let conversation = chat_queries::get_conversation(conn, conversation_id).ok().flatten();
    // Read first, because it decides which of the messages below are eligible at all. A
    // conversation nobody has compacted — almost all of them — comes back `None` here, and
    // everything after this line behaves exactly as it did before compaction existed.
    let compaction = conversation.as_ref().and_then(|conversation| {
        let through = conversation.compacted_through_turn?;
        let summary = conversation.compacted_summary.trim().to_string();
        (!summary.is_empty()).then_some((summary, through))
    });
    // The last place its context started again in the assistant (a `/clear`, a change of account):
    // nothing before it is the conversation as far as the model is concerned.
    let starts_at = conversation
        .as_ref()
        .and_then(|conversation| conversation.context_resets.iter().map(|reset| reset.turn).max());
    // A thread continued from another starts from that one's summary, which is all it knows of it —
    // replayed even before its first turn has been asked, since that turn is the one that needs it.
    // Its own compaction, once it has one, was written from a prefix that already held this, so it
    // stands in for both.
    let inherited = conversation
        .as_ref()
        .and_then(|conversation| conversation.continued_from.as_ref())
        .map(|continuation| continuation.summary.trim().to_string())
        .filter(|summary| !summary.is_empty())
        // …unless the user has cleared since: nothing before the clear is the conversation any more.
        .filter(|_| starts_at.is_none());

    let messages = chat_queries::list_messages(conn, conversation_id, false).ok()?;
    if messages.is_empty() && inherited.is_none() {
        return None;
    }

    let all_messages = messages;
    let mut lines: Vec<String> = Vec::with_capacity(all_messages.len());
    for message in &all_messages {
        // A cancelled turn has no content, and an error is this app's sentence rather than the
        // model's — neither is part of the conversation, and replaying the second would have the
        // model trying to account for an error it did not produce.
        if message.is_cancelled || message.is_error || message.content.trim().is_empty() {
            continue;
        }
        if starts_at.is_some_and(|start| message.turn < start) {
            continue;
        }
        // Already inside the summary. Sending both is the one mistake compaction cannot survive: a
        // context carrying a precis of the first twelve turns *and* the first twelve turns is
        // longer than the one it replaced, which is the opposite of what the button promised.
        if compaction.as_ref().is_some_and(|(_, through)| message.turn <= *through) {
            continue;
        }
        let who = if message.role == "user" { "User" } else { "Assistant" };
        let content = message.content.replace(crate::steer::STEER_MARK, &format!("\n{}: ", crate::steer::ADDED_LABEL));
        lines.push(format!("{who}: {}", crate::follow_ups::plain(&content)));
    }
    // What the user added mid-turn that the replay does not carry whole — in the summary, or past the
    // budget (the tail kept below) — said again as written, so no summary is trusted with it.
    let tail_cut = lines.join("\n\n").chars().count() > budget;
    let added_in = |message: &crate::db::models::ChatMessageRow| -> Vec<String> {
        crate::steer::added_in(&message.content).into_iter().map(str::to_string).collect()
    };
    let user_rows: Vec<&crate::db::models::ChatMessageRow> = all_messages
        .iter()
        .filter(|m| m.role == "user" && !starts_at.is_some_and(|start| m.turn < start))
        .collect();
    let mut pinned_steers: Vec<String> = user_rows
        .iter()
        .filter(|m| compaction.as_ref().is_some_and(|(_, through)| m.turn <= *through))
        .flat_map(|m| added_in(m))
        .collect();
    if tail_cut {
        let told_tail = keep_tail(lines.join("\n\n"), budget);
        pinned_steers.extend(
            user_rows
                .iter()
                .filter(|m| !compaction.as_ref().is_some_and(|(_, through)| m.turn <= *through))
                .flat_map(|m| added_in(m))
                .filter(|steer| !told_tail.contains(steer.as_str())),
        );
    }
    let pinned = crate::steer::pinned(&pinned_steers.iter().map(String::as_str).collect::<Vec<_>>());
    // Messages an engine was handed that no stored message holds (the update that files them failed,
    // or the app went down first): the ledger kept them.
    lines.extend(crate::steer::unfiled(conn, conversation_id, None, &|text| all_messages.iter().any(|m| m.content.contains(text))));

    // The summary is kept **whole**, and the budget is spent on what came after it.
    //
    // The uncompacted path keeps the tail because recency is what a conversation mostly is. That
    // rule inverts the moment a summary exists: the summary *is* the earlier half, already paid
    // for with a turn and already as small as it will ever be, so trimming it from the front would
    // throw away the one thing the user spent that turn to keep and leave a context that is both
    // shorter and missing its own beginning.
    let header = match (compaction, inherited) {
        (Some((summary, _)), _) => format!(
            "Resumen de la parte anterior de esta conversación, hecho por ti mismo en una compactación \
             previa. Es lo único que queda de esos mensajes: trátalo como tu propia memoria de lo ya \
             hablado, no como algo que el usuario acabe de decir. Es un resumen y puede haber perdido \
             o torcido detalles: lo que diga del código o de archivos, compruébalo antes de afirmarlo.\n\n{summary}"
        ),
        (None, Some(summary)) => format!(
            "Esta conversación continúa otra anterior, que el modelo que la llevaba resumió para \
             empezar esta. Ese resumen es lo único que queda de ella: trátalo como tu propia memoria \
             de lo ya hablado, no como algo que el usuario acabe de decir. Es un resumen y puede haber \
             perdido o torcido detalles: lo que diga del código o de archivos, compruébalo antes de \
             afirmarlo.\n\n{summary}"
        ),
        (None, None) => {
            if lines.is_empty() {
                return None;
            }
            let tail = keep_tail(lines.join("\n\n"), budget);
            return Some(match pinned {
                Some(pinned) => format!("{pinned}\n\n{tail}"),
                None => tail,
            });
        }
    };
    let header = match pinned {
        Some(pinned) => format!("{header}\n\n{pinned}"),
        None => header,
    };
    if lines.is_empty() {
        return Some(keep_tail(header, budget));
    }
    let room = budget.saturating_sub(header.chars().count());
    let rest = keep_tail(lines.join("\n\n"), room);
    Some(format!("{header}\n\nMensajes posteriores al resumen, literales:\n\n{rest}"))
}

/// The last `budget` characters of `text`, cut on a character boundary and marked as cut.
///
/// `char_indices` rather than byte arithmetic because this text is the user's and is routinely not
/// ASCII — slicing mid-code-point would panic. A budget of zero yields the marker alone, which is
/// the honest answer when a summary has already spent the whole allowance.
fn keep_tail(text: String, budget: usize) -> String {
    if text.chars().count() <= budget {
        return text;
    }
    let skip = text.chars().count() - budget;
    let at = text.char_indices().nth(skip).map(|(i, _)| i).unwrap_or(text.len());
    format!("[…earlier turns omitted…]\n\n{}", &text[at..])
}

// ===================== the provider command surface =====================

/// The slash commands this provider can actually be sent, for the composer's `/` menu.
///
/// **Nothing here is invented, and an empty answer is a real answer.** The menu is a promise that
/// typing one of these does something; a curated list of plausible-looking commands for a CLI that
/// does not expand them in headless mode would fail on send, silently, as though the model had
/// ignored the instruction. Three of the six providers therefore return nothing at all, and the UI
/// offers "open in terminal" for those instead — which is the true answer: those commands exist,
/// they are just not reachable from `-p`.
///
/// Skills are not here: they have their own section and their own list, [`chat_provider_skills`].
#[tauri::command]
pub fn chat_provider_commands(
    db: State<'_, Db>,
    provider: String,
    account_id: Option<String>,
    workspace_id: Option<String>,
    project_id: Option<String>,
) -> Vec<ProviderCommand> {
    let (env, repo) = match db.0.lock() {
        Ok(conn) => (
            ai_accounts::resolve(
                &conn,
                &provider,
                Some("chat"),
                workspace_id.as_deref(),
                ai_accounts::Choice::parse(account_id.as_deref()),
            ),
            project_id
                .as_deref()
                .and_then(|id| queries::get_project(&conn, id).ok().flatten())
                .map(|project| std::path::PathBuf::from(project.local_path)),
        ),
        Err(_) => (ai_accounts::AccountEnv::system(&provider), None),
    };
    provider_commands(&provider, &env, repo.as_deref())
}

/// [`chat_provider_commands`] once the account and the repository are known — testable without a
/// database.
fn provider_commands(provider: &str, env: &ai_accounts::AccountEnv, repo: Option<&std::path::Path>) -> Vec<ProviderCommand> {
    match provider {
        "claude" => claude_commands(env, repo),
        "grok" => grok_slash_commands(),
        "gemini" => gemini_slash_commands(),
        // codex, opencode, cline — and anything unknown. See the doc above.
        _ => Vec::new(),
    }
}

/// Claude Code's built-in commands that do something useful in `-p`, each verified against the
/// installed CLI (2.1.266) rather than copied from a list: `/clear` answers with a
/// `conversation_reset` and a fresh session, `/context` with its usage table, `/compact` compacts
/// the resumed session ("Not enough messages to compact." on an empty one), `/usage` with the plan's
/// windows — all four without calling the model. `/init` and `/security-review` are prompts, so
/// they run like a question; both are about a repository, which is why they need one.
///
/// Most of the hundred-odd commands the handshake lists are interactive — `/config`, `/model`,
/// `/help` ("isn't available in this environment") — which is why this is an allow-list and the
/// handshake only confirms the install still has each one.
const CLAUDE_BUILTINS: [(&str, &str, bool); 6] = [
    ("/compact", "chat.cliCompact", false),
    ("/clear", "chat.cliClear", false),
    ("/context", "chat.cliContext", false),
    ("/usage", "chat.cliUsage", false),
    ("/init", "chat.cliInit", true),
    ("/security-review", "chat.cliSecurityReview", true),
];

/// Claude's: the verified built-ins, then the custom commands on disk — the user's, the
/// repository's and the enabled plugins' (`provider_skills::claude_commands`).
fn claude_commands(env: &ai_accounts::AccountEnv, repo: Option<&std::path::Path>) -> Vec<ProviderCommand> {
    let report = crate::claude::install_report(&env.key());
    let reported = |name: &str| {
        report.as_ref().is_none_or(|report| {
            report.slash_commands.is_empty() || report.slash_commands.iter().any(|known| known == name.trim_start_matches('/'))
        })
    };
    let mut out: Vec<ProviderCommand> = CLAUDE_BUILTINS
        .iter()
        .filter(|(_, _, needs_repo)| repo.is_some() || !needs_repo)
        .filter(|(name, _, _)| reported(name))
        .map(|(name, key, _)| ProviderCommand {
            name: name.to_string(),
            description: String::new(),
            description_key: Some(key.to_string()),
            source: "builtin".to_string(),
        })
        .collect();
    if let Some(config) = ai_accounts::claude_config_dir(env) {
        for command in crate::provider_skills::claude_commands(&config, repo, report.as_ref()) {
            if out.iter().any(|known| known.name == command.name) {
                continue;
            }
            out.push(ProviderCommand {
                name: command.name,
                description: command.description,
                description_key: None,
                source: command.source,
            });
        }
    }
    out
}

/// The MCP plan for one turn of `provider`, run as `env`, with `overrides` as stored — the user's
/// own servers switched as they were, plus the app's declared ones for `workspace_id` that are on.
pub(crate) async fn mcp_plan(
    db: &Db,
    workspace_id: &str,
    provider: &str,
    binary: &str,
    env: &ai_accounts::AccountEnv,
    overrides: &str,
) -> crate::chat_mcp::TurnMcp {
    let overrides = crate::chat_mcp::parse_overrides(overrides);
    let candidates = match db.0.lock() {
        Ok(conn) => {
            let store = crate::db::api_secrets::os_store();
            let _ = crate::mcp_registry::absorb_legacy(&conn, &store);
            Some(crate::mcp_registry::live_candidates(&conn, workspace_id, provider, &overrides))
        }
        Err(_) => None,
    };
    // The secrets are read with the database lock released, and off the async threads: a keychain
    // access prompt used to hold every database command behind it (`mcp_registry::LiveCandidates`).
    let app = match candidates {
        Some(candidates) => tokio::task::spawn_blocking(move || {
            crate::mcp_registry::unseal_live(candidates, &crate::db::api_secrets::os_store())
        })
        .await
        .unwrap_or_default(),
        None => Vec::new(),
    };
    let (servers, allowed) = native_mcp(provider, binary, env, None).await;
    crate::chat_mcp::plan(provider, &servers, &overrides, &allowed, app)
}

/// Whether a Grok turn of another conversation is running in `cwd` right now. Workspace chats share
/// one folder per workspace, and Grok's only per-run channel is the config file in it — so a turn
/// with nothing to hand over must not delete the file out from under one that is using it.
fn other_grok_turn_live(live: &[InflightTurn], cwd: &str, conversation_id: &str) -> bool {
    live.iter().any(|turn| turn.provider == "grok" && turn.cwd == cwd && turn.conversation_id != conversation_id)
}

/// Writes — or removes — the managed `.grok/config.toml` in a chat's folder. A file there that the
/// app did not write is left alone. `keep_for_others` leaves a managed file in place when this turn
/// has nothing to write (see [`other_grok_turn_live`]); the next turn to find the folder free
/// removes it.
fn write_grok_mcp(dir: &std::path::Path, app: &[crate::mcp_registry::LiveServer], keep_for_others: bool) {
    let file = dir.join(".grok").join("config.toml");
    let ours = std::fs::read_to_string(&file).map(|text| text.starts_with("# Managed by CodeFlow")).unwrap_or(true);
    if !ours {
        return;
    }
    match crate::mcp_registry::grok_config(app) {
        Some(text) => {
            let _ = std::fs::create_dir_all(dir.join(".grok"));
            let _ = std::fs::write(&file, text);
        }
        None if keep_for_others => {}
        None => {
            let _ = std::fs::remove_file(&file);
        }
    }
}

/// The user's own MCP servers for `provider`, and — for Claude — the ones their settings already
/// allow. See `crate::chat_mcp`.
async fn native_mcp(
    provider: &str,
    binary: &str,
    env: &ai_accounts::AccountEnv,
    cwd: Option<&std::path::Path>,
) -> (Vec<(String, String)>, std::collections::HashSet<String>) {
    match provider {
        "claude" => {
            let allowed = ai_accounts::claude_config_dir(env)
                .map(|config| crate::chat_mcp::claude_allowed_servers(&config))
                .unwrap_or_default();
            (crate::chat_mcp::claude_servers(env), allowed)
        }
        "codex" => (crate::chat_mcp::codex_servers(binary, env).await, Default::default()),
        "grok" => (
            crate::chat_mcp::parse_grok_servers(&crate::provider_skills::grok_inspect_json(binary, cwd).await),
            Default::default(),
        ),
        _ => (Vec::new(), Default::default()),
    }
}

/// The user's own MCP servers for `provider`, each with whether turns here run with it — for the
/// composer's switch list. `conversation_id` reads a free chat's switches; `project_id` a
/// repository's, for the panel. See `crate::chat_mcp`.
#[tauri::command]
pub async fn chat_mcp_servers(
    db: State<'_, Db>,
    provider: String,
    account_id: Option<String>,
    workspace_id: Option<String>,
    project_id: Option<String>,
    conversation_id: Option<String>,
) -> Result<Vec<crate::chat_mcp::McpServerView>, String> {
    let (env, overrides, binary, cwd) = {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        let env = ai_accounts::resolve(
            &conn,
            &provider,
            Some("chat"),
            workspace_id.as_deref(),
            ai_accounts::Choice::parse(account_id.as_deref()),
        );
        let overrides = match (conversation_id.as_deref(), project_id.as_deref()) {
            (Some(conversation), _) => chat_queries::get_conversation(&conn, conversation)
                .ok()
                .flatten()
                .map(|c| c.mcp_overrides)
                .unwrap_or_default(),
            (None, Some(project)) => queries::get_setting(&conn, &crate::chat_mcp::panel_setting_key(project))
                .ok()
                .flatten()
                .unwrap_or_default(),
            (None, None) => String::new(),
        };
        let binary = queries::get_setting(&conn, &format!("{provider}_binary_path"))
            .ok()
            .flatten()
            .filter(|path| !path.trim().is_empty())
            .unwrap_or_else(|| ai::engine_for(&provider).default_binary().to_string());
        let cwd = project_id
            .as_deref()
            .and_then(|id| queries::get_project(&conn, id).ok().flatten())
            .map(|project| std::path::PathBuf::from(project.local_path));
        (env, overrides, binary, cwd)
    };
    let (servers, allowed) = native_mcp(&provider, &binary, &env, cwd.as_deref()).await;
    let overrides = crate::chat_mcp::parse_overrides(&overrides);
    let mut views = crate::chat_mcp::views(&provider, &servers, &overrides, &allowed);
    // The app's declared servers, after the CLI's own — minus any the CLI has by the same name,
    // which is the one that would run.
    if let (Some(workspace), Ok(conn)) = (workspace_id.as_deref(), db.0.lock()) {
        let _ = crate::mcp_registry::absorb_legacy(&conn, &crate::db::api_secrets::os_store());
        for view in crate::mcp_registry::switch_views(&conn, workspace, &provider, &overrides) {
            if !servers.iter().any(|(name, _)| name == &view.name) {
                views.push(view);
            }
        }
    }
    Ok(views)
}

/// Switches one MCP server on or off for a free chat (`conversation_id`) or for a repository's
/// panel chat (`project_id`) — `enabled: None` puts it back to its default.
#[tauri::command]
pub fn chat_mcp_set(
    db: State<'_, Db>,
    conversation_id: Option<String>,
    project_id: Option<String>,
    server: String,
    enabled: Option<bool>,
) -> Result<(), String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    match (conversation_id.as_deref(), project_id.as_deref()) {
        (Some(conversation), _) => {
            let current = chat_queries::get_conversation(&conn, conversation)
                .map_err(|e| e.to_string())?
                .ok_or_else(|| "conversation not found".to_string())?
                .mcp_overrides;
            let next = crate::chat_mcp::with_override(&current, &server, enabled);
            chat_queries::set_mcp_overrides(&conn, conversation, &next).map_err(|e| e.to_string())
        }
        (None, Some(project)) => {
            let key = crate::chat_mcp::panel_setting_key(project);
            let current = queries::get_setting(&conn, &key).map_err(|e| e.to_string())?.unwrap_or_default();
            let next = crate::chat_mcp::with_override(&current, &server, enabled);
            queries::set_setting(&conn, &key, &next).map_err(|e| e.to_string())
        }
        (None, None) => Err("nothing to switch: name a conversation or a project".to_string()),
    }
}

/// The skills a person can pick in the composer: the workspace's own first, then the ones the
/// provider's CLI brings — Claude Code's (its own, claude.ai's synced ones, its plugins' and the
/// built-in ones), Codex's, Grok's, agy's. See `provider_skills` for where each is read.
///
/// `project_id` makes the repository's own skills part of the answer (the panel's chat);
/// `conversation_id` points at a free chat's folder, whose copies of the workspace's skills are the
/// app's and are listed once, as such.
#[tauri::command]
pub async fn chat_provider_skills(
    db: State<'_, Db>,
    provider: String,
    account_id: Option<String>,
    workspace_id: Option<String>,
    project_id: Option<String>,
    conversation_id: Option<String>,
) -> Result<Vec<crate::provider_skills::ProviderSkill>, String> {
    let (app_skills, env, cwd, binary) = {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        let app_skills = match workspace_id.as_deref() {
            Some(workspace) => queries::list_workspace_skills(&conn, workspace).map_err(|e| e.to_string())?,
            None => Vec::new(),
        };
        let env = ai_accounts::resolve(
            &conn,
            &provider,
            Some("chat"),
            workspace_id.as_deref(),
            ai_accounts::Choice::parse(account_id.as_deref()),
        );
        let cwd = match (project_id.as_deref(), conversation_id.as_deref()) {
            (Some(project), _) => queries::get_project(&conn, project)
                .ok()
                .flatten()
                .map(|project| std::path::PathBuf::from(project.local_path)),
            (None, Some(conversation)) => Some(crate::paths::chat_conversation_outputs_dir(conversation)),
            (None, None) => None,
        };
        let binary = queries::get_setting(&conn, &format!("{provider}_binary_path"))
            .ok()
            .flatten()
            .filter(|path| !path.trim().is_empty())
            .unwrap_or_else(|| ai::engine_for(&provider).default_binary().to_string());
        (app_skills, env, cwd, binary)
    };

    let mut skills: Vec<crate::provider_skills::ProviderSkill> = app_skills
        .iter()
        .filter(|skill| skill.enabled)
        .filter_map(|skill| {
            let file = crate::commands::skills_cmd::app_skill_file(&skill.workspace_id, &skill.skill_name);
            let meta = crate::skill_meta::parse(&std::fs::read_to_string(&file).ok()?);
            Some(crate::provider_skills::ProviderSkill {
                name: skill.skill_name.clone(),
                description: meta.description.clone().unwrap_or_default(),
                source: "app".to_string(),
                plugin: None,
                path: Some(file.to_string_lossy().into_owned()),
                model_invocable: meta.model_may_invoke(),
            })
        })
        .collect();

    let provided = match provider.as_str() {
        "claude" => match ai_accounts::claude_config_dir(&env) {
            Some(config) => {
                let report = crate::claude::install_report(&env.key());
                crate::provider_skills::claude(&config, cwd.as_deref(), report.as_ref())
            }
            None => Vec::new(),
        },
        "codex" => match ai_accounts::codex_home_dir(&env) {
            Some(home) => crate::provider_skills::codex(&home, cwd.as_deref()),
            None => Vec::new(),
        },
        "grok" => crate::provider_skills::grok(&binary, cwd.as_deref()).await,
        "gemini" => crate::provider_skills::gemini(),
        _ => Vec::new(),
    };
    skills.extend(provided);
    Ok(skills)
}

/// Grok's, read out of the guide its own installer ships.
///
/// **Read at call time, never bundled.** A copy of this list vendored into the app would be right
/// on the day it was copied and quietly wrong afterwards — the file belongs to a binary that
/// updates itself, and the point of reading it is that it describes the version actually installed.
/// A machine without the file gets an empty list, which is correct: nothing can be said about a
/// CLI whose own documentation is not there.
fn grok_slash_commands() -> Vec<ProviderCommand> {
    let Some(home) = dirs::home_dir() else { return Vec::new() };
    let path = home.join(".grok/docs/user-guide/04-slash-commands.md");
    let Ok(text) = std::fs::read_to_string(&path) else { return Vec::new() };
    parse_markdown_commands(&text)
        .into_iter()
        .map(|(name, description)| ProviderCommand {
            name,
            description,
            description_key: None,
            source: "documented".to_string(),
        })
        .collect()
}

/// Gemini/agy's — a small curated list, and honestly labelled as such.
///
/// `agy` has a `--disable-slash-commands` flag, which is the whole evidence that expansion works in
/// `-p` mode: a switch to turn something off is a statement that it is otherwise on. What it has
/// no equivalent of is Claude's init handshake, so there is nothing to ask. Kept short on purpose —
/// four commands this app is confident about beat forty scraped from a release note.
fn gemini_slash_commands() -> Vec<ProviderCommand> {
    [
        ("/help", "List the commands this CLI understands"),
        ("/memory", "Show or edit what the CLI remembers about this project"),
        ("/stats", "Token and session statistics for this conversation"),
        ("/compress", "Summarise the conversation so far to reclaim context"),
    ]
    .into_iter()
    .map(|(name, description)| ProviderCommand {
        name: name.to_string(),
        description: description.to_string(),
        description_key: None,
        source: "documented".to_string(),
    })
    .collect()
}

/// Pulls `(command, description)` pairs out of a Markdown page that documents slash commands.
///
/// A scan rather than a Markdown parse, and deliberately: the input is somebody else's
/// documentation, its structure is whatever their docs generator produced this month, and the only
/// thing stable about it is that a command is written as `/word` at the start of some decorated
/// line. So the decoration is stripped — heading hashes, list bullets, table pipes, backticks — and
/// what survives at the front is either a command or it is not.
///
/// Held to one rule: a page this cannot make sense of yields an empty list, never a wrong one. The
/// menu says where each row came from, and a row that came from here is claiming the installed CLI
/// documents it.
fn parse_markdown_commands(text: &str) -> Vec<(String, String)> {
    let mut found: Vec<(String, String)> = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim_start_matches(|c: char| {
            c.is_whitespace() || matches!(c, '#' | '-' | '*' | '|' | '`' | '>')
        });
        let Some(rest) = trimmed.strip_prefix('/') else { continue };
        let name: String = rest
            .chars()
            .take_while(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | ':'))
            .collect();
        if name.is_empty() {
            continue;
        }
        let command = format!("/{name}");
        if found.iter().any(|(existing, _)| existing == &command) {
            continue;
        }
        // Whatever follows the command on the same line, with the decoration taken off both ends.
        // One `trim_matches` over whitespace *and* punctuation rather than alternating passes,
        // because the separators arrive interleaved — `` `/clear` : start over `` puts a backtick,
        // a space and a colon between the two, and a strip that stops at the first character it
        // does not recognise leaves half of them behind. Frequently nothing survives, which is
        // fine: the menu renders a bare row.
        let description = rest[name.len()..]
            .trim_matches(|c: char| {
                c.is_whitespace() || matches!(c, '|' | '`' | '-' | ':' | '\u{2014}' | '\u{2013}' | '*')
            })
            .to_string();
        found.push((command, description));
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The sentence exists to stop a model wasting tool calls on an interpreter that is not there,
    /// so what it must never do is claim one that is.
    #[test]
    fn the_runtimes_note_only_names_binaries_that_are_really_on_path() {
        let present = present_runtimes();
        let note = runtimes_note();
        for name in RUNTIMES {
            if present.contains(&name) {
                continue;
            }
            // Whole tokens, not a substring search: `"python3".contains("python")` is true, and a
            // looser check calls a correct note wrong the moment both are on the machine.
            let offered = note
                .split("NO están instalados")
                .next()
                .unwrap_or_default()
                .rsplit_once("puedes contar con: ")
                .map(|(_, list)| list.trim_end_matches('.').split(", ").any(|found| found == name))
                .unwrap_or(false);
            assert!(!offered, "{name} is not installed but the note offers it");
        }
    }

    /// The rule survives a machine with nothing on `PATH`, which is the case it matters most in:
    /// an engine there has to ask for an install rather than discover the gap by failing.
    #[test]
    fn the_note_always_carries_the_check_and_the_offer() {
        let note = runtimes_note();
        assert!(note.contains("command -v"), "the engine is told to check first");
        assert!(note.contains("ofrécete a instalarlo"), "and to offer the install");
        assert!(note.contains("espera a que te diga que sí"), "and to ask before running it");
    }

    /// The offer names a manager that exists on the machine the build runs on. Wrong advice reads
    /// as authoritative and fails, which is worse than no advice.
    #[test]
    fn the_installer_matches_this_platform() {
        if cfg!(target_os = "macos") {
            assert!(INSTALLER.contains("brew"));
        } else if cfg!(target_os = "windows") {
            assert!(INSTALLER.contains("winget"));
        } else {
            assert!(INSTALLER.contains("apt"));
        }
    }

    fn install() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        crate::db::migrations::run(&conn).unwrap();
        conn
    }

    fn workspace(conn: &Connection) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        conn.execute(
            "INSERT INTO workspaces (id, name, sort_order, created_at)
             VALUES (?1, 'W', 0, '2026-01-01T00:00:00Z')",
            rusqlite::params![id],
        )
        .unwrap();
        id
    }

    fn project(id: &str, ws: &str) -> crate::db::models::Project {
        crate::db::models::Project {
            id: id.into(),
            workspace_id: ws.into(),
            name: id.into(),
            local_path: format!("/nowhere/{id}"),
            remote_url: None,
            color: String::new(),
            icon: String::new(),
            ado_org: None,
            ado_project: None,
            ado_repo_id: None,
            github_owner: None,
            github_repo: None,
            github_host: None,
            gitlab_project: None,
            gitlab_host: None,
            sort_order: 0,
            created_at: String::new(),
            bitbucket_workspace: None,
            bitbucket_repo: None,
        }
    }

    #[test]
    fn clearing_starts_the_next_turn_without_the_history() {
        let conn = install();
        let ws = workspace(&conn);
        let conv = chat_queries::create_conversation(&conn, &ws, None, "claude", None, "m", "").unwrap();
        say(&conn, &conv.id, 0, "user", "old question");
        say(&conn, &conv.id, 0, "assistant", "old answer");
        chat_queries::update_session(&conn, &conv.id, Some("sess"), "claude", None, "m", Some(5_000)).unwrap();
        assert!(replayed_prefix(&conn, &conv.id).unwrap().contains("old question"));

        let cleared = clear_context(&conn, &conv.id).unwrap();
        assert_eq!(cleared.context_resets.len(), 1);
        assert_eq!((cleared.context_resets[0].turn, cleared.context_resets[0].reason.as_str()), (1, "clear"));
        assert!(cleared.engine_session_id.is_none() && cleared.context_tokens.is_none(), "no session to resume");
        assert!(replayed_prefix(&conn, &conv.id).is_none(), "nothing before the clear is replayed");
        assert_eq!(chat_queries::list_messages(&conn, &conv.id, false).unwrap().len(), 2, "the transcript stays");
        assert_eq!(clear_context(&conn, &conv.id).unwrap().context_resets.len(), 1, "twice is once");

        say(&conn, &conv.id, 1, "user", "new question");
        say(&conn, &conv.id, 1, "assistant", "new answer");
        let prefix = replayed_prefix(&conn, &conv.id).unwrap();
        assert!(prefix.contains("new question") && !prefix.contains("old question"), "{prefix}");
    }

    fn steered(question: &str, added: &[&str]) -> String {
        let steers: Vec<crate::steer::Steer> = added.iter().enumerate().map(|(n, text)| crate::steer::Steer::new(format!("s{n}"), *text)).collect();
        crate::steer::with_steers(question, &steers)
    }

    /// The same defect as the repository chat, in the chat app: the engine read two instructions
    /// mid-turn, the summary of the turn does not say them, and the next session is on another account.
    #[test]
    fn a_compaction_does_not_take_the_instructions_added_mid_turn_with_it() {
        let conn = install();
        let ws = workspace(&conn);
        let conv = chat_queries::create_conversation(&conn, &ws, None, "claude", None, "m", "").unwrap();
        say(&conn, &conv.id, 0, "user", &steered("implementa el servicio de autenticación", &["no uses Redis", "agrega pruebas de concurrencia"]));
        say(&conn, &conv.id, 0, "assistant", "hecho");
        say(&conn, &conv.id, 1, "user", "ahora el logout");
        say(&conn, &conv.id, 1, "assistant", "listo");
        chat_queries::set_compaction(&conn, &conv.id, "El usuario pidió un servicio de autenticación.", 0).unwrap();
        let told = replayed_prefix(&conn, &conv.id).unwrap();
        let (no_redis, concurrency) = (told.find("no uses Redis").expect("first"), told.find("agrega pruebas de concurrencia").expect("second"));
        assert!(no_redis < concurrency, "{told}");
        assert!(told.contains("ahora el logout") && !told.contains("cf:steer"), "{told}");
    }

    /// The instructions of a turn that falls off the front of a long replay are said again.
    #[test]
    fn an_instruction_in_a_turn_the_budget_cuts_is_still_told() {
        let conn = install();
        let ws = workspace(&conn);
        let conv = chat_queries::create_conversation(&conn, &ws, None, "claude", None, "m", "").unwrap();
        say(&conn, &conv.id, 0, "user", &steered("empieza", &["la última palabra la tiene SQLite"]));
        say(&conn, &conv.id, 0, "assistant", &"x".repeat(2_000));
        say(&conn, &conv.id, 1, "user", "sigue");
        say(&conn, &conv.id, 1, "assistant", &"y".repeat(2_000));
        let told = replayed_prefix_within(&conn, &conv.id, 1_000).unwrap();
        assert!(told.contains("la última palabra la tiene SQLite"), "{told}");
        assert!(!told.contains(&"x".repeat(100)), "the turn itself is cut: {told}");
    }

    /// The row the engine's message is filed on can fail to update (or the app can go down first):
    /// the ledger still holds what the engine was handed, and the replay tells it once.
    #[test]
    fn what_the_ledger_holds_and_no_row_does_is_told_once() {
        use crate::db::steer_queries as ledger;
        let conn = install();
        let ws = workspace(&conn);
        let conv = chat_queries::create_conversation(&conn, &ws, None, "claude", None, "m", "").unwrap();
        say(&conn, &conv.id, 0, "user", "implementa el servicio");
        for (id, text) in [("a", "no uses Redis"), ("b", "usa SQLite"), ("c", "olvida esto")] {
            ledger::offer(&conn, id, &conv.id, "r1", text).unwrap();
        }
        ledger::advance(&conn, "a", ledger::CONFIRMED).unwrap();
        ledger::advance(&conn, "b", ledger::HANDED).unwrap();
        ledger::retract(&conn, "c").unwrap();
        let told = replayed_prefix(&conn, &conv.id).unwrap();
        assert!(told.contains("no uses Redis") && told.contains("usa SQLite"), "{told}");
        assert!(told.contains("without confirmation"), "{told}");
        assert!(!told.contains("olvida esto"), "a message taken back never comes back: {told}");
        // Once the turn is filed with the message, it is not told twice.
        say(&conn, &conv.id, 0, "assistant", "hecho");
        conn.execute("UPDATE chat_messages SET content = ?1 WHERE conversation_id = ?2 AND role = 'user'", rusqlite::params![steered("implementa el servicio", &["no uses Redis", "usa SQLite"]), conv.id]).unwrap();
        let told = replayed_prefix(&conn, &conv.id).unwrap();
        assert_eq!(told.matches("no uses Redis").count(), 1, "{told}");
        assert_eq!(told.matches("usa SQLite").count(), 1, "{told}");
    }

    /// Switching account, model or provider: what is still queued travels as context — told as
    /// coming, not as said — and the message being sent right now is not announced as waiting.
    #[test]
    fn the_queue_the_user_left_travels_with_the_conversation() {
        let conn = install();
        let blob = serde_json::json!({
            "chat:c1": [{"id": "a", "text": "agrega pruebas", "queuedAt": 1}, {"id": "b", "text": "ahora el logout", "queuedAt": 2}],
            "panel:ws:c1": [{"id": "c", "text": "y documenta", "queuedAt": 3}],
            "chat:other": [{"id": "d", "text": "ajeno", "queuedAt": 4}],
        });
        queries::set_setting(&conn, "chat_queues", &blob.to_string()).unwrap();
        let carried = carried_context(&conn, "c1", "ahora el logout", true);
        let (label, note) = carried.iter().find(|(label, _)| label == "Queued messages").expect("queued messages travel");
        assert_eq!(label, "Queued messages");
        assert!(note.contains("agrega pruebas") && note.contains("y documenta"), "{note}");
        assert!(!note.contains("ahora el logout") && !note.contains("ajeno"), "{note}");
        assert!(carried_context(&conn, "empty", "x", true).is_empty());
    }

    fn first_id(conn: &Connection, conversation_id: &str, turn: i64, role: &str) -> String {
        chat_queries::list_messages(conn, conversation_id, false)
            .unwrap()
            .into_iter()
            .find(|m| m.turn == turn && m.role == role)
            .unwrap()
            .id
    }

    /// Edit & resend: the edited question, its answer and every later turn are gone from the rows,
    /// the session is dropped, and the next send replays only what survived.
    #[test]
    fn truncating_replaces_the_thread_and_replays_only_the_survivors() {
        let conn = install();
        let ws = workspace(&conn);
        let conv = chat_queries::create_conversation(&conn, &ws, None, "claude", None, "m", "").unwrap();
        for (turn, q, a) in [(0, "first q", "first a"), (1, "second q", "second a"), (2, "third q", "third a")] {
            say(&conn, &conv.id, turn, "user", q);
            say(&conn, &conv.id, turn, "assistant", a);
        }
        let answer = first_id(&conn, &conv.id, 2, "assistant");
        chat_queries::set_turn_checkpoints(&conn, &answer, &conv.id, "[]").unwrap();
        chat_queries::update_session(&conn, &conv.id, Some("sess"), "claude", None, "m", Some(5_000)).unwrap();

        // Cut from the assistant message of turn 1: either message of the exchange names it.
        let cut = truncate_from(&conn, &conv.id, &first_id(&conn, &conv.id, 1, "assistant")).unwrap();
        assert!(cut.engine_session_id.is_none() && cut.context_tokens.is_none(), "no session that remembers the removed turns");
        let left = chat_queries::list_messages(&conn, &conv.id, false).unwrap();
        assert_eq!(left.iter().map(|m| m.content.as_str()).collect::<Vec<_>>(), ["first q", "first a"]);
        assert!(chat_queries::turn_checkpoints(&conn, &conv.id).unwrap().is_empty(), "their reviews go with them");

        let prefix = replayed_prefix(&conn, &conv.id).unwrap();
        assert!(prefix.contains("first q") && !prefix.contains("second") && !prefix.contains("third"), "{prefix}");

        // The resent question takes the freed turn and the replay then holds it too.
        assert_eq!(chat_queries::next_turn(&conn, &conv.id).unwrap(), 1);
        say(&conn, &conv.id, 1, "user", "second q, edited");
        say(&conn, &conv.id, 1, "assistant", "new answer");
        let prefix = replayed_prefix(&conn, &conv.id).unwrap();
        assert!(prefix.contains("second q, edited") && !prefix.contains("second a"), "{prefix}");
    }

    #[test]
    fn truncating_keeps_a_waiting_clear_and_drops_a_compaction_over_the_removed_turns() {
        let conn = install();
        let ws = workspace(&conn);
        let conv = chat_queries::create_conversation(&conn, &ws, None, "claude", None, "m", "").unwrap();
        for turn in 0..3 {
            say(&conn, &conv.id, turn, "user", &format!("q{turn}"));
            say(&conn, &conv.id, turn, "assistant", &format!("a{turn}"));
        }
        // A `/clear` typed before q1, a later one (pending after q2), and a compaction through turn 1.
        let resets = vec![
            crate::db::models::ContextReset { turn: 1, reason: "clear".into(), provider: None, account_id: None },
            crate::db::models::ContextReset { turn: 3, reason: "clear".into(), provider: None, account_id: None },
        ];
        conn.execute(
            "UPDATE chat_conversations SET context_resets = ?2, compacted_summary = 'resumen', compacted_through_turn = 1 WHERE id = ?1",
            rusqlite::params![conv.id, serde_json::to_string(&resets).unwrap()],
        )
        .unwrap();

        let cut = truncate_from(&conn, &conv.id, &first_id(&conn, &conv.id, 1, "user")).unwrap();
        assert_eq!(cut.context_resets.len(), 1, "the clear before the edited question stays, the later one goes");
        assert_eq!(cut.context_resets[0].turn, 1, "and still precedes the question asked in its place");
        assert!(cut.compacted_summary.is_empty() && cut.compacted_through_turn.is_none(), "the summary covered removed turns");
        let prefix = replayed_prefix(&conn, &conv.id);
        assert!(prefix.is_none(), "after the clear nothing earlier is replayed: {prefix:?}");

        // A compaction that ends before the cut survives it.
        let other = chat_queries::create_conversation(&conn, &ws, None, "claude", None, "m", "").unwrap();
        for turn in 0..3 {
            say(&conn, &other.id, turn, "user", &format!("q{turn}"));
            say(&conn, &other.id, turn, "assistant", &format!("a{turn}"));
        }
        chat_queries::set_compaction(&conn, &other.id, "resumen", 0).unwrap();
        let cut = truncate_from(&conn, &other.id, &first_id(&conn, &other.id, 2, "user")).unwrap();
        assert_eq!(cut.compacted_through_turn, Some(0));
        let prefix = replayed_prefix(&conn, &other.id).unwrap();
        assert!(prefix.contains("resumen") && prefix.contains("q1") && !prefix.contains("q2"), "{prefix}");
    }

    #[test]
    fn truncating_an_unknown_message_changes_nothing() {
        let conn = install();
        let ws = workspace(&conn);
        let conv = chat_queries::create_conversation(&conn, &ws, None, "claude", None, "m", "").unwrap();
        say(&conn, &conv.id, 0, "user", "q");
        let other = chat_queries::create_conversation(&conn, &ws, None, "claude", None, "m", "").unwrap();
        say(&conn, &other.id, 0, "user", "elsewhere");
        let foreign = first_id(&conn, &other.id, 0, "user");
        assert!(truncate_from(&conn, &conv.id, &foreign).is_err(), "another conversation's message is not ours to cut");
        assert!(truncate_from(&conn, &conv.id, "nope").is_err());
        assert_eq!(chat_queries::list_messages(&conn, &conv.id, false).unwrap().len(), 1);
        assert_eq!(chat_queries::list_messages(&conn, &other.id, false).unwrap().len(), 1);
    }

    #[test]
    fn a_fork_of_a_workspace_chat_stays_a_workspace_chat() {
        let conn = install();
        let ws = workspace(&conn);
        let source = chat_queries::create_workspace_conversation(&conn, &uuid::Uuid::new_v4().to_string(), &ws, "claude", None, "m", "chain-1").unwrap();
        say(&conn, &source.id, 0, "user", "q");
        let fork = branch_conversation(&conn, &source.id, 0).unwrap();
        assert!(fork.workspace_scope);
        assert_eq!(fork.focus_chain_id, "chain-1");
        assert!(chat_queries::list_workspace_conversations(&conn, &ws).unwrap().iter().any(|c| c.id == fork.id));
        assert!(chat_queries::list_conversations(&conn, true).unwrap().iter().all(|c| c.id != fork.id), "not in the Chat app");
        let plain = chat_queries::create_conversation(&conn, &ws, None, "claude", None, "m", "").unwrap();
        assert!(!branch_conversation(&conn, &plain.id, 0).unwrap().workspace_scope);
    }

    #[test]
    fn the_snapshot_lists_each_repository_s_state() {
        let root = std::env::temp_dir().join(format!("cf-snap-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let line = |id: &str, path: &str, on_disk: bool, is_git: bool, branch: &str| crate::workspace_chat::RepoLine {
            id: id.into(),
            name: id.into(),
            path: path.into(),
            branch: branch.into(),
            on_disk,
            is_git,
            spec_dirs: vec![],
            git_state: String::new(),
        };
        let snapshot = snapshot_of(&[
            line("a", "/x/a", true, true, "main"),
            line("b", root.to_str().unwrap(), true, false, ""),
            line("c", "/nowhere/c", false, false, ""),
        ]);
        assert_eq!((snapshot.repo_count, snapshot.repos_on_disk), (3, 2));
        assert_eq!(snapshot.repos[0].branch.as_deref(), Some("main"));
        assert!(snapshot.repos[0].is_repo && snapshot.repos[1].on_disk && !snapshot.repos[1].is_repo);
        assert!(snapshot.repos[1].branch.is_none() && !snapshot.repos[2].on_disk);
        assert!(snapshot.text.contains("Repositorios:"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_scoped_turn_keeps_the_chosen_repositories_and_refuses_strangers() {
        let all = vec![project("a", "w"), project("b", "w"), project("c", "w")];
        let (kept, left_out) = select_repos(all.clone(), None).unwrap();
        assert_eq!((kept.len(), left_out.len()), (3, 0), "default is all");
        let (kept, left_out) = select_repos(all.clone(), Some(&[])).unwrap();
        assert_eq!((kept.len(), left_out.len()), (3, 0), "an empty list is the default too");
        let (kept, left_out) = select_repos(all.clone(), Some(&["c".to_string(), "a".to_string()])).unwrap();
        assert_eq!(kept.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), vec!["a", "c"], "workspace order, not the request's");
        assert_eq!(left_out, vec!["b".to_string()]);
        let err = select_repos(all, Some(&["a".to_string(), "other-workspace".to_string()])).unwrap_err();
        assert!(err.contains("other-workspace"), "{err}");
    }

    #[test]
    fn a_cancelled_workspace_turn_hands_back_the_changes_filed_under_its_row() {
        let conn = install();
        let ws = workspace(&conn);
        let conv = chat_queries::create_conversation(&conn, &ws, None, "claude", None, "m", "").unwrap();
        assert!(failed_turn_changes(&conn, &conv.id, None).unwrap().is_none(), "nothing yet");
        say(&conn, &conv.id, 1, "user", "q");
        let row = |id: &str, turn: i64, cancelled: bool| ChatMessageRow {
            id: id.into(),
            conversation_id: conv.id.clone(),
            turn,
            role: "assistant".into(),
            content: String::new(),
            provider: None,
            model: None,
            engine_version: None,
            response_time_ms: None,
            is_error: false,
            is_cancelled: cancelled,
            trace: None,
            outputs: None,
            created_at: String::new(),
            engine_compaction: None,
        };
        chat_queries::append_message(&conn, &row("a1", 1, true)).unwrap();
        assert!(failed_turn_changes(&conn, &conv.id, None).unwrap().is_none(), "a cancelled turn that changed nothing");
        chat_queries::set_turn_checkpoints(&conn, "a1", &conv.id, "[{\"repo\":\"r\"}]").unwrap();
        let found = failed_turn_changes(&conn, &conv.id, None).unwrap().unwrap();
        assert_eq!(found.message_id, "a1");
        assert_eq!(found.checkpoints.as_deref(), Some("[{\"repo\":\"r\"}]"));
        assert!(found.checkpoint.is_none());
        // The next turn finishes normally: the earlier failure is not the latest turn any more.
        say(&conn, &conv.id, 2, "user", "q2");
        chat_queries::append_message(&conn, &row("a2", 2, false)).unwrap();
        assert!(failed_turn_changes(&conn, &conv.id, None).unwrap().is_none());
    }

    #[test]
    fn a_failed_repository_turn_hands_back_its_activity_row_checkpoint() {
        let conn = install();
        let ws = workspace(&conn);
        conn.execute(
            "INSERT INTO projects (id, workspace_id, name, local_path, color, icon, sort_order, created_at)
             VALUES ('p', ?1, 'p', '/nowhere/p', '#222', 'folder', 0, '2026-01-01T00:00:00Z')",
            rusqlite::params![ws],
        )
        .unwrap();
        let meta = || crate::db::queries::TurnMeta { provider: None, account_id: None, model: None, engine_version: None, response_time_ms: None };
        let finished = crate::db::queries::add_activity_log(&conn, "p", "conv", None, "q1", "a1", None, meta(), false).unwrap();
        crate::db::queries::set_activity_checkpoint(&conn, &finished.id, r#"{"id":"x","paths":["f"]}"#).unwrap();
        assert!(failed_turn_changes(&conn, "conv", None).unwrap().is_none(), "a finished turn is not a failure");
        let failed =
            crate::db::queries::add_activity_log(&conn, "p", "conv", None, "q2", ai_runs::CANCELLED_MARKER, None, meta(), true).unwrap();
        assert!(failed_turn_changes(&conn, "conv", None).unwrap().is_none(), "no checkpoint, no changes");
        crate::db::queries::set_activity_checkpoint(&conn, &failed.id, r#"{"id":"y","paths":["g"]}"#).unwrap();
        let found = failed_turn_changes(&conn, "conv", None).unwrap().unwrap();
        assert_eq!(found.message_id, failed.id);
        assert_eq!(found.checkpoint.as_deref(), Some(r#"{"id":"y","paths":["g"]}"#));
        assert!(found.checkpoints.is_none());
        // A later turn, stopped before it changed anything, files no row: the failed one above is
        // not its review.
        let later = chrono::Utc::now().timestamp_millis() + 60_000;
        assert!(failed_turn_changes(&conn, "conv", Some(later)).unwrap().is_none(), "an earlier turn's row");
    }

    fn say(conn: &Connection, conversation_id: &str, turn: i64, role: &str, content: &str) {
        chat_queries::append_message(
            conn,
            &ChatMessageRow {
                id: uuid::Uuid::new_v4().to_string(),
                conversation_id: conversation_id.to_string(),
                turn,
                role: role.to_string(),
                content: content.to_string(),
                provider: Some("claude".to_string()),
                model: None,
                engine_version: None,
                response_time_ms: None,
                is_error: false,
                is_cancelled: false,
                trace: None,
            outputs: None,
                created_at: String::new(),
                engine_compaction: None,
            },
        )
        .unwrap();
    }

    /// A reloaded transcript carries what each turn carried live (context chips, usage, folders
    /// with no restore point) — and a turn that carried nothing serialises without those keys.
    #[test]
    fn turn_notes_round_trip_through_the_loaded_transcript() {
        let conn = install();
        let ws = workspace(&conn);
        let c = chat_queries::create_conversation(&conn, &ws, None, "claude", None, "", "").unwrap();
        say(&conn, &c.id, 0, "user", "q");
        say(&conn, &c.id, 0, "assistant", "a");
        say(&conn, &c.id, 1, "assistant", "plain");
        let rows = chat_queries::list_messages(&conn, &c.id, false).unwrap();
        let (answer, plain) = (rows[1].id.clone(), rows[2].id.clone());
        let notes = chat_queries::TurnNotes {
            context: vec![crate::context::ContextSource {
                kind: crate::context::SourceKind::Mention,
                label: "a.rs".into(),
                path: Some("/r/a.rs".into()),
                start_line: None,
                end_line: None,
            }],
            usage: Some(ai::AiUsage { input_tokens: 10, output_tokens: 5, cache_read_tokens: 0, cache_write_tokens: 0, cost_usd: Some(0.5) }),
            unprotected_dirs: vec!["/plain".into()],
            ..Default::default()
        };
        chat_queries::set_message_notes(&conn, &answer, &notes).unwrap();
        // Empty notes file nothing.
        chat_queries::set_message_notes(&conn, &plain, &chat_queries::TurnNotes::default()).unwrap();

        let loaded = loaded_messages(&conn, &c.id, false).unwrap();
        let json: Vec<serde_json::Value> = loaded.iter().map(|m| serde_json::to_value(m).unwrap()).collect();
        assert_eq!(json[1]["context"][0]["label"], "a.rs");
        assert_eq!(json[1]["usage"]["input_tokens"], 10);
        assert_eq!(json[1]["unprotectedDirs"][0], "/plain");
        assert_eq!(json[1]["conversationId"], c.id.as_str(), "the row's own fields stay flat");
        for key in ["context", "usage", "unprotectedDirs"] {
            assert!(json[0].get(key).is_none() && json[2].get(key).is_none(), "{key} only on a turn that has it");
        }
        // A question's chips: its files and skill, camelCase like the rest.
        let question = rows[0].id.clone();
        chat_queries::set_message_notes(
            &conn,
            &question,
            &chat_queries::TurnNotes {
                files: vec![chat_queries::QuestionFile { id: "x-a.png".into(), name: "a.png".into(), path: "/c/x-a.png".into(), is_image: true }],
                skill: Some("lint".into()),
                ..Default::default()
            },
        )
        .unwrap();
        let loaded = loaded_messages(&conn, &c.id, false).unwrap();
        let json = serde_json::to_value(&loaded[0]).unwrap();
        assert_eq!(json["attachments"][0]["isImage"], true);
        assert_eq!(json["attachments"][0]["id"], "x-a.png");
        assert_eq!(json["skill"], "lint");
        assert!(serde_json::to_value(&loaded[1]).unwrap().get("attachments").is_none());
    }

    /// The ordinary first turn: there is nothing behind it, so nothing is replayed and the user
    /// does not pay for a context that does not exist.
    #[test]
    fn a_new_conversation_replays_nothing() {
        let conn = install();
        let ws = workspace(&conn);
        let c = chat_queries::create_conversation(&conn, &ws, None, "claude", None, "", "").unwrap();
        assert!(replayed_prefix(&conn, &c.id).is_none());
    }

    /// What a branch and a provider switch both rest on: a fresh engine session is handed what was
    /// said before it existed, in order, attributed.
    #[test]
    fn a_fresh_session_is_handed_what_came_before() {
        let conn = install();
        let ws = workspace(&conn);
        let c = chat_queries::create_conversation(&conn, &ws, None, "claude", None, "", "").unwrap();
        say(&conn, &c.id, 0, "user", "¿qué es un rebase?");
        say(&conn, &c.id, 0, "assistant", "Reaplica commits sobre otra base.");

        let prefix = replayed_prefix(&conn, &c.id).expect("a non-empty conversation replays");
        assert!(prefix.contains("User: ¿qué es un rebase?"));
        assert!(prefix.contains("Assistant: Reaplica commits sobre otra base."));
        assert!(
            prefix.find("User:").unwrap() < prefix.find("Assistant:").unwrap(),
            "the question has to precede its answer or the replay reads backwards"
        );
    }

    /// A thread moved from the assistant with a `/clear` (or a change of account) in it replays
    /// nothing from before that point — the model never had it there either — and one whose last
    /// `/clear` was still waiting replays nothing at all.
    #[test]
    fn a_moved_thread_replays_only_what_came_after_its_context_started_again() {
        let conn = install();
        let ws = workspace(&conn);
        let c = chat_queries::create_conversation(&conn, &ws, None, "claude", None, "", "").unwrap();
        say(&conn, &c.id, 0, "user", "lo de antes");
        say(&conn, &c.id, 0, "assistant", "respuesta de antes");
        say(&conn, &c.id, 1, "user", "lo de después");
        say(&conn, &c.id, 1, "assistant", "respuesta de después");
        let set_resets = |json: &str| {
            conn.execute("UPDATE chat_conversations SET context_resets = ?2 WHERE id = ?1", rusqlite::params![c.id, json])
                .unwrap();
        };

        set_resets(r#"[{"turn":1,"reason":"clear"}]"#);
        let prefix = replayed_prefix(&conn, &c.id).unwrap();
        assert!(!prefix.contains("lo de antes"), "the clear is honoured: {prefix}");
        assert!(prefix.contains("lo de después"));

        set_resets(r#"[{"turn":1,"reason":"account","provider":"claude","accountId":"work"},{"turn":2,"reason":"clear"}]"#);
        assert!(replayed_prefix(&conn, &c.id).is_none(), "a clear still waiting starts from nothing");
    }

    /// A thread continued from another hands its first turn that one's summary — before anything
    /// has been asked in it — then the summary and what was said here; once compacted itself, only
    /// its own summary, which was written from a prefix that already held the inherited one.
    #[test]
    fn a_continued_thread_replays_what_it_carries_until_it_is_compacted_itself() {
        let conn = install();
        let ws = workspace(&conn);
        let origin = chat_queries::create_conversation(&conn, &ws, None, "claude", None, "sonnet", "").unwrap();
        let carried = Continuation {
            conversation_id: origin.id.clone(),
            title: "Origen".into(),
            provider: "claude".into(),
            model: "sonnet".into(),
            turns: 3,
            summary: "Decidido: pgloader para los datos.".into(),
        };
        let thread = chat_queries::continue_into(&conn, &origin, "codex", None, "gpt-5.5", &carried).unwrap();

        let first = replayed_prefix(&conn, &thread.id).expect("its first turn is handed the summary");
        assert!(first.contains("continúa otra anterior"), "{first}");
        assert!(first.contains("Decidido: pgloader para los datos."));

        say(&conn, &thread.id, 0, "user", "¿y los índices?");
        say(&conn, &thread.id, 0, "assistant", "Recréalos a mano.");
        let later = replayed_prefix(&conn, &thread.id).unwrap();
        assert!(
            later.find("pgloader").unwrap() < later.find("User: ¿y los índices?").unwrap(),
            "what it carries comes before what was said here: {later}"
        );

        chat_queries::set_compaction(&conn, &thread.id, "Todo resumido otra vez.", 0).unwrap();
        let compacted = replayed_prefix(&conn, &thread.id).unwrap();
        assert!(compacted.contains("Todo resumido otra vez."));
        assert!(!compacted.contains("pgloader"), "its own summary stands in for both: {compacted}");
    }

    /// A turn the user stopped, and one that failed, are not part of the conversation. Replaying
    /// the second would have the model accounting for an error message this app wrote.
    #[test]
    fn stopped_and_failed_turns_are_not_replayed() {
        let conn = install();
        let ws = workspace(&conn);
        let c = chat_queries::create_conversation(&conn, &ws, None, "claude", None, "", "").unwrap();
        say(&conn, &c.id, 0, "user", "pregunta real");
        chat_queries::append_message(
            &conn,
            &ChatMessageRow {
                id: uuid::Uuid::new_v4().to_string(),
                conversation_id: c.id.clone(),
                turn: 0,
                role: "assistant".to_string(),
                content: "claude: command not found".to_string(),
                provider: Some("claude".to_string()),
                model: None,
                engine_version: None,
                response_time_ms: None,
                is_error: true,
                is_cancelled: false,
                trace: None,
            outputs: None,
                created_at: String::new(),
                engine_compaction: None,
            },
        )
        .unwrap();

        let prefix = replayed_prefix(&conn, &c.id).unwrap();
        assert!(prefix.contains("pregunta real"));
        assert!(!prefix.contains("command not found"), "an app error is not a model turn");
    }

    /// The budget keeps the *tail*, and cuts on a character boundary — this text is the user's and
    /// is routinely not ASCII, so byte arithmetic here would be a panic waiting for a Spanish
    /// conversation long enough to trip it.
    #[test]
    fn a_long_conversation_replays_its_tail_without_splitting_a_character() {
        let conn = install();
        let ws = workspace(&conn);
        let c = chat_queries::create_conversation(&conn, &ws, None, "claude", None, "", "").unwrap();
        for turn in 0..40 {
            say(&conn, &c.id, turn, "user", &"ñ".repeat(1_200));
            say(&conn, &c.id, turn, "assistant", &format!("respuesta {turn}"));
        }

        let prefix = replayed_prefix(&conn, &c.id).unwrap();
        assert!(prefix.chars().count() <= REPLAY_CHAR_BUDGET + 64, "the budget is respected");
        assert!(prefix.contains("respuesta 39"), "the most recent turn survives the cut");
        assert!(!prefix.contains("respuesta 0"), "the oldest does not");
    }

    /// A compacted thread replays the summary **instead of** the turns it covers, never both.
    ///
    /// The failure this pins is not a crash, it is a context that grew: a prefix holding a précis
    /// of the first twelve turns and then the first twelve turns verbatim is longer than the one
    /// compaction replaced, and everything on screen would still say it had worked.
    #[test]
    fn a_compacted_conversation_replays_the_summary_and_only_what_came_after() {
        let conn = install();
        let ws = workspace(&conn);
        let c = chat_queries::create_conversation(&conn, &ws, None, "claude", None, "", "").unwrap();
        say(&conn, &c.id, 0, "user", "cómo migro la tabla de usuarios");
        say(&conn, &c.id, 0, "assistant", "con una migración aditiva");
        say(&conn, &c.id, 1, "user", "y los índices");
        say(&conn, &c.id, 1, "assistant", "después de la copia");

        chat_queries::set_compaction(&conn, &c.id, "acordamos una migración aditiva", 0).unwrap();

        let prefix = replayed_prefix(&conn, &c.id).unwrap();
        assert!(prefix.contains("acordamos una migración aditiva"), "the summary is sent");
        assert!(!prefix.contains("cómo migro la tabla"), "turn 0 is now the summary's job");
        assert!(prefix.contains("y los índices"), "turn 1 is still sent verbatim");
        assert!(prefix.contains("después de la copia"));
    }

    /// Compacting the whole thread leaves the summary standing on its own.
    ///
    /// The ordinary case immediately after pressing the button — there is nothing after the cut —
    /// and the one that would come back `None` if the summary were treated as a decoration on a
    /// list of messages rather than as the context itself. `None` here means the next turn opens a
    /// fresh session and is told *nothing at all* about a conversation the user can see.
    #[test]
    fn compacting_everything_still_replays_something() {
        let conn = install();
        let ws = workspace(&conn);
        let c = chat_queries::create_conversation(&conn, &ws, None, "claude", None, "", "").unwrap();
        say(&conn, &c.id, 0, "user", "hola");
        say(&conn, &c.id, 0, "assistant", "qué tal");
        chat_queries::set_compaction(&conn, &c.id, "una charla corta", 0).unwrap();

        let prefix = replayed_prefix(&conn, &c.id).unwrap();
        assert!(prefix.contains("una charla corta"));
        assert!(!prefix.contains("qué tal"));
    }

    /// The budget is spent on the *tail*, and the summary is never the thing that gets cut.
    ///
    /// The plain path keeps the last 40 000 characters because recency is what a conversation is.
    /// Applying that rule to a compacted prefix would trim from the front — which is the summary,
    /// the one part that was paid for with a turn and cannot be recovered from anywhere else.
    #[test]
    fn a_long_tail_never_eats_the_summary() {
        let conn = install();
        let ws = workspace(&conn);
        let c = chat_queries::create_conversation(&conn, &ws, None, "claude", None, "", "").unwrap();
        say(&conn, &c.id, 0, "user", "la parte vieja");
        for turn in 1..40 {
            say(&conn, &c.id, turn, "user", &"ñ".repeat(1_200));
            say(&conn, &c.id, turn, "assistant", &format!("respuesta {turn}"));
        }
        chat_queries::set_compaction(&conn, &c.id, "RESUMEN-CANARIO", 0).unwrap();

        let prefix = replayed_prefix(&conn, &c.id).unwrap();
        assert!(prefix.contains("RESUMEN-CANARIO"), "the summary survives a tail that overflows");
        assert!(prefix.contains("respuesta 39"), "and so does the most recent turn");
        assert!(prefix.chars().count() <= REPLAY_CHAR_BUDGET + 256, "the budget is still respected");
    }

    /// The automatic compaction measures two completely different things, and only one of them is
    /// ever available.
    ///
    /// Worth pinning because the asymmetry looks like an oversight and reads like one in a diff:
    /// the obvious "tidy-up" is to give both branches the same rule. They cannot have one. A
    /// replaying turn is measured against a budget this app owns and can count exactly; a resuming
    /// turn can only be measured where the engine reported its occupancy *and* the app is willing
    /// to name the model's window, which on four of six engines is never.
    #[test]
    fn a_turn_compacts_on_what_it_can_measure_and_nothing_else() {
        let conn = install();
        let ws = workspace(&conn);
        let c = chat_queries::create_conversation(&conn, &ws, None, "claude", None, "", "").unwrap();

        // ---- the replay path: measured, always available ----
        // Comfortably short. Nothing to do.
        say(&conn, &c.id, 0, "user", "hola");
        let short = chat_queries::get_conversation(&conn, &c.id).unwrap().unwrap();
        assert!(!needs_compacting(&conn, &short, "claude-sonnet-4-5", false, REPLAY_CHAR_BUDGET));

        // Past four fifths of the budget the next turn would start losing its own beginning.
        let big = "ñ".repeat((REPLAY_CHAR_BUDGET as f64 * 0.9) as usize);
        say(&conn, &c.id, 1, "user", &big);
        let full = chat_queries::get_conversation(&conn, &c.id).unwrap().unwrap();
        assert!(needs_compacting(&conn, &full, "claude-sonnet-4-5", false, REPLAY_CHAR_BUDGET));

        // ---- the resume path: only where both halves of a percentage exist ----
        // The same over-long conversation, resuming: the prefix is irrelevant now, because the
        // turn will not send it. With no reported occupancy there is nothing to compare.
        assert!(
            !needs_compacting(&conn, &full, "claude-sonnet-4-5", true, REPLAY_CHAR_BUDGET),
            "an unmeasured session must not be compacted on a guess"
        );

        chat_queries::update_session(&conn, &c.id, Some("s-1"), "claude", None, "m", Some(190_000)).unwrap();
        let measured = chat_queries::get_conversation(&conn, &c.id).unwrap().unwrap();
        assert!(
            needs_compacting(&conn, &measured, "claude-sonnet-4-5", true, REPLAY_CHAR_BUDGET),
            "190k of a 200k window is full"
        );
        assert!(
            !needs_compacting(&conn, &measured, "ollama/llama3.3", true, REPLAY_CHAR_BUDGET),
            "the same 190k against a window nobody can name is not a percentage"
        );

        // A quarter full is a quarter full.
        chat_queries::update_session(&conn, &c.id, Some("s-1"), "claude", None, "m", Some(50_000)).unwrap();
        let roomy = chat_queries::get_conversation(&conn, &c.id).unwrap().unwrap();
        assert!(!needs_compacting(&conn, &roomy, "claude-sonnet-4-5", true, REPLAY_CHAR_BUDGET));

        // ---- and the switch stops all of it ----
        queries::set_setting(&conn, CHAT_AUTO_COMPACT_KEY, "false").unwrap();
        assert!(!needs_compacting(&conn, &full, "claude-sonnet-4-5", false, REPLAY_CHAR_BUDGET));
        assert!(!needs_compacting(&conn, &measured, "claude-sonnet-4-5", true, REPLAY_CHAR_BUDGET));
    }

    /// A conversation that was just compacted must not compact again on the next turn.
    ///
    /// The trap is that the messages are all still there: a rule that counted the *transcript*
    /// would find it exactly as long as it was a moment ago and summarise the summary, once per
    /// turn, forever. What is counted is what would be sent, which after a compaction is the
    /// summary and nothing else.
    #[test]
    fn compacting_once_is_enough() {
        let conn = install();
        let ws = workspace(&conn);
        let c = chat_queries::create_conversation(&conn, &ws, None, "claude", None, "", "").unwrap();
        for turn in 0..40 {
            say(&conn, &c.id, turn, "user", &"ñ".repeat(1_200));
            say(&conn, &c.id, turn, "assistant", "vale");
        }
        let before = chat_queries::get_conversation(&conn, &c.id).unwrap().unwrap();
        assert!(needs_compacting(&conn, &before, "claude-sonnet-4-5", false, REPLAY_CHAR_BUDGET));

        chat_queries::set_compaction(&conn, &c.id, "hablamos de muchas cosas", 39).unwrap();
        let after = chat_queries::get_conversation(&conn, &c.id).unwrap().unwrap();
        assert!(
            !needs_compacting(&conn, &after, "claude-sonnet-4-5", false, REPLAY_CHAR_BUDGET),
            "the transcript is still long; what gets sent is not"
        );
    }

    /// A command reaches the CLI as itself, and a question that merely mentions one does not.
    ///
    /// What this guards is the decoration in `chat_send`: the style rules and the workspace's live
    /// block turned `/compact` into prose beginning with that word, and the model answered it as a
    /// question instead of the CLI running it.
    /// While their session lives, Codex, OpenCode and agy compact it themselves; the app does not
    /// measure it a second time. Claude reports its fill, and the rest have no compaction of their own.
    #[test]
    fn the_clis_that_compact_their_own_session_are_left_to_it() {
        assert!(compacts_itself("codex") && compacts_itself("opencode") && compacts_itself("gemini"));
        assert!(!compacts_itself("claude") && !compacts_itself("grok") && !compacts_itself("cline"));
    }

    #[test]
    fn a_slash_command_is_recognised_whatever_follows_it() {
        assert!(is_cli_command("/compact"));
        // With arguments, and with the whitespace a paste leaves in front of it.
        assert!(is_cli_command("/compact guarda las decisiones de la API"));
        assert!(is_cli_command("  /clear"));
        assert!(is_cli_command("/mi-comando-propio"));
        assert!(is_cli_command("/plugin:review 123"));
        // A path is a question, and gets the rules and the context like any other.
        assert!(!is_cli_command("/Users/ana/app.ts falla al compilar"));
        assert!(!is_cli_command("/etc/hosts tiene algo raro"));
        assert!(!is_cli_command("/"));
        // A question *about* a command is a question.
        assert!(!is_cli_command("¿qué hace /compact?"));
        assert!(!is_cli_command("explica el compact"));
        assert!(!is_cli_command(""));
    }

    /// Claude's built-ins are the verified ones, each with its slash exactly once and a description
    /// the reader's language renders; the repository ones only where there is a repository.
    #[test]
    fn claudes_builtins_are_the_verified_ones() {
        let env = ai_accounts::AccountEnv::system("claude");
        let free = provider_commands("claude", &env, None);
        let names: Vec<&str> = free.iter().filter(|c| c.source == "builtin").map(|c| c.name.as_str()).collect();
        assert_eq!(names, vec!["/compact", "/clear", "/context", "/usage"]);
        for command in &free {
            assert!(command.name.starts_with('/') && !command.name.starts_with("//"), "{}", command.name);
        }
        assert!(free.iter().filter(|c| c.source == "builtin").all(|c| c.description_key.is_some()));
        let repo = std::env::temp_dir();
        let with_repo = provider_commands("claude", &env, Some(&repo));
        assert!(with_repo.iter().any(|c| c.name == "/init") && with_repo.iter().any(|c| c.name == "/security-review"));
    }

    /// The three that publish nothing publish nothing. The UI's "open in terminal" row depends on
    /// this being empty rather than on a curated fiction.
    #[test]
    fn providers_without_a_headless_command_surface_return_none() {
        for provider in ["codex", "opencode", "cline", "something-new"] {
            let env = ai_accounts::AccountEnv::system(provider);
            assert!(
                provider_commands(provider, &env, None).is_empty(),
                "{provider} must not invent a command surface"
            );
        }
    }

    /// The shapes a docs page actually uses, all in one page: a heading, a list item, a table row
    /// and a fenced mention. Duplicates collapse, because the same command is routinely documented
    /// twice on one page.
    #[test]
    fn commands_are_recovered_from_ordinary_markdown_decoration() {
        let page = "\
# Slash commands

## /model — switch the active model
- `/clear` : start over
| `/compact` | summarise the session |
Not a command: use the /model command above.
plain prose with no leading slash
";
        let found = parse_markdown_commands(page);
        let names: Vec<&str> = found.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(names, vec!["/model", "/clear", "/compact"]);
        assert_eq!(found[0].1, "switch the active model");
        assert_eq!(found[1].1, "start over");
        assert_eq!(found[2].1, "summarise the session");
    }

    /// The rule the parser is held to: a page it cannot make sense of yields nothing, never a row
    /// claiming the CLI documents something it does not.
    #[test]
    fn an_unrecognisable_page_yields_nothing() {
        assert!(parse_markdown_commands("").is_empty());
        assert!(parse_markdown_commands("# Introduction\n\nThis CLI has no commands.\n").is_empty());
        assert!(parse_markdown_commands("- / ").is_empty(), "a bare slash is not a command");
    }

    #[test]
    fn grok_config_is_kept_while_another_grok_turn_uses_the_folder() {
        let turn = |conv: &str, provider: &str, cwd: &str| InflightTurn {
            conversation_id: conv.into(),
            run_id: String::new(),
            message_id: String::new(),
            provider: provider.into(),
            started_at_ms: 0,
            turn: 0,
            workspace_chat: None,
            cwd: cwd.into(),
        };
        let live = vec![turn("a", "grok", "/ws"), turn("b", "claude", "/ws"), turn("c", "grok", "/other")];
        assert!(other_grok_turn_live(&live, "/ws", "z"));
        assert!(!other_grok_turn_live(&live, "/ws", "a"), "a turn is not its own competitor");
        assert!(!other_grok_turn_live(&live, "/empty", "z"), "another folder is free");
        assert!(!other_grok_turn_live(&[turn("b", "claude", "/ws")], "/ws", "z"), "only Grok reads the file");

        let dir = std::env::temp_dir().join(format!("cf-grok-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join(".grok")).unwrap();
        let file = dir.join(".grok").join("config.toml");
        std::fs::write(&file, "# Managed by CodeFlow\n[mcp]\n").unwrap();
        write_grok_mcp(&dir, &[], true);
        assert!(file.exists(), "kept while another turn is live");
        write_grok_mcp(&dir, &[], false);
        assert!(!file.exists(), "removed once the folder is free");
        std::fs::write(&file, "mine").unwrap();
        write_grok_mcp(&dir, &[], false);
        assert!(file.exists(), "a file the app did not write is never touched");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A turn the quit cut off is filed exactly as a Stop files one: the minted message id (so it
    /// cannot land twice), no content, `is_cancelled` — never an error, which would mark the thread
    /// unread and read as the engine failing.
    #[test]
    fn a_turn_stopped_at_quit_is_filed_like_a_stop() {
        let row = stopped_row(InflightTurn {
            conversation_id: "c1".into(),
            run_id: "r1".into(),
            message_id: "m1".into(),
            provider: "claude".into(),
            started_at_ms: chrono::Utc::now().timestamp_millis() - 1_000,
            turn: 4,
            workspace_chat: None,
            cwd: String::new(),
        });
        assert_eq!((row.id.as_str(), row.conversation_id.as_str(), row.turn), ("m1", "c1", 4));
        assert_eq!(row.role, "assistant");
        assert!(row.content.is_empty());
        assert!(row.is_cancelled && !row.is_error);
        assert!(row.response_time_ms.unwrap_or_default() >= 1_000);
    }

    /// Read-only means read-only, in whichever vocabulary the engine speaks.
    ///
    /// This test used to assert against one hardcoded array in Claude Code's names, and passed
    /// while grok — whose tools are called `read_file` and `write_file` — was being handed a set it
    /// recognised nothing in and running these conversations with its full agent profile. So it now
    /// asks each engine for its own set and checks that every one of them refuses to write, in its
    /// own words.
    #[test]
    fn no_engines_read_only_set_can_write() {
        for provider in ["claude", "grok"] {
            let tools = ai::engine_for(provider).read_only_tools();
            assert!(!tools.is_empty(), "{provider} takes an allow-list, so it must name a set");
            for tool in &tools {
                let lower = tool.to_lowercase();
                assert!(
                    !lower.contains("write") && !lower.contains("edit") && !lower.contains("bash")
                        && !lower.contains("shell") && !lower.contains("replace"),
                    "{provider} must not reach {tool} from a conversation with no repository"
                );
            }
            assert!(
                tools.iter().any(|t| t.to_lowercase().contains("read")),
                "{provider} must still be able to read, or an attachment is unreadable"
            );
        }
    }

    /// A fork carries what its parent's engine knew at the branch point — the compaction summary
    /// that covers no later turn, and where its context started again — so a branch of a long,
    /// compacted thread is not replayed only the tail of its raw turns.
    #[test]
    fn a_fork_is_told_what_its_parent_knew_at_the_branch_point() {
        use tauri::Manager;
        let conn = install();
        let ws = workspace(&conn);
        let c = chat_queries::create_conversation(&conn, &ws, None, "claude", None, "", "").unwrap();
        for turn in 0..5 {
            say(&conn, &c.id, turn, "user", &format!("pregunta {turn}"));
            say(&conn, &c.id, turn, "assistant", &format!("respuesta {turn}"));
        }
        chat_queries::set_compaction(&conn, &c.id, "RESUMEN de los turnos 0 y 1", 1).unwrap();
        let group = chat_queries::create_group(&conn, "Proyecto", "").unwrap();
        chat_queries::set_conversation_group(&conn, &c.id, Some(&group.id)).unwrap();
        chat_queries::set_effort(&conn, &c.id, "high").unwrap();
        chat_queries::set_caveman_level(&conn, &c.id, "lite").unwrap();
        chat_queries::set_mcp_overrides(&conn, &c.id, r#"{"trello":true}"#).unwrap();
        let app = tauri::test::mock_app();
        app.manage(Db::new(conn));
        let db = || app.state::<Db>();

        let fork = chat_branch_conversation(db(), c.id.clone(), 3).unwrap();
        assert!(fork.engine_session_id.is_none(), "a fork never resumes its parent's session");
        assert_eq!(fork.group_id.as_deref(), Some(group.id.as_str()), "it stays in its project");
        assert_eq!((fork.effort.as_str(), fork.caveman_level.as_str()), ("high", "lite"));
        assert_eq!(fork.mcp_overrides, r#"{"trello":true}"#);
        let prefix = replayed_prefix(&db().0.lock().unwrap(), &fork.id).expect("the fork is told something");
        assert!(prefix.contains("RESUMEN de los turnos 0 y 1"), "{prefix}");
        assert!(prefix.contains("pregunta 2") && prefix.contains("respuesta 3"), "{prefix}");
        assert!(!prefix.contains("pregunta 0") && !prefix.contains("pregunta 4"), "{prefix}");

        // Branched before the summary's last turn: the summary speaks of turns the fork lacks, so it
        // is replayed raw instead.
        let early = chat_branch_conversation(db(), c.id.clone(), 0).unwrap();
        let prefix = replayed_prefix(&db().0.lock().unwrap(), &early.id).unwrap();
        assert!(!prefix.contains("RESUMEN") && prefix.contains("pregunta 0") && !prefix.contains("pregunta 1"), "{prefix}");

        // A thread moved from the assistant with a `/clear` at turn 2 and another at 4: a fork at 3
        // starts where its parent's context did, and the later line is not the fork's.
        db().0.lock().unwrap().execute(
            "UPDATE chat_conversations SET compacted_summary = '', compacted_through_turn = NULL, context_resets = ?2 WHERE id = ?1",
            rusqlite::params![c.id, r#"[{"turn":2,"reason":"clear"},{"turn":4,"reason":"clear"}]"#],
        ).unwrap();
        let moved = chat_branch_conversation(db(), c.id.clone(), 3).unwrap();
        assert_eq!(moved.context_resets.iter().map(|r| r.turn).collect::<Vec<_>>(), vec![2]);
        let prefix = replayed_prefix(&db().0.lock().unwrap(), &moved.id).unwrap();
        assert!(!prefix.contains("pregunta 1") && prefix.contains("pregunta 2") && prefix.contains("pregunta 3"), "{prefix}");
    }
}
