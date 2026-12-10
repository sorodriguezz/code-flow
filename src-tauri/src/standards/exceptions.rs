use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

const GLOBAL_SCOPES: [&str; 5] = ["", "*", "**", "**/*", "./**"];
const GLOBAL_SCOPE_REFUSED: &str = "an exception is scoped to files or folders; a whole-repository exception is turning the standard off, which is a project policy (Ajustes › HDP)";
const REASON_REQUIRED: &str = "an exception needs the reason it is safe";
const UNKNOWN_RULE: &str = "no standard declares this rule";
const EXPIRY_UNREADABLE: &str = "the expiry date is not a date (YYYY-MM-DD or RFC 3339)";
const EXPIRY_PAST: &str = "the expiry date has already passed";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Exception {
    pub id: String,
    pub project_id: String,
    pub rule_id: String,
    pub scope: String,
    pub reason: String,
    pub approved_by: String,
    pub created_at: String,
}

impl Exception {
    pub fn covers(&self, file: &str) -> bool {
        crate::harness::matches_any(file, std::slice::from_ref(&self.scope))
    }
}

/// The exceptions that apply now: approved, not revoked, and not past their expiry. Verification,
/// the profile and every other reader of «what is set aside» go through here, so an expired
/// exception stops applying everywhere at once.
pub fn active(conn: &Connection, project_id: &str) -> Vec<Exception> {
    active_at(conn, project_id, chrono::Utc::now())
}

fn active_at(conn: &Connection, project_id: &str, now: chrono::DateTime<chrono::Utc>) -> Vec<Exception> {
    listed_at(conn, project_id, now).into_iter().filter(|listed| !listed.expired).map(|listed| listed.exception).collect()
}

/// An exception as the settings pane lists it: with its expiry, and whether it has passed. An
/// expired exception stays listed (a person sees it ended) but no longer applies.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Listed {
    #[serde(flatten)]
    pub exception: Exception,
    pub expires_at: Option<String>,
    pub expired: bool,
}

/// Every exception not revoked, expired ones included.
pub fn listed(conn: &Connection, project_id: &str) -> Vec<Listed> {
    listed_at(conn, project_id, chrono::Utc::now())
}

fn listed_at(conn: &Connection, project_id: &str, now: chrono::DateTime<chrono::Utc>) -> Vec<Listed> {
    let statement = conn.prepare(
        "SELECT id, project_id, rule_id, scope, reason, approved_by, created_at, expires_at FROM hdp_exceptions WHERE project_id = ?1 AND revoked_at IS NULL ORDER BY created_at",
    );
    let Ok(mut statement) = statement else { return Vec::new() };
    let rows = statement.query_map([project_id], |row| {
        let exception = Exception { id: row.get(0)?, project_id: row.get(1)?, rule_id: row.get(2)?, scope: row.get(3)?, reason: row.get(4)?, approved_by: row.get(5)?, created_at: row.get(6)? };
        let expires_at: Option<String> = row.get(7)?;
        // An expiry that cannot be read is treated as passed: an exception widens what is allowed,
        // so a doubt about whether it still holds is settled on the side of the rule.
        let expired = expires_at.as_deref().is_some_and(|text| chrono::DateTime::parse_from_rfc3339(text).map_or(true, |end| end <= now));
        Ok(Listed { exception, expires_at, expired })
    });
    rows.map(|rows| rows.flatten().collect()).unwrap_or_default()
}

/// The end of an exception from what a person typed: a day (`YYYY-MM-DD`, valid through the end of
/// that day, in the local time zone) or an RFC 3339 instant. It must be in the future.
fn expiry(text: &str, now: chrono::DateTime<chrono::Utc>) -> Result<String, String> {
    let text = text.trim();
    let end = match chrono::NaiveDate::parse_from_str(text, "%Y-%m-%d") {
        // The person picked a day in their own calendar (`<input type="date">`): it lasts until that
        // day ends where they are, not in UTC (which in Chile ended it three hours early).
        Ok(day) => {
            let local_end = day.and_hms_opt(23, 59, 59).expect("a valid time");
            match local_end.and_local_timezone(chrono::Local) {
                chrono::LocalResult::Single(end) | chrono::LocalResult::Ambiguous(_, end) => end.with_timezone(&chrono::Utc),
                chrono::LocalResult::None => local_end.and_utc(),
            }
        }
        Err(_) => chrono::DateTime::parse_from_rfc3339(text).map_err(|_| EXPIRY_UNREADABLE.to_string())?.with_timezone(&chrono::Utc),
    };
    if end <= now {
        return Err(EXPIRY_PAST.to_string());
    }
    Ok(end.to_rfc3339())
}

pub struct Request<'a> {
    pub project_id: &'a str,
    pub rule_id: &'a str,
    pub scope: &'a str,
    pub reason: &'a str,
    pub approved_by: &'a str,
    /// When it stops applying; `None`: until revoked.
    pub expires_at: Option<&'a str>,
}

pub fn approve(conn: &Connection, request: &Request, known_rules: &[String]) -> Result<Exception, String> {
    let scope = request.scope.trim();
    if GLOBAL_SCOPES.contains(&scope) {
        return Err(GLOBAL_SCOPE_REFUSED.to_string());
    }
    if request.reason.trim().is_empty() {
        return Err(REASON_REQUIRED.to_string());
    }
    let known = known_rules.iter().any(|id| id == request.rule_id);
    if !known {
        return Err(format!("{}: {UNKNOWN_RULE}", request.rule_id));
    }
    globset::Glob::new(scope).map_err(|error| error.to_string())?;
    let expires_at = request.expires_at.filter(|text| !text.trim().is_empty()).map(|text| expiry(text, chrono::Utc::now())).transpose()?;
    let exception = Exception {
        id: uuid::Uuid::new_v4().to_string(),
        project_id: request.project_id.to_string(),
        rule_id: request.rule_id.to_string(),
        scope: scope.to_string(),
        reason: request.reason.trim().to_string(),
        approved_by: request.approved_by.to_string(),
        created_at: crate::harness::now(),
    };
    conn.execute(
        "INSERT INTO hdp_exceptions (id, project_id, rule_id, scope, reason, approved_by, created_at, expires_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![exception.id, exception.project_id, exception.rule_id, exception.scope, exception.reason, exception.approved_by, exception.created_at, expires_at],
    )
    .map_err(|error| error.to_string())?;
    Ok(exception)
}

pub fn revoke(conn: &Connection, id: &str) -> Result<(), String> {
    conn.execute("UPDATE hdp_exceptions SET revoked_at = ?2 WHERE id = ?1 AND revoked_at IS NULL", params![id, crate::harness::now()]).map_err(|error| error.to_string())?;
    Ok(())
}

/// [`revoke`], only when the exception is `project_id`'s: a command naming one repository cannot
/// revoke another's.
pub fn revoke_in(conn: &Connection, project_id: &str, id: &str) -> Result<(), String> {
    let owner: Option<String> = conn.query_row("SELECT project_id FROM hdp_exceptions WHERE id = ?1", params![id], |row| row.get(0)).ok();
    match owner {
        Some(owner) if owner == project_id => revoke(conn, id),
        Some(_) => Err("That exception belongs to another repository.".to_string()),
        None => Err("No such exception.".to_string()),
    }
}

pub fn fingerprint(exceptions: &[Exception]) -> String {
    let parts: Vec<String> = exceptions.iter().map(|exception| format!("{}\u{1}{}\u{1}{}", exception.id, exception.rule_id, exception.scope)).collect();
    let joined = parts.join("\n");
    crate::harness::sha256(joined.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_exception_is_scoped_explained_and_about_a_known_rule() {
        let conn = super::super::store::test_conn();
        let known = vec!["HDP-RUST-001".to_string()];
        let request = |scope: &'static str, reason: &'static str, rule: &'static str| Request { project_id: "p", rule_id: rule, scope, reason, approved_by: "person", expires_at: None };
        assert!(approve(&conn, &request("**", "legacy", "HDP-RUST-001"), &known).unwrap_err().contains("project policy"));
        assert!(approve(&conn, &request("src/ffi/**", " ", "HDP-RUST-001"), &known).is_err());
        assert!(approve(&conn, &request("src/ffi/**", "FFI", "HDP-NOPE-001"), &known).is_err());
        let approved = approve(&conn, &request("src/ffi/**", "FFI bindings with documented invariants", "HDP-RUST-001"), &known).unwrap();
        assert!(approved.covers("src/ffi/sys.rs"));
        assert!(!approved.covers("src/app/main.rs"));
        assert_eq!(active(&conn, "p").len(), 1);
        assert!(revoke_in(&conn, "another-repository", &approved.id).is_err(), "one repository cannot revoke another's exception");
        assert_eq!(active(&conn, "p").len(), 1);
        revoke_in(&conn, "p", &approved.id).unwrap();
        assert!(active(&conn, "p").is_empty());
    }

    #[test]
    fn an_expired_exception_is_listed_but_no_longer_applies() {
        let conn = super::super::store::test_conn();
        let known = vec!["HDP-RUST-001".to_string()];
        let request = |expires_at: Option<&'static str>| Request { project_id: "p", rule_id: "HDP-RUST-001", scope: "src/ffi/**", reason: "FFI", approved_by: "person", expires_at };
        assert_eq!(approve(&conn, &request(Some("2001-01-01")), &known).unwrap_err(), EXPIRY_PAST);
        assert_eq!(approve(&conn, &request(Some("next week")), &known).unwrap_err(), EXPIRY_UNREADABLE);
        let lasting = approve(&conn, &request(None), &known).unwrap();
        let ending = approve(&conn, &request(Some("2999-06-30")), &known).unwrap();
        let now = chrono::Utc::now();
        assert_eq!(active_at(&conn, "p", now).len(), 2);
        let listed_now = listed_at(&conn, "p", now);
        assert_eq!(listed_now.iter().find(|l| l.exception.id == ending.id).unwrap().expires_at.as_deref(), Some(chrono::NaiveDate::from_ymd_opt(2999, 6, 30).unwrap().and_hms_opt(23, 59, 59).unwrap().and_local_timezone(chrono::Local).unwrap().with_timezone(&chrono::Utc).to_rfc3339().as_str()), "the end of that day where the person is");
        // The day after its end: still listed, as expired, and gone from what applies.
        let later = chrono::DateTime::parse_from_rfc3339("2999-07-02T00:00:00Z").unwrap().with_timezone(&chrono::Utc);
        let after: Vec<String> = active_at(&conn, "p", later).into_iter().map(|e| e.id).collect();
        assert_eq!(after, vec![lasting.id.clone()]);
        let listed_later = listed_at(&conn, "p", later);
        assert_eq!(listed_later.len(), 2);
        assert!(listed_later.iter().find(|l| l.exception.id == ending.id).unwrap().expired);
        assert!(!listed_later.iter().find(|l| l.exception.id == lasting.id).unwrap().expired);
        // The profile's fingerprint moves when one stops applying, so the next turn is told.
        assert_ne!(fingerprint(&active_at(&conn, "p", now)), fingerprint(&active_at(&conn, "p", later)));
    }

    #[test]
    fn an_unreadable_stored_expiry_counts_as_passed() {
        let conn = super::super::store::test_conn();
        conn.execute(
            "INSERT INTO hdp_exceptions (id, project_id, rule_id, scope, reason, approved_by, created_at, expires_at) VALUES ('x', 'p', 'R', 'src/**', 'r', 'person', '2026-01-01', 'soon')",
            [],
        )
        .unwrap();
        assert!(active(&conn, "p").is_empty());
        assert!(listed(&conn, "p")[0].expired);
    }

    #[test]
    fn a_database_from_before_the_expiry_column_gains_it_and_keeps_its_exceptions() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE hdp_exceptions (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, rule_id TEXT NOT NULL, scope TEXT NOT NULL, reason TEXT NOT NULL, approved_by TEXT NOT NULL, created_at TEXT NOT NULL, revoked_at TEXT);
             INSERT INTO hdp_exceptions VALUES ('old', 'p', 'R', 'src/**', 'r', 'person', '2026-01-01', NULL);",
        )
        .unwrap();
        super::super::store::migrate(&conn).unwrap();
        super::super::store::migrate(&conn).unwrap();
        let listed = listed(&conn, "p");
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].expires_at, None);
        assert_eq!(active(&conn, "p").len(), 1);
    }
}
