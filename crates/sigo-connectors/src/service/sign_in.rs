//! Signing in to a remote server in the owner's browser (ADR-0110). The browser comes back to the
//! account service, which keeps nothing and hands the answer to the app that started the sign-in.

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use url::Url;

use super::add_server::{AddError, host_of};
use super::{
    CatalogEntry, Connected, ConnectorsError, ConnectorsServiceState, PendingSignIn, SignInRequest,
    SignInTarget, StoredConnectionSecret, invalid_request,
};
use crate::config::AccountService;
use crate::conversion::id;
use crate::oauth::{
    Authorization, IssuedTokens, OAuthClient, OAuthError, OAuthSession, SignInOffer, discover,
    error_code, exchange_code, generate_secret, register,
};

/// Time to sign in on the page of the service, a second factor included.
const SIGN_IN_TTL_MS: i64 = 10 * 60 * 1000;

/// Callback of the account service: `OAUTH_CALLBACK_PATH` in `contexts/cloud-environments`.
const CALLBACK_PATH: &str = "/oauth/callback";
/// Client ID metadata document of the account service: `OAUTH_CLIENT_METADATA_PATH` there.
const CLIENT_DOCUMENT_PATH: &str = "/oauth/client.json";

pub(crate) struct StartOAuth {
    pub request: SignInRequest,
    /// Address of the app that starts the sign-in, as it wrote it.
    pub return_to: String,
}

/// A page of a service for the owner to open.
pub(crate) struct OAuthStart {
    pub state: String,
    pub authorize_url: String,
    pub redirect_uri: String,
    pub expires_at: i64,
}

/// What the browser brought back: a code, or why there is none.
pub(crate) struct FinishedPage {
    pub state: String,
    pub code: String,
    pub error: Option<String>,
    pub issuer: Option<String>,
}

/// The client of one sign-in, and the saved registration it comes from.
struct NamedClient {
    client: OAuthClient,
    registration: Option<String>,
}

/// What the owner signs in to.
#[derive(Clone, Copy)]
pub(super) enum Service<'a> {
    Catalog(&'a CatalogEntry),
    /// A server that is added by its address. Nobody has read its own name yet.
    Server {
        host: &'a str,
    },
}

impl Service<'_> {
    fn name(&self) -> &str {
        match self {
            Self::Catalog(entry) => entry.name,
            Self::Server { host } => host,
        }
    }
}

pub(super) fn parse_return_address(return_to: &str) -> Result<&str, ConnectorsError> {
    // The account service decides which addresses are Sigo's.
    if return_to.len() > 1024 || Url::parse(return_to).is_err() {
        return Err(invalid_request("Invalid returnTo."));
    }
    Ok(return_to)
}

impl ConnectorsServiceState {
    pub(crate) async fn start_oauth(&self, req: StartOAuth) -> Result<OAuthStart, ConnectorsError> {
        let StartOAuth { request, return_to } = req;
        let request = self.prepare_sign_in(request).await?;
        let entry = self.require_catalog_entry(&request.connector_id)?;
        let return_to = parse_return_address(&return_to)?;
        let named = Service::Catalog(entry);
        if !entry.signs_in() {
            return Err(cannot_sign_in(named));
        }
        if let Some(ref connection_id) = request.reconnect {
            self.require_connection_of(entry, connection_id).await?;
        }

        let offer = discover(&self.http, &entry.server_url)
            .await
            .map_err(|error| begin_failed(named, error))?;
        self.begin_sign_in(named, offer, SignInTarget::Catalog(request), return_to)
            .await
    }

    /// Prepares the page of `offer` and remembers what the sign-in is for until the browser comes
    /// back.
    pub(super) async fn begin_sign_in(
        &self,
        named: Service<'_>,
        offer: SignInOffer,
        target: SignInTarget,
        return_to: &str,
    ) -> Result<OAuthStart, ConnectorsError> {
        let service = self.account_service.current().await;
        let redirect_uri = format!("{}{CALLBACK_PATH}", service.origin);
        let NamedClient {
            client,
            registration,
        } = self
            .name_client(named, &offer, &service, &redirect_uri)
            .await?;

        // The account service keeps nothing, so the state itself says which app to go back to.
        let state = format!(
            "{}.{}",
            generate_secret()?,
            URL_SAFE_NO_PAD.encode(return_to)
        );
        let (authorization, authorize_url) =
            Authorization::begin(offer, client, redirect_uri.clone(), &state)
                .map_err(|error| begin_failed(named, error))?;
        let now_ms = self.clock.now().0;
        let expires_at = now_ms.saturating_add(SIGN_IN_TTL_MS);
        let pending = PendingSignIn {
            target,
            authorization,
            expires_at,
        };
        self.store
            .save_pending_sign_in(&state, &pending, registration, now_ms)
            .await?;
        Ok(OAuthStart {
            state,
            authorize_url,
            redirect_uri,
            expires_at,
        })
    }

    /// Names Sigo to an authorization server: by the metadata document of Sigo's own account service
    /// where the server reads one, and by registering once everywhere else.
    async fn name_client(
        &self,
        named: Service<'_>,
        offer: &SignInOffer,
        service: &AccountService,
        redirect_uri: &str,
    ) -> Result<NamedClient, ConnectorsError> {
        if service.official && offer.server.client_id_metadata_document_supported {
            let client_id = id(
                &format!("{}{CLIENT_DOCUMENT_PATH}", service.origin),
                "The address of the account service is too long.",
            )?;
            return Ok(NamedClient {
                client: OAuthClient::named_by(client_id),
                registration: None,
            });
        }
        let now_ms = self.clock.now().0;
        let issuer = &offer.server.issuer;
        let saved = self
            .store
            .oauth_client(issuer, redirect_uri, now_ms)
            .await?;
        let saved = if let Some(saved) = saved {
            saved
        } else {
            let registered = register(&self.http, &offer.server, redirect_uri)
                .await
                .map_err(|error| begin_failed(named, error))?;
            self.store
                .save_oauth_client(issuer, redirect_uri, registered, now_ms)
                .await?
        };
        Ok(NamedClient {
            client: saved.client,
            registration: Some(saved.id),
        })
    }

    pub(crate) async fn complete_oauth(
        &self,
        req: FinishedPage,
    ) -> Result<Connected, ConnectorsError> {
        let pending = self
            .store
            .take_pending_sign_in(&req.state)
            .await?
            .ok_or_else(|| {
                invalid_state(
                    "This sign-in has ended. Nothing was changed. Start it again from Connectors.",
                )
            })?;
        let PendingSignIn {
            target,
            authorization,
            expires_at,
        } = pending;
        let name = match &target {
            SignInTarget::Catalog(request) => self
                .require_catalog_entry(&request.connector_id)?
                .name
                .to_owned(),
            SignInTarget::Server(server) => Url::parse(&server.server_url)
                .map(|address| host_of(&address).to_owned())
                .map_err(ConnectorsError::StoredAddress)?,
        };
        if self.clock.now().0 >= expires_at {
            return Err(invalid_state(format!(
                "The sign-in to {name} took too long. Nothing was changed. Try again."
            )));
        }
        // An answer that another server gave says nothing about this sign-in.
        if !authorization.answered_by(req.issuer.as_deref()) {
            return Err(sign_in_failed(format!(
                "The answer did not come from {name}. Nothing was changed. Try again."
            )));
        }
        match req.error.as_deref() {
            None if !req.code.is_empty() => {}
            Some("access_denied") => {
                return Err(sign_in_failed(
                    "The sign-in was cancelled. Nothing was changed. Try again when you are ready."
                        .to_owned(),
                ));
            }
            other => {
                return Err(sign_in_failed(format!(
                    "{name} did not finish the sign-in ({}). Nothing was changed. Try again.",
                    error_code(other.unwrap_or("no_code"))
                )));
            }
        }

        let tokens = match exchange_code(&self.http, &authorization, &req.code).await {
            Ok(tokens) => tokens,
            Err(error) => {
                if error.is_unknown_client() {
                    let _ = self.store.forget_oauth_client(&authorization.issuer).await;
                }
                let message = format!(
                    "{name} did not finish the sign-in. {error} Nothing was changed. Try again."
                );
                return Err(sign_in_failed_by(message, error));
            }
        };
        let Authorization {
            session, scopes, ..
        } = authorization;
        self.save_issued_tokens(&name, target, session, tokens, scopes)
            .await
    }

    /// Saves the connection that the tokens of a finished sign-in make or repair.
    pub(super) async fn save_issued_tokens(
        &self,
        name: &str,
        target: SignInTarget,
        session: OAuthSession,
        tokens: IssuedTokens,
        asked_scopes: Vec<String>,
    ) -> Result<Connected, ConnectorsError> {
        let scopes = tokens.scopes.unwrap_or(asked_scopes);
        let now_ms = self.clock.now().0;
        let secret = StoredConnectionSecret {
            access_token: Some(tokens.access_token),
            refresh_token: tokens.refresh_token,
            token_type: tokens.token_type,
            expires_at: tokens
                .expires_in_ms
                .map(|lasts| now_ms.saturating_add(lasts)),
            bearer_token: None,
            oauth: Some(session),
        };
        let no_tools = || {
            sign_in_failed(format!(
                "{name} signed you in, but did not list its tools. Nothing was changed. Try again."
            ))
        };
        match target {
            SignInTarget::Catalog(request) => {
                let entry = self.require_catalog_entry(&request.connector_id)?;
                self.save_sign_in(entry, request, secret, scopes)
                    .await
                    .map_err(|error| match error {
                        ConnectorsError::Http(error) if !error.is_local() => no_tools(),
                        error => error,
                    })
            }
            SignInTarget::Server(server) => self
                .save_server(server, Some(secret), scopes)
                .await
                .map_err(|error| match error {
                    AddError::Refused => no_tools(),
                    AddError::Other(error) => error,
                }),
        }
    }
}

pub(super) fn invalid_state(message: impl Into<String>) -> ConnectorsError {
    ConnectorsError::InvalidOAuthState(message.into())
}

pub(super) fn sign_in_failed(message: String) -> ConnectorsError {
    ConnectorsError::SignInFailed {
        message,
        source: None,
    }
}

pub(super) fn sign_in_failed_by(message: String, error: OAuthError) -> ConnectorsError {
    ConnectorsError::SignInFailed {
        message,
        source: Some(error),
    }
}

pub(super) fn cannot_sign_in(service: Service<'_>) -> ConnectorsError {
    let Service::Catalog(entry) = service else {
        return ConnectorsError::TokenRequired;
    };
    let instead = if entry.accepts_token() {
        " Paste an API token instead."
    } else {
        ""
    };
    ConnectorsError::Unsupported(format!(
        "Sigo cannot sign in to {} this way.{instead}",
        entry.name
    ))
}

/// Why no page was opened, with the next step.
pub(super) fn begin_failed(service: Service<'_>, error: OAuthError) -> ConnectorsError {
    let name = service.name();
    let message = match &error {
        OAuthError::NotNeeded | OAuthError::Unsupported(_) => return cannot_sign_in(service),
        OAuthError::Refused(_) => {
            let next = match service {
                Service::Catalog(_) => "Try again.",
                Service::Server { .. } => "Try again, or paste a token.",
            };
            format!("{name} did not start the sign-in. {error} {next}")
        }
        OAuthError::Http(cause) if cause.is_local() => {
            format!("{name} did not start the sign-in. {error}")
        }
        OAuthError::Http(_) => {
            return ConnectorsError::SignInUnreachable {
                service: name.to_owned(),
                source: error,
            };
        }
    };
    sign_in_failed_by(message, error)
}
