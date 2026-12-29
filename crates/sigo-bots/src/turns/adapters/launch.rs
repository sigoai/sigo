//! Private working directory and minimal login environment for subscription CLI turns.
#[cfg(unix)]
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::process::Stdio;

use sigo_model_access::ModelAccessServiceState;
use tokio::process::Command;

use super::DISABLED_NATIVE_TOOLS;
use super::mcp_bridge::{CliMcpBridge, MCP_TOKEN_ENV};

/// A new private working directory for every process, including resumes. Keep the
/// login home intact and the bridge configuration outside the working directory.
pub(super) struct TurnDirectory(pub(super) PathBuf);

/// What the directories of the turns of one Runtime begin with. They are not in the state directory:
/// a CLI also reads instructions from the folders above the one it works in.
fn prefix(state_dir: &Path) -> String {
    let mut whose = sigo_platform::digest::sha256_hex(state_dir.as_os_str().as_encoded_bytes());
    whose.truncate(16);
    format!("sigo-brain-{whose}-")
}

/// Before the first turn: a Runtime that was killed left the directories of its turns, and in them
/// the pictures of their prompts.
pub(crate) fn delete_left_directories(state_dir: &Path) -> std::io::Result<()> {
    let prefix = prefix(state_dir);
    for entry in std::fs::read_dir(std::env::temp_dir())? {
        let entry = entry?;
        let is_ours = entry.file_name().to_string_lossy().starts_with(&prefix);
        if is_ours && entry.file_type()?.is_dir() {
            std::fs::remove_dir_all(entry.path())?;
        }
    }
    Ok(())
}

impl TurnDirectory {
    pub(super) fn create(state_dir: &Path) -> std::io::Result<Self> {
        let name = format!("{}{}", prefix(state_dir), uuid::Uuid::new_v4());
        let path = std::env::temp_dir().join(name);
        let mut builder = std::fs::DirBuilder::new();
        #[cfg(unix)]
        builder.mode(0o700);
        builder.create(&path)?;
        Ok(Self(path))
    }
}

impl Drop for TurnDirectory {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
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
        env.insert(
            "SIGO_MCP_CONFIG".to_owned(),
            bridge.config_path.to_string_lossy().into_owned(),
        );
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_a_killed_runtime_left_is_deleted_and_no_other_directory() {
        let state = std::env::temp_dir().join(format!("sigo-launch-{}", uuid::Uuid::new_v4()));
        let left = TurnDirectory::create(&state).unwrap();
        std::fs::write(left.0.join("att_1.png"), "picture").unwrap();
        let of_another = TurnDirectory::create(&state.join("other")).unwrap();
        delete_left_directories(&state).unwrap();
        assert!(!left.0.exists());
        assert!(of_another.0.exists());
    }
}
