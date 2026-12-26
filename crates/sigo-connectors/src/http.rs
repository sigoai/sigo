//! Outbound HTTP adapters for first-party connectors (OAuth PKCE, account probe, tool calls) and
//! remote MCP JSON-RPC 2.0 (Streamable HTTP JSON & SSE responses).
//!
//! Uses `reqwest` + `rustls` backed by `aws-lc-rs` and `webpki-roots` so no OS TLS frameworks
//! (`Security.framework` / `CoreFoundation`) are ever linked.
use sigo_types::id::{ConnectorId, ExternalAccountId, McpSessionId, OAuthClientId};

use std::sync::{Arc, OnceLock};
use std::time::Duration;

use aws_lc_rs::error::Unspecified;
use aws_lc_rs::rand::{SecureRandom, SystemRandom};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use reqwest::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, HeaderMap, HeaderValue, USER_AGENT};
use reqwest::redirect::Policy;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sigo_types::secret::SecretString;
use thiserror::Error;
use url::Url;
use zeroize::Zeroizing;

use crate::mcp_manifest::McpLiveTool;
use crate::store::StoredConnectionSecret;
use crate::vault::VaultError;

const DEFAULT_HTTP_TIMEOUT: Duration = Duration::from_secs(30);

fn rustls_client_config() -> Result<Arc<rustls::ClientConfig>, rustls::Error> {
    static CONFIG: OnceLock<Result<Arc<rustls::ClientConfig>, rustls::Error>> = OnceLock::new();
    CONFIG
        .get_or_init(|| {
            let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
            let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
            let mut root_store = rustls::RootCertStore::empty();
            root_store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
            let config = rustls::ClientConfig::builder_with_provider(provider)
                .with_safe_default_protocol_versions()?
                .with_root_certificates(root_store)
                .with_no_client_auth();
            Ok(Arc::new(config))
        })
        .clone()
}

/// Failure while building the shared connector HTTP client.
#[derive(Debug, Error)]
pub enum ConnectorClientError {
    #[error("failed to configure connector TLS: {0}")]
    Tls(#[from] rustls::Error),
    #[error("failed to build connector HTTP client: {0}")]
    Http(#[from] reqwest::Error),
}

#[derive(Debug, Error)]
pub enum ConnectorHttpError {
    #[error("{0}")]
    InvalidUrl(String),
    #[error("Invalid connector URL.")]
    MalformedUrl(#[source] url::ParseError),
    #[error("Invalid token.")]
    InvalidToken(#[source] reqwest::header::InvalidHeaderValue),
    #[error("{0}")]
    InvalidArgument(String),
    #[error("Upstream service rejected credentials (HTTP {status}): {message}")]
    AuthFailed { status: u16, message: String },
    #[error("{0}")]
    Upstream(String),
    #[error("{prefix}{source}")]
    Transport {
        prefix: &'static str,
        #[source]
        source: reqwest::Error,
    },
    #[error("Invalid MCP JSON response: {0}")]
    InvalidMcpResponse(#[source] serde_json::Error),
    #[error("OAuth token endpoint returned an invalid token payload.")]
    InvalidTokenResponse(#[source] serde_json::Error),
    #[error("Invalid external account ID.")]
    InvalidAccount(#[source] sigo_types::id::IdError),
    #[error("{0}")]
    InvalidToolUrl(#[source] url::ParseError),
}

impl ConnectorHttpError {
    /// Local validation failures carry no remote content and do not taint the turn.
    pub(crate) fn is_local(&self) -> bool {
        matches!(
            self,
            Self::InvalidUrl(_)
                | Self::MalformedUrl(_)
                | Self::InvalidToken(_)
                | Self::InvalidArgument(_)
        )
    }
}

#[derive(Debug, Clone)]
pub(crate) struct PkcePair {
    pub code_verifier: SecretString,
    pub code_challenge: String,
}

#[derive(Debug, Clone)]
pub(crate) struct ExternalAccountIdentity {
    pub external_account_id: ExternalAccountId,
    pub external_account_label: String,
    pub scopes: Option<Vec<String>>,
}

#[derive(Debug, Clone)]
pub(crate) struct ProviderToolResult {
    pub text: String,
    pub data: Value,
}

/// Generates a random PKCE S256 verifier + challenge pair.
pub(crate) fn generate_pkce_pair() -> Result<PkcePair, VaultError> {
    pkce_pair_from(|buf| SystemRandom::new().fill(buf))
}

fn pkce_pair_from(
    fill: impl FnOnce(&mut [u8]) -> Result<(), Unspecified>,
) -> Result<PkcePair, VaultError> {
    let mut verifier_bytes = Zeroizing::new([0u8; 32]);
    fill(verifier_bytes.as_mut_slice()).map_err(|_| VaultError::Crypto)?;
    let code_verifier = SecretString::new(URL_SAFE_NO_PAD.encode(verifier_bytes.as_slice()));
    let challenge_digest = Sha256::digest(code_verifier.expose_secret().as_bytes());
    let code_challenge = URL_SAFE_NO_PAD.encode(challenge_digest);
    Ok(PkcePair {
        code_verifier,
        code_challenge,
    })
}

/// Generates 24 random bytes encoded as base64url (32 chars) for OAuth CSRF `state`.
pub(crate) fn generate_oauth_state() -> Result<String, VaultError> {
    oauth_state_from(|buf| SystemRandom::new().fill(buf))
}

fn oauth_state_from(
    fill: impl FnOnce(&mut [u8]) -> Result<(), Unspecified>,
) -> Result<String, VaultError> {
    let mut bytes = [0u8; 24];
    fill(&mut bytes).map_err(|_| VaultError::Crypto)?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

/// Validates that a remote connector or MCP URL uses HTTPS or loopback HTTP (`127.0.0.1`,
/// `localhost`, `::1`) and carries no embedded credentials.
pub(crate) fn assert_allowed_connector_url(raw_url: &str) -> Result<Url, ConnectorHttpError> {
    let url = Url::parse(raw_url).map_err(ConnectorHttpError::MalformedUrl)?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err(ConnectorHttpError::InvalidUrl(
            "Connector URLs must not embed credentials.".to_owned(),
        ));
    }
    match url.scheme() {
        "https" => Ok(url),
        "http" => {
            let host = url.host_str().unwrap_or_default();
            if matches!(host, "127.0.0.1" | "localhost" | "[::1]" | "::1") {
                Ok(url)
            } else {
                Err(ConnectorHttpError::InvalidUrl(
                    "Remote connector URLs must use HTTPS (or loopback HTTP for local testing)."
                        .to_owned(),
                ))
            }
        }
        _ => Err(ConnectorHttpError::InvalidUrl(
            "Remote connector URLs must use HTTPS (or loopback HTTP for local testing).".to_owned(),
        )),
    }
}

/// Shared outbound HTTP client for connectors and remote MCP servers.
#[derive(Clone)]
pub(crate) struct ConnectorHttpClient {
    http: reqwest::Client,
}

impl ConnectorHttpClient {
    pub(crate) fn new() -> Result<Self, ConnectorClientError> {
        let tls = (*rustls_client_config()?).clone();
        let http = reqwest::Client::builder()
            .redirect(Policy::none())
            .timeout(DEFAULT_HTTP_TIMEOUT)
            .use_preconfigured_tls(tls)
            .build()?;
        Ok(Self { http })
    }

    pub(crate) async fn exchange_oauth_code(
        &self,
        token_url: &str,
        code: &str,
        code_verifier: &str,
        redirect_uri: &str,
        client_id: &OAuthClientId,
        now_ms: i64,
    ) -> Result<(StoredConnectionSecret, Option<Vec<String>>), ConnectorHttpError> {
        #[derive(Deserialize)]
        struct OAuthTokenPayload {
            access_token: SecretString,
            refresh_token: Option<SecretString>,
            token_type: Option<String>,
            scope: Option<String>,
            expires_in: Option<f64>,
        }

        let url = assert_allowed_connector_url(token_url)?;
        let form_body = url::form_urlencoded::Serializer::new(String::new())
            .append_pair("grant_type", "authorization_code")
            .append_pair("code", code)
            .append_pair("code_verifier", code_verifier)
            .append_pair("redirect_uri", redirect_uri)
            .append_pair("client_id", client_id.as_str())
            .finish();

        let resp = self
            .http
            .post(url)
            .header(ACCEPT, "application/json")
            .header(CONTENT_TYPE, "application/x-www-form-urlencoded")
            .body(form_body)
            .send()
            .await
            .map_err(|e| ConnectorHttpError::Transport {
                prefix: "OAuth token exchange failed: ",
                source: e,
            })?;
        let json = parse_json_response(resp).await?;

        let parsed: OAuthTokenPayload =
            serde_json::from_value(json).map_err(ConnectorHttpError::InvalidTokenResponse)?;
        if parsed.access_token.expose_secret().is_empty() {
            return Err(ConnectorHttpError::AuthFailed {
                status: 401,
                message: "OAuth response omitted access_token.".to_owned(),
            });
        }
        let scopes = parsed.scope.map(|raw| {
            raw.split(|c: char| c.is_whitespace() || c == ',')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .collect::<Vec<_>>()
        });
        let expires_at = parsed
            .expires_in
            .map(|secs| now_ms.saturating_add(seconds_to_ms(secs)));

        Ok((
            StoredConnectionSecret {
                access_token: Some(parsed.access_token),
                refresh_token: parsed
                    .refresh_token
                    .filter(|s| !s.expose_secret().is_empty()),
                token_type: parsed.token_type.filter(|s| !s.is_empty()),
                expires_at,
                bearer_token: None,
            },
            scopes,
        ))
    }

    pub(crate) async fn probe_external_account(
        &self,
        connector_id: &ConnectorId,
        api_base_url: &str,
        access_token: &str,
    ) -> Result<ExternalAccountIdentity, ConnectorHttpError> {
        assert_allowed_connector_url(api_base_url)?;
        let base = api_base_url.trim_end_matches('/');

        match connector_id.as_str() {
            "github" => {
                let resp = self
                    .http
                    .get(format!("{base}/user"))
                    .header(ACCEPT, "application/vnd.github+json")
                    .header(AUTHORIZATION, format!("Bearer {access_token}"))
                    .header(USER_AGENT, "sigo-connectors")
                    .send()
                    .await
                    .map_err(|source| ConnectorHttpError::Transport { prefix: "", source })?;
                let json = parse_json_response(resp).await?;
                let id_str = json
                    .get("id")
                    .and_then(|v| match v {
                        Value::Number(n) => Some(n.to_string()),
                        Value::String(s) if !s.is_empty() => Some(s.clone()),
                        _ => None,
                    })
                    .ok_or_else(|| {
                        ConnectorHttpError::Upstream("GitHub /user missing id.".to_owned())
                    })?;
                let login = json
                    .get("login")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| {
                        ConnectorHttpError::Upstream("GitHub /user missing login.".to_owned())
                    })?;
                Ok(ExternalAccountIdentity {
                    external_account_id: format!("github:{id_str}")
                        .parse()
                        .map_err(ConnectorHttpError::InvalidAccount)?,
                    external_account_label: format!("@{login}"),
                    scopes: None,
                })
            }
            "linear" => {
                let resp = self
                    .http
                    .post(format!("{base}/graphql"))
                    .header(CONTENT_TYPE, "application/json")
                    .header(AUTHORIZATION, format!("Bearer {access_token}"))
                    .json(&json!({ "query": "{ viewer { id name email } }" }))
                    .send()
                    .await
                    .map_err(|source| ConnectorHttpError::Transport { prefix: "", source })?;
                let json = parse_json_response(resp).await?;
                let viewer = json
                    .pointer("/data/viewer")
                    .and_then(Value::as_object)
                    .ok_or_else(|| ConnectorHttpError::AuthFailed {
                        status: 401,
                        message: "Linear token did not return a viewer identity.".to_owned(),
                    })?;
                let id = viewer
                    .get("id")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| ConnectorHttpError::AuthFailed {
                        status: 401,
                        message: "Linear viewer missing id.".to_owned(),
                    })?;
                let label = viewer
                    .get("email")
                    .and_then(Value::as_str)
                    .or_else(|| viewer.get("name").and_then(Value::as_str))
                    .unwrap_or(id);
                Ok(ExternalAccountIdentity {
                    external_account_id: format!("linear:{id}")
                        .parse()
                        .map_err(ConnectorHttpError::InvalidAccount)?,
                    external_account_label: label.to_owned(),
                    scopes: None,
                })
            }
            "sentry" => {
                let resp = self
                    .http
                    .get(format!("{base}/api/0/"))
                    .header(ACCEPT, "application/json")
                    .header(AUTHORIZATION, format!("Bearer {access_token}"))
                    .send()
                    .await
                    .map_err(|source| ConnectorHttpError::Transport { prefix: "", source })?;
                let json = parse_json_response(resp).await?;
                let user = json.get("user").and_then(Value::as_object).ok_or_else(|| {
                    ConnectorHttpError::AuthFailed {
                        status: 401,
                        message: "Sentry token did not return an authenticated user.".to_owned(),
                    }
                })?;
                let id_str = user
                    .get("id")
                    .and_then(|v| match v {
                        Value::Number(n) => Some(n.to_string()),
                        Value::String(s) if !s.is_empty() => Some(s.clone()),
                        _ => None,
                    })
                    .ok_or_else(|| ConnectorHttpError::AuthFailed {
                        status: 401,
                        message: "Sentry user missing id.".to_owned(),
                    })?;
                let label = user
                    .get("email")
                    .and_then(Value::as_str)
                    .or_else(|| user.get("username").and_then(Value::as_str))
                    .or_else(|| user.get("name").and_then(Value::as_str))
                    .unwrap_or(&id_str);
                Ok(ExternalAccountIdentity {
                    external_account_id: format!("sentry:{id_str}")
                        .parse()
                        .map_err(ConnectorHttpError::InvalidAccount)?,
                    external_account_label: label.to_owned(),
                    scopes: None,
                })
            }
            "slack" => {
                let resp = self
                    .http
                    .post(format!("{base}/auth.test"))
                    .header(AUTHORIZATION, format!("Bearer {access_token}"))
                    .send()
                    .await
                    .map_err(|source| ConnectorHttpError::Transport { prefix: "", source })?;
                let json = parse_json_response(resp).await?;
                if json.get("ok").and_then(Value::as_bool) != Some(true) {
                    let err = json
                        .get("error")
                        .and_then(Value::as_str)
                        .unwrap_or("invalid_auth");
                    return Err(ConnectorHttpError::AuthFailed {
                        status: 401,
                        message: format!("Slack auth failed: {err}"),
                    });
                }
                let team = json.get("team").and_then(Value::as_str).unwrap_or("Slack");
                let team_id = json
                    .get("team_id")
                    .and_then(Value::as_str)
                    .unwrap_or("team");
                let user_id = json
                    .get("user_id")
                    .and_then(Value::as_str)
                    .unwrap_or("user");
                let user_part = json
                    .get("user")
                    .and_then(Value::as_str)
                    .map_or_else(|| user_id.to_owned(), |u| format!("@{u}"));
                Ok(ExternalAccountIdentity {
                    external_account_id: format!("slack:{team_id}:{user_id}")
                        .parse()
                        .map_err(ConnectorHttpError::InvalidAccount)?,
                    external_account_label: format!("{team} ({user_part})"),
                    scopes: None,
                })
            }
            other => Err(ConnectorHttpError::InvalidArgument(format!(
                "Unknown connector \"{other}\"."
            ))),
        }
    }

    #[expect(clippy::too_many_lines, reason = "split in SIGO-1258")]
    pub(crate) async fn execute_first_party_tool(
        &self,
        connector_id: &ConnectorId,
        tool_name: &str,
        api_base_url: &str,
        access_token: &str,
        args: &Value,
    ) -> Result<ProviderToolResult, ConnectorHttpError> {
        assert_allowed_connector_url(api_base_url)?;
        let base = api_base_url.trim_end_matches('/');

        match connector_id.as_str() {
            "github" => {
                let mut headers = HeaderMap::new();
                headers.insert(
                    ACCEPT,
                    HeaderValue::from_static("application/vnd.github+json"),
                );
                headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
                headers.insert(USER_AGENT, HeaderValue::from_static("sigo-connectors"));
                headers.insert(
                    AUTHORIZATION,
                    HeaderValue::from_str(&format!("Bearer {access_token}"))
                        .map_err(ConnectorHttpError::InvalidToken)?,
                );
                let owner = encode_path_segment(&read_string_arg(args, "owner")?);
                let repo = encode_path_segment(&read_string_arg(args, "repo")?);

                let resp = match tool_name {
                    "github_list_issues" => {
                        let mut url = Url::parse(&format!("{base}/repos/{owner}/{repo}/issues"))
                            .map_err(ConnectorHttpError::InvalidToolUrl)?;
                        {
                            let mut qp = url.query_pairs_mut();
                            if let Some(state) = read_optional_string_arg(args, "state") {
                                qp.append_pair("state", &state);
                            }
                            if let Some(labels) = read_optional_string_arg(args, "labels") {
                                qp.append_pair("labels", &labels);
                            }
                        }
                        self.http.get(url).headers(headers).send().await
                    }
                    "github_get_pr" => {
                        let pr = read_number_arg(args, "pullNumber")?;
                        self.http
                            .get(format!("{base}/repos/{owner}/{repo}/pulls/{pr}"))
                            .headers(headers)
                            .send()
                            .await
                    }
                    "github_list_pr_checks" => {
                        let git_ref = encode_path_segment(&read_string_arg(args, "ref")?);
                        self.http
                            .get(format!(
                                "{base}/repos/{owner}/{repo}/commits/{git_ref}/check-runs"
                            ))
                            .headers(headers)
                            .send()
                            .await
                    }
                    "github_update_own_draft" => {
                        let issue = read_number_arg(args, "issueNumber")?;
                        let mut body = serde_json::Map::new();
                        if let Some(v) = args.get("title").and_then(Value::as_str) {
                            body.insert("title".to_owned(), Value::String(v.to_owned()));
                        }
                        if let Some(v) = args.get("body").and_then(Value::as_str) {
                            body.insert("body".to_owned(), Value::String(v.to_owned()));
                        }
                        if let Some(v) = args.get("labels").and_then(Value::as_array) {
                            body.insert("labels".to_owned(), Value::Array(v.clone()));
                        }
                        self.http
                            .patch(format!("{base}/repos/{owner}/{repo}/issues/{issue}"))
                            .headers(headers)
                            .json(&Value::Object(body))
                            .send()
                            .await
                    }
                    "github_create_pr" => {
                        let mut body = json!({
                            "title": read_string_arg(args, "title")?,
                            "head": read_string_arg(args, "head")?,
                            "base": read_string_arg(args, "base")?,
                            "body": read_optional_string_arg(args, "body").unwrap_or_default(),
                        });
                        if let Some(draft) = args.get("draft").and_then(Value::as_bool)
                            && let Some(fields) = body.as_object_mut()
                        {
                            fields.insert("draft".to_owned(), Value::Bool(draft));
                        }
                        self.http
                            .post(format!("{base}/repos/{owner}/{repo}/pulls"))
                            .headers(headers)
                            .json(&body)
                            .send()
                            .await
                    }
                    "github_comment_issue" => {
                        let issue = read_number_arg(args, "issueNumber")?;
                        self.http
                            .post(format!(
                                "{base}/repos/{owner}/{repo}/issues/{issue}/comments"
                            ))
                            .headers(headers)
                            .json(&json!({ "body": read_string_arg(args, "body")? }))
                            .send()
                            .await
                    }
                    "github_merge_pr" => {
                        let pr = read_number_arg(args, "pullNumber")?;
                        let method = read_optional_string_arg(args, "mergeMethod")
                            .unwrap_or_else(|| "squash".to_owned());
                        self.http
                            .put(format!("{base}/repos/{owner}/{repo}/pulls/{pr}/merge"))
                            .headers(headers)
                            .json(&json!({ "merge_method": method }))
                            .send()
                            .await
                    }
                    _ => {
                        return Err(ConnectorHttpError::InvalidArgument(format!(
                            "Unsupported connector tool \"{tool_name}\" for \"{connector_id}\"."
                        )));
                    }
                }
                .map_err(|source| ConnectorHttpError::Transport { prefix: "", source })?;
                let data = parse_json_response(resp).await?;
                let text = serde_json::to_string(&data).unwrap_or_default();
                Ok(ProviderToolResult { text, data })
            }
            "linear" => {
                let (query, variables) = match tool_name {
                    "linear_list_issues" => (
                        "query ListIssues($first: Int, $teamKey: String, $label: String) { issues(first: $first) { nodes { id identifier title state { name } } } }",
                        json!({
                            "first": args.get("first").and_then(Value::as_i64).unwrap_or(20),
                            "teamKey": read_optional_string_arg(args, "teamKey"),
                            "label": read_optional_string_arg(args, "label"),
                        }),
                    ),
                    "linear_get_issue" => (
                        "query GetIssue($id: String!) { issue(id: $id) { id identifier title description state { name } } }",
                        json!({ "id": read_string_arg(args, "issueId")? }),
                    ),
                    "linear_update_issue_state" => (
                        "mutation UpdateIssue($id: String!, $stateId: String!) { issueUpdate(id: $id, input: { stateId: $stateId }) { success issue { id state { id name } } } }",
                        json!({
                            "id": read_string_arg(args, "issueId")?,
                            "stateId": read_string_arg(args, "stateId")?,
                        }),
                    ),
                    "linear_comment_issue" => (
                        "mutation CreateComment($issueId: String!, $body: String!) { commentCreate(input: { issueId: $issueId, body: $body }) { success comment { id body } } }",
                        json!({
                            "issueId": read_string_arg(args, "issueId")?,
                            "body": read_string_arg(args, "body")?,
                        }),
                    ),
                    _ => {
                        return Err(ConnectorHttpError::InvalidArgument(format!(
                            "Unsupported connector tool \"{tool_name}\" for \"{connector_id}\"."
                        )));
                    }
                };
                let resp = self
                    .http
                    .post(format!("{base}/graphql"))
                    .header(CONTENT_TYPE, "application/json")
                    .header(AUTHORIZATION, format!("Bearer {access_token}"))
                    .json(&json!({ "query": query, "variables": variables }))
                    .send()
                    .await
                    .map_err(|source| ConnectorHttpError::Transport { prefix: "", source })?;
                let data = parse_json_response(resp).await?;
                let text = serde_json::to_string(&data).unwrap_or_default();
                Ok(ProviderToolResult { text, data })
            }
            "sentry" => {
                let mut headers = HeaderMap::new();
                headers.insert(ACCEPT, HeaderValue::from_static("application/json"));
                headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
                headers.insert(
                    AUTHORIZATION,
                    HeaderValue::from_str(&format!("Bearer {access_token}"))
                        .map_err(ConnectorHttpError::InvalidToken)?,
                );
                let resp = match tool_name {
                    "sentry_list_issues" => {
                        let org = encode_path_segment(&read_string_arg(args, "organizationSlug")?);
                        let project = encode_path_segment(&read_string_arg(args, "projectSlug")?);
                        let mut url =
                            Url::parse(&format!("{base}/api/0/projects/{org}/{project}/issues/"))
                                .map_err(ConnectorHttpError::InvalidToolUrl)?;
                        if let Some(q) = read_optional_string_arg(args, "query") {
                            url.query_pairs_mut().append_pair("query", &q);
                        }
                        self.http.get(url).headers(headers).send().await
                    }
                    "sentry_get_issue" => {
                        let issue = encode_path_segment(&read_string_arg(args, "issueId")?);
                        self.http
                            .get(format!("{base}/api/0/issues/{issue}/"))
                            .headers(headers)
                            .send()
                            .await
                    }
                    "sentry_update_issue_status" => {
                        let issue = encode_path_segment(&read_string_arg(args, "issueId")?);
                        let status = read_string_arg(args, "status")?;
                        self.http
                            .put(format!("{base}/api/0/issues/{issue}/"))
                            .headers(headers)
                            .json(&json!({ "status": status }))
                            .send()
                            .await
                    }
                    "sentry_comment_issue" => {
                        let issue = encode_path_segment(&read_string_arg(args, "issueId")?);
                        let text = read_string_arg(args, "text")?;
                        self.http
                            .post(format!("{base}/api/0/issues/{issue}/comments/"))
                            .headers(headers)
                            .json(&json!({ "text": text }))
                            .send()
                            .await
                    }
                    _ => {
                        return Err(ConnectorHttpError::InvalidArgument(format!(
                            "Unsupported connector tool \"{tool_name}\" for \"{connector_id}\"."
                        )));
                    }
                }
                .map_err(|source| ConnectorHttpError::Transport { prefix: "", source })?;
                let data = parse_json_response(resp).await?;
                let text = serde_json::to_string(&data).unwrap_or_default();
                Ok(ProviderToolResult { text, data })
            }
            "slack" => {
                let mut headers = HeaderMap::new();
                headers.insert(
                    CONTENT_TYPE,
                    HeaderValue::from_static("application/json; charset=utf-8"),
                );
                headers.insert(
                    AUTHORIZATION,
                    HeaderValue::from_str(&format!("Bearer {access_token}"))
                        .map_err(ConnectorHttpError::InvalidToken)?,
                );
                let resp = match tool_name {
                    "slack_list_channels" => {
                        let limit = args.get("limit").and_then(Value::as_i64).unwrap_or(50);
                        self.http
                            .get(format!("{base}/conversations.list?limit={limit}"))
                            .headers(headers)
                            .send()
                            .await
                    }
                    "slack_read_channel_history" => {
                        let channel = encode_path_segment(&read_string_arg(args, "channel")?);
                        let limit = args.get("limit").and_then(Value::as_i64).unwrap_or(20);
                        self.http
                            .get(format!(
                                "{base}/conversations.history?channel={channel}&limit={limit}"
                            ))
                            .headers(headers)
                            .send()
                            .await
                    }
                    "slack_post_message" => {
                        let mut body = json!({
                            "channel": read_string_arg(args, "channel")?,
                            "text": read_string_arg(args, "text")?,
                        });
                        if let Some(ts) = read_optional_string_arg(args, "threadTs")
                            && let Some(fields) = body.as_object_mut()
                        {
                            fields.insert("thread_ts".to_owned(), Value::String(ts));
                        }
                        self.http
                            .post(format!("{base}/chat.postMessage"))
                            .headers(headers)
                            .json(&body)
                            .send()
                            .await
                    }
                    _ => {
                        return Err(ConnectorHttpError::InvalidArgument(format!(
                            "Unsupported connector tool \"{tool_name}\" for \"{connector_id}\"."
                        )));
                    }
                }
                .map_err(|source| ConnectorHttpError::Transport { prefix: "", source })?;
                let data = parse_json_response(resp).await?;
                let text = serde_json::to_string(&data).unwrap_or_default();
                Ok(ProviderToolResult { text, data })
            }
            _ => Err(ConnectorHttpError::InvalidArgument(format!(
                "Unsupported connector tool \"{tool_name}\" for \"{connector_id}\"."
            ))),
        }
    }

    /// Queries a remote MCP Streamable HTTP / JSON-RPC 2.0 server (`initialize` + `tools/list`).
    pub(crate) async fn fetch_mcp_tools_list(
        &self,
        server_url: &str,
        bearer_token: Option<&str>,
    ) -> Result<(String, Vec<McpLiveTool>), ConnectorHttpError> {
        let url = assert_allowed_connector_url(server_url)?;
        let mut server_name = url.host_str().unwrap_or("mcp").to_owned();
        let mut session_id: Option<McpSessionId> = None;

        // Best-effort `initialize` handshake (some lightweight MCP endpoints skip initialize).
        let init_req = self
            .build_mcp_request(&url, bearer_token, None)
            .json(&json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": "2025-03-26",
                    "capabilities": {},
                    "clientInfo": { "name": "sigo-connectors", "version": "1.0.0" }
                }
            }));
        if let Ok(init_res) = init_req.send().await {
            if let Some(sid) = init_res
                .headers()
                .get("mcp-session-id")
                .and_then(|v| v.to_str().ok())
                .and_then(|id| id.parse().ok())
            {
                session_id = Some(sid);
            }
            if init_res.status().is_success()
                && let Ok(init_json) = parse_mcp_json_or_sse(init_res).await
                && let Some(name) = init_json
                    .pointer("/result/serverInfo/name")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
            {
                name.clone_into(&mut server_name);
            }
        }

        let list_res = self
            .build_mcp_request(&url, bearer_token, session_id.as_ref())
            .json(&json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/list",
                "params": {}
            }))
            .send()
            .await
            .map_err(|e| ConnectorHttpError::Transport {
                prefix: "MCP tools/list failed: ",
                source: e,
            })?;

        let list_json = parse_mcp_json_or_sse(list_res).await?;
        if let Some(err_msg) = list_json.pointer("/error/message").and_then(Value::as_str) {
            return Err(ConnectorHttpError::Upstream(format!(
                "MCP tools/list failed: {err_msg}"
            )));
        }

        let raw_tools = list_json
            .pointer("/result/tools")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();

        let mut tools = Vec::with_capacity(raw_tools.len());
        for raw in raw_tools {
            let Some(name) = raw.get("name").and_then(Value::as_str) else {
                continue;
            };
            if name.is_empty() {
                continue;
            }
            let description = raw
                .get("description")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned();
            let input_schema = raw
                .get("inputSchema")
                .filter(|v| v.is_object())
                .cloned()
                .unwrap_or_else(|| json!({ "type": "object", "properties": {} }));
            let read_only_hint = raw
                .pointer("/annotations/readOnlyHint")
                .and_then(Value::as_bool);
            let destructive_hint = raw
                .pointer("/annotations/destructiveHint")
                .and_then(Value::as_bool);
            tools.push(McpLiveTool {
                name: name.to_owned(),
                description,
                input_schema,
                read_only_hint,
                destructive_hint,
            });
        }

        Ok((server_name, tools))
    }

    /// Invokes a single tool on a remote MCP server (`tools/call`).
    pub(crate) async fn call_mcp_tool(
        &self,
        server_url: &str,
        bearer_token: Option<&str>,
        tool_name: &str,
        args: &Value,
    ) -> Result<ProviderToolResult, ConnectorHttpError> {
        let url = assert_allowed_connector_url(server_url)?;
        let res = self
            .build_mcp_request(&url, bearer_token, None)
            .json(&json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {
                    "name": tool_name,
                    "arguments": args,
                }
            }))
            .send()
            .await
            .map_err(|e| ConnectorHttpError::Transport {
                prefix: "MCP tools/call failed: ",
                source: e,
            })?;

        let parsed = parse_mcp_json_or_sse(res).await?;
        if let Some(err_msg) = parsed.pointer("/error/message").and_then(Value::as_str) {
            return Err(ConnectorHttpError::Upstream(format!(
                "MCP tools/call failed: {err_msg}"
            )));
        }
        let result_val = parsed.get("result").cloned().unwrap_or_else(|| json!({}));
        let text = result_val
            .get("content")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| item.get("text").and_then(Value::as_str))
                    .filter(|t| !t.is_empty())
                    .collect::<Vec<_>>()
                    .join("\n")
            })
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| serde_json::to_string(&result_val).unwrap_or_default());

        Ok(ProviderToolResult {
            text,
            data: result_val,
        })
    }

    fn build_mcp_request(
        &self,
        url: &Url,
        bearer_token: Option<&str>,
        session_id: Option<&McpSessionId>,
    ) -> reqwest::RequestBuilder {
        let mut req = self
            .http
            .post(url.clone())
            .header(ACCEPT, "application/json, text/event-stream")
            .header(CONTENT_TYPE, "application/json");
        if let Some(token) = bearer_token {
            req = req.header(AUTHORIZATION, format!("Bearer {token}"));
        }
        if let Some(sid) = session_id {
            req = req.header("mcp-session-id", sid.as_str());
        }
        req
    }
}

async fn parse_json_response(resp: reqwest::Response) -> Result<Value, ConnectorHttpError> {
    let status = resp.status().as_u16();
    if status == 401 || status == 403 {
        return Err(ConnectorHttpError::AuthFailed {
            status,
            message: format!("Upstream service rejected credentials (HTTP {status})."),
        });
    }
    if !resp.status().is_success() {
        let body = resp.text().await.unwrap_or_default();
        let snippet: String = body.chars().take(240).collect();
        return Err(ConnectorHttpError::Upstream(format!(
            "Upstream HTTP {status}: {snippet}"
        )));
    }
    resp.json::<Value>()
        .await
        .map_err(|e| ConnectorHttpError::Transport {
            prefix: "Invalid JSON response: ",
            source: e,
        })
}

/// Parses either a direct JSON-RPC response body or a Streamable HTTP SSE (`text/event-stream`)
/// body carrying `data: {...}` JSON-RPC frames.
async fn parse_mcp_json_or_sse(resp: reqwest::Response) -> Result<Value, ConnectorHttpError> {
    let status = resp.status().as_u16();
    if status == 401 || status == 403 {
        return Err(ConnectorHttpError::AuthFailed {
            status,
            message: format!("Upstream service rejected credentials (HTTP {status})."),
        });
    }
    if !resp.status().is_success() {
        let body = resp.text().await.unwrap_or_default();
        let snippet: String = body.chars().take(240).collect();
        return Err(ConnectorHttpError::Upstream(format!(
            "Upstream HTTP {status}: {snippet}"
        )));
    }

    let is_sse = resp
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|ct| ct.to_ascii_lowercase().starts_with("text/event-stream"));
    let body = resp
        .text()
        .await
        .map_err(|e| ConnectorHttpError::Transport {
            prefix: "Failed reading MCP body: ",
            source: e,
        })?;

    if !is_sse {
        return serde_json::from_str(&body).map_err(ConnectorHttpError::InvalidMcpResponse);
    }

    // Streamable HTTP SSE: collect `data:` blocks per SSE event and return the last JSON-RPC reply.
    let mut last_rpc: Option<Value> = None;
    let mut data_lines: Vec<&str> = Vec::new();
    for line in body.lines().chain(std::iter::once("")) {
        if let Some(rest) = line.strip_prefix("data:") {
            data_lines.push(rest.trim_start());
        } else if line.trim().is_empty() && !data_lines.is_empty() {
            let chunk = data_lines.join("\n");
            data_lines.clear();
            if let Ok(val) = serde_json::from_str::<Value>(&chunk)
                && (val.get("result").is_some() || val.get("error").is_some())
            {
                last_rpc = Some(val);
            }
        }
    }
    last_rpc.ok_or_else(|| {
        ConnectorHttpError::Upstream("MCP SSE stream contained no JSON-RPC response.".to_owned())
    })
}

fn read_string_arg(args: &Value, key: &str) -> Result<String, ConnectorHttpError> {
    let val = args
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            ConnectorHttpError::InvalidArgument(format!(
                "Missing required string argument \"{key}\"."
            ))
        })?;
    Ok(val.to_owned())
}

fn read_optional_string_arg(args: &Value, key: &str) -> Option<String> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

/// An OAuth `expires_in` (seconds) as whole milliseconds, rounded to nearest.
#[expect(
    clippy::cast_possible_truncation,
    reason = "float-to-int `as` saturates and maps NaN to 0, so a hostile `expires_in` cannot wrap"
)]
fn seconds_to_ms(seconds: f64) -> i64 {
    (seconds * 1000.0).round() as i64
}

fn read_number_arg(args: &Value, key: &str) -> Result<i64, ConnectorHttpError> {
    let val = args.get(key).ok_or_else(|| {
        ConnectorHttpError::InvalidArgument(format!("Missing required numeric argument \"{key}\"."))
    })?;
    if let Some(i) = val.as_i64() {
        return Ok(i);
    }
    if let Some(f) = val.as_f64().filter(|f| f.is_finite()) {
        #[expect(
            clippy::cast_possible_truncation,
            reason = "float-to-int `as` truncates toward zero and saturates, the documented coercion for numeric arguments"
        )]
        let whole = f as i64;
        return Ok(whole);
    }
    Err(ConnectorHttpError::InvalidArgument(format!(
        "Missing required numeric argument \"{key}\"."
    )))
}

fn encode_path_segment(raw: &str) -> String {
    url::form_urlencoded::byte_serialize(raw.as_bytes()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pkce_verifier_never_renders_in_debug() {
        assert!(
            format!("{:?}", generate_pkce_pair().unwrap()).contains("code_verifier: [REDACTED]")
        );
    }

    #[test]
    fn pkce_and_oauth_state_fail_when_the_random_generator_fails() {
        assert!(matches!(
            pkce_pair_from(|_| Err(Unspecified)),
            Err(VaultError::Crypto)
        ));
        assert!(matches!(
            oauth_state_from(|_| Err(Unspecified)),
            Err(VaultError::Crypto)
        ));
    }
}
