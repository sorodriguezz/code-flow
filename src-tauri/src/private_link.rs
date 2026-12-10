//! Reaching an Azure private endpoint when this machine's DNS only half knows about it.
//!
//! Azure names every private endpoint the same way, whatever the service: the resource's regular
//! name with a `privatelink` label put in front of the service's zone — `acct.queue.core.windows.net`
//! becomes `acct.privatelink.queue.core.windows.net`, `cache.eastus.redis.azure.net` becomes
//! `cache.eastus.privatelink.redis.azure.net`, and so on for SQL, Key Vault, Cosmos and the rest.
//! Where the zone starts differs by service (after the account, after a region), so every place
//! the label could go is asked, and the one that answers with a private address is the twin.
//! Inside a network wired the way Azure describes, the regular name is a CNAME to the private one
//! and resolves to the private address by itself. Over many VPNs it is not: the private zone is
//! forwarded, the public one is not, so the regular name lands on the public address — which a
//! resource with public access turned off answers with a 403 — while the private name, asked for
//! directly, gives the address that works.
//!
//! [`Resolver`] closes that gap for any host, not for a list of them: when a name resolves only to
//! public addresses and its private-link twin resolves to private ones, the connection goes to the
//! private address. TLS is untouched — the client still verifies the certificate against the name
//! it was asked for, which is the regular name the certificate carries. That is what `ioredis`'s
//! `tls.servername` or `curl --resolve` do by hand.
//!
//! Nothing is guessed beyond the naming rule: a twin that does not exist (NXDOMAIN, the common
//! case for anything not on Azure) or that resolves to a public address changes nothing, and the
//! answer is remembered for a while so a busy client does not pay a second lookup per connection.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

/// How long a twin's answer — found or not — is trusted before it is asked again. Short enough
/// that turning a VPN on is picked up within the minute.
const REMEMBER: Duration = Duration::from_secs(60);

/// Every name `host`'s private-link twin could have: `privatelink` put after each label but the
/// last two (a zone is at least `name.tld`). Empty when it cannot have one — an IP literal, a name
/// too short to be a resource's (`a.b`), or one already in a `privatelink` zone.
pub fn twins(host: &str) -> Vec<String> {
    let host = host.trim().trim_end_matches('.').to_ascii_lowercase();
    if host.is_empty() || host.parse::<IpAddr>().is_ok() || host.starts_with('[') {
        return Vec::new();
    }
    let labels: Vec<&str> = host.split('.').collect();
    if labels.iter().any(|label| label.is_empty() || *label == "privatelink") || labels.len() < 3 {
        return Vec::new();
    }
    (1..=labels.len() - 2)
        .map(|at| [&labels[..at], &["privatelink"], &labels[at..]].concat().join("."))
        .collect()
}

/// Addresses only reachable inside a private network: RFC 1918, carrier-grade NAT (which some
/// VPNs hand out), and IPv6 unique-local. Loopback is not one of them — a twin pointing there is
/// a hosts-file trick, not a private endpoint.
pub fn is_private(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let [a, b, ..] = v4.octets();
            v4.is_private() || (a == 100 && (64..=127).contains(&b))
        }
        IpAddr::V6(v6) => (v6.segments()[0] & 0xfe00) == 0xfc00,
    }
}

/// What to dial, given what the name and its twin resolved to. Pure, for the tests: the private
/// twin wins only when the regular name gave nothing private and the twin gave nothing else.
pub fn choose(regular: Vec<SocketAddr>, twin: Option<Vec<SocketAddr>>) -> Vec<SocketAddr> {
    if regular.iter().any(|addr| is_private(addr.ip())) {
        return regular;
    }
    match twin {
        Some(private) if !private.is_empty() && private.iter().all(|addr| is_private(addr.ip())) => private,
        _ => regular,
    }
}

type Remembered = HashMap<String, (Instant, Option<Vec<IpAddr>>)>;

fn remembered() -> &'static Mutex<Remembered> {
    static MEMORY: OnceLock<Mutex<Remembered>> = OnceLock::new();
    MEMORY.get_or_init(Default::default)
}

/// One candidate's private addresses, from memory or from DNS.
async fn private_addresses(name: &str) -> Option<Vec<IpAddr>> {
    if let Ok(memory) = remembered().lock() {
        if let Some((at, answer)) = memory.get(name) {
            if at.elapsed() < REMEMBER {
                return answer.clone();
            }
        }
    }
    let answer = tokio::net::lookup_host((name, 0))
        .await
        .ok()
        .map(|addrs| addrs.map(|addr| addr.ip()).collect::<Vec<_>>())
        .filter(|ips| !ips.is_empty() && ips.iter().all(|ip| is_private(*ip)));
    if let Ok(mut memory) = remembered().lock() {
        memory.insert(name.to_string(), (Instant::now(), answer.clone()));
    }
    answer
}

/// The private addresses of whichever of `host`'s twins has some — asked all at once, the first
/// candidate (the commonest shape) preferred when more than one answers.
async fn twin_addresses(host: &str) -> Option<Vec<IpAddr>> {
    let candidates = twins(host);
    let answers = futures_util::future::join_all(candidates.iter().map(|name| private_addresses(name))).await;
    answers.into_iter().flatten().next()
}

/// Resolves `host` the way [`Resolver`] does — the system's answer, or the private twin's when
/// that is the one that can work. Port 0 is left for the caller to fill in.
pub async fn resolve(host: &str, port: u16) -> std::io::Result<Vec<SocketAddr>> {
    let regular = tokio::net::lookup_host((host, port)).await.map(|addrs| addrs.collect::<Vec<_>>());
    let already_private = regular.as_ref().map(|addrs| addrs.iter().any(|a| is_private(a.ip()))).unwrap_or(false);
    let found = if already_private {
        None
    } else {
        twin_addresses(host).await.map(|ips| ips.into_iter().map(|ip| SocketAddr::new(ip, port)).collect())
    };
    match (regular, found) {
        (Ok(regular), twin) => {
            let chosen = choose(regular.clone(), twin);
            if chosen != regular {
                crate::applog::info(&format!("private-link: {host} dialled at its private endpoint"));
            }
            Ok(chosen)
        }
        // The regular name not resolving at all, with a private twin that does, is the same gap
        // from the other side (a split-horizon DNS that only knows the private zone).
        (Err(_), Some(private)) => Ok(private),
        (Err(error), None) => Err(error),
    }
}

/// A `reqwest` resolver that dials a host's private endpoint when only that one can answer — see
/// the module documentation.
#[derive(Clone, Default)]
pub struct Resolver;

impl reqwest::dns::Resolve for Resolver {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        let host = name.as_str().to_string();
        Box::pin(async move {
            let addrs = resolve(&host, 0).await.map_err(|e| Box::new(e) as Box<dyn std::error::Error + Send + Sync>)?;
            Ok(Box::new(addrs.into_iter()) as reqwest::dns::Addrs)
        })
    }
}

/// The resolver as `reqwest::ClientBuilder::dns_resolver` takes it.
pub fn resolver() -> Arc<Resolver> {
    Arc::new(Resolver)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn privatelink_is_tried_in_front_of_every_possible_zone() {
        assert_eq!(
            twins("acct.queue.core.windows.net"),
            [
                "acct.privatelink.queue.core.windows.net",
                "acct.queue.privatelink.core.windows.net",
                "acct.queue.core.privatelink.windows.net",
            ]
        );
        // Azure Managed Redis puts the region before the zone.
        assert!(twins("Cache.EastUS.Redis.Azure.Net.").contains(&"cache.eastus.privatelink.redis.azure.net".to_string()));
        assert!(twins("srv.database.windows.net").contains(&"srv.privatelink.database.windows.net".to_string()));
        assert!(twins("acct.blob.core.chinacloudapi.cn").contains(&"acct.privatelink.blob.core.chinacloudapi.cn".to_string()));
    }

    #[test]
    fn names_that_cannot_have_a_twin_are_left_alone() {
        for host in ["acct.privatelink.blob.core.windows.net", "10.0.0.4", "::1", "localhost", "example.com", "", "a..b.c"] {
            assert!(twins(host).is_empty(), "{host}");
        }
    }

    #[test]
    fn private_means_a_private_network_not_loopback() {
        for ip in ["10.246.95.25", "172.16.0.1", "192.168.1.2", "100.64.0.1", "fd00::1"] {
            assert!(is_private(ip.parse().unwrap()), "{ip}");
        }
        for ip in ["57.150.107.229", "127.0.0.1", "100.128.0.1", "::1", "2001:db8::1"] {
            assert!(!is_private(ip.parse().unwrap()), "{ip}");
        }
    }

    #[test]
    fn the_private_twin_wins_only_where_the_regular_name_cannot() {
        let public: Vec<SocketAddr> = vec!["57.150.107.229:443".parse().unwrap()];
        let private: Vec<SocketAddr> = vec!["10.246.95.25:443".parse().unwrap()];
        let mixed: Vec<SocketAddr> = vec!["10.0.0.1:443".parse().unwrap(), "20.0.0.1:443".parse().unwrap()];
        // The VPN case: regular is public, twin is private.
        assert_eq!(choose(public.clone(), Some(private.clone())), private);
        // Regular already private (CNAME wired properly): left alone.
        assert_eq!(choose(private.clone(), Some(vec!["10.9.9.9:443".parse().unwrap()])), private);
        // No twin, or a twin that is not wholly private: regular stands.
        assert_eq!(choose(public.clone(), None), public);
        assert_eq!(choose(public.clone(), Some(mixed)), public);
        assert_eq!(choose(public.clone(), Some(vec![])), public);
    }
}

/// Run by hand: `CF_PRIVATE_LINK_HOSTS="a.blob.core.windows.net b.queue.core.windows.net" cargo test
/// --lib private_link::live -- --ignored --nocapture` — prints where each host would be dialled.
#[cfg(test)]
mod live {
    #[tokio::test]
    #[ignore]
    async fn where_each_host_is_dialled() {
        for host in std::env::var("CF_PRIVATE_LINK_HOSTS").unwrap_or_default().split_whitespace() {
            println!("{host} -> {:?}", super::resolve(host, 443).await.map(|a| a.iter().map(|s| s.ip()).collect::<Vec<_>>()));
        }
    }
}
