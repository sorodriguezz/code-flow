//! «Comprobar también enlaces externos»: whether the web addresses the documents cite still
//! answer. Never part of the check itself — it runs when a person asks, because it is the one
//! step that leaves the computer.
//!
//! What leaves is the address and nothing else: no cookie, no credential, no referrer, a client
//! name that says nothing of the app or the person, and not one word of the document the address
//! was found in. An address found in a local-only note is not asked at all — the caller leaves
//! those out ([`super::WebLink::private`]) — and neither is one that is not on the public web
//! (`localhost`, a private range, a placeholder).
//!
//! Only what is certain is reported: a page the server says is gone (404, 410) and a host that
//! does not exist. A timeout, a 5xx, a login wall or a rate limit is the web being the web.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;

use serde::Serialize;

/// Addresses asked in one go.
pub const MAX_URLS: usize = 200;
/// Asked at once.
const AT_ONCE: usize = 8;
/// How long one address is waited for.
const TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    /// Addresses asked.
    pub checked: usize,
    /// Addresses the server says are gone, or whose host does not exist.
    pub dead: usize,
    /// Asked and not answered in time, or answered with something that proves nothing.
    pub unsure: usize,
    /// Not asked: not on the public web, cited only by a local-only note, or beyond the cap.
    pub skipped: usize,
}

type Known = HashMap<PathBuf, HashMap<String, String>>;
/// What the last check found dead, by repository — until the app closes or it is asked again.
static KNOWN: LazyLock<Mutex<Known>> = LazyLock::new(Default::default);

/// The addresses the last check found dead in `root`'s documents, each with what was found.
pub fn known_dead(root: &Path) -> HashMap<String, String> {
    KNOWN.lock().ok().and_then(|known| known.get(root).cloned()).unwrap_or_default()
}

fn remember(root: &Path, dead: HashMap<String, String>) {
    if let Ok(mut known) = KNOWN.lock() {
        known.insert(root.to_path_buf(), dead);
    }
}

/// Whether `url` is an address on the public web worth asking: a real host, no placeholder.
pub fn fetchable(url: &str) -> bool {
    if url.contains(['{', '}', '<', '>', '$', '*', '[', ']', '…']) || url.contains("...") {
        return false;
    }
    let Ok(parsed) = url::Url::parse(url) else { return false };
    if !matches!(parsed.scheme(), "http" | "https") || !parsed.username().is_empty() || parsed.password().is_some() {
        return false;
    }
    match parsed.host() {
        Some(url::Host::Domain(host)) => {
            let host = host.trim_end_matches('.').to_ascii_lowercase();
            let reserved = ["localhost", "example.com", "example.org", "example.net"];
            let reserved_ends = [".localhost", ".local", ".internal", ".test", ".example", ".invalid", ".lan", ".home", ".corp", ".example.com", ".example.org", ".example.net"];
            host.contains('.') && !reserved.contains(&host.as_str()) && !reserved_ends.iter().any(|end| host.ends_with(end))
        }
        Some(url::Host::Ipv4(ip)) => !(ip.is_private() || ip.is_loopback() || ip.is_link_local() || ip.is_unspecified() || ip.is_broadcast() || ip.is_documentation()),
        Some(url::Host::Ipv6(ip)) => !(ip.is_loopback() || ip.is_unspecified() || (ip.segments()[0] & 0xfe00) == 0xfc00 || (ip.segments()[0] & 0xffc0) == 0xfe80),
        None => false,
    }
}

/// The address as it is asked: without its `#fragment`, which never leaves a browser either.
fn asked(url: &str) -> String {
    url.split('#').next().unwrap_or(url).to_string()
}

/// Which of `links` are asked: public, not a local-only note's, once each, up to the cap. The
/// second number is how many were left out.
pub fn plan(links: &[super::WebLink]) -> (Vec<String>, usize) {
    // An address a local-only note cites is not asked even when another document cites it too:
    // that a request for it went out would say something of the note.
    let private: HashSet<String> = links.iter().filter(|link| link.private).map(|link| asked(&link.url)).collect();
    let mut seen = HashSet::new();
    let mut urls = Vec::new();
    let mut skipped = 0;
    for link in links {
        let url = asked(&link.url);
        if !seen.insert(url.clone()) {
            continue;
        }
        if private.contains(&url) || !fetchable(&url) || urls.len() >= MAX_URLS {
            skipped += 1;
            continue;
        }
        urls.push(url);
    }
    (urls, skipped)
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Answer {
    Alive,
    /// What to say of it: «responde 404», «no existe ese servidor».
    Dead(String),
    Unsure,
}

fn judge_status(status: u16) -> Answer {
    match status {
        404 | 410 => Answer::Dead(format!("responde {status}: la página ya no está")),
        200..=399 => Answer::Alive,
        _ => Answer::Unsure,
    }
}

fn client() -> Result<reqwest::Client, String> {
    crate::http_clients::cached("docs-check-links", || {
        reqwest::Client::builder().timeout(TIMEOUT).connect_timeout(Duration::from_secs(5)).redirect(reqwest::redirect::Policy::limited(5)).user_agent("Mozilla/5.0 (compatible; link-check)").referer(false)
    })
}

/// `HEAD` first — it moves no page; a server that will not answer it (many refuse `HEAD`) is asked
/// again with `GET`, and only that second answer counts.
async fn ask(client: &reqwest::Client, url: &str) -> Answer {
    if let Ok(response) = client.head(url).send().await {
        if let Answer::Alive = judge_status(response.status().as_u16()) {
            return Answer::Alive;
        }
    }
    match client.get(url).header(reqwest::header::RANGE, "bytes=0-0").send().await {
        Ok(response) => judge_status(response.status().as_u16()),
        Err(error) => {
            // A host that does not resolve is gone for good; anything else may be the network.
            let text = format!("{error:?}").to_lowercase();
            if error.is_connect() && (text.contains("dns") || text.contains("failed to lookup") || text.contains("nodename nor servname") || text.contains("name or service not known")) {
                Answer::Dead("no existe ese servidor".into())
            } else {
                Answer::Unsure
            }
        }
    }
}

/// Asks each address of `links` once and remembers, for `root`, the ones that are gone — the next
/// check of the repository reports them where they are cited. Fails without remembering anything
/// when nothing at all answered: that is the connection, not the links.
pub async fn check(root: &Path, links: &[super::WebLink]) -> Result<Report, String> {
    let (urls, skipped) = plan(links);
    let mut report = Report { checked: urls.len(), skipped, ..Report::default() };
    if urls.is_empty() {
        remember(root, HashMap::new());
        return Ok(report);
    }
    let client = client()?;
    let gate = Arc::new(tokio::sync::Semaphore::new(AT_ONCE));
    let mut tasks = tokio::task::JoinSet::new();
    for url in urls {
        let (client, gate) = (client.clone(), gate.clone());
        tasks.spawn(async move {
            let _slot = gate.acquire().await;
            let answer = ask(&client, &url).await;
            (url, answer)
        });
    }
    let mut dead = HashMap::new();
    let mut alive = 0;
    while let Some(done) = tasks.join_next().await {
        match done {
            Ok((_, Answer::Alive)) => alive += 1,
            Ok((url, Answer::Dead(why))) => {
                dead.insert(url, why);
            }
            _ => report.unsure += 1,
        }
    }
    // Every host «not existing» at once, and no page answering, is a computer with no network.
    if alive == 0 && report.checked >= 3 && dead.values().all(|why| why.starts_with("no existe")) {
        return Err("Ninguna dirección respondió: parece que no hay conexión. No se marcó ningún enlace.".into());
    }
    report.dead = dead.len();
    // Remembered under the address as the documents write it, fragment and all.
    let mut by_cited = HashMap::new();
    for link in links.iter().filter(|link| !link.private) {
        if let Some(why) = dead.get(&asked(&link.url)) {
            by_cited.insert(link.url.clone(), why.clone());
        }
    }
    remember(root, by_cited);
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::super::WebLink;
    use super::*;

    fn link(url: &str, private: bool) -> WebLink {
        WebLink { doc: "README.md".into(), line: 1, url: url.into(), private }
    }

    #[test]
    fn only_addresses_on_the_public_web_are_asked() {
        for url in ["https://docs.acme.dev/guide", "https://acme.dev:8443/x?y=1#z"] {
            assert!(fetchable(url), "{url}");
        }
        for url in [
            "http://localhost:3000",
            "http://127.0.0.1:8080/health",
            "http://10.0.0.4/admin",
            "http://192.168.1.20",
            "https://example.com/docs",
            "https://api.example.com/v1",
            "https://intranet/wiki",
            "https://build.internal/job",
            "https://{host}/api",
            "https://acme.dev/<id>",
            "https://ana:secret@acme.dev/",
            "ftp://acme.dev/file",
            "https://[::1]/x",
        ] {
            assert!(!fetchable(url), "{url}");
        }
    }

    #[test]
    fn a_local_only_note_s_addresses_are_never_asked() {
        let links = [
            link("https://docs.acme.dev/guide#install", false),
            link("https://docs.acme.dev/guide", false),
            link("https://status.acme.dev/", true),
            // Cited by a public document too: still not asked.
            link("https://status.acme.dev/", false),
            link("http://localhost:3000", false),
        ];
        let (urls, skipped) = plan(&links);
        assert_eq!(urls, ["https://docs.acme.dev/guide"]);
        assert_eq!(skipped, 2);
    }

    #[test]
    fn only_a_page_the_server_says_is_gone_is_dead() {
        assert_eq!(judge_status(200), Answer::Alive);
        assert_eq!(judge_status(301), Answer::Alive);
        assert!(matches!(judge_status(404), Answer::Dead(_)));
        assert!(matches!(judge_status(410), Answer::Dead(_)));
        for status in [401, 403, 405, 429, 500, 503] {
            assert_eq!(judge_status(status), Answer::Unsure, "{status}");
        }
    }

    #[test]
    fn what_was_found_dead_is_remembered_by_repository() {
        let root = Path::new("/tmp/docs-check-external-memory");
        assert!(known_dead(root).is_empty());
        remember(root, HashMap::from([("https://docs.acme.dev/old".to_string(), "responde 404: la página ya no está".to_string())]));
        assert_eq!(known_dead(root).len(), 1);
        assert!(known_dead(Path::new("/tmp/docs-check-other")).is_empty());
    }
}
