//! PROTOTYPE (SIGO-1041 round 3, G4): natively held Account credential and Account JWT hand-off.
//!
//! The credential lives in the login Keychain (generic password, service `sigo-nsh-poc`, account =
//! Service origin), put there by the human. It is read into this process only, never logged, never
//! given to JS. JS receives only a short-lived Account JWT minted from it (`GET /api/auth/token`),
//! which the shell posts to the Web surface over the WebView bridge. Logs carry HTTP statuses,
//! lengths, `exp` and counts only.
use std::sync::Mutex;

const KEYCHAIN_SERVICE: &str = "sigo-nsh-poc";

fn service() -> String {
    std::env::var("SIGO_POC_SERVICE").unwrap_or_else(|_| "https://api.sigo.sh".into())
}

/// The natively held credential (session bearer or PAT), in memory after the Keychain read.
static CREDENTIAL: Mutex<Option<String>> = Mutex::new(None);

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .http_status_as_error(false)
        .timeout_global(Some(std::time::Duration::from_secs(20)))
        .build()
        .into()
}

fn get(path: &str, bearer: &str) -> (u16, String) {
    let url = format!("{}{path}", service());
    match agent().get(&url).header("Authorization", &format!("Bearer {bearer}")).call() {
        Ok(mut r) => {
            let status = r.status().as_u16();
            (status, r.body_mut().read_to_string().unwrap_or_default())
        }
        Err(e) => (0, format!("transport error: {e}")),
    }
}

fn load_credential() -> Result<String, String> {
    if let Some(c) = CREDENTIAL.lock().unwrap().clone() {
        return Ok(c);
    }
    let bytes = security_framework::passwords::get_generic_password(KEYCHAIN_SERVICE, &service())
        .map_err(|e| format!("keychain item {KEYCHAIN_SERVICE} / {} not readable: {}", service(), e.code()))?;
    let c = String::from_utf8(bytes).map_err(|_| "keychain item is not UTF-8".to_owned())?.trim().to_owned();
    *CREDENTIAL.lock().unwrap() = Some(c.clone());
    Ok(c)
}

/// Load the Keychain credential and check it natively: get-session, Workspace list. JSON, no secrets.
pub fn load() -> String {
    let cred = match load_credential() {
        Ok(c) => c,
        Err(e) => return serde_json::json!({ "credential": false, "error": e }).to_string(),
    };
    let (session, _) = get("/api/auth/get-session", &cred);
    let (ws, body) = get("/v1/workspaces", &cred);
    let parsed: serde_json::Value = serde_json::from_str(&body).unwrap_or_default();
    let list = parsed.get("workspaces").or_else(|| parsed.get("items")).unwrap_or(&parsed);
    let arr = list.as_array().cloned().unwrap_or_default();
    let first = arr.first().and_then(|w| w.get("id")).and_then(|v| v.as_str()).unwrap_or("").to_owned();
    serde_json::json!({
        "credential": true,
        "credentialKind": if cred.starts_with("sigo_pat_") || cred.contains("pat") { "pat?" } else { "bearer" },
        "service": service(),
        "nativeGetSession": session,
        "nativeWorkspaces": ws,
        "workspaceCount": arr.len(),
        "firstWorkspaceId": first,
        "workspacesShape": if arr.is_empty() { parsed.as_object().map(|o| o.keys().cloned().collect::<Vec<_>>().join(",")).unwrap_or_default() } else { String::new() },
    })
    .to_string()
}

fn b64url_json(part: &str) -> serde_json::Value {
    use base64::Engine;
    base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(part.trim_end_matches('='))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

/// Mint a short-lived Account JWT from the native credential. Returns the JWT (for the bridge only) or "".
pub fn mint_jwt() -> String {
    let Ok(cred) = load_credential() else { return String::new() };
    let (status, body) = get("/api/auth/token", &cred);
    let token = serde_json::from_str::<serde_json::Value>(&body)
        .ok()
        .and_then(|v| v.get("token").and_then(|t| t.as_str()).map(str::to_owned))
        .unwrap_or_default();
    let claims = token.split('.').nth(1).map(b64url_json).unwrap_or_default();
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let exp = claims.get("exp").and_then(|v| v.as_u64()).unwrap_or(0);
    eprintln!(
        "[sigo-poc] g4 mint status={status} jwt_len={} exp_in_s={} aud_is_service={} iss_is_service={}",
        token.len(),
        exp.saturating_sub(now),
        claims.get("aud").and_then(|v| v.as_str()) == Some(service().as_str()),
        claims.get("iss").and_then(|v| v.as_str()) == Some(service().as_str()),
    );
    token
}

/// Native sign-out: forget the in-memory credential (the Keychain item belongs to the human and stays).
/// Web storage is cleared by the page on the bridge's `signout` message and checked after a reload.
pub fn sign_out() -> String {
    let had = CREDENTIAL.lock().unwrap().take().is_some();
    serde_json::json!({ "forgotCredential": had }).to_string()
}
