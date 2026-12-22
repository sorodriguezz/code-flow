//! Secrets the user typed for one chat, kept in memory only.
//!
//! A value typed in the box a chat shows (`vault::secret`, asked with `--ask`) or taken out of a
//! message before it was sent. It lives in this map until the chat is deleted, the user forgets it, or
//! CodeFlow closes: never in the database, the history or a log. What it was approved for is kept with
//! it — the exact command — so another command asks again.
//!
//! A chat that has no id yet (its first message has not gone out) holds under [`UNCLAIMED`]; the first
//! chat that asks for that name takes it, always with the user's approval.

use std::collections::HashSet;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use zeroize::Zeroizing;

/// The scope of a value held before its chat had an id.
const UNCLAIMED: &str = "";
/// How long such a value waits for its chat.
const CLAIM_WITHIN: Duration = Duration::from_secs(15 * 60);

struct Held {
    scope: String,
    name: String,
    value: Zeroizing<String>,
    commands: HashSet<String>,
    since: Instant,
}

static HELD: Mutex<Vec<Held>> = Mutex::new(Vec::new());

fn held() -> MutexGuard<'static, Vec<Held>> {
    let mut list = HELD.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    list.retain(|h| h.scope != UNCLAIMED || h.since.elapsed() < CLAIM_WITHIN);
    list
}

/// Keeps `value` as `name` for `scope`, in place of what it held under that name.
pub(super) fn put(scope: &str, name: &str, value: &str) {
    let mut list = held();
    list.retain(|h| h.scope != scope || h.name != name);
    list.push(Held { scope: scope.to_string(), name: name.to_string(), value: Zeroizing::new(value.to_string()), commands: HashSet::new(), since: Instant::now() });
}

pub(super) fn get(scope: &str, name: &str) -> Option<Zeroizing<String>> {
    held().iter().find(|h| h.scope == scope && h.name == name).map(|h| h.value.clone())
}

/// Moves an unclaimed value of that name to `scope`. Whether there was one: its first use is then
/// always asked, whatever the chat's permissions.
pub(super) fn claim(scope: &str, name: &str) -> bool {
    let mut list = held();
    if scope == UNCLAIMED || list.iter().any(|h| h.scope == scope && h.name == name) {
        return false;
    }
    match list.iter_mut().find(|h| h.scope == UNCLAIMED && h.name == name) {
        Some(h) => {
            h.scope = scope.to_string();
            true
        }
        None => false,
    }
}

/// Whether the user already approved this exact command for every one of `names`.
pub(super) fn approved(scope: &str, names: &[String], command: &str) -> bool {
    let list = held();
    names.iter().all(|name| list.iter().any(|h| h.scope == scope && h.name == *name && h.commands.contains(command)))
}

pub(super) fn approve(scope: &str, names: &[String], command: &str) {
    for h in held().iter_mut().filter(|h| h.scope == scope && names.contains(&h.name)) {
        h.commands.insert(command.to_string());
    }
}

/// The names `scope` holds — never the values.
pub(super) fn names(scope: &str) -> Vec<String> {
    held().iter().filter(|h| h.scope == scope).map(|h| h.name.clone()).collect()
}

pub(super) fn forget(scope: &str, name: &str) {
    held().retain(|h| h.scope != scope || h.name != name);
}

/// Everything a chat held, when it is deleted.
pub(crate) fn forget_all(scope: &str) {
    held().retain(|h| h.scope != scope);
}

/// Every value held, for the scrub of whatever CodeFlow hands a model.
pub(super) fn values() -> Vec<Zeroizing<String>> {
    held().iter().map(|h| h.value.clone()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_value_is_its_chats_and_approved_command_by_command() {
        let (a, b) = (uuid::Uuid::new_v4().to_string(), uuid::Uuid::new_v4().to_string());
        let names_of = vec!["API_PASSWORD".to_string()];
        put(&a, "API_PASSWORD", "zorro-azul-9");
        assert_eq!(get(&a, "API_PASSWORD").unwrap().as_str(), "zorro-azul-9");
        assert!(get(&b, "API_PASSWORD").is_none(), "another chat has none");
        assert!(!approved(&a, &names_of, "curl one"));
        approve(&a, &names_of, "curl one");
        assert!(approved(&a, &names_of, "curl one") && !approved(&a, &names_of, "curl two"));
        put(&a, "API_PASSWORD", "otra-clave-1");
        assert!(!approved(&a, &names_of, "curl one"), "a new value starts with nothing approved");
        forget_all(&a);
        assert!(names(&a).is_empty());
    }

    #[test]
    fn an_unclaimed_value_goes_to_the_first_chat_that_asks_for_it() {
        let name = format!("TOKEN_{}", uuid::Uuid::new_v4().simple());
        let (a, b) = (uuid::Uuid::new_v4().to_string(), uuid::Uuid::new_v4().to_string());
        put(UNCLAIMED, &name, "zorro-azul-9");
        assert!(claim(&a, &name));
        assert!(!claim(&b, &name) && !claim(&a, &name), "taken once");
        assert!(get(&a, &name).is_some() && get(&b, &name).is_none());
        forget_all(&a);
    }
}
