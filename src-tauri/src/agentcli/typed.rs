//! A command whose program asks for the password itself — `ssh`, `sudo`, `curl -u name` — run on a
//! terminal of its own so it can ask, with what the user typed handed straight to it.
//!
//! The value never enters the command line or the environment, and is written only when the program
//! has a password prompt on screen: a line left open that ends like one ([`is_prompt`]).

use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, LazyLock};
use std::time::{Duration, Instant};

use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use regex::Regex;
use zeroize::Zeroizing;

/// The same ten minutes a command with a secret in its environment gets.
const LIMIT: Duration = Duration::from_secs(600);

static PROMPT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)(password|passphrase|passcode|contraseña|clave|\bpin\b|token|verification code)[^\n]*[:?]\s*$").expect("static pattern"));
static HOST_KEY: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)\(yes/no[^)]*\)\??\s*$").expect("static pattern"));

/// Whether the last line on screen is a program waiting for a password.
fn is_prompt(open_line: &str) -> bool {
    PROMPT.is_match(open_line)
}

/// Stops the command when the call that wanted it is gone.
pub(super) struct StopOnDrop(pub Arc<AtomicBool>);

impl Drop for StopOnDrop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::SeqCst);
    }
}

/// Runs `command` in `cwd`, answering its password prompts with `answers` in order. Its output and
/// whether it ended well; `Err` when it could not run or asked for something nobody typed.
pub(super) fn run(command: &str, cwd: &str, path: Option<String>, answers: Vec<Zeroizing<String>>, stop: &AtomicBool) -> Result<(bool, String), String> {
    let pair = native_pty_system().openpty(PtySize { rows: 40, cols: 200, pixel_width: 0, pixel_height: 0 }).map_err(|e| e.to_string())?;
    let mut cmd = if cfg!(windows) { CommandBuilder::new("cmd") } else { CommandBuilder::new("sh") };
    cmd.arg(if cfg!(windows) { "/C" } else { "-c" });
    cmd.arg(command);
    if !cwd.is_empty() {
        cmd.cwd(cwd);
    }
    cmd.env("TERM", "dumb");
    if let Some(path) = path {
        cmd.env("PATH", path);
    }
    let mut child = pair.slave.spawn_command(cmd).map_err(|e| format!("the command could not start: {e}"))?;
    // Held open, the reader below would never see the end.
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let mut writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    let (sender, chunks) = mpsc::channel::<Vec<u8>>();
    std::thread::spawn(move || {
        let mut buffer = [0u8; 8192];
        while let Ok(read) = reader.read(&mut buffer) {
            if read == 0 || sender.send(buffer[..read].to_vec()).is_err() {
                break;
            }
        }
    });

    let started = Instant::now();
    let mut raw: Vec<u8> = Vec::new();
    let mut answers = answers.into_iter();
    // Bytes already looked at for a prompt: one is answered once.
    let mut answered = 0;
    let failed = loop {
        match chunks.recv_timeout(Duration::from_millis(150)) {
            Ok(chunk) => {
                raw.extend(chunk);
                if raw.len() > super::vault::MAX_OUTPUT * 2 {
                    break Some("the command printed too much and was stopped".to_string());
                }
                continue;
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => break None,
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
        // Quiet for a moment: what is on the open line now is what it is waiting on.
        if matches!(child.try_wait(), Ok(Some(_))) {
            break None;
        }
        if stop.load(Ordering::SeqCst) || started.elapsed() > LIMIT {
            break Some("the command was stopped before it ended".to_string());
        }
        let text = crate::ai::strip_ansi(&String::from_utf8_lossy(&raw[answered..]));
        let line = text.rsplit(['\n', '\r']).next().unwrap_or_default();
        if HOST_KEY.is_match(line) {
            break Some("the program asks to trust a host it does not know — the user has to accept it in a terminal first".to_string());
        }
        if is_prompt(line) {
            let Some(answer) = answers.next() else {
                break Some("the program asked for the password again: the one given was probably refused".to_string());
            };
            answered = raw.len();
            let sent = writer.write_all(answer.as_bytes()).and_then(|()| writer.write_all(if cfg!(windows) { b"\r\n" } else { b"\n" })).and_then(|()| writer.flush());
            if let Err(error) = sent {
                break Some(error.to_string());
            }
        }
    };
    let ok = match failed {
        Some(_) => {
            let _ = child.kill();
            let _ = child.wait();
            false
        }
        None => child.wait().is_ok_and(|status| status.success()),
    };
    // What was still on its way when the program ended.
    while let Ok(chunk) = chunks.recv_timeout(Duration::from_millis(100)) {
        raw.extend(chunk);
    }
    let mut text = crate::ai::strip_ansi(&String::from_utf8_lossy(&raw)).replace("\r\n", "\n");
    if let Some(reason) = failed {
        text.push_str(&format!("\n[{reason}]"));
    }
    Ok((ok, text))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_password_prompt_is_told_from_output() {
        for line in ["deploy@host's password: ", "Enter host password for user 'demo':", "Password:", "[sudo] password for ana: ", "Contraseña: ", "Enter passphrase for key '/x/id':"] {
            assert!(is_prompt(line), "{line}");
        }
        for line in ["", "password changed", "uploading: 40%", "status:"] {
            assert!(!is_prompt(line), "{line}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn the_program_gets_what_was_typed_and_its_output_does_not_show_it() {
        let stop = AtomicBool::new(false);
        let command = "stty -echo; printf 'Password: '; read p; stty echo; echo; [ \"$p\" = zorro-azul-9 ] && echo entered";
        let (ok, text) = run(command, "", None, vec![Zeroizing::new("zorro-azul-9".into())], &stop).unwrap();
        assert!(ok && text.contains("entered") && !text.contains("zorro"), "{text}");
        let (ok, text) = run("printf 'Password: '; read p; printf 'Password: '; read q", "", None, vec![Zeroizing::new("una-clave".into())], &stop).unwrap();
        assert!(!ok && text.contains("asked for the password again"), "{text}");
    }
}
