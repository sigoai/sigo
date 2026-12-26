//! The authorization server of a [`FakeService`](super::FakeService): metadata, registration and the
//! exchange of codes. The owner's browser is [`FakeService::allow`](super::FakeService::allow).

use std::collections::{BTreeMap, BTreeSet};

use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use url::Url;

use super::{HttpReply, HttpRequest};

/// How a [`FakeService`](super::FakeService) lets the owner sign in.
#[derive(Debug, Clone)]
#[expect(
    clippy::struct_excessive_bools,
    reason = "each is one way in which real servers differ, in any combination"
)]
pub struct FakeSignIn {
    client_documents: BTreeSet<String>,
    registers: bool,
    client_secrets: bool,
    s256: bool,
    metadata: bool,
}

impl FakeSignIn {
    /// A server where every client registers itself, without a secret.
    pub fn registering() -> Self {
        Self {
            client_documents: BTreeSet::new(),
            registers: true,
            client_secrets: false,
            s256: true,
            metadata: true,
        }
    }

    /// Also takes the client that this metadata document names.
    pub fn reading_client_document(mut self, address: &str) -> Self {
        self.client_documents.insert(address.to_owned());
        self
    }

    /// Issues a secret to every client that registers, and takes no client without one.
    pub fn with_client_secrets(mut self) -> Self {
        self.client_secrets = true;
        self
    }

    /// Takes no new client.
    pub fn without_registration(mut self) -> Self {
        self.registers = false;
        self
    }

    /// Does not say that it checks PKCE with S256.
    pub fn without_s256(mut self) -> Self {
        self.s256 = false;
        self
    }

    /// Asks for a token and does not say where to get one.
    pub fn without_metadata(mut self) -> Self {
        self.metadata = false;
        self
    }
}

/// What the browser brings back to the callback of the account service.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FakeReturn {
    pub state: String,
    pub code: String,
    pub issuer: String,
}

/// A code that was issued and not exchanged yet.
struct IssuedCode {
    client_id: String,
    redirect_uri: String,
    challenge: String,
    resource: String,
}

pub(super) struct AuthorizationServer {
    origin: String,
    pub(super) offer: FakeSignIn,
    /// Client id to secret, the empty string for a client without one.
    clients: BTreeMap<String, String>,
    codes: BTreeMap<String, IssuedCode>,
    pub(super) registrations: Vec<Value>,
    pub(super) token_requests: Vec<BTreeMap<String, String>>,
    issued: usize,
}

impl AuthorizationServer {
    pub(super) fn new(origin: String, offer: FakeSignIn) -> Self {
        Self {
            origin,
            offer,
            clients: BTreeMap::new(),
            codes: BTreeMap::new(),
            registrations: Vec::new(),
            token_requests: Vec::new(),
            issued: 0,
        }
    }

    pub(super) fn challenge(&self) -> String {
        if !self.offer.metadata {
            return "Bearer realm=\"fake\"".to_owned();
        }
        format!(
            "Bearer realm=\"fake, with a comma\", resource_metadata=\"{}/.well-known/oauth-protected-resource/mcp\", scope=\"read write\"",
            self.origin
        )
    }

    pub(super) fn forget_clients(&mut self) {
        self.clients.clear();
    }

    /// The owner allows the client on the page at `authorize_url`.
    pub(super) fn allow(&mut self, authorize_url: &str) -> FakeReturn {
        let url = Url::parse(authorize_url).expect("an authorization URL");
        assert_eq!(url.path(), "/authorize");
        let query: BTreeMap<String, String> = url.query_pairs().into_owned().collect();
        let of = |name: &str| {
            query
                .get(name)
                .unwrap_or_else(|| panic!("the authorization request has no {name}"))
                .clone()
        };
        assert_eq!(of("response_type"), "code");
        assert_eq!(of("code_challenge_method"), "S256");
        assert_eq!(of("scope"), "read write");
        let client_id = of("client_id");
        assert!(
            self.clients.contains_key(&client_id)
                || self.offer.client_documents.contains(&client_id),
            "unknown client {client_id}"
        );
        self.issued += 1;
        let code = format!("code-{}", self.issued);
        self.codes.insert(
            code.clone(),
            IssuedCode {
                client_id,
                redirect_uri: of("redirect_uri"),
                challenge: of("code_challenge"),
                resource: of("resource"),
            },
        );
        FakeReturn {
            state: of("state"),
            code,
            issuer: self.origin.clone(),
        }
    }

    /// Answers everything but the MCP endpoint. A token that is issued goes into `tokens`.
    pub(super) fn answer(
        &mut self,
        request: &HttpRequest,
        tokens: &mut BTreeSet<String>,
    ) -> HttpReply {
        match (request.method.as_str(), request.path.as_str()) {
            ("GET", "/.well-known/oauth-protected-resource/mcp") if self.offer.metadata => {
                HttpReply::ok(&json!({
                    "resource": format!("{}/mcp", self.origin),
                    "authorization_servers": [self.origin],
                    "scopes_supported": ["read"],
                }))
            }
            ("GET", "/.well-known/oauth-authorization-server") if self.offer.metadata => {
                HttpReply::ok(&self.metadata())
            }
            ("POST", "/register") if self.offer.registers => self.register(&request.body),
            ("POST", "/token") => self.exchange(request, tokens),
            _ => HttpReply::error("404 Not Found", "not_found"),
        }
    }

    fn metadata(&self) -> Value {
        let at = |path: &str| format!("{}{path}", self.origin);
        let mut metadata = json!({
            "issuer": self.origin,
            "authorization_endpoint": at("/authorize"),
            "token_endpoint": at("/token"),
            "revocation_endpoint": at("/revoke"),
            "response_types_supported": ["code"],
            "authorization_response_iss_parameter_supported": true,
            "client_id_metadata_document_supported": !self.offer.client_documents.is_empty(),
            "token_endpoint_auth_methods_supported":
                if self.offer.client_secrets { json!(["client_secret_basic"]) } else { json!(["none"]) },
        });
        if self.offer.registers {
            metadata["registration_endpoint"] = json!(at("/register"));
        }
        if self.offer.s256 {
            metadata["code_challenge_methods_supported"] = json!(["S256"]);
        }
        metadata
    }

    fn register(&mut self, body: &[u8]) -> HttpReply {
        let mut client: Value = serde_json::from_slice(body).unwrap_or_default();
        self.registrations.push(client.clone());
        let id = format!("client-{}", self.registrations.len());
        let mut secret = String::new();
        client["client_id"] = json!(id);
        if self.offer.client_secrets {
            secret = format!("client-secret-{}", self.registrations.len());
            client["client_secret"] = json!(secret);
            client["client_secret_expires_at"] = json!(0);
        }
        self.clients.insert(id, secret);
        HttpReply {
            status: "201 Created",
            ..HttpReply::ok(&client)
        }
    }

    fn exchange(&mut self, request: &HttpRequest, tokens: &mut BTreeSet<String>) -> HttpReply {
        let form: BTreeMap<String, String> = url::form_urlencoded::parse(&request.body)
            .into_owned()
            .collect();
        self.token_requests.push(form.clone());
        let of = |name: &str| form.get(name).map(String::as_str).unwrap_or_default();
        let (client_id, secret) = request
            .header("authorization")
            .and_then(|value| STANDARD.decode(value.strip_prefix("Basic ")?).ok())
            .and_then(|pair| {
                let pair = String::from_utf8(pair).ok()?;
                let (id, secret) = pair.split_once(':')?;
                Some((id.to_owned(), secret.to_owned()))
            })
            .unwrap_or_else(|| (of("client_id").to_owned(), String::new()));
        if self.clients.get(&client_id).map(String::as_str) != Some(secret.as_str())
            && !self.offer.client_documents.contains(&client_id)
        {
            return HttpReply::error("401 Unauthorized", "invalid_client");
        }
        let Some(code) = self.codes.remove(of("code")) else {
            return HttpReply::error("400 Bad Request", "invalid_grant");
        };
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(of("code_verifier").as_bytes()));
        if of("grant_type") != "authorization_code"
            || code.client_id != client_id
            || code.challenge != challenge
            || code.redirect_uri != of("redirect_uri")
            || code.resource != of("resource")
            || code.resource != format!("{}/mcp", self.origin)
        {
            return HttpReply::error("400 Bad Request", "invalid_grant");
        }
        let token = format!("access-token-{}", self.issued);
        tokens.insert(token.clone());
        HttpReply::ok(&json!({
            "access_token": token,
            "refresh_token": format!("refresh-token-{}", self.issued),
            "token_type": "bearer",
            "expires_in": 3600,
            "scope": "read write",
        }))
    }
}
