use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Runtime};
use uuid::Uuid;

use crate::services::ports::{ProcId, ProcessTable};
use crate::shell_profiles::ShellProfile;

/// How much of a session's output is kept.
///
/// A cap rather than a whole history, because the thing being recorded is unbounded and mostly
/// worthless: one `cargo build` or a watch mode left running overnight would put megabytes into a
/// row nobody will read past the last screen of. A quarter of a megabyte is a few thousand lines —
/// far more than the scrollback anyone scrolls back through, and small enough to write on a timer
/// without thinking about it.
const TRANSCRIPT_LIMIT: usize = 256 * 1024;

/// What a trim cuts back *to*, rather than merely under the limit.
///
/// The hysteresis is the whole point. Trimming to exactly the limit means that once a long-lived
/// session has filled its buffer, **every subsequent read** overshoots by a few bytes and drains
/// again — and `String::drain(..n)` from the front is a memmove of everything after it, so a
/// `cargo build` in a recorded terminal was moving a quarter of a megabyte per read, hundreds of
/// times a second, for the rest of the session. Cutting back to three quarters means the next trim
/// is 64 KB of output away instead of one line away, which turns a per-read cost into a rare one.
const TRANSCRIPT_TARGET: usize = TRANSCRIPT_LIMIT * 3 / 4;

/// The most often a session may emit — one frame.
///
/// A `cargo build` in a pty produces hundreds of reads a second, and each one used to be its own
/// IPC message, its own JS callback and its own `xterm.write`. xterm parses one large write far
/// more cheaply than twenty small ones, so under sustained output the reader hands it a frame's
/// worth at a time. One frame and no more: this is an interactive terminal, and a keystroke's echo
/// arriving 16ms late is imperceptible while 50ms is not.
const FLUSH_INTERVAL: Duration = Duration::from_millis(16);

/// A pending chunk this big goes out without waiting for the frame to end. Past a certain size the
/// win from coalescing is already banked and all that is left is latency.
const FLUSH_MAX_BYTES: usize = 32 * 1024;

/// How often a session's own process is asked whether it has exited. See [`watch_exit`].
const EXIT_POLL: Duration = Duration::from_secs(1);

/// Once the process has exited and its pty has been closed from this side, how long the reader is
/// given to reach EOF on its own before the session is ended without it. Generous against the
/// console's final flush; short against a dialog that is waiting to say "Done".
const EXIT_GRACE: Duration = Duration::from_millis(1500);

/// What the reader has read and the emitter has not yet sent.
///
/// The two are separate threads for one reason: `Read::read` on a pty master blocks with no
/// timeout, so a reader that decided on its own when to flush could only decide *while holding
/// output it had just read* — and if the program then went quiet, that output would sit
/// unflushed until the next byte arrived, which might be never. Output shown late is a bug; output
/// shown only after the user presses a key is a worse one. Splitting it means the emitter's clock
/// runs whether or not the child says anything.
#[derive(Default)]
struct Outbox {
    pending: String,
    /// The pty closed: the child is gone and no more will be read. The emitter sends what is left
    /// and only then announces the exit, so nothing a program printed on its way out can be lost
    /// or arrive after the pane has been told the session ended.
    closed: bool,
}

/// A bounded copy of what a session has printed, and which stored terminal it belongs to.
///
/// Kept here rather than on the frontend for the one reason that decides it: the pane is a React
/// component and this has to survive the pane being unmounted. Closing the bench is exactly the
/// case the feature exists for — the shells keep running, they keep printing, and whatever they
/// print while nothing is on screen is precisely the output somebody backgrounded them to collect.
struct Transcript {
    /// The `workspace_terminals` row this belongs to. Stable across restarts, unlike the pty
    /// session id, which is minted fresh every time a shell is opened.
    ///
    /// `None` for a recording that is kept **only in memory**, which is what a phone's session gets:
    /// there is no bench row behind it and there must not be one — a shell opened from a pocket has
    /// no business appearing as a tab on the desktop's bench, and persisting it would outlive the
    /// pairing that created it. The buffer is still worth keeping, because a browser tab evicted in
    /// the background comes back to a live shell it has printed nothing of yet.
    key: Option<String>,
    buf: String,
    /// Whether `buf` has changed since it was last written to the database. The flush walks every
    /// session on a timer, and a bench of six idle shells should cost it six comparisons, not six
    /// writes.
    dirty: bool,
}

/// What to record, and what the recording already contains.
///
/// `seed` is not a convenience. The flush writes the buffer *whole* (see [`drain_transcripts`]), so
/// a resumed terminal starting from an empty buffer would, four seconds later, replace its own
/// stored history with the two lines its new shell had printed. Everything the user came back for
/// would be gone, and gone from the only copy — the point of the feature, deleted by the act of
/// using it. Seeding makes the new session a continuation of the record rather than a replacement.
pub struct Recording {
    /// The `workspace_terminals` row. Stable across restarts, unlike the pty session id. `None`
    /// records into memory only — see [`Transcript::key`].
    pub key: Option<String>,
    pub seed: String,
}

impl Transcript {
    fn push(&mut self, chunk: &str) {
        self.buf.push_str(chunk);
        self.dirty = true;
        if self.buf.len() <= TRANSCRIPT_LIMIT {
            return;
        }
        // Trimmed from the front to the start of a *line* rather than to the byte the limit fell
        // on. Cutting mid-line is not merely untidy in a terminal: half an escape sequence at the
        // top of the replay is an unterminated colour or cursor move that repaints the rest of the
        // screen with it. Falling back to the whole buffer is the degenerate case of one line
        // longer than the limit, which is a `curl` progress bar or a minified file — nothing worth
        // keeping a fragment of.
        let overflow = self.buf.len() - TRANSCRIPT_TARGET;
        let cut = self.buf[overflow..].find('\n').map(|at| overflow + at + 1).unwrap_or(self.buf.len());
        self.buf.drain(..cut);
    }
}

struct TerminalSession {
    /// Its own lock, so a write is made outside the registry's: a large paste into a program that
    /// is not reading its input blocks on the pty, and under the registry lock every other
    /// terminal's writes, resizes and exit checks waited with it.
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    /// `None` once the session's own process has exited and [`watch_exit`] has closed the pty from
    /// this side — the row stays until the emitter has sent the last of the output.
    master: Option<Box<dyn MasterPty + Send>>,
    /// Behind its own lock so [`watch_exit`] can poll it without taking the registry's — with ten
    /// terminals that was fifty acquisitions of the one lock every write and resize needs, a second.
    child: Arc<Mutex<Box<dyn Child + Send + Sync>>>,
    /// `Some` for the agent console's bench and for a phone's session. The repository dock's
    /// terminals and the Remote workspace's `ssh` sessions are not recorded: neither has anywhere to
    /// be replayed into, and a remote host's output is somebody else's machine talking.
    transcript: Option<Arc<Mutex<Transcript>>>,
    /// What this session is, for whoever has to describe one they did not open. See [`Origin`].
    origin: Origin,
}

/// What a session is, told by whoever opened it.
///
/// The three fields exist for callers that have to reason about a session they did not create: the
/// remote-control dispatcher deciding whether a phone may write to an id, and the settings panel
/// listing the shells a phone has left running on this machine. None of it is derivable after the
/// fact — a pty knows its file descriptors and nothing else.
pub struct Origin {
    /// Where the process started, as the caller understands it. Empty for `ssh`, whose local
    /// working directory means nothing to anybody reading the list.
    pub cwd: String,
    /// The shell profile's name, or the program for anything that is not a shell.
    pub profile: String,
    /// The paired device that asked for this session, or `None` for one opened at the desk.
    ///
    /// **This is an authorisation input**, and the only one in this module. `remotectl/dispatch.rs`
    /// refuses a `write`/`resize`/`close` for an id whose owner is not the caller — without it a
    /// phone could drive any pty on the machine by id, including the person-at-the-desk's shell and
    /// a live `ssh -t` into somebody else's server. It is set exclusively by the remote-control
    /// path; nothing a phone sends can reach this field.
    pub owner: Option<String>,
}

/// One live session, as something that can be listed.
///
/// Deliberately without the transcript: a listing of six shells carrying a quarter of a megabyte
/// each is not a listing. See [`transcript_of`] for the replay, which is asked for one session at a
/// time and only by whoever is about to draw it.
#[derive(Clone, Serialize)]
pub struct TerminalInfo {
    pub id: String,
    pub cwd: String,
    pub profile: String,
    /// The device that opened it. Always `Some` in every list this type is used for — both the
    /// desktop panel and a phone's own listing are about remote sessions — but carried rather than
    /// implied, because "whose" is the entire question the panel is answering.
    pub owner: Option<String>,
}

#[derive(Default)]
pub struct TerminalRegistry(Mutex<HashMap<String, TerminalSession>>);

/// The bytes one session printed, and who is entitled to them.
///
/// `owner` travels on the event rather than being looked up when the event is routed, and both
/// halves of that are deliberate. Looking it up would mean taking the registry lock for every frame
/// of a `cargo build` — and, worse, it would be *impossible* for the exit: a session is struck from
/// the registry before `terminal:exit` is emitted (see [`open_pty`]), so the lookup would answer "no
/// owner" for precisely the frame that says the shell is gone, and a phone would sit forever on a
/// terminal whose process had ended. Stamped at spawn, it is correct at both ends of the session's
/// life.
///
/// `None` is a shell opened at the desk, which no paired device may see. See
/// `remotectl::bridge::TERMINAL_EVENTS`.
#[derive(Clone, Serialize)]
struct TerminalOutputEvent {
    id: String,
    data: String,
    owner: Option<String>,
    /// This chunk's position in the session, from 1. See [`PtyHooks::on_output`] for the one reader
    /// that needs it: a pane replaying a history kept elsewhere skips the chunks already in it.
    seq: u64,
}

#[derive(Clone, Serialize)]
struct TerminalExitEvent {
    id: String,
    owner: Option<String>,
    /// The process's exit code, when it could be collected. `None` for a session closed from this
    /// side (the kill is ours, so its code says nothing) and for a child that outlived its pty.
    code: Option<i32>,
    /// How long the session ran, in whole seconds — what a flow waiting on "a long command ended"
    /// filters on (`flows::triggers`, which listens to this event).
    seconds: f64,
}

/// What a caller that runs a *program* — rather than a shell somebody types into — needs from the
/// pty beyond its bytes on screen. Empty for every shell; the Services supervisor is what fills it.
///
/// Both callbacks run on the session's emitter thread, so they see exactly what the pane sees, in
/// the same order, and they must be quick: a callback that blocks holds up the terminal's output.
#[derive(Default)]
pub struct PtyHooks {
    /// Extra environment variables for the child, on top of this process's own.
    pub env: Vec<(String, String)>,
    /// Variables to take *out* of the inherited environment — an account's terminal must not carry
    /// a credential exported for something else. See `crate::ai_accounts::AccountEnv`.
    pub env_remove: Vec<String>,
    /// Every chunk, with its sequence number, *before* it is emitted — so anything the callback
    /// records is guaranteed to contain every chunk a listener has been sent up to that number.
    pub on_output: Option<Arc<dyn Fn(u64, &str) + Send + Sync>>,
    /// Once, when the pty has closed and the session is gone from the registry, with the exit code
    /// if one could be collected. Called before `terminal:exit` is emitted.
    pub on_exit: Option<Box<dyn FnOnce(Option<i32>) + Send>>,
    /// Follow the agent CLIs run in this session (`crate::agentstatus`): scan its output, answer the
    /// status protocol's probe, and export `CODEFLOW_SESSION` so `cf hook` can say which terminal it
    /// came from. Desk shells only — a phone's session or a supervised service has no card to draw.
    pub agent_status: bool,
}

/// Which shell to run is decided by [`crate::shell_profiles`]; this only turns the answer into a
/// pty command. Nothing here reaches for `$SHELL` or a hardcoded path any more.
/// `record` names the `workspace_terminals` row to record into, for a shell on the agent console's
/// bench; `None` for the repository dock, which keeps no history.
/// A blank `cwd` means "the user's home", not "wherever this process happens to be".
///
/// The distinction matters because the app's own working directory on a GUI launch is launchd's —
/// `/` on macOS — and a shell that opens there is a shell nobody asked for. Home is what every
/// terminal emulator on the machine does when it is not told otherwise, so it is the answer that
/// needs no explaining. Resolved here rather than at each call site so a caller that has no
/// directory to offer can simply say so.
fn start_dir(cwd: &str) -> Option<String> {
    if !cwd.trim().is_empty() {
        return Some(cwd.to_string());
    }
    dirs::home_dir().map(|path| path.to_string_lossy().into_owned())
}

/// Where a profile with a start folder of its own opens, or `None` to keep the requested one.
///
/// `~` and `~/…` expand to the home folder; a relative path is taken from the folder the terminal
/// was opened on, so a profile can say "always in `./backend`". A path that is not an existing
/// directory is ignored rather than failing the open — a profile written for another machine, or a
/// folder deleted since, should still give the user a shell.
fn profile_start(profile_cwd: &str, requested: Option<&str>, home: Option<&std::path::Path>) -> Option<String> {
    let raw = profile_cwd.trim();
    if raw.is_empty() {
        return None;
    }
    let path = if raw == "~" {
        home?.to_path_buf()
    } else if let Some(rest) = raw.strip_prefix("~/").or_else(|| raw.strip_prefix("~\\")) {
        home?.join(rest)
    } else {
        let path = std::path::PathBuf::from(raw);
        if path.is_absolute() {
            path
        } else {
            std::path::Path::new(requested?).join(path)
        }
    };
    path.is_dir().then(|| path.to_string_lossy().into_owned())
}

/// A profile's own variables as pairs, blank keys dropped — a half-typed row in Settings is not a
/// variable named "".
/// `base` — the `PATH` the shell would otherwise get — with the folder `cf` sits in **appended**,
/// or `None` when there is nothing to add.
///
/// Appended and not prepended, deliberately: a user who has their own `cf` on the path keeps it.
/// The folder is the one the app's own binary is in, which is where a bundle puts its sidecars.
/// The `cf` binary this app ships, wherever this build put it — see [`cli_path`] for the two places.
pub fn cf_binary(app: &AppHandle) -> Option<std::path::PathBuf> {
    let name = if cfg!(windows) { "cf.exe" } else { "cf" };
    let resources = app.path().resource_dir().ok().map(|dir| dir.join("cf-cli"));
    let beside = std::env::current_exe().ok().and_then(|exe| exe.parent().map(|dir| dir.to_path_buf()));
    [resources, beside].into_iter().flatten().map(|dir| dir.join(name)).find(|path| path.exists())
}

fn cli_path(app: &AppHandle, base: &str) -> Option<String> {
    let name = if cfg!(windows) { "cf.exe" } else { "cf" };
    // Two places, in this order, because there are two ways the binary gets onto a machine.
    //
    // **The bundle** ships it as a resource (`resources/cf/`, see `scripts/build-cf-sidecar.mjs`),
    // which Tauri unpacks as `cf-cli/` under the resource directory — `Contents/Resources/` inside a
    // `.app`, and beside the executable on Windows. Not `cf/`: in `tauri dev` the resource directory
    // is `target/debug/` itself, so a `cf/` folder there sits exactly where cargo writes the `cf`
    // binary, and the next build fails with "failed to remove file target/debug/cf".
    //
    // **Beside the executable**, where a copy put by hand would be. `cf` is a package of its own
    // (`src-tauri/cf/`), so a `cargo build` of the app no longer leaves it in `target/<profile>/`;
    // `tauri dev` gets it through the resource copy above (`pnpm cf:sidecar:dev`).
    let resources = app.path().resource_dir().ok().map(|dir| dir.join("cf-cli"));
    let beside = std::env::current_exe().ok().and_then(|exe| exe.parent().map(|dir| dir.to_path_buf()));
    let dir = [resources, beside].into_iter().flatten().find(|dir| dir.join(name).exists())?;

    let separator = if cfg!(windows) { ";" } else { ":" };
    Some(if base.is_empty() {
        dir.display().to_string()
    } else {
        format!("{base}{separator}{}", dir.display())
    })
}

fn profile_env(profile: &ShellProfile) -> Vec<(String, String)> {
    profile
        .env
        .iter()
        .filter(|var| !var.key.trim().is_empty())
        .map(|var| (var.key.trim().to_string(), var.value.clone()))
        .collect()
}

pub fn open_terminal(
    app: AppHandle,
    registry: &TerminalRegistry,
    cwd: String,
    profile: &ShellProfile,
    record: Option<Recording>,
    owner: Option<String>,
    account: Option<&crate::ai_accounts::AccountEnv>,
) -> Result<String, String> {
    let requested = start_dir(&cwd);
    let start = profile_start(&profile.cwd, requested.as_deref(), dirs::home_dir().as_deref()).or(requested);
    let desk = owner.is_none();
    if let Some(account) = account {
        // The folder has to exist before the shell hands it to a CLI — see `ensure_dirs`.
        account.ensure_dirs();
    }

    // Environment in three layers, later winning: the profile's own variables, then what shell
    // integration needs, then an account's. A profile can set ZDOTDIR and still be integrated —
    // `shell_integration::prepare` reads it as the user's — but cannot switch integration's
    // plumbing off by accident, and nothing a profile says outranks the account it was opened as.
    let mut env = profile_env(profile);
    let mut program = profile.command.clone();
    let mut args = profile.args.clone();
    // Desk terminals only: a phone's session has nobody reading the marks.
    if owner.is_none() && crate::shell_integration::enabled(&app) {
        if let Some(launch) = crate::shell_integration::prepare(&profile.command, &profile.args, &env) {
            program = launch.program;
            args = launch.args;
            env.extend(launch.env);
        }
    }
    // Where to reach this window, and where `cf` lives — for an agent started in this shell. Added
    // before the account's layer and after the profile's, so a profile cannot switch it off by
    // accident and an account's variables still outrank it; see `agentcli`.
    env.extend(crate::agentcli::shell_env());
    // Appended to the PATH the shell would have had — the profile's own when it sets one — and not
    // to this process's: built from the app's PATH, the folder used to replace a profile's toolchain
    // with whatever the app was launched with.
    let is_path = |key: &str| if cfg!(windows) { key.eq_ignore_ascii_case("PATH") } else { key == "PATH" };
    let base = env
        .iter()
        .rev()
        .find(|(key, _)| is_path(key))
        .map(|(_, value)| value.clone())
        .unwrap_or_else(|| std::env::var("PATH").unwrap_or_default());
    if let Some(path) = cli_path(&app, &base) {
        env.retain(|(key, _)| !is_path(key));
        env.push(("PATH".to_string(), path));
    }
    let mut env_remove: Vec<String> = crate::shell_integration::INTERNAL_VARS.iter().map(|v| v.to_string()).collect();
    if let Some(account) = account {
        env.extend(account.set.iter().cloned());
        env_remove.extend(account.remove.iter().cloned());
    }

    open_pty(
        app,
        registry,
        &program,
        &args,
        start.as_deref(),
        record,
        Origin {
            // The resolved directory rather than the argument, so a session opened with a blank
            // `cwd` lists as the home directory it actually started in instead of as nothing.
            cwd: start.clone().unwrap_or_default(),
            profile: profile.name.clone(),
            owner,
        },
        // A shell opened *as an account*: every `claude`, `codex`, `grok` or `opencode` typed into it
        // runs as that account, because the variable is in the shell's own environment.
        PtyHooks { env, env_remove, agent_status: desk, ..PtyHooks::default() },
    )
}

/// Any program, in a pty, registered as a terminal session.
///
/// Extracted from [`open_terminal`] so the Remote workspace can put `ssh` in a pty and get, for
/// free, everything a local shell already has: the `terminal:output` / `terminal:exit` events the
/// xterm pane listens to, and the write/resize/close commands that drive it. A remote session is
/// therefore not a second kind of terminal — it is the same kind, running a different program, and
/// the frontend needs no branch for it.
///
/// `cwd` is where the *local* process starts. It means something for a shell and nothing for
/// `ssh`, hence the `Option`.

/// Decodes as much of `carry` as forms whole characters, leaving an incomplete trailing sequence
/// behind for the next read to complete.
///
/// This exists because a pty read boundary lands wherever the kernel's buffer happened to fill, not
/// on a character boundary. The obvious `String::from_utf8_lossy` per read therefore replaced the
/// two halves of any multi-byte character that straddled one with `U+FFFD` — permanently, in the
/// transcript as well as on screen. It is not a rare case either: box-drawing characters are what
/// every progress bar, table and spinner in a modern CLI is made of, so a `cargo build` or an
/// `npm install` was reliably producing garbage at 64 KB intervals.
///
/// Genuinely invalid bytes — a latin-1 file catted into the terminal — still become one `U+FFFD`
/// each and are stepped over, so a stream that is not UTF-8 at all cannot wedge this in a loop or
/// grow `carry` without bound.
fn take_utf8(carry: &mut Vec<u8>) -> String {
    let mut out = String::new();
    loop {
        match std::str::from_utf8(carry) {
            Ok(text) => {
                out.push_str(text);
                carry.clear();
                return out;
            }
            Err(e) => {
                let valid = e.valid_up_to();
                if valid > 0 {
                    // Validated one line above, so this cannot fail.
                    match std::str::from_utf8(&carry[..valid]) {
                        Ok(text) => out.push_str(text),
                        Err(_) => return out,
                    }
                }
                match e.error_len() {
                    // A truncated-but-plausible tail. Keep it; the next read finishes it.
                    None => {
                        carry.drain(..valid);
                        return out;
                    }
                    // Not UTF-8 at all. One replacement character, then step over it.
                    Some(bad) => {
                        out.push('\u{FFFD}');
                        carry.drain(..valid + bad);
                    }
                }
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub fn open_pty<R: Runtime>(
    app: AppHandle<R>,
    registry: &TerminalRegistry,
    program: &str,
    args: &[String],
    cwd: Option<&str>,
    record: Option<Recording>,
    origin: Origin,
    hooks: PtyHooks,
) -> Result<String, String> {
    let PtyHooks { env, env_remove, on_output, on_exit, agent_status } = hooks;
    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize {
            rows: 30,
            cols: 100,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| e.to_string())?;

    let mut cmd = CommandBuilder::new(program);
    for arg in args {
        cmd.arg(arg);
    }
    if let Some(cwd) = cwd {
        cmd.cwd(cwd);
    }

    // `CommandBuilder` seeds the child's environment from *this process's* — which on a GUI app is
    // launchd's, and launchd sets no `TERM`. So every program that asks the terminfo database what
    // it is talking to got nothing: `clear` answered "TERM environment variable not set", and
    // `tput`, `less`, `vim` and anything else built on curses failed the same way.
    //
    // Set here rather than passed in by the caller because it is not a property of the *shell*, it
    // is a property of the emulator on the other end of the pty — xterm.js, in the panel — and that
    // is the same emulator whichever profile is running. `xterm-256color` is what it implements and
    // what every other host declares for it; `COLORTERM` is the out-of-band flag the 24-bit-colour
    // programs look for, since terminfo has no entry that means truecolor.
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    // After the two above, so a caller that genuinely wants a different `TERM` can still say so.
    for key in &env_remove {
        cmd.env_remove(key);
    }
    for (key, value) in &env {
        cmd.env(key, value);
    }
    // Minted before the spawn so the shell can carry it: a hook an agent runs in this terminal names
    // the session it belongs to, which no folder can do — several shells share one.
    let id = Uuid::new_v4().to_string();
    if agent_status {
        cmd.env("CODEFLOW_SESSION", &id);
    }

    let child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = Arc::new(Mutex::new(pair.master.take_writer().map_err(|e| e.to_string())?));

    // `dirty: true` from the start, so the seeded history reaches the database even if this shell
    // never prints anything — a terminal resumed and then left alone must not lose what it had.
    let transcript = record
        .map(|Recording { key, seed }| Arc::new(Mutex::new(Transcript { key, buf: seed, dirty: true })));

    // Copied out before the origin moves into the registry: the emitter thread stamps it on every
    // frame it sends, and it must go on being able to do so after the session is gone from the map.
    let emitter_owner = origin.owner.clone();

    {
        let mut sessions = registry.0.lock().map_err(|e| e.to_string())?;
        sessions.insert(
            id.clone(),
            TerminalSession {
                writer: Arc::clone(&writer),
                master: Some(pair.master),
                child: Arc::new(Mutex::new(child)),
                transcript: transcript.clone(),
                origin,
            },
        );
    }

    let outbox = Arc::new((Mutex::new(Outbox::default()), Condvar::new()));

    // The agent in this terminal, followed from the reader: it sees every byte first, so the status
    // probe is answered before the pane has even been sent the chunk that asked — and therefore
    // before xterm answers the DA1 query the program sends right after it, which is the order the
    // program reads as "this terminal speaks the protocol".
    let status = if agent_status {
        let status_app = app.clone();
        crate::agentstatus::watch(
            &id,
            cwd.unwrap_or_default(),
            Arc::new(move |snapshot| {
                let _ = status_app.emit("terminal:agent", snapshot);
            }),
        );
        Some((id.clone(), crate::agentstatus::OscScanner::default(), Arc::clone(&writer)))
    } else {
        None
    };

    let reader_outbox = Arc::clone(&outbox);
    std::thread::spawn(move || {
        let mut status = status;
        // 64 KB rather than 4 KB: a `read` returns as soon as *any* byte is available, so a lone
        // keystroke still comes back as one byte and echoes instantly, while a build that has
        // filled the pty's buffer comes back in one call instead of sixteen.
        let mut buf = [0u8; 64 * 1024];
        // Bytes read but not yet decodable: the tail of a character split across two reads. Never
        // more than three, since that is the most an incomplete UTF-8 sequence can be short by.
        let mut carry: Vec<u8> = Vec::new();
        let (lock, ready) = &*reader_outbox;
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    carry.extend_from_slice(&buf[..n]);
                    let data = take_utf8(&mut carry);
                    // Nothing complete yet — a character split across this read boundary and the
                    // next. Waiting is the whole point; emitting now is what used to corrupt it.
                    if data.is_empty() {
                        continue;
                    }
                    // Recorded before it is queued, and holding the lock for no longer than the
                    // append: a `poisoned` lock (a panic in the flush) must not take the terminal
                    // down with it, so the record is skipped and the output still reaches the pane.
                    if let Some(transcript) = &transcript {
                        if let Ok(mut recorded) = transcript.lock() {
                            recorded.push(&data);
                        }
                    }
                    if let Some((session, scanner, writer)) = &mut status {
                        let events = scanner.feed(data.as_bytes());
                        if crate::agentstatus::observe(session, &events) {
                            if let Ok(mut writer) = writer.lock() {
                                let _ = writer.write_all(crate::agentstatus::QUERY_REPLY.as_bytes());
                                let _ = writer.flush();
                            }
                        }
                    }
                    lock_outbox(lock).pending.push_str(&data);
                    ready.notify_one();
                }
                Err(_) => break,
            }
        }
        lock_outbox(lock).closed = true;
        ready.notify_one();
    });

    let emitter_id = id.clone();
    let watcher_app = app.clone();
    let watcher_outbox = Arc::clone(&outbox);
    let emitter_app = app;
    // How long the session ran, carried by its exit event (see `TerminalExitEvent::seconds`).
    let session_started = Instant::now();
    std::thread::spawn(move || {
        let (lock, ready) = &*outbox;
        // Far enough in the past that the very first byte of a session is emitted on sight rather
        // than held for a frame — a shell's prompt must not appear to arrive late.
        let mut last_flush = Instant::now() - FLUSH_INTERVAL;
        let mut seq: u64 = 0;
        loop {
            let mut queued = lock_outbox(lock);
            // Parked, not polled: an idle terminal costs nothing at all, and an idle bench of six
            // shells costs six times nothing. The thread only wakes when there is output.
            while queued.pending.is_empty() && !queued.closed {
                queued = ready.wait(queued).unwrap_or_else(|poisoned| poisoned.into_inner());
            }
            // Empty and closed: the pty is gone and everything it printed has been sent.
            if queued.pending.is_empty() {
                break;
            }
            // Coalesce only when something was *just* sent. That is the whole trick: typing into a
            // shell flushes every keystroke on sight (nothing went out 16ms ago), while a build
            // firing continuously collects a frame's worth per event. The wait is bounded by the
            // frame either way, so output is never held longer than that — and the exit path below
            // cannot run until this buffer is empty, so nothing can be left behind.
            let since = last_flush.elapsed();
            if since < FLUSH_INTERVAL && queued.pending.len() < FLUSH_MAX_BYTES {
                queued = ready
                    .wait_timeout(queued, FLUSH_INTERVAL - since)
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .0;
            }
            let data = std::mem::take(&mut queued.pending);
            drop(queued);
            last_flush = Instant::now();
            seq += 1;
            // Before the emit, never after: whatever the hook records must already hold this chunk
            // by the time any listener can see its number. See `PtyHooks::on_output`.
            if let Some(tap) = &on_output {
                tap(seq, &data);
            }
            let _ = emitter_app.emit(
                "terminal:output",
                TerminalOutputEvent {
                    id: emitter_id.clone(),
                    data,
                    owner: emitter_owner.clone(),
                    seq,
                },
            );
        }
        // **Struck from the registry before the exit is announced**, and the ordering is the whole
        // point of doing it here rather than leaving it to whoever notices.
        //
        // Until this existed a naturally-exited shell stayed in the map forever: `close_terminal` is
        // the only thing that removed a row, so a session the user simply typed `exit` into leaked
        // its entry — and, worse, kept answering. A `write_terminal` to that id found a live
        // `TerminalSession`, wrote into a master fd whose child was gone, and returned `Ok`. Every
        // keystroke a phone sent to a dead shell therefore vanished silently and looked like a
        // network problem. Removing first means the next write says "no such terminal session",
        // which is both true and actionable.
        //
        // `try_state` rather than `state`: this thread outlives nothing in particular, and a panic
        // here would take the exit announcement with it.
        //
        // **The transcript is written down first.** `drain_transcripts` walks this same registry and
        // is the only path that persists a recorded session, on a four-second timer — so removing
        // the row here without flushing meant everything printed since the last tick was never
        // written. The shape that costs: a bench shell prints `BUILD SUCCESSFUL` and exits, all
        // within microseconds of the reader pushing those bytes into the `Transcript`, and the next
        // tick finds nothing to save. `resume_workspace_terminal` would then reseed from a truncated
        // record — losing exactly the tail somebody backgrounded the shell to collect, which is the
        // thing the `Transcript` doc comment says the feature exists to prevent. Remote sessions
        // carry no key and are unaffected; this is the desktop bench's guarantee.
        crate::commands::terminal_cmd::flush_transcripts(&emitter_app);
        let removed = emitter_app
            .try_state::<TerminalRegistry>()
            .and_then(|registry| registry.0.lock().ok().and_then(|mut sessions| sessions.remove(&emitter_id)));
        // Outside the registry lock: reaping can wait a moment for a child that is still on its way
        // out, and every other terminal would wait with it. `None` when the session was closed from
        // this side — `close_terminal` took it out of the map first, and the kill was ours.
        let code = removed.and_then(|session| session.child.lock().ok().and_then(|mut child| reap(child.as_mut())));
        if let Some(on_exit) = on_exit {
            on_exit(code);
        }
        crate::agentstatus::forget(&emitter_id);
        let _ = emitter_app.emit(
            "terminal:exit",
            TerminalExitEvent { id: emitter_id, owner: emitter_owner, code, seconds: session_started.elapsed().as_secs_f64().round() },
        );
    });

    let watcher_id = id.clone();
    std::thread::spawn(move || watch_exit(watcher_app, &watcher_id, &watcher_outbox));

    Ok(id)
}

/// Ends a session when **its own process** exits — not when the pty's output happens to run dry.
///
/// The reader thread learns that a session is over by reading EOF, and on every platform EOF means
/// "nobody holds the other end any more", which is not the same as "the program you started has
/// finished". The two coincide for a shell that exits with nothing left running, and part company
/// for anything that leaves a process behind: a generator's telemetry helper, a language server a
/// tool started and forgot, a daemon spawned without letting go of the terminal. On Windows the
/// gap is total — ConPTY keeps its output pipe open for as long as *any* process is attached to the
/// console — so one orphan was enough for `terminal:exit` never to come: the project initializer
/// printed its green "Done", PowerShell exited, and the dialog went on offering "Stop" to a run
/// that had finished. Every terminal emulator closes its tab when the shell exits, whatever else is
/// still running; this is that rule.
///
/// When the process has exited, the pty master is dropped. On Windows that is `ClosePseudoConsole`,
/// which flushes what the console still holds and then closes the pipe: the reader reaches EOF and
/// the emitter's ordinary ending runs — transcript, registry, exit code, `terminal:exit` — with
/// nothing printed on the way out lost. On Unix dropping the master only closes this side's copy of
/// it, and a lingering holder of the slave keeps the reader blocked; after [`EXIT_GRACE`] the
/// outbox is closed from here instead, the emitter finishes the same way, and the reader thread is
/// left to end when the holder does. Output the orphan prints after that goes nowhere, which is
/// what ending a session means.
///
/// Polled rather than waited on: the only handle to the child is the one in the registry, with no
/// waitable clone to be had from it. Once a second: a shell that simply ends is seen
/// at once by the reader's EOF, so this only bounds how long a session whose pty an orphan kept open
/// takes to be called ended — and five wakeups a second per session, with a dozen sessions open, was
/// most of what an idle app asked of the processor. The loop ends by itself once the session leaves the registry by any
/// other route — closed from this side, or the reader's own EOF.
fn watch_exit<R: Runtime>(app: AppHandle<R>, id: &str, outbox: &(Mutex<Outbox>, Condvar)) {
    let Some(registry) = app.try_state::<TerminalRegistry>() else { return };
    let child = {
        let Ok(sessions) = registry.0.lock() else { return };
        let Some(session) = sessions.get(id) else { return };
        Arc::clone(&session.child)
    };
    loop {
        std::thread::sleep(EXIT_POLL);
        // The registry's copy is the other holder: alone with it, the session has left the
        // registry by another route — closed from this side, or the reader's own EOF.
        if Arc::strong_count(&child) == 1 {
            return;
        }
        let exited = child.lock().map(|mut child| matches!(child.try_wait(), Ok(Some(_)))).unwrap_or(false);
        if exited {
            break;
        }
    }
    let master = {
        let Ok(mut sessions) = registry.0.lock() else { return };
        let Some(session) = sessions.get_mut(id) else { return };
        session.master.take()
    };
    // Outside the registry lock: `ClosePseudoConsole` waits for the console's own pump to drain,
    // and every other terminal on the machine would wait with it.
    drop(master);
    let (lock, ready) = outbox;
    let deadline = Instant::now() + EXIT_GRACE;
    while Instant::now() < deadline {
        if lock_outbox(lock).closed {
            return;
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    lock_outbox(lock).closed = true;
    ready.notify_one();
}

/// The exit code of a child whose pty has just closed.
///
/// The pty closing and the process being reapable are not the same instant — the last write and
/// the `exit()` after it race — so this gives it a short while rather than asking once. A child
/// that is still alive after that has closed its terminal and carried on, which is not an exit at
/// all; it answers `None` and the child is left to whoever holds it.
fn reap(child: &mut (dyn Child + Send + Sync)) -> Option<i32> {
    for attempt in 0..40 {
        match child.try_wait() {
            Ok(Some(status)) => {
                return Some(if status.success() { 0 } else { status.exit_code().max(1) as i32 });
            }
            Ok(None) if attempt < 39 => std::thread::sleep(Duration::from_millis(25)),
            _ => return None,
        }
    }
    None
}

/// The pid of a session's own process — the shell or program the pty was opened with, not
/// whatever it has started since. `None` once the session is gone.
pub fn pid_of(registry: &TerminalRegistry, id: &str) -> Option<u32> {
    let sessions = registry.0.lock().ok()?;
    let pid = sessions.get(id)?.child.lock().ok()?.process_id();
    pid
}

/// Whether a session is still in the registry — which is to say its pty has not closed yet.
pub fn is_open(registry: &TerminalRegistry, id: &str) -> bool {
    registry.0.lock().map(|sessions| sessions.contains_key(id)).unwrap_or(false)
}

/// The outbox, poisoning ignored.
///
/// Unlike the transcript — where a poisoned lock means "skip the recording, keep the terminal
/// alive" — there is no skipping this one: a reader that gave up on the lock would silently stop
/// delivering output, and an emitter that gave up would never announce the exit. The guarded data
/// is a `String` and a `bool` with no invariant between them, so a panicking holder leaves nothing
/// half-updated to be careful about.
fn lock_outbox(lock: &Mutex<Outbox>) -> std::sync::MutexGuard<'_, Outbox> {
    lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub fn write_terminal(registry: &TerminalRegistry, id: &str, data: &str) -> Result<(), String> {
    let writer = {
        let sessions = registry.0.lock().map_err(|e| e.to_string())?;
        Arc::clone(&sessions.get(id).ok_or("no such terminal session")?.writer)
    };
    let mut writer = writer.lock().map_err(|e| e.to_string())?;
    writer.write_all(data.as_bytes()).map_err(|e| e.to_string())?;
    writer.flush().map_err(|e| e.to_string())?;
    // What the program prints next is likely this keystroke's echo, not the agent at work.
    crate::agentstatus::input(id);
    Ok(())
}

pub fn resize_terminal(registry: &TerminalRegistry, id: &str, cols: u16, rows: u16) -> Result<(), String> {
    let sessions = registry.0.lock().map_err(|e| e.to_string())?;
    let session = sessions.get(id).ok_or("no such terminal session")?;
    // A session whose process has exited has no pty to resize; nothing is waiting to be drawn.
    let Some(master) = session.master.as_ref() else { return Ok(()) };
    master
        .resize(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Closes a session and returns at once, ending its process tree on a thread of its own — the
/// closing of a tab the user clicked. See [`end_session_in_background`]. Internal callers that must
/// know the tree is gone before they go on (the supervisor stopping services on the way out of the
/// app, whose threads die with the process) use [`close_terminal`].
pub fn close_terminal_detached(registry: &TerminalRegistry, id: &str) -> Result<(), String> {
    let session = {
        let mut sessions = registry.0.lock().map_err(|e| e.to_string())?;
        sessions.remove(id)
    };
    if let Some(session) = session {
        end_session_in_background(session);
    }
    Ok(())
}

pub fn close_terminal(registry: &TerminalRegistry, id: &str) -> Result<(), String> {
    // Taken out of the registry under the lock, killed *outside* it.
    //
    // `child.kill()` is not instant: on Windows it is a `TerminateProcess` plus the handle work
    // behind `ClosePseudoConsole`, which waits for ConPTY's own pump to drain. Doing that while
    // holding the global registry mutex stalls every other terminal on the machine — including the
    // emitter threads trying to push output — for as long as it takes. The session is already
    // unreachable the moment `remove` returns, so nothing can race the kill.
    let session = {
        let mut sessions = registry.0.lock().map_err(|e| e.to_string())?;
        sessions.remove(id)
    };
    if let Some(session) = session {
        end_session(session);
    }
    Ok(())
}

/// [`end_session`] on a thread of its own, so the caller returns the moment the session is out of
/// the registry.
///
/// Ending a session is the slow half of closing a tab, and on Windows it is *very* slow: a full
/// process-table read, a `taskkill.exe` started and waited on (a process start an antivirus looks
/// at), then `ClosePseudoConsole` waiting for ConPTY's pump to drain — easily half a second, and
/// the tab stayed on screen for all of it because the frontend awaited the command. Nothing the
/// caller does next depends on the process being gone: the session is already unreachable, and the
/// emitter still announces `terminal:exit` once the pty closes.
fn end_session_in_background(session: TerminalSession) {
    std::thread::spawn(move || end_session(session));
}

/// Ends a session's process **and everything it started**.
///
/// `child.kill()` alone reaches the shell and nothing else — a hang-up to it, then a kill. A shell's
/// commands are not in its process group (job control gives every command a group of its own), so
/// a dev server started from the tab (`pnpm dev` → `node` → `vite`) was reparented and carried on
/// holding its port after its tab was gone; a background job, or anything that ignores the hang-up,
/// survived even the SIGHUP the kernel sends when a terminal goes away.
///
/// The tree is read *before* the root is killed — afterwards nothing links the children to it any
/// more — then the root goes the way it always went, and whatever of the tree outlives it is ended
/// on a thread of its own: politely, then not. Each process is named by pid *and* start time, so a
/// pid reused in the meantime is never signalled (see [`ProcId`]).
fn end_session(session: TerminalSession) {
    let root = session.child.lock().ok().and_then(|child| child.process_id());
    let tree = root
        .map(|pid| {
            let mut table = ProcessTable::new();
            table.refresh();
            table.tree(pid)
        })
        .unwrap_or_default();
    // `taskkill /T` walks the tree from a live root, so it goes first; the kill below is then the
    // handle work ConPTY needs either way.
    #[cfg(windows)]
    if let Some(pid) = root {
        let _ = crate::proc::std_command("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
    }
    if let Ok(mut child) = session.child.lock() {
        let _ = child.kill();
    }
    let descendants: Vec<ProcId> = tree.into_iter().skip(1).collect();
    if !descendants.is_empty() {
        std::thread::spawn(move || end_leftovers(&descendants));
    }
}

/// Whatever of a closed session's tree outlived its shell: terminated, given half a second, killed.
fn end_leftovers(tree: &[ProcId]) {
    let mut table = ProcessTable::new();
    table.refresh();
    let alive: Vec<ProcId> = tree.iter().copied().filter(|id| table.is_alive(*id)).collect();
    if alive.is_empty() {
        return;
    }
    #[cfg(unix)]
    {
        // The group as well as the process: a job leads one, and anything it started after the
        // tree was read is still in it.
        for id in &alive {
            crate::services::ports::signal(id.pid, libc::SIGTERM, true);
        }
        std::thread::sleep(Duration::from_millis(500));
        table.refresh();
        for id in alive.iter().filter(|id| table.is_alive(**id)) {
            crate::services::ports::signal(id.pid, libc::SIGKILL, true);
        }
    }
    #[cfg(windows)]
    for id in &alive {
        let _ = crate::proc::std_command("taskkill")
            .args(["/PID", &id.pid.to_string(), "/T", "/F"])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
    }
}

/// What is running in the foreground of session `id`, when it is something other than the shell
/// itself — the name "close anyway?" asks about. `None` for a shell sitting at its prompt, and for a
/// session that is gone.
///
/// On Unix the terminal knows: its foreground process group is the job the shell handed it, and it
/// is the shell's own group exactly when the prompt is showing. Windows has no such thing, so there
/// a shell with any child process counts as busy.
pub fn foreground_process(registry: &TerminalRegistry, id: &str) -> Option<String> {
    let (shell, foreground) = {
        let sessions = registry.0.lock().ok()?;
        let session = sessions.get(id)?;
        let shell = session.child.lock().ok()?.process_id()?;
        #[cfg(unix)]
        let foreground = session.master.as_ref().and_then(|master| master.process_group_leader()).map(|pid| pid as u32);
        #[cfg(not(unix))]
        let foreground: Option<u32> = None;
        (shell, foreground)
    };
    let mut table = ProcessTable::new();
    table.refresh();
    busy_with(shell, foreground, |pid| table.name(pid), |pid| table.tree(pid).into_iter().map(|p| p.pid).collect())
}

/// [`foreground_process`]'s decision, apart from the OS so it can be tested. `children` lists a
/// process's tree, itself first.
fn busy_with(
    shell: u32,
    foreground: Option<u32>,
    name: impl Fn(u32) -> Option<String>,
    children: impl Fn(u32) -> Vec<u32>,
) -> Option<String> {
    if cfg!(unix) {
        let group = foreground.filter(|group| *group != shell)?;
        // A job that has already gone between the two reads still ran: say so without a name.
        return Some(name(group).unwrap_or_default());
    }
    // The console host ConPTY starts belongs to the terminal, not to anything the user ran.
    children(shell)
        .into_iter()
        .skip(1)
        .filter_map(|pid| name(pid))
        .find(|name| !name.eq_ignore_ascii_case("conhost.exe") && !name.eq_ignore_ascii_case("OpenConsole.exe"))
}

/// Every recorded session's output that has changed since the last call, as `(row id, transcript)`.
///
/// Takes the *whole* buffer rather than the tail appended since last time, and that is deliberate:
/// the buffer is capped, so it can shrink from the front as well as grow at the end, and an
/// append-only writer would have to reason about how much of what it wrote is still there. Writing
/// the current state whole is one `UPDATE` per changed session and cannot drift.
///
/// Clears the dirty flags as it goes, so a bench of idle shells costs the flush nothing.
pub fn drain_transcripts(registry: &TerminalRegistry) -> Vec<(String, String)> {
    let Ok(sessions) = registry.0.lock() else { return Vec::new() };
    let mut changed = Vec::new();
    for session in sessions.values() {
        let Some(transcript) = &session.transcript else { continue };
        let Ok(mut recorded) = transcript.lock() else { continue };
        // A recording with no row is a phone's session: there is nothing to write it *to*, and
        // clearing the dirty flag for it would be a lie the bench never reads anyway. Skipped
        // before the flag rather than after, so the in-memory buffer stays the live one.
        let Some(key) = recorded.key.clone() else { continue };
        if !recorded.dirty {
            continue;
        }
        recorded.dirty = false;
        changed.push((key, recorded.buf.clone()));
    }
    changed
}

/// What one live session has printed, for a client that is attaching to it rather than opening it.
///
/// The reason a remote session is recorded at all. A phone's browser tab is evicted the moment it
/// goes into the background on a device under memory pressure, and a wifi handover costs the socket
/// — in both cases the shell is still running and still printing, and reattaching to it without this
/// would show a blank screen with a cursor in it, which is indistinguishable from a broken terminal.
///
/// `None` for a session that is not recorded (the desktop dock, an `ssh` pane) and for one that no
/// longer exists, which are the same answer to the only caller: there is nothing to replay.
pub fn transcript_of(registry: &TerminalRegistry, id: &str) -> Option<String> {
    let sessions = registry.0.lock().ok()?;
    let transcript = sessions.get(id)?.transcript.as_ref()?;
    let recorded = transcript.lock().ok()?;
    Some(recorded.buf.clone())
}

/// Who opened session `id`, or `None` when there is no such session.
///
/// Two nested `Option`s because the two answers are genuinely different and the caller acts on the
/// difference: an unknown id must fall through to the command itself (so a write to a shell that has
/// exited reads as the failure it is), while a known id with somebody else's owner is a refusal. See
/// `remotectl::dispatch`.
#[allow(clippy::option_option)]
pub fn owner_of(registry: &TerminalRegistry, id: &str) -> Option<Option<String>> {
    let sessions = registry.0.lock().ok()?;
    Some(sessions.get(id)?.origin.owner.clone())
}

/// Every session a device opened, or — with `owner: None` — every session *any* device opened.
///
/// The second form is what the settings panel draws: shells a phone left running on this machine,
/// which nothing on the desktop would otherwise show. Sessions opened at the desk are never in
/// either list; they belong to the dock and the bench, which draw their own.
pub fn list_owned(registry: &TerminalRegistry, owner: Option<&str>) -> Vec<TerminalInfo> {
    let Ok(sessions) = registry.0.lock() else { return Vec::new() };
    sessions
        .iter()
        .filter(|(_, session)| match (&session.origin.owner, owner) {
            (Some(held), Some(wanted)) => held == wanted,
            (Some(_), None) => true,
            (None, _) => false,
        })
        .map(|(id, session)| TerminalInfo {
            id: id.clone(),
            cwd: session.origin.cwd.clone(),
            profile: session.origin.profile.clone(),
            owner: session.origin.owner.clone(),
        })
        .collect()
}

/// Kills every shell one device opened, and reports how many were running.
///
/// The counterpart to [`close_recorded`], keyed on the owner rather than on stored rows, and the
/// answer to the question a phone cannot answer for itself: a device that is revoked, that has its
/// shell access withdrawn, or that simply walks out of wifi range leaves live processes behind with
/// nothing on either side still able to reach them. The desktop has no tab for them and the phone
/// has no token, so without this a `cargo watch` started from a pocket runs until the app is quit.
///
/// Deliberately *not* called the moment a socket drops — see `remotectl::DeviceConnection`, where
/// the grace window lives. A phone locking its screen disconnects constantly, and killing a build
/// because somebody put their phone down would be the same class of bug as an effect cleanup doing
/// it.
pub fn close_owned(registry: &TerminalRegistry, owner: &str) -> usize {
    let doomed: Vec<TerminalSession> = {
        let Ok(mut sessions) = registry.0.lock() else { return 0 };
        let ids: Vec<String> = sessions
            .iter()
            .filter(|(_, session)| session.origin.owner.as_deref() == Some(owner))
            .map(|(id, _)| id.clone())
            .collect();
        ids.iter().filter_map(|id| sessions.remove(id)).collect()
    };
    // Outside the lock, for the reason `close_terminal` gives.
    let count = doomed.len();
    doomed.into_iter().for_each(end_session);
    count
}

/// Kills every shell opened by *any* device. The switch being turned off, and the server being
/// stopped: both mean "no phone drives this machine any more", and a shell nobody can reach is not
/// a shell anybody meant to keep.
pub fn close_all_owned(registry: &TerminalRegistry) -> usize {
    let owners: Vec<String> = {
        let Ok(sessions) = registry.0.lock() else { return 0 };
        let mut owners: Vec<String> = sessions
            .values()
            .filter_map(|session| session.origin.owner.clone())
            .collect();
        owners.sort();
        owners.dedup();
        owners
    };
    owners.iter().map(|owner| close_owned(registry, owner)).sum()
}

/// Every live recording, keyed by `workspace_terminals` row: its pty session id and what it has
/// printed *so far*.
///
/// The bench asks this on the way in, and needs both halves. The session id is how reopening
/// **reattaches** to a shell that has been running behind a closed panel rather than starting a
/// second one beside it. The buffer is why the answer must come from here and not from the
/// database: the flush runs on a four-second timer, so the stored copy trails the live one, and a
/// panel that replayed the stored copy over a still-running session would open with a visible hole
/// in it — the last few seconds missing, then the live stream resuming mid-sentence.
///
/// A row absent from this map has no shell: the app restarted, or its shell exited. Its stored
/// transcript is then the whole truth, and there is nothing more recent to miss.
pub fn recorded_state(registry: &TerminalRegistry) -> HashMap<String, (String, String)> {
    let Ok(sessions) = registry.0.lock() else { return HashMap::new() };
    let mut found = HashMap::new();
    for (id, session) in sessions.iter() {
        let Some(transcript) = &session.transcript else { continue };
        let Ok(recorded) = transcript.lock() else { continue };
        // Only the bench's own recordings are keyed by a row, and this map *is* the bench's lookup.
        // A phone's in-memory recording has no row to be found under.
        let Some(key) = recorded.key.clone() else { continue };
        found.insert(key, (id.clone(), recorded.buf.clone()));
    }
    found
}

/// Kills every shell recording into one of `keys`, and reports how many were actually running.
///
/// By row id rather than by session id because that is what the caller has: "delete this bench"
/// starts from the stored rows, and some of them may have no live shell at all — a bench restored
/// from the database and never reopened is exactly that.
pub fn close_recorded(registry: &TerminalRegistry, keys: &[String]) -> usize {
    let Ok(mut sessions) = registry.0.lock() else { return 0 };
    let doomed: Vec<String> = sessions
        .iter()
        .filter(|(_, session)| {
            session
                .transcript
                .as_ref()
                .and_then(|t| {
                    t.lock()
                        .ok()
                        .map(|recorded| recorded.key.as_ref().is_some_and(|key| keys.contains(key)))
                })
                .unwrap_or(false)
        })
        .map(|(id, _)| id.clone())
        .collect();
    let ended: Vec<TerminalSession> = doomed.iter().filter_map(|id| sessions.remove(id)).collect();
    // Outside the lock, for the reason `close_terminal` gives.
    drop(sessions);
    ended.into_iter().for_each(end_session_in_background);
    doomed.len()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A profile's start folder: `~` expands, relative paths hang off the requested folder, and
    /// anything that is not an existing directory leaves the requested folder in charge.
    #[test]
    fn a_profile_start_folder_resolves_or_steps_aside() {
        let base = std::env::temp_dir().join(format!("cf-profile-start-{}", Uuid::new_v4()));
        std::fs::create_dir_all(base.join("backend")).unwrap();
        let base_str = base.to_string_lossy().into_owned();
        let home = base.as_path();

        assert_eq!(profile_start("", Some(&base_str), Some(home)), None);
        assert_eq!(profile_start("  ", Some(&base_str), Some(home)), None);
        assert_eq!(profile_start("~", None, Some(home)), Some(base_str.clone()));
        assert_eq!(
            profile_start("~/backend", None, Some(home)),
            Some(base.join("backend").to_string_lossy().into_owned())
        );
        assert_eq!(
            profile_start("backend", Some(&base_str), None),
            Some(base.join("backend").to_string_lossy().into_owned())
        );
        assert_eq!(
            profile_start(&base.join("backend").to_string_lossy(), None, None),
            Some(base.join("backend").to_string_lossy().into_owned())
        );
        assert_eq!(profile_start("missing", Some(&base_str), Some(home)), None);
        assert_eq!(profile_start("backend", None, Some(home)), None, "relative with nothing to hang off");
        let _ = std::fs::remove_dir_all(&base);
    }

    fn transcript() -> Transcript {
        Transcript { key: Some("row".into()), buf: String::new(), dirty: false }
    }

    /// A character split across two pty reads must survive, because that is what a box-drawing
    /// character in a progress bar is doing every time a build fills the buffer.
    #[test]
    fn a_character_split_across_two_reads_is_not_corrupted() {
        // U+2500 BOX DRAWINGS LIGHT HORIZONTAL: three bytes, e2 94 80.
        let full = "a─b".as_bytes().to_vec();
        let split_at = 2; // mid-character: 'a' plus the first byte of the box character.

        let mut carry: Vec<u8> = Vec::new();
        carry.extend_from_slice(&full[..split_at]);
        let first = take_utf8(&mut carry);
        carry.extend_from_slice(&full[split_at..]);
        let second = take_utf8(&mut carry);

        assert_eq!(first, "a", "the incomplete tail must be held back, not emitted");
        assert_eq!(second, "─b");
        assert_eq!(format!("{first}{second}"), "a─b");
        assert!(carry.is_empty());
    }

    /// Every boundary, not just the interesting one — the reassembled stream must equal the input
    /// wherever the read happened to land.
    #[test]
    fn every_split_point_reassembles_exactly() {
        let text = "héllo ─ 世界 🎉 done";
        let bytes = text.as_bytes();
        for at in 0..=bytes.len() {
            let mut carry: Vec<u8> = Vec::new();
            carry.extend_from_slice(&bytes[..at]);
            let mut out = take_utf8(&mut carry);
            carry.extend_from_slice(&bytes[at..]);
            out.push_str(&take_utf8(&mut carry));
            assert_eq!(out, text, "split at byte {at}");
            assert!(carry.is_empty(), "split at byte {at} left {carry:?}");
        }
    }

    /// Bytes that are not UTF-8 at all become one replacement character each and are stepped over,
    /// so a latin-1 file catted into the terminal cannot wedge the decoder or grow the carry.
    #[test]
    fn invalid_bytes_are_replaced_once_and_stepped_over() {
        let mut carry: Vec<u8> = vec![b'a', 0xff, b'b', 0xfe, b'c'];
        let out = take_utf8(&mut carry);
        assert_eq!(out, "a\u{FFFD}b\u{FFFD}c");
        assert!(carry.is_empty());
    }

    /// The carry never grows: an incomplete sequence is at most three bytes short.
    #[test]
    fn the_carry_stays_bounded() {
        let mut carry: Vec<u8> = Vec::new();
        for _ in 0..1000 {
            // The leading byte of a four-byte character, over and over: always incomplete.
            carry.push(0xf0);
            take_utf8(&mut carry);
            assert!(carry.len() <= 3, "carry grew to {}", carry.len());
        }
    }

    /// The ordinary case: output accumulates, and appending marks the row for the next flush.
    #[test]
    fn output_accumulates_and_marks_the_row_dirty() {
        let mut recorded = transcript();
        recorded.push("$ cargo build\n");
        recorded.push("   Compiling codeflow\n");
        assert_eq!(recorded.buf, "$ cargo build\n   Compiling codeflow\n");
        assert!(recorded.dirty);
    }

    /// Past the cap, the *front* goes — and it goes to a line boundary, so the replay never opens
    /// halfway through an escape sequence.
    #[test]
    fn the_cap_is_enforced_at_a_line_boundary() {
        let mut recorded = transcript();
        let line = "x".repeat(1023);
        for _ in 0..300 {
            recorded.push(&format!("{line}\n"));
        }
        assert!(recorded.buf.len() <= TRANSCRIPT_LIMIT, "kept {} bytes", recorded.buf.len());
        assert!(recorded.buf.starts_with('x'), "the survivor starts at a line, not mid-line");
        assert!(recorded.buf.ends_with('\n'));
    }

    /// The foreground job is what "close anyway?" names; a shell at its prompt is not busy.
    #[test]
    fn a_terminal_is_busy_with_whatever_is_in_its_foreground() {
        let names = |pid: u32| match pid {
            10 => Some("zsh".to_string()),
            20 => Some("node".to_string()),
            _ => None,
        };
        let tree = |pid: u32| if pid == 10 { vec![10, 20] } else { vec![pid] };
        if cfg!(unix) {
            assert_eq!(busy_with(10, Some(10), names, tree), None);
            assert_eq!(busy_with(10, Some(20), names, tree).as_deref(), Some("node"));
            assert_eq!(busy_with(10, Some(30), names, tree).as_deref(), Some(""));
            assert_eq!(busy_with(10, None, names, tree), None);
        } else {
            assert_eq!(busy_with(10, None, names, tree).as_deref(), Some("node"));
            assert_eq!(busy_with(10, None, names, |pid| vec![pid]), None);
        }
    }

    /// A real shell in a real pty: while a command runs it is the foreground, and closing the tab
    /// ends it *and* a background job that ignores the hang-up — which `child.kill()` alone left
    /// running.
    /// The status protocol's probe is answered from the reader, the session id reaches the shell,
    /// and a report the program prints lands in `agentstatus` — the three things the «Worktrees»
    /// rail needs from a real pty.
    #[cfg(unix)]
    #[test]
    fn a_terminal_answers_the_status_probe_and_follows_the_agent() {
        use tauri::Manager;
        let app = tauri::test::mock_app();
        app.manage(TerminalRegistry::default());
        let registry = app.state::<TerminalRegistry>();
        let script = "printf 'SESSION=%s\\n' \"$CODEFLOW_SESSION\"; stty -icanon -echo min 1; \
                      printf '\\033]7501;?\\033\\\\'; reply=$(dd bs=1 count=12 2>/dev/null); \
                      printf 'GOT[%s]\\n' \"$reply\"; printf '\\033]7501;state=working:app=claude-code\\033\\\\'; sleep 3";
        let id = open_pty(
            app.handle().clone(),
            &registry,
            "/bin/sh",
            &["-c".to_string(), script.to_string()],
            None,
            Some(Recording { key: Some("probe-test".into()), seed: String::new() }),
            Origin { cwd: String::new(), profile: "sh".into(), owner: None },
            PtyHooks { agent_status: true, ..PtyHooks::default() },
        )
        .unwrap();
        let printed = || -> String {
            let sessions = registry.0.lock().unwrap();
            let transcript = sessions.get(&id).and_then(|session| session.transcript.clone());
            transcript.map(|t| t.lock().unwrap().buf.clone()).unwrap_or_default()
        };
        let deadline = Instant::now() + Duration::from_secs(10);
        while !printed().contains("GOT[") && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(50));
        }
        let out = printed();
        assert!(out.contains(&format!("SESSION={id}")), "{out:?}");
        assert!(out.contains("GOT[\u{1b}]7501;?:sta]"), "the probe was not answered: {out:?}");
        let deadline = Instant::now() + Duration::from_secs(5);
        let working = || {
            crate::agentstatus::states().into_iter().any(|snapshot| {
                snapshot.session_id == id
                    && snapshot.agent.as_deref() == Some("claude")
                    && snapshot.state == Some(crate::agentstatus::AgentState::Working)
            })
        };
        while !working() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(working(), "the report did not reach the tracker");
        close_terminal(&registry, &id).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn closing_a_tab_ends_everything_it_started() {
        use tauri::Manager;
        let app = tauri::test::mock_app();
        app.manage(TerminalRegistry::default());
        let registry = app.state::<TerminalRegistry>();
        let id = open_pty(
            app.handle().clone(),
            &registry,
            "/bin/sh",
            &["-i".to_string()],
            None,
            None,
            Origin { cwd: String::new(), profile: "sh".into(), owner: None },
            PtyHooks::default(),
        )
        .unwrap();
        let shell = pid_of(&registry, &id).unwrap();
        write_terminal(&registry, &id, "(trap '' HUP; exec sleep 47) &\n").unwrap();
        write_terminal(&registry, &id, "sleep 48\n").unwrap();

        let deadline = Instant::now() + Duration::from_secs(10);
        let mut busy = None;
        while busy.is_none() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(100));
            busy = foreground_process(&registry, &id);
        }
        assert_eq!(busy.as_deref(), Some("sleep"));

        let mut table = ProcessTable::new();
        table.refresh();
        let sleeps: Vec<ProcId> = table
            .tree(shell)
            .into_iter()
            .filter(|p| table.name(p.pid).as_deref() == Some("sleep"))
            .collect();
        assert_eq!(sleeps.len(), 2, "both sleeps started under the shell");

        close_terminal(&registry, &id).unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            table.refresh();
            let alive: Vec<&ProcId> = sleeps.iter().filter(|p| table.is_alive(**p)).collect();
            if alive.is_empty() {
                break;
            }
            assert!(Instant::now() < deadline, "still running after the tab closed: {alive:?}");
            std::thread::sleep(Duration::from_millis(100));
        }
    }

    /// One line longer than the whole allowance — a progress bar rewriting itself, a minified
    /// bundle echoed by mistake. There is no line boundary to cut at, so the buffer starts over
    /// rather than keeping a fragment of it.
    #[test]
    fn a_single_line_longer_than_the_cap_does_not_grow_forever() {
        let mut recorded = transcript();
        recorded.push(&"y".repeat(TRANSCRIPT_LIMIT * 2));
        assert!(recorded.buf.is_empty());
        recorded.push("back to normal\n");
        assert_eq!(recorded.buf, "back to normal\n");
    }
}
