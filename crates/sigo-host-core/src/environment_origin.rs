//! Decides what the Environment of a state directory is on this computer (ADR-0100).

use std::path::{Path, PathBuf};

use sigo_service_client::environment_origin::{
    MAX_ORIGIN_LABEL, ReportedEnvironmentOrigin, derive_host_key,
};
use sigo_types::secret::SecretString;

use crate::environment_store::{EnvironmentStore, EnvironmentStoreError, computer_name_override};
use crate::paths::{DEFAULT_STATE_DIR_NAME, canonical_path, installed_state_dir};

/// What the origin depends on besides the state directory and the link.
pub struct OriginHost {
    /// `None` when this computer has no readable platform ID.
    pub platform_id: Option<SecretString>,
    pub os_user_id: String,
    pub installed_state_dir: PathBuf,
    pub computer_name: Option<String>,
}

impl OriginHost {
    pub fn current() -> Result<Self, EnvironmentStoreError> {
        #[cfg(unix)]
        let (platform_id, os_user_id) = (
            sigo_platform::host::platform_id(),
            sigo_platform::host::effective_user_id().to_string(),
        );
        #[cfg(not(unix))]
        let (platform_id, os_user_id) = (None, String::new());
        Ok(Self {
            platform_id,
            os_user_id,
            installed_state_dir: account_state_dir()?,
            computer_name: computer_name_override(),
        })
    }
}

/// The state directory of the Installed environment. The home comes from the account database and
/// not from `$HOME`: a test or a development daemon often runs with another `$HOME`, and must not
/// take the place of the daily one. Only a user without an entry falls back to `$HOME`.
fn account_state_dir() -> Result<PathBuf, EnvironmentStoreError> {
    #[cfg(unix)]
    if let Some(user) =
        sigo_platform::host::current_user().map_err(EnvironmentStoreError::AccountDatabase)?
        && !user.home_dir.as_os_str().is_empty()
    {
        return Ok(user.home_dir.join(DEFAULT_STATE_DIR_NAME));
    }
    Ok(installed_state_dir())
}

/// Resolves the origin that the Environment in `store` reports when it links to `account_id` on
/// `service_origin`, or reports again after an upgrade.
///
/// The state directory alone decides between `installed` and `development`, so a caller cannot
/// choose.
pub fn resolve_environment_origin(
    store: &EnvironmentStore,
    service_origin: &str,
    account_id: &str,
) -> Result<ReportedEnvironmentOrigin, EnvironmentStoreError> {
    resolve_environment_origin_on(store, service_origin, account_id, OriginHost::current()?)
}

/// [`resolve_environment_origin`] on a computer that the caller describes.
pub fn resolve_environment_origin_on(
    store: &EnvironmentStore,
    service_origin: &str,
    account_id: &str,
    host: OriginHost,
) -> Result<ReportedEnvironmentOrigin, EnvironmentStoreError> {
    let platform_id = match host.platform_id {
        Some(id) => id,
        None => store.load_or_create_host_key_fallback()?,
    };
    let host_key = derive_host_key(&platform_id, service_origin, account_id, &host.os_user_id);
    let state_dir = resolved(store.state_dir());
    if state_dir == resolved(&host.installed_state_dir) {
        return Ok(ReportedEnvironmentOrigin::Installed { host_key });
    }
    let name = host
        .computer_name
        .unwrap_or_else(|| directory_name(&state_dir));
    Ok(ReportedEnvironmentOrigin::Development {
        host_key,
        label: normalize_label(&name),
    })
}

fn resolved(path: &Path) -> PathBuf {
    canonical_path(path).unwrap_or_else(|_| path.to_path_buf())
}

/// Name of the Git worktree that contains `state_dir`, else of `state_dir` itself, or of its parent
/// when it has the default name and so says nothing.
fn directory_name(state_dir: &Path) -> String {
    let named = state_dir
        .ancestors()
        .find(|dir| dir.join(".git").exists())
        .or_else(|| {
            state_dir
                .parent()
                .filter(|_| state_dir.ends_with(DEFAULT_STATE_DIR_NAME))
        })
        .unwrap_or(state_dir);
    named
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// Shapes a name into a label that the Service accepts, which rejects a malformed one.
fn normalize_label(name: &str) -> String {
    let mut length = 0;
    let label: String = name
        .chars()
        .filter(|c| !c.is_control())
        .skip_while(|c| is_blank(*c))
        .take_while(|c| {
            length += c.len_utf16();
            length <= MAX_ORIGIN_LABEL
        })
        .collect();
    let label = label.trim_end_matches(is_blank);
    if label.is_empty() {
        "development".to_owned()
    } else {
        label.to_owned()
    }
}

/// Whitespace as JavaScript trims it, which includes the byte order mark.
fn is_blank(c: char) -> bool {
    c.is_whitespace() || c == '\u{feff}'
}

#[cfg(test)]
mod tests {
    use super::*;

    const SERVICE: &str = "https://api.sigo.test";
    const PLATFORM_ID: &str = "00000000-1111-2222-3333-444444444444";

    struct Root(PathBuf);

    impl Root {
        fn new() -> Self {
            let name = format!("sigo-origin-{}", uuid::Uuid::new_v4());
            let root = std::env::temp_dir().join(name);
            std::fs::create_dir_all(&root).unwrap();
            Self(root)
        }

        fn store(&self, path: &str) -> EnvironmentStore {
            EnvironmentStore::new(self.0.join(path))
        }

        fn host(&self, platform_id: Option<&str>) -> OriginHost {
            OriginHost {
                platform_id: platform_id.map(|id| SecretString::new(id.to_owned())),
                os_user_id: "501".to_owned(),
                installed_state_dir: self.0.join(".sigo-host"),
                computer_name: None,
            }
        }
    }

    impl Drop for Root {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn host_key(origin: &ReportedEnvironmentOrigin) -> &str {
        match origin {
            ReportedEnvironmentOrigin::Installed { host_key }
            | ReportedEnvironmentOrigin::Development { host_key, .. } => host_key,
        }
    }

    fn label(origin: ReportedEnvironmentOrigin) -> Option<String> {
        match origin {
            ReportedEnvironmentOrigin::Installed { .. } => None,
            ReportedEnvironmentOrigin::Development { label, .. } => Some(label),
        }
    }

    #[test]
    fn the_state_directory_decides_the_kind_and_keeps_the_host_key() {
        let root = Root::new();
        let origin = |path: &str| {
            let host = root.host(Some(PLATFORM_ID));
            resolve_environment_origin_on(&root.store(path), SERVICE, "acct-1", host).unwrap()
        };
        let installed = origin(".sigo-host");
        // The value of the shared vector for the same input.
        assert_eq!(
            installed,
            ReportedEnvironmentOrigin::Installed {
                host_key: "wl9d1V_8LKvhMI7aeEM3gqSUk3SIvrzL5SLIvhaRJfo".to_owned()
            }
        );
        std::fs::create_dir_all(root.0.join("other")).unwrap();
        let other = origin("other/state");
        assert_eq!(host_key(&other), host_key(&installed));
        assert_eq!(label(other).as_deref(), Some("state"));
        // Another spelling of the default directory is still the default directory.
        assert_eq!(origin("other/../.sigo-host/."), installed);
    }

    #[test]
    fn a_daemon_with_another_home_is_never_the_installed_one() {
        let root = Root::new();
        // The default state directory of a process with `HOME=<root>/fake-home`.
        std::fs::create_dir_all(root.0.join("fake-home/.sigo-host")).unwrap();
        let store = root.store("fake-home/.sigo-host");
        let origin = resolve_environment_origin(&store, SERVICE, "acct-1").unwrap();
        assert_eq!(label(origin).as_deref(), Some("fake-home"));

        let account_home = sigo_platform::host::current_user()
            .unwrap()
            .unwrap()
            .home_dir;
        assert_eq!(
            OriginHost::current().unwrap().installed_state_dir,
            account_home.join(".sigo-host")
        );
    }

    #[test]
    fn the_host_key_changes_with_account_service_and_os_user() {
        let root = Root::new();
        let store = root.store(".sigo-host");
        let key = |service: &str, account: &str, user: &str| {
            let mut host = root.host(Some(PLATFORM_ID));
            host.os_user_id = user.to_owned();
            host_key(&resolve_environment_origin_on(&store, service, account, host).unwrap())
                .to_owned()
        };
        let base = key(SERVICE, "acct-1", "501");
        assert_eq!(key(SERVICE, "acct-1", "501"), base);
        assert_ne!(key(SERVICE, "acct-2", "501"), base);
        assert_ne!(key("https://sigo.example", "acct-1", "501"), base);
        assert_ne!(key(SERVICE, "acct-1", "502"), base);
    }

    #[test]
    fn a_computer_without_a_platform_id_keeps_one_key_per_state_directory() {
        let root = Root::new();
        let key = |path: &str, account: &str| {
            let origin =
                resolve_environment_origin_on(&root.store(path), SERVICE, account, root.host(None))
                    .unwrap();
            host_key(&origin).to_owned()
        };
        let first = key(".sigo-host", "acct-1");
        // Every call opens the store again, as a restarted daemon does.
        assert_eq!(key(".sigo-host", "acct-1"), first);
        assert_ne!(key(".sigo-host", "acct-2"), first);
        assert_ne!(key("other", "acct-1"), first);
    }

    #[test]
    fn a_development_label_is_the_computer_name_then_the_worktree_then_the_directory() {
        let root = Root::new();
        std::fs::create_dir_all(root.0.join("feat-1293/.scratch/dev/state")).unwrap();
        std::fs::write(root.0.join("feat-1293/.git"), "gitdir: elsewhere").unwrap();
        let store = root.store("feat-1293/.scratch/dev/state");
        let resolve_label = |name: Option<&str>| {
            let mut host = root.host(Some(PLATFORM_ID));
            host.computer_name = name.map(str::to_owned);
            label(resolve_environment_origin_on(&store, SERVICE, "acct-1", host).unwrap()).unwrap()
        };
        assert_eq!(resolve_label(None), "feat-1293");
        assert_eq!(resolve_label(Some("Studio")), "Studio");
    }

    #[test]
    fn a_label_always_has_a_shape_that_the_service_accepts() {
        assert_eq!(normalize_label(" \u{feff}终端\n工作台\t "), "终端工作台");
        assert_eq!(normalize_label("\u{7}\u{85} "), "development");
        // 64 UTF-16 code units hold 32 of these.
        assert_eq!(normalize_label(&"😀".repeat(40)).chars().count(), 32);
        assert_eq!(
            normalize_label(&format!("{} b", "a".repeat(63))),
            "a".repeat(63)
        );
    }
}
