//! The authorization server of a [`FakeService`](super::FakeService): metadata, registration, the
//! exchange of codes, refresh and revocation. The owner's browser is [`FakeService::allow`](super::FakeService::allow).

use std::collections::{BTreeMap, BTreeSet};

use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sigo_types::id::OAuthClientId;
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
    rotates: bool,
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
            rotates: true,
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

    /// A refresh brings no new refresh token: the old one stays good.
    pub fn without_rotation(mut self) -> Self {
        self.rotates = false;
        self
    }
}

/// How an endpoint of the authorization server fails.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FakeOutage {
    /// The connection closes without an answer, and nothing happens.
    Unreachable,
    /// `503`, and nothing happens.
    Unavailable,
    /// The request is carried out, and the connection closes before the answer.
    LostAnswer,
    /// The connection stays open without an answer, and nothing happens.
    Hanging,
    /// The request is carried out, and the connection stays open without an answer.
    HangingAnswer,
}

impl FakeOutage {
    /// Runs `carry_out` when this outage lets the service get that far.
    fn of(outage: Option<Self>, carry_out: impl FnOnce() -> HttpReply) -> HttpReply {
        match outage {
            None => carry_out(),
            Some(Self::Unreachable) => HttpReply::Closed,
            Some(Self::Hanging) => HttpReply::Hanging,
            Some(Self::Unavailable) => HttpReply::error("503 Service Unavailable", "unavailable"),
            Some(Self::LostAnswer) => {
                carry_out();
                HttpReply::Closed
            }
            Some(Self::HangingAnswer) => {
                carry_out();
                HttpReply::Hanging
            }
        }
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
    client_id: OAuthClientId,
    redirect_uri: String,
    challenge: String,
    resource: String,
}

/// A sign-in that can be refreshed.
struct LiveSignIn {
    client_id: OAuthClientId,
    access_token: String,
}

pub(super) struct AuthorizationServer {
    origin: String,
    pub(super) offer: FakeSignIn,
    /// Client id to secret, the empty string for a client without one.
    clients: BTreeMap<String, String>,
    codes: BTreeMap<String, IssuedCode>,
    /// By refresh token.
    sign_ins: BTreeMap<String, LiveSignIn>,
    pub(super) token_outage: Option<FakeOutage>,
    pub(super) revocation_outage: Option<FakeOutage>,
    pub(super) revocations: Vec<BTreeMap<String, String>>,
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
            sign_ins: BTreeMap::new(),
            token_outage: None,
            revocation_outage: None,
            revocations: Vec::new(),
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

    pub(super) fn end_sign_ins(&mut self) {
        self.sign_ins.clear();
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
        assert!(matches!(of("scope").as_str(), "read write" | "read"));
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
                client_id: client_id.parse().expect("a valid client id"),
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
            ("POST", "/token") => {
                self.token_requests.push(form_of(request));
                FakeOutage::of(self.token_outage, || self.issue_tokens(request, tokens))
            }
            ("POST", "/revoke") => {
                self.revocations.push(form_of(request));
                FakeOutage::of(self.revocation_outage, || self.revoke(request, tokens))
            }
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
        HttpReply::with("201 Created", &client)
    }

    /// The form of a request, and the client that sent it when the server knows that client.
    fn authenticate(
        &self,
        request: &HttpRequest,
    ) -> (BTreeMap<String, String>, Option<OAuthClientId>) {
        let form = form_of(request);
        let (client_id, secret) = request
            .header("authorization")
            .and_then(|value| STANDARD.decode(value.strip_prefix("Basic ")?).ok())
            .and_then(|pair| {
                let pair = String::from_utf8(pair).ok()?;
                let (id, secret) = pair.split_once(':')?;
                Some((id.to_owned(), secret.to_owned()))
            })
            .unwrap_or_else(|| (field(&form, "client_id").to_owned(), String::new()));
        let known = self.clients.get(&client_id) == Some(&secret)
            || self.offer.client_documents.contains(&client_id);
        (form, client_id.parse().ok().filter(|_| known))
    }

    fn issue_tokens(&mut self, request: &HttpRequest, tokens: &mut BTreeSet<String>) -> HttpReply {
        let (form, client_id) = self.authenticate(request);
        let Some(client_id) = client_id else {
            return HttpReply::error("401 Unauthorized", "invalid_client");
        };
        match field(&form, "grant_type") {
            "authorization_code" => self.exchange(&form, client_id, tokens),
            "refresh_token" => self.refresh(&form, client_id, tokens),
            _ => HttpReply::error("400 Bad Request", "unsupported_grant_type"),
        }
    }

    fn exchange(
        &mut self,
        form: &BTreeMap<String, String>,
        client_id: OAuthClientId,
        tokens: &mut BTreeSet<String>,
    ) -> HttpReply {
        let of = |name: &str| field(form, name);
        let Some(code) = self.codes.remove(of("code")) else {
            return HttpReply::error("400 Bad Request", "invalid_grant");
        };
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(of("code_verifier").as_bytes()));
        if code.client_id != client_id
            || code.challenge != challenge
            || code.redirect_uri != of("redirect_uri")
            || code.resource != of("resource")
            || code.resource != format!("{}/mcp", self.origin)
        {
            return HttpReply::error("400 Bad Request", "invalid_grant");
        }
        self.sign_in(client_id, None, tokens)
    }

    /// Issues new tokens and ends the access token from before, as GitHub does.
    fn refresh(
        &mut self,
        form: &BTreeMap<String, String>,
        client_id: OAuthClientId,
        tokens: &mut BTreeSet<String>,
    ) -> HttpReply {
        let refresh_token = field(form, "refresh_token");
        let known = self
            .sign_ins
            .get(refresh_token)
            .is_some_and(|live| live.client_id == client_id);
        if !known || field(form, "resource") != format!("{}/mcp", self.origin) {
            return HttpReply::error("400 Bad Request", "invalid_grant");
        }
        self.end(refresh_token, tokens);
        self.issued += 1;
        let kept = (!self.offer.rotates).then(|| refresh_token.to_owned());
        self.sign_in(client_id, kept, tokens)
    }

    /// Issues an access token, with a new refresh token unless `kept` stays good.
    fn sign_in(
        &mut self,
        client_id: OAuthClientId,
        kept: Option<String>,
        tokens: &mut BTreeSet<String>,
    ) -> HttpReply {
        let access_token = format!("access-token-{}", self.issued);
        tokens.insert(access_token.clone());
        let mut reply = json!({
            "access_token": access_token,
            "token_type": "bearer",
            "expires_in": 3600,
            "scope": "read write",
        });
        let refresh_token = kept.unwrap_or_else(|| {
            let new = format!("refresh-token-{}", self.issued);
            reply["refresh_token"] = json!(new);
            new
        });
        self.sign_ins.insert(
            refresh_token,
            LiveSignIn {
                client_id,
                access_token,
            },
        );
        HttpReply::ok(&reply)
    }

    fn end(&mut self, refresh_token: &str, tokens: &mut BTreeSet<String>) {
        if let Some(live) = self.sign_ins.remove(refresh_token) {
            tokens.remove(&live.access_token);
        }
    }

    /// RFC 7009: a token that the server does not know is no error.
    fn revoke(&mut self, request: &HttpRequest, tokens: &mut BTreeSet<String>) -> HttpReply {
        let (form, client_id) = self.authenticate(request);
        if client_id.is_none() {
            return HttpReply::error("401 Unauthorized", "invalid_client");
        }
        let token = field(&form, "token");
        self.end(token, tokens);
        tokens.remove(token);
        HttpReply::ok(&json!({}))
    }
}

fn form_of(request: &HttpRequest) -> BTreeMap<String, String> {
    url::form_urlencoded::parse(&request.body)
        .into_owned()
        .collect()
}

fn field<'a>(form: &'a BTreeMap<String, String>, name: &str) -> &'a str {
    form.get(name).map(String::as_str).unwrap_or_default()
}
