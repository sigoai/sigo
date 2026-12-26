//! Decides what the Environment of a state directory is on this computer (ADR-0100).

use std::path::{Path, PathBuf};

use sigo_service_client::environment_origin::{
    MAX_ORIGIN_LABEL, ReportedEnvironmentOrigin, derive_host_key,
};
use sigo_types::id::AccountId;
use sigo_types::secret::SecretString;

use crate::environment_store::{
    COMPUTER_NAME_MAX_LEN, EnvironmentStore, EnvironmentStoreError, computer_name_override,
    system_computer_name,
};
use crate::paths::{DEFAULT_STATE_DIR_NAME, canonical_path, installed_state_dir};

/// What the origin depends on besides the state directory and the link.
pub struct OriginHost {
    /// `None` when this computer has no readable platform ID.
    pub platform_id: Option<SecretString>,
    pub os_user_id: Option<u32>,
    pub installed_state_dir: PathBuf,
    /// The name in the system settings of this computer.
    pub computer_name: String,
    /// `SIGO_COMPUTER_NAME`, which is both the whole name and the label.
    pub name_override: Option<String>,
}

impl OriginHost {
    pub fn current() -> Result<Self, EnvironmentStoreError> {
        #[cfg(unix)]
        let (platform_id, os_user_id) = (
            sigo_platform::host::platform_id(),
            Some(sigo_platform::host::effective_user_id()),
        );
        #[cfg(not(unix))]
        let (platform_id, os_user_id) = (None, None);
        Ok(Self {
            platform_id,
            os_user_id,
            installed_state_dir: account_state_dir()?,
            computer_name: system_computer_name(),
            name_override: computer_name_override(),
        })
    }
}

/// The state directory of the Installed environment. The home comes from the account database and
/// not from `$HOME`: a test or a development daemon often runs with another `$HOME`, and must not
/// take the place of the daily one. Only a user without an entry falls back to `$HOME`.
pub fn account_state_dir() -> Result<PathBuf, EnvironmentStoreError> {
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
pub async fn resolve_environment_origin(
    store: &EnvironmentStore,
    service_origin: &str,
    account_id: &AccountId,
) -> Result<ReportedEnvironmentOrigin, EnvironmentStoreError> {
    resolve_environment_origin_on(store, service_origin, account_id, &OriginHost::current()?).await
}

/// [`resolve_environment_origin`] on a computer that the caller describes.
pub async fn resolve_environment_origin_on(
    store: &EnvironmentStore,
    service_origin: &str,
    account_id: &AccountId,
    host: &OriginHost,
) -> Result<ReportedEnvironmentOrigin, EnvironmentStoreError> {
    let fallback;
    let platform_id = if let Some(id) = &host.platform_id {
        id
    } else {
        fallback = store.load_or_create_host_key_fallback().await?;
        &fallback
    };
    let host_key = derive_host_key(
        platform_id,
        service_origin,
        account_id.as_str(),
        &host
            .os_user_id
            .map_or_else(String::new, |uid| uid.to_string()),
    );
    let Some(home) = DevelopmentHome::of(store.state_dir(), host) else {
        return Ok(ReportedEnvironmentOrigin::Installed { host_key });
    };
    let label = normalize_label(host.name_override.as_deref().unwrap_or(&home.directory));
    Ok(ReportedEnvironmentOrigin::Development { host_key, label })
}

/// The name that this Computer reports when it links, and shows until then: a valid
/// `SIGO_COMPUTER_NAME`, else the name of the computer, to which a Development environment adds its
/// worktree. To show this Computer, use [`EnvironmentStore::computer_name`].
pub fn default_environment_name(state_dir: &Path) -> String {
    OriginHost::current().map_or_else(
        // Without the account database nobody knows the kind, and linking fails as well.
        |_| computer_name_override().unwrap_or_else(system_computer_name),
        |host| default_environment_name_on(state_dir, &host),
    )
}

/// [`default_environment_name`] on a computer that the caller describes.
pub fn default_environment_name_on(state_dir: &Path, host: &OriginHost) -> String {
    if let Some(name) = &host.name_override {
        return name.clone();
    }
    let Some(home) = DevelopmentHome::of(state_dir, host) else {
        return host.computer_name.clone();
    };
    let worktree = if home.is_primary_checkout {
        "main"
    } else {
        &home.directory
    };
    // A long computer name gives way, so that two worktrees always read differently.
    let suffix = format!(
        " ({})",
        first_characters(worktree, COMPUTER_NAME_MAX_LEN - 4)
    );
    let room = COMPUTER_NAME_MAX_LEN - suffix.chars().count();
    format!("{}{suffix}", first_characters(&host.computer_name, room))
}

fn first_characters(text: &str, count: usize) -> String {
    let printable = text.chars().filter(|c| !c.is_control());
    printable
        .take(count)
        .collect::<String>()
        .trim_end()
        .to_owned()
}

/// Where a Development environment keeps its state.
struct DevelopmentHome {
    /// See [`named_directory`].
    directory: String,
    /// `.git` is a directory only there; a linked worktree has a file.
    is_primary_checkout: bool,
}

impl DevelopmentHome {
    /// `None` for the Installed environment.
    fn of(state_dir: &Path, host: &OriginHost) -> Option<Self> {
        let state_dir = resolved(state_dir);
        if state_dir == resolved(&host.installed_state_dir) {
            return None;
        }
        let named = named_directory(&state_dir);
        Some(Self {
            directory: named
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_default(),
            is_primary_checkout: named.join(".git").is_dir(),
        })
    }
}

fn resolved(path: &Path) -> PathBuf {
    canonical_path(path).unwrap_or_else(|_| path.to_path_buf())
}

/// The Git worktree that contains `state_dir`, else `state_dir` itself, or its parent when it has
/// the default name and so says nothing.
fn named_directory(state_dir: &Path) -> &Path {
    state_dir
        .ancestors()
        .find(|dir| dir.join(".git").exists())
        .or_else(|| {
            state_dir
                .parent()
                .filter(|_| state_dir.ends_with(DEFAULT_STATE_DIR_NAME))
        })
        .unwrap_or(state_dir)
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
                os_user_id: Some(501),
                installed_state_dir: self.0.join(".sigo-host"),
                computer_name: "MacBook Pro".to_owned(),
                name_override: None,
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

    #[tokio::test]
    async fn the_state_directory_decides_the_kind_and_keeps_the_host_key() {
        let root = Root::new();
        let origin = async |path: &str| {
            let host = root.host(Some(PLATFORM_ID));
            resolve_environment_origin_on(
                &root.store(path),
                SERVICE,
                &"acct-1".parse().unwrap(),
                &host,
            )
            .await
            .unwrap()
        };
        let installed = origin(".sigo-host").await;
        // The value of the shared vector for the same input.
        assert_eq!(
            installed,
            ReportedEnvironmentOrigin::Installed {
                host_key: "wl9d1V_8LKvhMI7aeEM3gqSUk3SIvrzL5SLIvhaRJfo".to_owned()
            }
        );
        std::fs::create_dir_all(root.0.join("other")).unwrap();
        let other = origin("other/state").await;
        assert_eq!(host_key(&other), host_key(&installed));
        assert_eq!(label(other).as_deref(), Some("state"));
        // Another spelling of the default directory is still the default directory.
        assert_eq!(origin("other/../.sigo-host/.").await, installed);
    }

    #[tokio::test]
    async fn a_daemon_with_another_home_is_never_the_installed_one() {
        let root = Root::new();
        // The default state directory of a process with `HOME=<root>/fake-home`.
        std::fs::create_dir_all(root.0.join("fake-home/.sigo-host")).unwrap();
        let store = root.store("fake-home/.sigo-host");
        let origin = resolve_environment_origin(&store, SERVICE, &"acct-1".parse().unwrap())
            .await
            .unwrap();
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

    #[tokio::test]
    async fn the_host_key_changes_with_account_service_and_os_user() {
        let root = Root::new();
        let store = root.store(".sigo-host");
        let key = async |service: &str, account: &str, user: &str| {
            let mut host = root.host(Some(PLATFORM_ID));
            host.os_user_id = Some(user.parse().unwrap());
            host_key(
                &resolve_environment_origin_on(&store, service, &account.parse().unwrap(), &host)
                    .await
                    .unwrap(),
            )
            .to_owned()
        };
        let base = key(SERVICE, "acct-1", "501").await;
        assert_eq!(key(SERVICE, "acct-1", "501").await, base);
        assert_ne!(key(SERVICE, "acct-2", "501").await, base);
        assert_ne!(key("https://sigo.example", "acct-1", "501").await, base);
        assert_ne!(key(SERVICE, "acct-1", "502").await, base);
    }

    #[tokio::test]
    async fn a_computer_without_a_platform_id_keeps_one_key_per_state_directory() {
        let root = Root::new();
        let key = async |path: &str, account: &str| {
            let origin = resolve_environment_origin_on(
                &root.store(path),
                SERVICE,
                &account.parse().unwrap(),
                &root.host(None),
            )
            .await
            .unwrap();
            host_key(&origin).to_owned()
        };
        let first = key(".sigo-host", "acct-1").await;
        // Every call opens the store again, as a restarted daemon does.
        assert_eq!(key(".sigo-host", "acct-1").await, first);
        assert_ne!(key(".sigo-host", "acct-2").await, first);
        assert_ne!(key("other", "acct-1").await, first);
    }

    #[tokio::test]
    async fn a_development_label_is_the_computer_name_then_the_worktree_then_the_directory() {
        let root = Root::new();
        std::fs::create_dir_all(root.0.join("feat-1293/.scratch/dev/state")).unwrap();
        std::fs::write(root.0.join("feat-1293/.git"), "gitdir: elsewhere").unwrap();
        let store = root.store("feat-1293/.scratch/dev/state");
        let resolve_label = async |name: Option<&str>| {
            let mut host = root.host(Some(PLATFORM_ID));
            host.name_override = name.map(str::to_owned);
            label(
                resolve_environment_origin_on(&store, SERVICE, &"acct-1".parse().unwrap(), &host)
                    .await
                    .unwrap(),
            )
            .unwrap()
        };
        assert_eq!(resolve_label(None).await, "feat-1293");
        assert_eq!(resolve_label(Some("Studio")).await, "Studio");
    }

    #[tokio::test]
    async fn a_development_environment_adds_its_worktree_to_the_name() {
        let root = Root::new();
        let state = root.0.join("feat-1293/.scratch/dev/state");
        std::fs::create_dir_all(&state).unwrap();
        let git = root.0.join("feat-1293/.git");
        std::fs::write(&git, "gitdir: elsewhere").unwrap();
        let mut host = root.host(None);
        let name = |host: &OriginHost| default_environment_name_on(&state, host);
        assert_eq!(name(&host), "MacBook Pro (feat-1293)");
        assert_eq!(
            default_environment_name_on(&host.installed_state_dir, &host),
            "MacBook Pro"
        );

        // The primary checkout is `main`, whatever its directory is called.
        std::fs::remove_file(&git).unwrap();
        std::fs::create_dir(&git).unwrap();
        assert_eq!(name(&host), "MacBook Pro (main)");
        let store = EnvironmentStore::new(&state);
        let origin =
            resolve_environment_origin_on(&store, SERVICE, &"acct-1".parse().unwrap(), &host)
                .await
                .unwrap();
        assert_eq!(label(origin).as_deref(), Some("feat-1293"));

        host.computer_name = "\u{7535}\u{8111}".repeat(32);
        let long = name(&host);
        assert_eq!(long.chars().count(), COMPUTER_NAME_MAX_LEN);
        assert!(long.ends_with(" (main)"));
        host.name_override = Some("Studio".to_owned());
        assert_eq!(name(&host), "Studio");
    }

    #[tokio::test]
    async fn a_label_always_has_a_shape_that_the_service_accepts() {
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
