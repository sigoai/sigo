//! The connectors that ship with this release: remote MCP servers from `contexts/connectors/catalog.json`
//! (ADR-0107). `pnpm connectors:generate` writes the Rust and TypeScript copies of that file.

use std::borrow::Cow;
use std::collections::HashMap;

use sigo_protocol::connectors::v2::ConnectorCatalogEntry;
use url::Url;

use crate::mcp_manifest::McpLiveTool;
use crate::policy::ToolEffect;

mod generated;

/// Loopback addresses for the servers of catalog entries, as JSON by id. Read in test mode only, so
/// an isolated Runtime can meet a fake service (see [`bundled`]).
const ENV_SERVER_URLS: &str = "SIGO_CONNECTOR_SERVER_URLS";

/// One service of the catalog.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CatalogEntry {
    pub id: &'static str,
    pub name: &'static str,
    pub description: &'static str,
    pub category: &'static str,
    pub mark: &'static str,
    pub server_url: Cow<'static, str>,
    /// `oauth`, `device_code` or `token`, the preferred one first.
    pub sign_in: &'static [&'static str],
    /// Set when `sign_in` has `device_code`.
    pub device_sign_in: Option<DeviceSignIn>,
    /// Where the owner chooses what Sigo may see, when a sign-in alone does not decide it.
    pub access_url: Option<Cow<'static, str>>,
    /// Tools that only change something of the Bot's own.
    pub own_write_tools: &'static [&'static str],
    /// Tools that the server marks read-only and that may answer with a secret, so each call asks.
    pub secret_read_tools: &'static [&'static str],
    pub account: Option<AccountTool>,
    /// The page of the service where the owner ends a sign-in or deletes a token.
    pub manage_url: Option<&'static str>,
}

/// Sigo's registration with a service that signs in with a code. It has no secret.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceSignIn {
    pub client_id: &'static str,
    pub code_url: Cow<'static, str>,
    pub token_url: Cow<'static, str>,
    /// Lists the accounts where the owner installed Sigo's app, to a caller with a token.
    pub installations_url: Cow<'static, str>,
}

/// The tool of a server that says whose account a sign-in is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AccountTool {
    pub tool: &'static str,
    pub id_field: &'static str,
    pub label_field: &'static str,
}

impl CatalogEntry {
    pub(crate) fn signs_in(&self) -> bool {
        self.sign_in.contains(&"oauth")
    }

    /// Moves the service to the origin of `server_url`, so a test can put a fake one there.
    pub(crate) fn move_to(&mut self, server_url: &str) {
        self.server_url = Cow::Owned(server_url.to_owned());
        let device = self.device_sign_in.iter_mut().flat_map(|device| {
            [
                &mut device.code_url,
                &mut device.token_url,
                &mut device.installations_url,
            ]
        });
        for url in device.chain(&mut self.access_url) {
            if let (Ok(to), Ok(from)) = (Url::parse(server_url), Url::parse(url))
                && let Ok(moved) = to.join(from.path())
            {
                *url = Cow::Owned(moved.into());
            }
        }
    }

    pub(crate) fn accepts_token(&self) -> bool {
        self.sign_in.contains(&"token")
    }

    /// What a tool of this server may do. A server that marks a tool read-only is believed,
    /// except where the catalog says that it shows secrets; every other tool that nobody has looked
    /// at asks each time.
    pub(crate) fn tool_effect(&self, tool: &McpLiveTool) -> ToolEffect {
        if tool.is_read_only() {
            if self.secret_read_tools.contains(&tool.name.as_str()) {
                ToolEffect::SecretRead
            } else {
                ToolEffect::Read
            }
        } else if self.own_write_tools.contains(&tool.name.as_str()) {
            ToolEffect::OwnWrite
        } else {
            ToolEffect::ExternalSend
        }
    }
}

impl From<&CatalogEntry> for ConnectorCatalogEntry {
    fn from(entry: &CatalogEntry) -> Self {
        let owned = |values: &[&str]| values.iter().map(|value| (*value).to_owned()).collect();
        Self {
            id: entry.id.to_owned(),
            name: entry.name.to_owned(),
            description: entry.description.to_owned(),
            category: entry.category.to_owned(),
            mark: entry.mark.to_owned(),
            server_url: entry.server_url.clone().into_owned(),
            sign_in: owned(entry.sign_in),
            own_write_tools: owned(entry.own_write_tools),
            access_url: entry.access_url.clone().map(Cow::into_owned),
        }
    }
}

/// Ids of the services an owner can connect in this release.
pub fn catalog_ids() -> impl Iterator<Item = &'static str> {
    generated::CATALOG.iter().map(|entry| entry.id)
}

/// The catalog of this release. In test mode, `SIGO_CONNECTOR_SERVER_URLS` moves servers to this
/// computer; an address that is not on it is ignored.
pub(crate) fn bundled() -> Vec<CatalogEntry> {
    let mut catalog = generated::CATALOG.to_vec();
    let overrides = test_server_urls();
    for entry in &mut catalog {
        if let Some(url) = overrides.get(entry.id) {
            entry.move_to(url);
        }
    }
    catalog
}

fn test_server_urls() -> HashMap<String, String> {
    let is = |name: &str| std::env::var(name).as_deref() == Ok("1");
    if !is("SIGO_TEST_MODE") || is("SIGO_DAEMON_MANAGED") || is("SIGO_PACKAGED") {
        return HashMap::new();
    }
    let mut urls: HashMap<String, String> = std::env::var(ENV_SERVER_URLS)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default();
    // Only a loopback address passes the connector URL check without TLS.
    urls.retain(|_, url| {
        url.starts_with("http://") && crate::http::assert_allowed_connector_url(url).is_ok()
    });
    urls
}
