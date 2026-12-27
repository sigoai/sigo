//! Process launch configuration for Web surfaces, parsed once at startup.
//!
//! Development launchers describe the instance in one JSON variable (`SIGO_DEV_LAUNCH`), so a
//! renamed or missing field is a startup error instead of a Web surface that never loads. Release
//! builds do not read the variable and always use the bundled Web app.

use sigo_types::id::AccountId;
use std::path::PathBuf;
use std::sync::OnceLock;

use crate::appkit::webview::policy::{WebOriginMode, account_store_uuid, resolve_bundled_web_dist};

#[cfg(any(debug_assertions, feature = "automation"))]
const DEV_LAUNCH_ENV: &str = "SIGO_DEV_LAUNCH";

/// Where Web surfaces keep browser storage for this process.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum WebDataScope {
    /// Per-account stores of the installed app.
    Installed,
    /// Per-account stores that belong to one development instance.
    #[cfg(any(debug_assertions, feature = "automation"))]
    Instance(PathBuf),
    /// In-memory storage for disposable instances.
    #[cfg(any(debug_assertions, feature = "automation"))]
    Ephemeral,
}

impl WebDataScope {
    /// Identifier of the persistent store for `account_id`, or `None` for in-memory storage.
    pub(crate) fn store_uuid(&self, account_id: &AccountId) -> Option<String> {
        let account = account_id.as_str().trim();
        if account.is_empty() || account == "ephemeral" {
            return None;
        }
        match self {
            Self::Installed => Some(account_store_uuid(account)),
            #[cfg(any(debug_assertions, feature = "automation"))]
            Self::Instance(state_dir) => Some(account_store_uuid(&format!(
                "{}\n{account}",
                state_dir.display()
            ))),
            #[cfg(any(debug_assertions, feature = "automation"))]
            Self::Ephemeral => None,
        }
    }
}

/// Immutable launch configuration of this process.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct LaunchConfig {
    /// `None` when neither a development origin nor a bundled Web app exists.
    pub(crate) web_origin: Option<WebOriginMode>,
    pub(crate) web_data: WebDataScope,
}

/// Why a development launch configuration was rejected.
#[derive(Debug, thiserror::Error)]
pub(crate) enum LaunchError {
    #[cfg(any(debug_assertions, feature = "automation"))]
    #[error("Invalid {DEV_LAUNCH_ENV}: value is not UTF-8")]
    NotUtf8,
    #[cfg(any(debug_assertions, feature = "automation"))]
    #[error("Invalid {DEV_LAUNCH_ENV}: {0}")]
    Fields(#[from] serde_json::Error),
    #[cfg(any(debug_assertions, feature = "automation"))]
    #[error("Invalid {DEV_LAUNCH_ENV}: webOrigin {0:?} is not an http(s) origin")]
    WebOrigin(String),
    #[cfg(any(debug_assertions, feature = "automation"))]
    #[error("Invalid {DEV_LAUNCH_ENV}: webData \"instance\" needs an absolute SIGO_STATE_DIR")]
    StateDirectory,
}

/// Returns the launch configuration, exiting the process when a development launcher passed an
/// invalid one: the terminal that started it is where the mistake can be fixed.
pub(crate) fn current() -> &'static LaunchConfig {
    static CONFIG: OnceLock<LaunchConfig> = OnceLock::new();
    CONFIG.get_or_init(|| match from_process() {
        Ok(config) => config,
        Err(error) => crate::agent_output::fail(format_args!("ERROR {error}")),
    })
}

fn bundled() -> LaunchConfig {
    LaunchConfig {
        web_origin: resolve_bundled_web_dist().map(|root| WebOriginMode::BundledScheme { root }),
        web_data: WebDataScope::Installed,
    }
}

#[cfg(not(any(debug_assertions, feature = "automation")))]
fn from_process() -> Result<LaunchConfig, LaunchError> {
    Ok(bundled())
}

#[cfg(any(debug_assertions, feature = "automation"))]
fn from_process() -> Result<LaunchConfig, LaunchError> {
    let Some(raw) = std::env::var_os(DEV_LAUNCH_ENV) else {
        return Ok(bundled());
    };
    let state_dir = std::env::var_os("SIGO_STATE_DIR").map(PathBuf::from);
    dev::parse(raw.to_str().ok_or(LaunchError::NotUtf8)?, state_dir)
}

#[cfg(any(debug_assertions, feature = "automation"))]
mod dev {
    use std::path::PathBuf;

    use serde::Deserialize;
    use url::Url;

    use super::{LaunchConfig, LaunchError, WebDataScope};
    use crate::appkit::webview::policy::WebOriginMode;

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct DevLaunch {
        web_origin: String,
        web_data: DevWebData,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    enum DevWebData {
        Instance,
        Ephemeral,
    }

    pub(super) fn parse(
        raw: &str,
        state_dir: Option<PathBuf>,
    ) -> Result<LaunchConfig, LaunchError> {
        let launch: DevLaunch = serde_json::from_str(raw)?;
        let web_data = match launch.web_data {
            DevWebData::Ephemeral => WebDataScope::Ephemeral,
            DevWebData::Instance => WebDataScope::Instance(
                state_dir
                    .filter(|dir| dir.is_absolute())
                    .ok_or(LaunchError::StateDirectory)?,
            ),
        };
        Ok(LaunchConfig {
            web_origin: Some(WebOriginMode::DevOrigin(parse_origin(&launch.web_origin)?)),
            web_data,
        })
    }

    fn parse_origin(raw: &str) -> Result<String, LaunchError> {
        Url::parse(raw)
            .ok()
            .filter(|url| matches!(url.scheme(), "http" | "https"))
            .map(|url| url.origin().ascii_serialization())
            .filter(|origin| origin == raw)
            .ok_or_else(|| LaunchError::WebOrigin(raw.to_owned()))
    }
}

#[cfg(all(test, any(debug_assertions, feature = "automation")))]
mod tests {
    use super::*;

    fn cases(kind: &str) -> Vec<serde_json::Value> {
        let fixture: serde_json::Value =
            serde_json::from_str(include_str!("../tests/fixtures/dev-launch.json")).unwrap();
        fixture[kind].as_array().unwrap().clone()
    }

    #[test]
    fn accepts_what_the_launcher_writes() {
        for case in cases("valid") {
            let parsed = dev::parse(&case.to_string(), Some("/tmp/state".into())).unwrap();
            assert_eq!(
                parsed.web_origin,
                Some(WebOriginMode::DevOrigin(
                    case["webOrigin"].as_str().unwrap().to_owned()
                ))
            );
        }
    }

    #[test]
    fn rejects_misspelled_missing_and_malformed_fields() {
        for case in cases("invalid") {
            assert!(
                dev::parse(&case.to_string(), Some("/tmp/state".into())).is_err(),
                "{case}"
            );
        }
        let instance = cases("valid")[0].to_string();
        assert!(dev::parse(&instance, None).is_err());
    }

    #[test]
    fn instances_never_share_a_store() {
        let store = |scope: WebDataScope| scope.store_uuid(&AccountId::from_static("acct-1"));
        let installed = store(WebDataScope::Installed);
        let first = store(WebDataScope::Instance("/tmp/a".into()));
        let second = store(WebDataScope::Instance("/tmp/b".into()));
        assert_ne!(installed, first);
        assert_ne!(first, second);
        assert_eq!(first, store(WebDataScope::Instance("/tmp/a".into())));
        assert_eq!(store(WebDataScope::Ephemeral), None);
        assert_eq!(
            WebDataScope::Installed.store_uuid(&AccountId::from_static(" ")),
            None
        );
    }
}
