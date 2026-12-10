//! Microsoft Entra ID access tokens, for the engines that accept one instead of a password.
//!
//! Azure SQL is routinely configured as **Entra-only**: SQL logins are disabled outright, and the
//! only way in is a bearer token for `https://database.windows.net`. Without this the whole engine
//! is unreachable for those users, however correct the rest of the driver is.
//!
//! Two ways to get one, chosen because between them they cover how people actually sign in:
//!
//! - [`DbAuthMethod::EntraCli`] shells out to **`az account get-access-token`**. This is the one
//!   that works for a human being: the Azure CLI already holds the session from `az login`, which
//!   means MFA, conditional access, FIDO keys and whatever else the tenant enforces have already
//!   happened, in Microsoft's own flow. CodeFlow stores no credential at all — it borrows a session
//!   the user established elsewhere, and if that session has expired the CLI says so and this
//!   repeats it.
//! - [`DbAuthMethod::EntraServicePrincipal`] does the **client-credentials** exchange directly. An
//!   application identity has no interactive flow to borrow, so this is a plain POST to the token
//!   endpoint. The client secret is a secret like any other: it lives in the OS keychain, in the
//!   same slot a password would, and is read here through [`DbConnectionConfig::resolve_password`].
//!
//! What is deliberately *not* here is an interactive sign-in of our own. Doing it properly means
//! registering a public client application, and doing it improperly means borrowing some other
//! product's client id — which breaks the moment that tenant blocks it, and misrepresents who is
//! asking for the token. Deferring to `az login` is both simpler and more honest.
//!
//! Tokens are short-lived (about an hour) and are fetched per connect rather than cached. A session
//! authenticates once at login and the server does not re-check the token afterwards, so a cache
//! would save nothing but the occasional subprocess and would introduce a staleness bug.

use serde::Deserialize;

use super::{DbAuthMethod, DbConnectionConfig};
use crate::proc::command;

/// The audience an Azure SQL / SQL Server token has to be issued for. Both the CLI's `--resource`
/// and the OAuth `scope` (as `{resource}/.default`) are built from it.
pub const SQL_RESOURCE: &str = "https://database.windows.net";

/// The audience for Azure Database for PostgreSQL — and for Azure Database for MySQL, which shares
/// it. The token is sent as the *password*, over the ordinary login — the server validates it
/// against the directory.
pub const POSTGRES_RESOURCE: &str = "https://ossrdbms-aad.database.windows.net";

/// The audience for Azure Cache for Redis and Azure Managed Redis. Like Postgres, the token travels as
/// the *password* — in `AUTH <object id> <token>` — and the server checks it against the directory.
pub const REDIS_RESOURCE: &str = "https://redis.azure.com";

/// A token's claims, read without verifying the signature — see [`token_login`] for why that is
/// fine here: every use is a name or a time to act on, and the server checks the token itself.
fn claims(token: &str) -> Option<serde_json::Value> {
    use base64::Engine as _;
    let payload = token.split('.').nth(1)?;
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload.trim_end_matches('='))
        .ok()?;
    serde_json::from_slice(&bytes).ok()
}

/// The directory object a token was issued to (`oid`) — a person's or a service principal's. Redis
/// on Azure wants it as the user name next to the token, and it is the same id the resource's
/// access policy assignment names.
pub fn token_object_id(token: &str) -> Option<String> {
    claims(token)?.get("oid")?.as_str().filter(|v| !v.is_empty()).map(str::to_string)
}

/// When a token stops being accepted, in Unix seconds (`exp`).
pub fn token_expiry(token: &str) -> Option<i64> {
    claims(token)?.get("exp")?.as_i64()
}

/// The account a token was issued to, from its claims — the login a Postgres server expects next to
/// it, for a person signed in with `az login`.
///
/// Read without verifying the signature, and that is fine for what it is used for: this is the name
/// to *send*, and the server checks the token itself. A service principal's token names no user
/// (it carries an application id), which is why that path takes the role from the connection.
pub fn token_login(token: &str) -> Option<String> {
    let claims = claims(token)?;
    ["upn", "unique_name", "preferred_username", "email"]
        .iter()
        .find_map(|claim| claims.get(*claim)?.as_str().filter(|value| !value.is_empty()))
        .map(str::to_string)
}

/// The login an Entra ID sign-in uses on the Azure servers that take the token *as the password* —
/// Azure Database for PostgreSQL and for MySQL.
///
/// A person (`az login`) logs in as their own account: the user field when it is filled, otherwise
/// the account the token was issued to. An application has no such name in its token, and its
/// `user` field already holds the client id the token was requested with, so the login comes from
/// the `entra_role` option — or is the client id itself, which is what a role created for it is
/// often called.
pub fn database_login(config: &DbConnectionConfig, token: &str) -> Result<String, String> {
    match config.auth_method {
        DbAuthMethod::EntraServicePrincipal => Ok(config
            .option("entra_role")
            .map(str::to_string)
            .unwrap_or_else(|| config.user.trim().to_string())),
        _ => {
            let typed = config.user.trim();
            if !typed.is_empty() {
                return Ok(typed.to_string());
            }
            token_login(token).ok_or_else(|| {
                format!(
                    "The Azure CLI's token doesn't name an account to log in as. Enter the {} user \
                     (usually your Entra ID user name) in the user field.",
                    config.kind.label()
                )
            })
        }
    }
}

/// An access token for `resource`, however this connection is configured to get one.
///
/// `config` must already have been through `resolve_password`, since the service-principal path
/// reads the client secret out of it.
pub async fn access_token(config: &DbConnectionConfig, resource: &str) -> Result<String, String> {
    match config.auth_method {
        DbAuthMethod::Password => Err("This connection isn't set to use Microsoft Entra ID.".into()),
        DbAuthMethod::EntraCli => cli_token(config.tenant_id.trim(), resource).await,
        DbAuthMethod::EntraServicePrincipal => {
            let tenant = config.tenant_id.trim();
            if tenant.is_empty() {
                return Err("A service principal needs its directory (tenant) ID.".into());
            }
            if config.user.trim().is_empty() {
                return Err("A service principal needs its application (client) ID.".into());
            }
            service_principal_token(tenant, config.user.trim(), &config.password, resource).await
        }
    }
}

/// The token the Azure CLI already holds.
///
/// `pub(crate)` because Azure SQL is no longer the only caller: an Azure Storage host whose tenant
/// has disabled account keys borrows the same `az login` session, for the same reason and with the
/// same failure messages — only the `resource` differs.
pub(crate) async fn cli_token(tenant: &str, resource: &str) -> Result<String, String> {
    let mut cmd = command(azure_cli());
    cmd.args(["account", "get-access-token", "--resource", resource, "--output", "json"]);
    if !tenant.is_empty() {
        cmd.args(["--tenant", tenant]);
    }
    // Bounded: `az` can stall on a token refresh that wants a browser or MFA prompt nobody sees,
    // and a connection waiting on it looked like a database that never answered. `kill_on_drop`
    // so the timed-out CLI doesn't linger, and no stdin so it can't sit on a question.
    cmd.stdin(std::process::Stdio::null()).kill_on_drop(true);
    // The CLI writes progress and warnings to stderr and the JSON to stdout, so they are read
    // separately: a warning about an upcoming CLI version must not end up parsed as a token.
    let output = tokio::time::timeout(CLI_TOKEN_TIMEOUT, cmd.output())
        .await
        .map_err(|_| {
            format!(
                "The Azure CLI didn't hand over a token within {} seconds. Run `az account \
                 get-access-token` in a terminal to see what it is waiting for — usually an \
                 expired session that needs `az login`.",
                CLI_TOKEN_TIMEOUT.as_secs()
            )
        })?
        .map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            "The Azure CLI (`az`) isn't installed, or isn't on this app's PATH. Install it and run \
             `az login`, or switch this connection to a service principal."
                .to_string()
        } else {
            format!("Couldn't run the Azure CLI: {e}")
        }
    })?;

    if !output.status.success() {
        let message = String::from_utf8_lossy(&output.stderr).trim().to_string();
        // The two failures worth naming, because the fix is a command the user can run rather than
        // anything to change in this dialog.
        if message.contains("az login") || message.to_lowercase().contains("not logged in") {
            return Err(format!(
                "The Azure CLI has no signed-in session. Run `az login` and try again.\n\n{message}"
            ));
        }
        return Err(if message.is_empty() {
            "`az account get-access-token` failed without saying why.".to_string()
        } else {
            message
        });
    }

    #[derive(Deserialize)]
    struct CliToken {
        #[serde(rename = "accessToken")]
        access_token: String,
    }
    let parsed: CliToken = serde_json::from_slice(&output.stdout)
        .map_err(|e| format!("The Azure CLI's answer wasn't the JSON we expected: {e}"))?;
    if parsed.access_token.is_empty() {
        return Err("The Azure CLI returned an empty token.".into());
    }
    Ok(parsed.access_token)
}

/// How long `az account get-access-token` gets. Generous — a cold CLI on a slow machine takes
/// several seconds, and a refresh against the directory a few more — but finite.
const CLI_TOKEN_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(45);

/// `az` on Unix; `az.cmd` on Windows, where the CLI is a batch shim that `CreateProcess` will not
/// run under its bare name.
fn azure_cli() -> &'static str {
    if cfg!(windows) {
        "az.cmd"
    } else {
        "az"
    }
}

/// The OAuth 2.0 client-credentials grant, straight to the tenant's token endpoint.
pub(crate) async fn service_principal_token(
    tenant: &str,
    client_id: &str,
    secret: &str,
    resource: &str,
) -> Result<String, String> {
    if secret.is_empty() {
        return Err(
            "No client secret is saved for this connection. Enter it in the connection dialog."
                .into(),
        );
    }
    let url = format!("https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token");
    // One client for the process rather than one per token fetch. Tokens are deliberately not
    // cached (see the module docs), so this runs on every connect — and a fresh rustls client each
    // time means a fresh `ClientConfig`, a fresh root certificate store and an empty connection
    // pool, i.e. a full TLS handshake to login.microsoftonline.com every single time. Cloning is
    // free (a `reqwest::Client` is an `Arc` around the inner state) and shares the pool. Nothing
    // varies the transport per call here, so this is behaviour-identical.
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    let response = CLIENT
        .get_or_init(reqwest::Client::new)
        .post(&url)
        .form(&[
            ("grant_type", "client_credentials"),
            ("client_id", client_id),
            ("client_secret", secret),
            ("scope", &format!("{resource}/.default")),
        ])
        .send()
        .await
        .map_err(|e| format!("Couldn't reach the Microsoft Entra ID token endpoint: {e}"))?;

    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    if !status.is_success() {
        // Entra's error body carries `error_description`, which is the one useful sentence in it —
        // "AADSTS7000215: Invalid client secret provided" beats a bare 401.
        #[derive(Deserialize)]
        struct TokenError {
            error_description: Option<String>,
            error: Option<String>,
        }
        let described = serde_json::from_str::<TokenError>(&body)
            .ok()
            .and_then(|e| e.error_description.or(e.error));
        return Err(match described {
            Some(message) => format!("Microsoft Entra ID refused the sign-in: {message}"),
            None => format!("Microsoft Entra ID refused the sign-in ({status})."),
        });
    }

    #[derive(Deserialize)]
    struct TokenResponse {
        access_token: String,
    }
    let parsed: TokenResponse = serde_json::from_str(&body)
        .map_err(|e| format!("Microsoft Entra ID's answer wasn't the JSON we expected: {e}"))?;
    Ok(parsed.access_token)
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine as _;

    fn token_with(claims: &str) -> String {
        let encode = |text: &str| base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(text);
        format!("{}.{}.signature", encode(r#"{"alg":"none"}"#), encode(claims))
    }

    /// Redis signs in as the token's object id, and the token is renewed ahead of its `exp`.
    #[test]
    fn the_object_id_and_expiry_come_from_the_token() {
        let token = token_with(r#"{"oid":"11111111-2222-3333-4444-555555555555","exp":1767225600}"#);
        assert_eq!(token_object_id(&token).as_deref(), Some("11111111-2222-3333-4444-555555555555"));
        assert_eq!(token_expiry(&token), Some(1767225600));
        assert_eq!(token_object_id(&token_with(r#"{"oid":""}"#)), None);
        assert_eq!(token_expiry("opaque"), None);
    }

    /// The Postgres login is the signed-in account, read from whichever claim the token carries it in.
    #[test]
    fn the_login_comes_from_the_token_claims() {
        assert_eq!(token_login(&token_with(r#"{"upn":"ana@contoso.example"}"#)).as_deref(), Some("ana@contoso.example"));
        assert_eq!(
            token_login(&token_with(r#"{"unique_name":"live.com#ana@example.com","upn":""}"#)).as_deref(),
            Some("live.com#ana@example.com")
        );
        // An application's token names no user.
        assert_eq!(token_login(&token_with(r#"{"appid":"00000000-0000-0000-0000-000000000000"}"#)), None);
        assert_eq!(token_login("not-a-token"), None);
    }
}
