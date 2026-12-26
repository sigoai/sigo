//! Adding a server by its address (ADR-0107): the Host daemon finds out how it signs in, saves it
//! `unreviewed`, and says what to do next when it cannot.

use url::Url;

use super::server_address::parse_server_address;
use super::sign_in::{Service, begin_failed, parse_return_address};
use super::{
    AddMcpServerRequest, AddMcpServerResponse, AddedServer, ConnectionGrant, ConnectionView,
    ConnectorHttpError, ConnectorsServiceState, GrantLevel, McpListing, McpServerAdded,
    SecretString, ServerToAdd, SignInGrant, SignInTarget, StatusCode, StoredConnectionSecret,
    Trailer, add_mcp_server_request, add_mcp_server_response, auth_failed, codes, internal_err,
    invalid_request, is_valid_id,
};
use crate::http::ServerProbe;
use crate::oauth::{OAuthError, discover, discover_unasked};

/// Longest name kept from a server.
const MAX_NAME_CHARS: usize = 80;
/// The owner reads every tool in the review, so a longer list is no use.
const MAX_TOOL_TEXT_BYTES: usize = 2 * 1024 * 1024;

const PASTE_A_TOKEN: &str =
    "The server does not say how to sign in. Paste a token from the people who run it.";

impl ConnectorsServiceState {
    pub async fn add_mcp_server(
        &self,
        req: AddMcpServerRequest,
    ) -> Result<AddMcpServerResponse, Trailer> {
        use add_mcp_server_request::SignIn;

        let address = parse_server_address(&req.server_url)?;
        if req.bot_id.as_deref().is_some_and(|id| !is_valid_id(id)) {
            return Err(invalid_request("Invalid botId."));
        }
        let server = ServerToAdd {
            server_url: address.to_string(),
            bot_id: req.bot_id,
        };
        self.require_place_for(&server.server_url).await?;

        match req.sign_in {
            None => Err(invalid_request("Choose how to sign in to the server.")),
            Some(SignIn::Token(sign_in)) => {
                let token = parse_token(&sign_in.token)?;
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
            Some(SignIn::None(_)) => {
                let refused = Trailer::error(
                    StatusCode::FailedPrecondition,
                    codes::SIGN_IN_REQUIRED,
                    "The server lets nobody in without a sign-in. Choose Find out for me, or paste a token.",
                );
                match self.probe(&address, None).await? {
                    Door::Open => self.add(server, None, refused).await,
                    Door::AsksForSignIn | Door::Closed => Err(refused),
                }
            }
            Some(SignIn::Discover(sign_in)) => {
                let return_to = parse_return_address(&sign_in.return_to)?;
                match self.probe(&address, None).await? {
                    Door::Closed => Err(token_required()),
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
    ) -> Result<AddMcpServerResponse, Trailer> {
        let url = server.server_url.clone();
        let offer = match discover(&self.http, &url).await {
            Err(OAuthError::NotNeeded) => {
                let key = url.clone();
                if !self
                    .on_store(move |store| store.was_refused_by(&key))
                    .await?
                {
                    return self.add(server, None, token_required()).await;
                }
                // It asks only for some of its tools, and one of them ended the connection.
                discover_unasked(&self.http, &url).await
            }
            found => found,
        };
        let named = Service::Server {
            host: host_of(address),
        };
        let offer = offer.map_err(|error| begin_failed(named, &error))?;
        let started = self
            .begin_sign_in(named, offer, SignInTarget::Server(server), return_to)
            .await?;
        Ok(AddMcpServerResponse {
            outcome: Some(add_mcp_server_response::Outcome::SignIn(started)),
        })
    }

    /// Adds a server that let the caller in. `refused` answers when it does not after all.
    async fn add(
        &self,
        server: ServerToAdd,
        secret: Option<StoredConnectionSecret>,
        refused: Trailer,
    ) -> Result<AddMcpServerResponse, Trailer> {
        match self.save_server(server, secret, Vec::new()).await {
            Ok((connection, grant)) => Ok(AddMcpServerResponse {
                outcome: Some(add_mcp_server_response::Outcome::Added(Box::new(
                    McpServerAdded {
                        connection: Some(connection),
                        grant,
                    },
                ))),
            }),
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
    ) -> Result<(ConnectionView, Option<ConnectionGrant>), AddError> {
        let ServerToAdd { server_url, bot_id } = server;
        let address = Url::parse(&server_url).map_err(internal_err)?;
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
            return Err(AddError::Other(not_mcp(
                "The server has no tools, so there is nothing for a Bot to use. Check the address.",
            )));
        }
        let text: usize = tools
            .iter()
            .map(|tool| tool.description.len() + tool.input_schema.to_string().len())
            .sum();
        if text > MAX_TOOL_TEXT_BYTES {
            return Err(AddError::Other(Trailer::error(
                StatusCode::FailedPrecondition,
                codes::UNSUPPORTED,
                "The server describes its tools in more text than you could review. Ask the people who run it for an address with fewer tools.",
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
        });
        let (store, plan) = (self.store.clone(), std::sync::Arc::clone(&self.plan));
        let saved = tokio::task::spawn_blocking(move || {
            let plan = plan.added_servers();
            let places = plan.as_ref().map(|plan| plan.servers);
            store
                .save_added_server(server, places, grant)
                .map_err(internal_err)?
                .ok_or_else(|| plan.map_or_else(|| internal_err("no plan"), |plan| no_place(&plan)))
        })
        .await
        .map_err(internal_err)??;
        self.notify_changed();
        Ok(saved)
    }

    /// Says that the plan has no place before the owner signs in for nothing.
    async fn require_place_for(&self, server_url: &str) -> Result<(), Trailer> {
        let (store, plan) = (self.store.clone(), std::sync::Arc::clone(&self.plan));
        let server_url = server_url.to_owned();
        tokio::task::spawn_blocking(move || {
            let Some(plan) = plan.added_servers() else {
                return Ok(());
            };
            let taken = store.count_added_servers().map_err(internal_err)? >= plan.servers;
            if taken && !store.has_added_server(&server_url).map_err(internal_err)? {
                return Err(no_place(&plan));
            }
            Ok(())
        })
        .await
        .map_err(internal_err)?
    }

    async fn probe(&self, address: &Url, token: Option<&str>) -> Result<Door, Trailer> {
        match self.http.probe(address, token).await {
            ServerProbe::Answers => Ok(Door::Open),
            ServerProbe::AsksForSignIn => Ok(Door::AsksForSignIn),
            ServerProbe::Forbids => Ok(Door::Closed),
            ServerProbe::NotMcp { web_page: true } => Err(not_mcp(
                "This is a web page, not an MCP server. Its address often ends in /mcp.",
            )),
            ServerProbe::NotMcp { web_page: false } => Err(not_mcp(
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
    Other(Trailer),
}

impl From<Trailer> for AddError {
    fn from(error: Trailer) -> Self {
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
fn parse_token(pasted: &str) -> Result<SecretString, Trailer> {
    let token = pasted.trim();
    let token = token.strip_prefix("Bearer ").unwrap_or(token).trim();
    if token.is_empty() || token.len() > 4096 || !token.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(auth_failed(
            "This does not look like a token: it is empty, too long, or has a space or a line break in it. Copy it again.",
        ));
    }
    Ok(SecretString::new(token.to_owned()))
}

fn token_refused(address: &Url) -> Trailer {
    auth_failed(format!(
        "{} did not accept this token. Check that it has not expired, or get a new one.",
        host_of(address)
    ))
}

pub(super) fn token_required() -> Trailer {
    Trailer::error(
        StatusCode::FailedPrecondition,
        codes::TOKEN_REQUIRED,
        PASTE_A_TOKEN,
    )
}

fn unreachable(message: impl Into<String>) -> Trailer {
    Trailer::error(StatusCode::Unavailable, codes::SERVER_UNREACHABLE, message)
}

fn not_mcp(message: &str) -> Trailer {
    Trailer::error(
        StatusCode::FailedPrecondition,
        codes::NOT_MCP_SERVER,
        message,
    )
}

fn no_place(plan: &crate::config::AddedServerPlan) -> Trailer {
    let servers = match plan.servers {
        1 => "1 server".to_owned(),
        count => format!("{count} servers"),
    };
    Trailer::error(
        StatusCode::FailedPrecondition,
        codes::LIMIT_EXCEEDED,
        format!(
            "Your {} plan has room for {servers} added by URL. Disconnect one you no longer use, or compare plans. Services from the list do not count.",
            plan.name
        ),
    )
}
