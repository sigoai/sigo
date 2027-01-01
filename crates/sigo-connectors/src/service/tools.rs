//! What the model learns of a Bot's connections: the list it gets with every turn, and the tools that
//! it searches for (ADR-0110). What a tool may do is decided when it is called, in `execute`.

use serde_json::{Value, json};
use sigo_types::id::{BotId, ConnectionId};

use super::credentials::SignedInError;
use super::{
    CatalogEntry, ConnectionStatus, ConnectorsError, ConnectorsServiceState, FenceNonce,
    GrantLevel, McpListing, McpLiveTool, SecretString, StoredConnection, StoredToolList,
    invalid_request, schema_without_prose, wrap_untrusted_content,
};
use crate::ConversationKind;
use crate::store::NEVER_LISTED;
use crate::tool_match::{Rank, ToolQuery};

/// How long the tools of a catalog server count as current when it does not say that they changed.
/// Until then a call goes by the effect that the server gave the tool when it listed it.
const TOOLS_ARE_CURRENT_FOR_MS: i64 = 10 * 60 * 1000;

/// Tools that one search describes. The others that match are named.
const DESCRIBED_TOOLS: usize = 6;
/// The definitions of one search end here. The first one is always whole.
const MAX_DEFINITIONS_BYTES: usize = 24 * 1024;
const NAMED_TOOLS: usize = 20;
const MAX_QUERY_CHARS: usize = 200;

/// A search of a Bot for tools.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToolSearch {
    pub conversation: ConversationKind,
    pub bot_id: BotId,
    /// What the tool should do, in a few words.
    pub query: String,
    /// Looks at one connection instead of all.
    pub connection_id: Option<ConnectionId>,
}

/// The service that a call reaches, to tell the owner what a Bot does.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CalledService {
    pub name: String,
    /// Whether the tool only reads. `None` while its effect is not known.
    pub reads: Option<bool>,
}

/// One tool that fits a search.
struct Match {
    rank: Rank,
    connection_id: ConnectionId,
    service: String,
    effect: &'static str,
    tool: McpLiveTool,
}

/// The tools of one connection that a search looks at.
#[derive(Default)]
struct Searched {
    tools: Vec<(&'static str, McpLiveTool)>,
    /// What the model has to know about them, in Sigo's words.
    note: Option<String>,
}

impl ConnectorsServiceState {
    /// The connections this Bot has a grant for, as text for the model. It is the same text as long
    /// as nothing about them changes, so a model session goes on with it.
    pub async fn describe_connections(&self, bot_id: &BotId) -> Result<String, ConnectorsError> {
        let used = self.used_connections(bot_id).await?;
        if used.is_empty() {
            return Ok("This Bot has no connection to any service.".to_owned());
        }
        // A service cannot know the ids, so it cannot guess the nonce and close the fence.
        let mut seed = bot_id.to_string();
        let mut lines = Vec::with_capacity(used.len());
        for (connection, level) in &used {
            let mut line = json!({
                "connectionId": connection.id,
                "service": self.service_name(connection),
                "access": match level {
                    GrantLevel::Off => "off",
                    GrantLevel::Read => "read only",
                    GrantLevel::Write => "read and write",
                },
                "state": state_of(connection)?,
            });
            // What an added server calls itself is only for the owner.
            if connection.server_url.is_none()
                && !connection.external_account_label.is_empty()
                && let Some(fields) = line.as_object_mut()
            {
                let account = json!(connection.external_account_label);
                fields.insert("account".to_owned(), account);
            }
            seed.push_str(connection.id.as_str());
            lines.push(line.to_string());
        }
        let list = lines.join("\n");
        seed.push_str(&list);
        Ok(wrap_untrusted_content(
            FenceNonce::derived_from(&seed),
            &list,
            "connections",
        ))
    }

    /// Finds tools by what they do, as text for the model. It looks only at connections this Bot has
    /// a grant for, and says so when nothing fits.
    pub async fn search_tools(&self, search: ToolSearch) -> Result<String, ConnectorsError> {
        let Some(query) = ToolQuery::parse(&search.query) else {
            return Err(invalid_request(
                "Say in a few English words what the tool should do, such as \"create issue\".",
            ));
        };
        let mut used = self.used_connections(&search.bot_id).await?;
        let reads_only = search.conversation == ConversationKind::OutsideRead;
        if reads_only {
            used.retain(|(connection, _)| connection.status == "active");
        }
        if used.is_empty() {
            return Ok(
                "No tool matches: this Bot has no connection to any service. The owner adds one in Connectors."
                    .to_owned(),
            );
        }
        if let Some(only) = &search.connection_id {
            used.retain(|(connection, _)| connection.id == *only);
            if used.is_empty() {
                return Err(invalid_request(
                    "This Bot has no such connection. Leave connectionId out to search all of them.",
                ));
            }
        }

        // Several lists may have to be read from their servers again, and one that is slow must not
        // hold up the others.
        let mut reads = tokio::task::JoinSet::new();
        for (index, (connection, _)) in used.into_iter().enumerate() {
            let state = self.clone();
            reads.spawn(async move {
                let searched = state.searched_tools(&connection).await;
                (index, connection, searched)
            });
        }
        let mut searched = Vec::new();
        while let Some(read) = reads.join_next().await {
            let (index, connection, tools) =
                read.map_err(|_| ConnectorsError::Internal("a search for tools stopped"))?;
            searched.push((index, connection, tools?));
        }
        searched.sort_by_key(|(index, ..)| *index);

        let mut matches = Vec::new();
        let mut services = Vec::new();
        let mut notes = Vec::new();
        for (_, connection, Searched { tools, note }) in searched {
            let service = self.service_name(&connection);
            for (effect, tool) in tools {
                if reads_only && effect != "read" {
                    continue;
                }
                if let Some(rank) = query.rank(&service, &tool) {
                    matches.push(Match {
                        rank,
                        connection_id: connection.id.clone(),
                        service: service.clone(),
                        effect,
                        tool,
                    });
                }
            }
            services.push(service);
            if !reads_only {
                notes.extend(note);
            }
        }
        // Stable, so tools of one rank stay in the order of their servers.
        matches.sort_by_key(|found| found.rank);

        let mut parts = vec![if matches.is_empty() {
            let asked: String = search.query.chars().take(MAX_QUERY_CHARS).collect();
            format!(
                "No tool matches {}. Searched: {}. Every word has to match, so try fewer or other English words. If nothing fits, these services cannot do it here.",
                json!(asked),
                services.join(", ")
            )
        } else {
            describe_matches(&matches, reads_only)?
        }];
        parts.extend(notes);
        Ok(parts.join("\n\n"))
    }

    /// The service that a call of `tool` reaches, by what is stored here. It decides nothing about the
    /// call.
    pub async fn called_service(
        &self,
        connection: &ConnectionId,
        tool: &str,
    ) -> Option<CalledService> {
        let connection = self.store.get_connection(connection).await.ok()??;
        let effect = if let Some(manifest) = &connection.mcp_manifest {
            let reviewed = manifest.tools.iter().find(|it| it.name == tool);
            reviewed.map(|it| super::ToolEffect::parse(&it.effect))
        } else {
            let entry = self.catalog_entry(connection.connector_id.as_str());
            let listed = self.store.tool_list(&connection.id).await.ok().flatten();
            let listed = listed.as_ref().map_or(&[][..], |list| &list.tools);
            listed
                .iter()
                .find(|it| it.name == tool)
                .zip(entry)
                .map(|(it, entry)| entry.tool_effect(it))
        };
        Some(CalledService {
            name: self.service_name(&connection),
            reads: effect.map(|effect| {
                matches!(
                    effect,
                    super::ToolEffect::Read | super::ToolEffect::SecretRead
                )
            }),
        })
    }

    async fn used_connections(
        &self,
        bot_id: &BotId,
    ) -> Result<Vec<(StoredConnection, GrantLevel)>, ConnectorsError> {
        let grants = self.store.list_grants(Some(bot_id)).await?;
        let mut connections = self.store.list_connections().await?;
        // Any order that using a connection does not change.
        connections.sort_by(|a, b| a.id.as_str().cmp(b.id.as_str()));
        Ok(connections
            .into_iter()
            .filter_map(|connection| {
                let grant = grants
                    .iter()
                    .find(|grant| grant.connection_id == connection.id)?;
                let level = GrantLevel::parse(&grant.level)?;
                (level != GrantLevel::Off).then_some((connection, level))
            })
            .collect())
    }

    async fn searched_tools(
        &self,
        connection: &StoredConnection,
    ) -> Result<Searched, ConnectorsError> {
        let service = self.service_name(connection);
        if let Some(manifest) = &connection.mcp_manifest {
            let status = ConnectionStatus::parse(&connection.status);
            if manifest.has_drift || status == Some(ConnectionStatus::Unreviewed) {
                return Ok(Searched {
                    tools: Vec::new(),
                    note: Some(format!(
                        "The tools of {service} were not searched: the owner has to review them in Connectors first."
                    )),
                });
            }
            let reviewed = manifest.tools.iter().filter(|tool| tool.enabled);
            return Ok(Searched {
                tools: reviewed
                    .map(|tool| {
                        let schema: Value = serde_json::from_str(&tool.input_schema_json)
                            .unwrap_or_else(|_| json!({ "type": "object", "properties": {} }));
                        let live = McpLiveTool {
                            name: tool.name.clone(),
                            description: tool.description.clone(),
                            // The review leaves the prose out, so no Bot reads what the owner did
                            // not see.
                            input_schema: schema_without_prose(&schema),
                            read_only_hint: None,
                            destructive_hint: None,
                        };
                        (super::ToolEffect::parse(&tool.effect).as_str(), live)
                    })
                    .collect(),
                note: ended_note(connection, &service),
            });
        }
        let Some(entry) = self.catalog_entry(connection.connector_id.as_str()) else {
            return Ok(Searched {
                tools: Vec::new(),
                note: Some(format!(
                    "This version of Sigo does not connect to {service}."
                )),
            });
        };
        let (tools, note) = self.tools_to_search(connection, entry, &service).await?;
        Ok(Searched {
            tools: tools
                .into_iter()
                .map(|tool| (entry.tool_effect(&tool).as_str(), tool))
                .collect(),
            note,
        })
    }

    /// The tools of a catalog server. When it cannot be asked now, the ones it listed last, with a
    /// note.
    async fn tools_to_search(
        &self,
        connection: &StoredConnection,
        entry: &CatalogEntry,
        service: &str,
    ) -> Result<(Vec<McpLiveTool>, Option<String>), ConnectorsError> {
        let stored = self.store.tool_list(&connection.id).await?;
        let ended = ended_note(connection, service);
        if ended.is_some() || stored.as_ref().is_some_and(|list| self.is_current(list)) {
            return Ok((stored.map(|list| list.tools).unwrap_or_default(), ended));
        }
        let note = match self.list_catalog_tools(connection, entry).await {
            Ok(listing) => return Ok((listing.tools, None)),
            Err(SignedInError::Internal(error)) => return Err(error),
            Err(SignedInError::NotFound) => return Ok((Vec::new(), None)),
            Err(SignedInError::Ended(reason) | SignedInError::NotRefreshed(reason)) => reason,
            // The words of the service stay out: only a fenced text may hold them.
            Err(SignedInError::Http(_)) => {
                format!("{service} did not list its tools now.")
            }
        };
        Ok(match stored {
            Some(list) => (
                list.tools,
                Some(format!(
                    "{note} Its tools here are from the last time it did."
                )),
            ),
            None => (
                Vec::new(),
                Some(format!("{note} Its tools were not searched.")),
            ),
        })
    }

    pub(super) fn is_current(&self, list: &StoredToolList) -> bool {
        // A clock that was set back makes no list last longer.
        (0..TOOLS_ARE_CURRENT_FOR_MS).contains(&(self.clock.now().0 - list.listed_at))
    }

    /// Reads the tools of a catalog server from the server and keeps them.
    pub(super) async fn list_catalog_tools(
        &self,
        connection: &StoredConnection,
        entry: &CatalogEntry,
    ) -> Result<McpListing, SignedInError> {
        let (http, server_url) = (&self.http, &*entry.server_url);
        let listing = self
            .signed_in(connection, |token| async move {
                http.list_tools(server_url, token.as_ref().map(SecretString::expose_secret))
                    .await
            })
            .await?;
        let listed_at = if listing.outdated {
            NEVER_LISTED
        } else {
            self.clock.now().0
        };
        self.store
            .save_tool_list(&connection.id, listing.tools.clone(), listed_at)
            .await
            .map_err(ConnectorsError::from)?;
        Ok(listing)
    }
}

fn ended_note(connection: &StoredConnection, service: &str) -> Option<String> {
    let ended =
        ConnectionStatus::parse(&connection.status) == Some(ConnectionStatus::ReauthRequired);
    ended.then(|| crate::policy::sign_in_expired(service))
}

/// The state of a connection and what it takes to use it.
fn state_of(connection: &StoredConnection) -> Result<&'static str, ConnectorsError> {
    let status = ConnectionStatus::parse(&connection.status)
        .ok_or(ConnectorsError::Internal("unknown connection status"))?;
    Ok(match status {
        ConnectionStatus::Active => "connected",
        ConnectionStatus::ReauthRequired => {
            "sign-in expired: the owner has to reconnect it in Connectors"
        }
        ConnectionStatus::Unreviewed => {
            "not reviewed: the owner has to review its tools in Connectors"
        }
        ConnectionStatus::Changed => {
            "changed: the owner has to review its tools in Connectors again"
        }
    })
}

/// The best matches with their whole definitions, and the names of the others. All that a server
/// wrote is JSON inside one fence, names and schemas too.
fn describe_matches(matches: &[Match], reads_only: bool) -> Result<String, ConnectorsError> {
    let mut lines: Vec<String> = Vec::new();
    let mut bytes = 0;
    for found in matches.iter().take(DESCRIBED_TOOLS) {
        let line = json!({
            "connectionId": found.connection_id,
            "service": found.service,
            "toolName": found.tool.name,
            "effect": found.effect,
            "description": found.tool.description,
            "inputSchema": found.tool.input_schema,
        })
        .to_string();
        bytes += line.len();
        if !lines.is_empty() && bytes > MAX_DEFINITIONS_BYTES {
            break;
        }
        lines.push(line);
    }
    let described = lines.len();
    for found in matches.iter().skip(described).take(NAMED_TOOLS) {
        lines.push(
            json!({ "connectionId": found.connection_id, "toolName": found.tool.name }).to_string(),
        );
    }
    let mut text = format!(
        "{} {} the search. `effect` says what a call does: `read` runs at once; `own_write` runs at once until the conversation holds text from outside, and asks the owner from then on; `secret_read` may show a secret and `external_send` reaches others or cannot be undone, so both ask the owner every time.",
        matches.len(),
        if matches.len() == 1 {
            "tool matches"
        } else {
            "tools match"
        }
    );
    if reads_only {
        text = format!("{} granted read tools match the search.", matches.len());
    }
    if matches.len() > described {
        text.push_str(
            " The last lines only name a tool. Search for its name to read how to call it.",
        );
    }
    let fenced = wrap_untrusted_content(
        FenceNonce::generate()?,
        &lines.join("\n"),
        "connector_tools",
    );
    Ok(format!("{text}\n{fenced}"))
}
