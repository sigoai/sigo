//! Site-relative page addresses (ADR-0136).

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::ops::Deref;
use std::str::FromStr;
use std::sync::Arc;

/// One decoded path segment. The owning context resolves the reference after routing.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(test, derive(serde::Deserialize), serde(try_from = "String"))]
pub struct PageId(Arc<str>);

/// A Bot reference in a page path, where `new` names the New Bot page.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(test, derive(serde::Deserialize), serde(try_from = "String"))]
pub struct PageBotId(PageId);

fn validate_text(value: &str) -> Result<(), UnknownPage> {
    if value.is_empty() || value.chars().any(char::is_control) {
        return Err(UnknownPage);
    }
    Ok(())
}

impl TryFrom<&str> for PageId {
    type Error = UnknownPage;

    fn try_from(value: &str) -> Result<Self, Self::Error> {
        validate_text(value)?;
        if matches!(value, "." | "..") {
            return Err(UnknownPage);
        }
        Ok(Self(Arc::from(value)))
    }
}

impl TryFrom<&str> for PageBotId {
    type Error = UnknownPage;

    fn try_from(value: &str) -> Result<Self, Self::Error> {
        if value == "new" {
            return Err(UnknownPage);
        }
        Ok(Self(PageId::try_from(value)?))
    }
}

impl PageId {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl PageBotId {
    pub fn as_str(&self) -> &str {
        self.0.as_str()
    }
}

impl TryFrom<String> for PageId {
    type Error = UnknownPage;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        Self::try_from(value.as_str())
    }
}

impl TryFrom<String> for PageBotId {
    type Error = UnknownPage;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        Self::try_from(value.as_str())
    }
}

impl FromStr for PageId {
    type Err = UnknownPage;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        Self::try_from(value)
    }
}

impl FromStr for PageBotId {
    type Err = UnknownPage;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        Self::try_from(value)
    }
}

impl AsRef<str> for PageId {
    fn as_ref(&self) -> &str {
        self.as_str()
    }
}

impl AsRef<str> for PageBotId {
    fn as_ref(&self) -> &str {
        self.as_str()
    }
}

impl Deref for PageId {
    type Target = str;

    fn deref(&self) -> &str {
        self.as_str()
    }
}

impl Deref for PageBotId {
    type Target = str;

    fn deref(&self) -> &str {
        self.as_str()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(
    test,
    derive(serde::Deserialize),
    serde(
        tag = "kind",
        rename_all = "camelCase",
        rename_all_fields = "camelCase"
    )
)]
pub enum Page {
    Home,
    Workspaces,
    Workspace {
        address: String,
    },
    Projects {
        address: String,
    },
    Project {
        address: String,
        project: PageId,
    },
    Documents {
        address: String,
    },
    Document {
        address: String,
        document: PageId,
        comment: Option<String>,
    },
    SharedExplainers {
        address: String,
    },
    SharedExplainer {
        address: String,
        explainer_id: PageId,
    },
    Explainers,
    Explainer {
        explainer_id: PageId,
    },
    Task {
        address: String,
        task_id: PageId,
        comment: Option<String>,
    },
    Tasks {
        address: String,
        view: Option<String>,
        label: Option<String>,
        status: Option<String>,
        /// The text of `Find in view`.
        find: Option<String>,
    },
    Computer {
        environment_id: PageId,
    },
    Space {
        environment_id: PageId,
        core_id: PageId,
        space_id: PageId,
        tab: Option<String>,
    },
    Terminal {
        environment_id: PageId,
        core_id: PageId,
        terminal_id: PageId,
    },
    Bot {
        environment_id: PageId,
        bot_id: PageBotId,
        /// The conversation in place of the Main conversation.
        conversation: Option<String>,
        /// A conversation outside Sigo that Bot home shows.
        outside: Option<String>,
        /// The question that waits for the owner.
        decision: Option<String>,
        /// The Task of the Bot that Bot home shows.
        task: Option<String>,
        /// The place of a message in the conversation that the address names.
        message: Option<String>,
        /// Opens the Connectors of the Bot.
        connectors: Option<String>,
    },
    NewBot {
        environment_id: PageId,
    },
    LocalTask {
        environment_id: PageId,
        bot_id: PageBotId,
        task_id: PageId,
    },
    Connector {
        environment_id: PageId,
        connection_id: PageId,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(test, derive(serde::Deserialize), serde(rename_all = "camelCase"))]
pub struct PageAddress {
    #[cfg_attr(test, serde(flatten))]
    pub page: Page,
    pub service: Option<String>,
    pub settings: Option<String>,
    pub workspace_settings: Option<String>,
}

impl Page {
    /// The address of the Workspace that the page belongs to.
    #[must_use]
    pub fn workspace_address(&self) -> Option<&str> {
        match self {
            Self::Workspace { address }
            | Self::Tasks { address, .. }
            | Self::Task { address, .. }
            | Self::Projects { address }
            | Self::Project { address, .. }
            | Self::Documents { address }
            | Self::Document { address, .. }
            | Self::SharedExplainers { address }
            | Self::SharedExplainer { address, .. } => Some(address),
            Self::Home
            | Self::Workspaces
            | Self::Explainers
            | Self::Explainer { .. }
            | Self::Computer { .. }
            | Self::Space { .. }
            | Self::Terminal { .. }
            | Self::Bot { .. }
            | Self::NewBot { .. }
            | Self::LocalTask { .. }
            | Self::Connector { .. } => None,
        }
    }
}

impl From<Page> for PageAddress {
    fn from(page: Page) -> Self {
        Self {
            page,
            service: None,
            settings: None,
            workspace_settings: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
#[error("Unknown page")]
pub struct UnknownPage;

// Match encodeURIComponent with apostrophes escaped. Only query strings use '+' for a space.
fn segment(id: &str) -> String {
    let mut encoded = String::with_capacity(id.len());
    for byte in id.bytes() {
        if byte.is_ascii_alphanumeric() || b"-._~!*()".contains(&byte) {
            encoded.push(char::from(byte));
        } else {
            let _ = write!(encoded, "%{byte:02X}");
        }
    }
    encoded
}

fn decode(input: &str) -> Result<String, UnknownPage> {
    let mut bytes = input.bytes();
    let mut decoded = Vec::with_capacity(input.len());
    while let Some(byte) = bytes.next() {
        if byte == b'%' {
            let hi = char::from(bytes.next().ok_or(UnknownPage)?)
                .to_digit(16)
                .ok_or(UnknownPage)?;
            let lo = char::from(bytes.next().ok_or(UnknownPage)?)
                .to_digit(16)
                .ok_or(UnknownPage)?;
            decoded.push(u8::try_from(hi * 16 + lo).map_err(|_| UnknownPage)?);
        } else {
            decoded.push(byte);
        }
    }
    String::from_utf8(decoded).map_err(|_| UnknownPage)
}

fn decode_query(input: &str) -> Result<String, UnknownPage> {
    let value = decode(&input.replace('+', " "))?;
    validate_text(&value)?;
    Ok(value)
}

fn read_query(search: &str) -> Result<BTreeMap<String, String>, UnknownPage> {
    let mut query = BTreeMap::new();
    for pair in search.split('&').filter(|pair| !pair.is_empty()) {
        let (key, value) = pair.split_once('=').ok_or(UnknownPage)?;
        let key = decode_query(key)?;
        let value = decode_query(value)?;
        if query.insert(key, value).is_some() {
            return Err(UnknownPage);
        }
    }
    Ok(query)
}

fn workspace_address(address: &str) -> bool {
    (2..=63).contains(&address.len())
        && address
            .split('-')
            .all(|word| !word.is_empty() && word.bytes().all(|byte| byte.is_ascii_alphanumeric()))
        && !["workspaces", "explainers", "computers"]
            .iter()
            .any(|root| address.eq_ignore_ascii_case(root))
}

fn page_path(page: &Page) -> String {
    let parts: Vec<&str> = match page {
        Page::Home => vec![],
        Page::Workspaces => vec!["workspaces"],
        Page::Workspace { address } => vec![address],
        Page::Tasks { address, .. } => vec![address, "tasks"],
        Page::Task {
            address, task_id, ..
        } => vec![address, "tasks", task_id],
        Page::Projects { address } => vec![address, "projects"],
        Page::Project { address, project } => vec![address, "projects", project],
        Page::Documents { address } => vec![address, "documents"],
        Page::Document {
            address, document, ..
        } => vec![address, "documents", document],
        Page::SharedExplainers { address } => vec![address, "explainers"],
        Page::SharedExplainer {
            address,
            explainer_id,
        } => vec![address, "explainers", explainer_id],
        Page::Explainers => vec!["explainers"],
        Page::Explainer { explainer_id } => vec!["explainers", explainer_id],
        Page::Computer { environment_id } => vec!["computers", environment_id],
        Page::Space {
            environment_id,
            core_id,
            space_id,
            ..
        } => vec!["computers", environment_id, "spaces", core_id, space_id],
        Page::Terminal {
            environment_id,
            core_id,
            terminal_id,
        } => vec![
            "computers",
            environment_id,
            "terminals",
            core_id,
            terminal_id,
        ],
        Page::Bot {
            environment_id,
            bot_id,
            ..
        } => vec!["computers", environment_id, "bots", bot_id],
        Page::NewBot { environment_id } => vec!["computers", environment_id, "bots", "new"],
        Page::LocalTask {
            environment_id,
            bot_id,
            task_id,
        } => vec![
            "computers",
            environment_id,
            "bots",
            bot_id,
            "tasks",
            task_id,
        ],
        Page::Connector {
            environment_id,
            connection_id,
        } => vec!["computers", environment_id, "connectors", connection_id],
    };
    let mut path = String::new();
    for part in parts {
        path.push('/');
        path.push_str(&segment(part));
    }
    if path.is_empty() {
        path.push('/');
    }
    path
}

/// Build a site-relative path and query. The caller supplies the site's default Service origin.
#[must_use]
pub fn build_page_address(address: &PageAddress, default_service: Option<&str>) -> String {
    let mut query = url::form_urlencoded::Serializer::new(String::new());
    match &address.page {
        Page::Space { tab: Some(tab), .. } => {
            query.append_pair("tab", tab);
        }
        Page::Task {
            comment: Some(comment),
            ..
        }
        | Page::Document {
            comment: Some(comment),
            ..
        } => {
            query.append_pair("comment", comment);
        }
        Page::Tasks {
            view,
            label,
            status,
            find,
            ..
        } => {
            for (key, value) in [
                ("view", view),
                ("label", label),
                ("status", status),
                ("find", find),
            ] {
                if let Some(value) = value {
                    query.append_pair(key, value);
                }
            }
        }
        Page::Bot {
            conversation,
            outside,
            decision,
            task,
            message,
            connectors,
            ..
        } => {
            for (key, value) in [
                ("conversation", conversation),
                ("outside", outside),
                ("decision", decision),
                ("task", task),
                ("message", message),
                ("connectors", connectors),
            ] {
                if let Some(value) = value {
                    query.append_pair(key, value);
                }
            }
        }
        _ => {}
    }
    if let Some(settings) = &address.workspace_settings {
        query.append_pair("workspaceSettings", settings);
    }
    if let Some(service) = address
        .service
        .as_deref()
        .filter(|&origin| Some(origin) != default_service)
    {
        query.append_pair("service", service);
    }
    if let Some(settings) = &address.settings {
        query.append_pair("settings", settings);
    }
    let path = page_path(&address.page);
    let search = query.finish();
    if search.is_empty() {
        path
    } else {
        format!("{path}?{search}")
    }
}

fn read_computer(
    parts: &[&str],
    query: &mut BTreeMap<String, String>,
) -> Result<Page, UnknownPage> {
    Ok(match parts {
        [environment_id] => Page::Computer {
            environment_id: (*environment_id).try_into()?,
        },
        [environment_id, "spaces", core_id, space_id] => Page::Space {
            environment_id: (*environment_id).try_into()?,
            core_id: (*core_id).try_into()?,
            space_id: (*space_id).try_into()?,
            tab: query.remove("tab"),
        },
        [environment_id, "terminals", core_id, terminal_id] => Page::Terminal {
            environment_id: (*environment_id).try_into()?,
            core_id: (*core_id).try_into()?,
            terminal_id: (*terminal_id).try_into()?,
        },
        [environment_id, "bots", "new"] => Page::NewBot {
            environment_id: (*environment_id).try_into()?,
        },
        [environment_id, "bots", bot_id] => Page::Bot {
            environment_id: (*environment_id).try_into()?,
            bot_id: (*bot_id).try_into()?,
            conversation: query.remove("conversation"),
            outside: query.remove("outside"),
            decision: query.remove("decision"),
            task: query.remove("task"),
            message: query.remove("message"),
            connectors: query.remove("connectors"),
        },
        [environment_id, "bots", bot_id, "tasks", task_id] => Page::LocalTask {
            environment_id: (*environment_id).try_into()?,
            bot_id: (*bot_id).try_into()?,
            task_id: (*task_id).try_into()?,
        },
        [environment_id, "connectors", connection_id] => Page::Connector {
            environment_id: (*environment_id).try_into()?,
            connection_id: (*connection_id).try_into()?,
        },
        _ => return Err(UnknownPage),
    })
}

fn read_workspace(
    parts: &[&str],
    query: &mut BTreeMap<String, String>,
) -> Result<Page, UnknownPage> {
    Ok(match parts {
        [address] => Page::Workspace {
            address: (*address).to_owned(),
        },
        [address, "projects"] => Page::Projects {
            address: (*address).to_owned(),
        },
        [address, "projects", project] => Page::Project {
            address: (*address).to_owned(),
            project: (*project).try_into()?,
        },
        [address, "documents"] => Page::Documents {
            address: (*address).to_owned(),
        },
        [address, "documents", document] => Page::Document {
            address: (*address).to_owned(),
            document: (*document).try_into()?,
            comment: query.remove("comment"),
        },
        [address, "explainers"] => Page::SharedExplainers {
            address: (*address).to_owned(),
        },
        [address, "explainers", explainer_id] => Page::SharedExplainer {
            address: (*address).to_owned(),
            explainer_id: (*explainer_id).try_into()?,
        },
        [address, "tasks"] => Page::Tasks {
            address: (*address).to_owned(),
            view: query.remove("view"),
            label: query.remove("label"),
            status: query.remove("status"),
            find: query.remove("find"),
        },
        [address, "tasks", task_id] => Page::Task {
            address: (*address).to_owned(),
            task_id: (*task_id).try_into()?,
            comment: query.remove("comment"),
        },
        _ => return Err(UnknownPage),
    })
}

/// Parse the path and query before looking up the named objects. Encoded slashes stay in their ids.
///
/// # Errors
/// Returns [`UnknownPage`] for an unrecognized path, malformed escape or incompatible query.
pub fn parse_page_address(input: &str) -> Result<PageAddress, UnknownPage> {
    let (path, search) = input.split_once('?').unwrap_or((input, ""));
    if search.contains('?') || input.contains('#') {
        return Err(UnknownPage);
    }
    let mut query = read_query(search)?;
    let path = path.strip_prefix('/').ok_or(UnknownPage)?;
    let segments = if path.is_empty() {
        Vec::new()
    } else {
        path.split('/').map(decode).collect::<Result<Vec<_>, _>>()?
    };
    let parts = segments.iter().map(String::as_str).collect::<Vec<_>>();
    let page = match parts.as_slice() {
        [] => Page::Home,
        ["workspaces"] => Page::Workspaces,
        ["explainers"] => Page::Explainers,
        ["explainers", explainer_id] => Page::Explainer {
            explainer_id: (*explainer_id).try_into()?,
        },
        ["computers", rest @ ..] => read_computer(rest, &mut query)?,
        [address, ..] if workspace_address(address) => read_workspace(&parts, &mut query)?,
        _ => return Err(UnknownPage),
    };
    let workspace_settings = match parts.as_slice() {
        [address, ..] if workspace_address(address) => query.remove("workspaceSettings"),
        _ => None,
    };
    let result = PageAddress {
        page,
        service: query.remove("service"),
        settings: query.remove("settings"),
        workspace_settings,
    };
    if !query.is_empty() {
        return Err(UnknownPage);
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::{PageAddress, build_page_address, parse_page_address};

    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Vectors {
        default_service: String,
        pages: Vec<Example>,
        unknown: Vec<String>,
    }

    #[derive(serde::Deserialize)]
    struct Example {
        page: PageAddress,
        address: String,
    }

    fn vectors() -> Vectors {
        serde_json::from_str(include_str!(
            "../../../packages/golden-vectors/vectors/pages/addresses.json"
        ))
        .unwrap()
    }

    #[test]
    fn page_ids_preserve_opaque_text_and_reject_ambiguous_segments() {
        use super::{PageBotId, PageId, UnknownPage};

        let value = "a/b %";
        assert_eq!(PageId::try_from(value).unwrap().as_str(), value);
        for invalid in ["", ".", "..", "a\0b", "a\n"] {
            assert_eq!(PageId::try_from(invalid), Err(UnknownPage));
        }
        assert_eq!(PageBotId::try_from("new"), Err(UnknownPage));
        assert_eq!(PageId::try_from("new").unwrap().as_str(), "new");
    }

    #[test]
    fn round_trip_every_page() {
        let vectors = vectors();
        for example in vectors.pages {
            assert_eq!(
                build_page_address(&example.page, Some(&vectors.default_service)),
                example.address
            );
            assert_eq!(parse_page_address(&example.address), Ok(example.page));
        }
    }

    #[test]
    fn unknown_addresses_do_not_name_a_page() {
        for address in vectors().unknown {
            assert_eq!(
                parse_page_address(&address),
                Err(super::UnknownPage),
                "{address}"
            );
        }
    }

    #[test]
    fn omit_the_site_service_and_keep_the_other_query_values() {
        let service = vectors().default_service;
        let address = PageAddress {
            page: super::Page::Home,
            settings: Some("account".into()),
            service: Some(service.clone()),
            workspace_settings: None,
        };
        assert_eq!(
            build_page_address(&address, Some(&service)),
            "/?settings=account"
        );
    }
}
