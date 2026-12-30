//! Adding a server by its address (ADR-0110): the Host daemon finds out how it signs in, saves it
//! `unreviewed`, and says what to do next when it cannot.

use sigo_types::id::BotId;
use url::Url;

use super::sign_in::{OAuthStart, Service, begin_failed, parse_return_address};
use super::{
    AddedServer, Connected, ConnectorHttpError, ConnectorsError, ConnectorsServiceState,
    GrantLevel, McpListing, SecretString, ServerToAdd, SignInGrant, SignInTarget,
    StoredConnectionSecret,
};
use crate::http::ServerProbe;
use crate::oauth::{OAuthError, discover, discover_unasked};

/// Longest name kept from a server.
const MAX_NAME_CHARS: usize = 80;
/// The owner reads every tool in the review, so a longer list is no use.
const MAX_TOOL_TEXT_BYTES: usize = 2 * 1024 * 1024;

pub(crate) struct AddMcpServer {
    pub address: Url,
    /// The Bot that may use the server once it is reviewed.
    pub bot_id: Option<BotId>,
    pub sign_in: ServerSignIn,
}

/// How the owner says that a server signs in.
pub(crate) enum ServerSignIn {
    /// Sigo asks the server. `return_to` is the address of the app, as in a sign-in to the catalog.
    Discover {
        return_to: String,
    },
    /// The token as the owner pasted it.
    Token(SecretString),
    None,
}

pub(crate) enum ServerOutcome {
    Added(Box<Connected>),
    /// The owner signs in on this page first.
    SignIn(OAuthStart),
}

impl ConnectorsServiceState {
    pub(crate) async fn add_mcp_server(
        &self,
        req: AddMcpServer,
    ) -> Result<ServerOutcome, ConnectorsError> {
        let AddMcpServer {
            address,
            bot_id,
            sign_in,
        } = req;
        let server = ServerToAdd {
            server_url: address.to_string(),
            bot_id,
        };
        self.require_place_for(&server.server_url).await?;

        match sign_in {
            ServerSignIn::Token(pasted) => {
                let token = parse_token(pasted.expose_secret())?;
                let refused = token_refused(&address);
                match self.probe(&address, Some(token.expose_secret())).await? {
                    Door::Open => {
                        let secret = StoredConnectionSecret {
                            bearer_token: Some(token),
                            ..Default::default()
                        };
                        self.add(server, Some(secret), refused).await
                    }
                    Door::AsksForSignIn | Door::Closed => Err(refused),
                }
            }
            ServerSignIn::None => {
                let refused = ConnectorsError::SignInRequired;
                match self.probe(&address, None).await? {
                    Door::Open => self.add(server, None, refused).await,
                    Door::AsksForSignIn | Door::Closed => Err(refused),
                }
            }
            ServerSignIn::Discover { return_to } => {
                let return_to = parse_return_address(&return_to)?;
                match self.probe(&address, None).await? {
                    Door::Closed => Err(ConnectorsError::TokenRequired),
                    Door::Open | Door::AsksForSignIn => {
                        self.add_as_it_says(server, &address, return_to).await
                    }
                }
            }
        }
    }

    /// Starts the sign-in that the server asks for, or adds it when it asks for none.
    async fn add_as_it_says(
        &self,
        server: ServerToAdd,
        address: &Url,
        return_to: &str,
    ) -> Result<ServerOutcome, ConnectorsError> {
        let url = server.server_url.clone();
        let offer = match discover(&self.http, &url).await {
            Err(OAuthError::NotNeeded) => {
                if !self.store.was_refused_by(&url).await? {
                    return self.add(server, None, ConnectorsError::TokenRequired).await;
                }
                // It asks only for some of its tools, and one of them ended the connection.
                discover_unasked(&self.http, &url).await
            }
            found => found,
        };
        let named = Service::Server {
            host: host_of(address),
        };
        let offer = offer.map_err(|error| begin_failed(named, error))?;
        let started = self
            .begin_sign_in(named, offer, SignInTarget::Server(server), return_to)
            .await?;
        Ok(ServerOutcome::SignIn(started))
    }

    /// Adds a server that let the caller in. `refused` answers when it does not after all.
    async fn add(
        &self,
        server: ServerToAdd,
        secret: Option<StoredConnectionSecret>,
        refused: ConnectorsError,
    ) -> Result<ServerOutcome, ConnectorsError> {
        match self.save_server(server, secret, Vec::new()).await {
            Ok(connected) => Ok(ServerOutcome::Added(Box::new(connected))),
            Err(AddError::Refused) => Err(refused),
            Err(AddError::Other(error)) => Err(error),
        }
    }

    /// Lists the tools of a server and saves it for the review. The list also proves the credential.
    pub(super) async fn save_server(
        &self,
        server: ServerToAdd,
        secret: Option<StoredConnectionSecret>,
        scopes: Vec<String>,
    ) -> Result<Connected, AddError> {
        let ServerToAdd { server_url, bot_id } = server;
        let address = Url::parse(&server_url).map_err(ConnectorsError::StoredAddress)?;
        let token = secret.as_ref().and_then(StoredConnectionSecret::token);
        let McpListing {
            server_name, tools, ..
        } = self
            .http
            .list_tools(&server_url, token.map(SecretString::expose_secret))
            .await
            .map_err(|error| match error {
                ConnectorHttpError::AuthFailed { .. } => AddError::Refused,
                _ => AddError::Other(unreachable(
                    "The server answers, but did not list its tools. Try again, or ask the people who run it.",
                )),
            })?;
        if tools.is_empty() {
            return Err(AddError::Other(ConnectorsError::NotMcpServer(
                "The server has no tools, so there is nothing for a Bot to use. Check the address.",
            )));
        }
        let text: usize = tools
            .iter()
            .map(|tool| tool.description.len() + tool.input_schema.to_string().len())
            .sum();
        if text > MAX_TOOL_TEXT_BYTES {
            return Err(AddError::Other(ConnectorsError::Unsupported(
                "The server describes its tools in more text than you could review. Ask the people who run it for an address with fewer tools.".to_owned(),
            )));
        }

        let server = AddedServer {
            server_url,
            name: shown_name(&server_name).unwrap_or_else(|| host_of(&address).to_owned()),
            scopes,
            secret,
            tools,
            now_ms: self.clock.now().0,
        };
        let grant = bot_id.map(|bot_id| SignInGrant {
            bot_id,
            level: None,
            default_level: GrantLevel::Write,
            from_proposal: false,
        });
        let plan = self.plan.added_servers().await;
        let places = plan.as_ref().map(|plan| plan.servers);
        let saved = self
            .store
            .save_added_server(server, places, grant)
            .await
            .map_err(ConnectorsError::from)?
            .ok_or_else(|| {
                plan.map_or(
                    ConnectorsError::Internal("no plan"),
                    ConnectorsError::LimitExceeded,
                )
            })?;
        self.notify_changed();
        Ok(saved)
    }

    /// Says that the plan has no place before the owner signs in for nothing.
    async fn require_place_for(&self, server_url: &str) -> Result<(), ConnectorsError> {
        let Some(plan) = self.plan.added_servers().await else {
            return Ok(());
        };
        let taken = self.store.count_added_servers().await? >= plan.servers;
        if taken && !self.store.has_added_server(server_url).await? {
            return Err(ConnectorsError::LimitExceeded(plan));
        }
        Ok(())
    }

    async fn probe(&self, address: &Url, token: Option<&str>) -> Result<Door, ConnectorsError> {
        match self.http.probe(address, token).await {
            ServerProbe::Answers => Ok(Door::Open),
            ServerProbe::AsksForSignIn => Ok(Door::AsksForSignIn),
            ServerProbe::Forbids => Ok(Door::Closed),
            ServerProbe::NotMcp { web_page: true } => Err(ConnectorsError::NotMcpServer(
                "This is a web page, not an MCP server. Its address often ends in /mcp.",
            )),
            ServerProbe::NotMcp { web_page: false } => Err(ConnectorsError::NotMcpServer(
                "What answers at this address is not an MCP server. Its address often ends in /mcp.",
            )),
            ServerProbe::Fails(status) => Err(unreachable(format!(
                "The server is out of order (HTTP {status}). Try again later, or ask the people who run it."
            ))),
            ServerProbe::Unreachable => Err(unreachable(
                "Nothing answers at this address. Check the spelling, and that this computer can reach it.",
            )),
        }
    }
}

/// Whether an MCP server lets a caller in.
enum Door {
    Open,
    AsksForSignIn,
    /// Closed without a word about a sign-in.
    Closed,
}

pub(super) enum AddError {
    /// The server did not take the caller when it was asked for its tools.
    Refused,
    Other(ConnectorsError),
}

impl From<ConnectorsError> for AddError {
    fn from(error: ConnectorsError) -> Self {
        Self::Other(error)
    }
}

pub(super) fn host_of(address: &Url) -> &str {
    address.host_str().unwrap_or("the server")
}

/// The name a server gives itself, on one line. The owner reads it in the review.
fn shown_name(raw: &str) -> Option<String> {
    let line = raw
        .split(|c: char| c.is_whitespace() || c.is_control())
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let name: String = line.chars().take(MAX_NAME_CHARS).collect();
    (!name.is_empty()).then_some(name)
}

/// The token as the owner pasted it, which may be the whole value of the header.
fn parse_token(pasted: &str) -> Result<SecretString, ConnectorsError> {
    let token = pasted.trim();
    let token = token.strip_prefix("Bearer ").unwrap_or(token).trim();
    if token.is_empty() || token.len() > 4096 || !token.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(ConnectorsError::AuthFailed(
            "This does not look like a token: it is empty, too long, or has a space or a line break in it. Copy it again.".to_owned(),
        ));
    }
    Ok(SecretString::new(token.to_owned()))
}

fn token_refused(address: &Url) -> ConnectorsError {
    ConnectorsError::AuthFailed(format!(
        "{} did not accept this token. Check that it has not expired, or get a new one.",
        host_of(address)
    ))
}

fn unreachable(message: impl Into<String>) -> ConnectorsError {
    ConnectorsError::ServerUnreachable(message.into())
}
