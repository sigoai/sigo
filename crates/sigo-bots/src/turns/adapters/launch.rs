//! Private working directory, minimal login environment and guard for the processes of subscription CLIs.
#[cfg(unix)]
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::process::Stdio;

use sigo_model_access::ModelAccessServiceState;
use tokio::process::Command;

use super::DISABLED_NATIVE_TOOLS;
use super::mcp_bridge::{CliMcpBridge, MCP_TOKEN_ENV};

/// A new private working directory for every process, including resumes. It goes with the process.
/// Keep the login home intact and the bridge configuration outside the working directory.
pub(super) struct PrivateDirectory(
    pub(super) PathBuf,
    /// What Claude Code keeps for it. It is empty when the session of its process is another folder's.
    Option<PathBuf>,
);

/// What the directories of the processes of one Runtime begin with. They are not in the state directory:
/// a CLI also reads instructions from the folders above the one it works in.
fn prefix(state_dir: &Path) -> String {
    let mut whose = sigo_platform::digest::sha256_hex(state_dir.as_os_str().as_encoded_bytes());
    whose.truncate(16);
    format!("sigo-brain-{whose}-")
}

/// Whether `folder`, a name that Claude Code makes of the path of a directory, stands for one of these.
pub(crate) fn is_private_directory(folder: &str) -> bool {
    let Some((_, own)) = folder.rsplit_once("-sigo-brain-") else {
        return false;
    };
    own.split_once('-').is_some_and(|(whose, id)| {
        whose.len() == 16
            && whose.bytes().all(|byte| byte.is_ascii_hexdigit())
            && id.len() == 36
            && uuid::Uuid::try_parse(id).is_ok()
    })
}

/// The folder in `projects` that Claude Code keeps for the working directory `path`: every character of the path that
/// is no letter and no digit is a dash.
fn claude_folder(projects: &Path, path: &Path) -> Option<PathBuf> {
    let path = path.canonicalize().ok()?;
    let name = path
        .to_str()?
        .replace(|c: char| !c.is_ascii_alphanumeric(), "-");
    Some(projects.join(name))
}

/// Before the first turn: a Runtime that was killed left the directories of its processes, and in them
/// the pictures of their prompts, and beside them the configurations of their bridges.
pub(crate) fn delete_left_directories(state_dir: &Path) -> std::io::Result<()> {
    let prefix = prefix(state_dir);
    for entry in std::fs::read_dir(std::env::temp_dir())? {
        let entry = entry?;
        if !entry.file_name().to_string_lossy().starts_with(&prefix) {
            continue;
        }
        let kind = entry.file_type()?;
        if kind.is_dir() {
            std::fs::remove_dir_all(entry.path())?;
        } else if kind.is_file() {
            std::fs::remove_file(entry.path())?;
        }
    }
    Ok(())
}

impl PrivateDirectory {
    pub(super) fn create(state_dir: &Path) -> std::io::Result<Self> {
        let name = format!("{}{}", prefix(state_dir), uuid::Uuid::new_v4());
        let path = std::env::temp_dir().join(name);
        let mut builder = std::fs::DirBuilder::new();
        #[cfg(unix)]
        builder.mode(0o700);
        builder.create(&path)?;
        Ok(Self(path, None))
    }

    pub(super) fn of_claude(&mut self) {
        let projects = super::claude::config_dir().map(|dir| dir.join("projects"));
        self.1 = projects.and_then(|projects| claude_folder(&projects, &self.0));
    }

    pub(super) fn bridge_config(&self) -> PathBuf {
        self.0.with_extension("json")
    }

    /// Between two turns of one process: Claude Code leaves a copy of each picture of a prompt here.
    pub(super) fn clear(&self) -> std::io::Result<()> {
        for entry in std::fs::read_dir(&self.0)? {
            let entry = entry?;
            if entry.file_type()?.is_dir() {
                std::fs::remove_dir_all(entry.path())?;
            } else {
                std::fs::remove_file(entry.path())?;
            }
        }
        Ok(())
    }
}

impl Drop for PrivateDirectory {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
        if let Some(folder) = &self.1 {
            crate::cli_sessions::delete_claude_folder(folder);
        }
    }
}

pub(super) fn provider_command(
    executable_path: &str,
    args: &[String],
    mcp_bridge: Option<&CliMcpBridge>,
) -> Command {
    let mut env = ModelAccessServiceState::login_shell_environment();
    if let Some(parent) = Path::new(executable_path).parent().and_then(|p| p.to_str()) {
        let base_path = env
            .get("PATH")
            .cloned()
            .unwrap_or_else(|| "/usr/bin:/bin".to_owned());
        env.insert("PATH".to_owned(), format!("{parent}:{base_path}"));
    }
    env.insert("SIGO_BRAIN_MODE".to_owned(), "1".to_owned());
    env.insert(
        "SIGO_DISABLED_TOOLS".to_owned(),
        DISABLED_NATIVE_TOOLS.to_owned(),
    );
    if let Some(bridge) = mcp_bridge {
        env.insert("SIGO_MCP_URL".to_owned(), bridge.url.clone());
        env.insert(
            MCP_TOKEN_ENV.to_owned(),
            bridge.token.expose_secret().to_owned(),
        );
        if let Some(path) = &bridge.config_path {
            let path = path.to_string_lossy().into_owned();
            env.insert("SIGO_MCP_CONFIG".to_owned(), path);
        }
    }

    let mut cmd = Command::new(executable_path);
    cmd.args(args)
        .env_clear()
        .envs(env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    cmd.process_group(0);

    cmd
}

/// Ends the process group `leader` when this Runtime is gone, however it went. A CLI ends by itself
/// only once it has read that its input is closed, and one that works goes on until its answer is
/// complete. The guard waits for the same signal and does nothing else. Drop it before the group is
/// gone, so that it never ends another process with the same number.
#[cfg(unix)]
pub(super) fn guard(leader: u32) -> std::io::Result<tokio::process::Child> {
    Command::new("/bin/sh")
        .args(["-c", r#"read -r _; kill -9 "-$1""#, "sigo-cli-guard"])
        .arg(leader.to_string())
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        // A signal to the group of the Runtime must not end it first.
        .process_group(0)
        .kill_on_drop(true)
        .spawn()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_a_killed_runtime_left_is_deleted_and_no_other_directory() {
        let state = std::env::temp_dir().join(format!("sigo-launch-{}", uuid::Uuid::new_v4()));
        let left = PrivateDirectory::create(&state).unwrap();
        std::fs::write(left.0.join("att_1.png"), "picture").unwrap();
        std::fs::write(left.bridge_config(), "token").unwrap();
        let of_another = PrivateDirectory::create(&state.join("other")).unwrap();
        delete_left_directories(&state).unwrap();
        assert!(!left.0.exists() && !left.bridge_config().exists());
        assert!(of_another.0.exists());
    }
}
