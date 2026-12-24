//! Child process helpers that strip sensitive Sigo credentials (`SIGO_TOKEN`)
//! before launching external tools such as `$EDITOR` or the system browser.

use std::ffi::OsStr;
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::Duration;

#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};

use uuid::Uuid;

pub const MAX_DOCUMENT_MARKDOWN_BYTES: usize = 512 * 1024;
const SENSITIVE_ENV_VARS: &[&str] = &["SIGO_TOKEN"];

/// Creates a `std::process::Command` with sensitive Sigo credential env vars removed.
pub fn sanitized_command(program: impl AsRef<OsStr>) -> Command {
    let mut cmd = Command::new(program);
    sanitize_std_command(&mut cmd);
    cmd
}

/// Removes sensitive Sigo credential env vars (including `SIGO_TOKEN`) from a `Command`.
pub fn sanitize_std_command(cmd: &mut Command) {
    for var in SENSITIVE_ENV_VARS {
        cmd.env_remove(var);
    }
}

/// Removes sensitive Sigo credential env vars (including `SIGO_TOKEN`) from a Tokio `Command`.
pub fn sanitize_tokio_command(cmd: &mut tokio::process::Command) {
    for var in SENSITIVE_ENV_VARS {
        cmd.env_remove(var);
    }
}

#[derive(Debug)]
pub enum EditorError {
    Io(std::io::Error),
    NonZeroExit(Option<i32>),
    TooLarge,
    InvalidUtf8,
}

impl std::fmt::Display for EditorError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Io(err) => write!(f, "editor I/O error: {err}"),
            Self::NonZeroExit(code) => write!(f, "editor exited with status {code:?}"),
            Self::TooLarge => f.write_str("Document Markdown exceeds 512 KB."),
            Self::InvalidUtf8 => f.write_str("Document is not valid UTF-8."),
        }
    }
}

impl std::error::Error for EditorError {}

struct TempDirGuard(PathBuf);

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// Opens `markdown` in `$EDITOR` (defaulting to `vi`) using a private temporary file,
/// always stripping `SIGO_TOKEN` from the child process environment.
pub fn launch_editor(markdown: &str) -> Result<String, EditorError> {
    let editor = std::env::var("EDITOR")
        .ok()
        .map(|v| v.trim().to_owned())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| "vi".to_owned());
    launch_editor_with_command(markdown, &editor)
}

/// Same as [`launch_editor`], using an explicit editor command string (useful for tests).
pub fn launch_editor_with_command(markdown: &str, editor: &str) -> Result<String, EditorError> {
    let dir_path = std::env::temp_dir().join(format!("sigo-document-{}", Uuid::new_v4()));
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    builder.mode(0o700);
    builder.create(&dir_path).map_err(EditorError::Io)?;
    let _guard = TempDirGuard(dir_path.clone());

    let file_path = dir_path.join("document.md");
    {
        let mut opts = OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        opts.mode(0o600);
        let mut file = opts.open(&file_path).map_err(EditorError::Io)?;
        #[cfg(unix)]
        file.set_permissions(fs::Permissions::from_mode(0o600))
            .map_err(EditorError::Io)?;
        file.write_all(markdown.as_bytes())
            .map_err(EditorError::Io)?;
        file.sync_all().map_err(EditorError::Io)?;
    }

    let mut cmd = sanitized_command("/bin/sh");
    cmd.args(["-c", &format!("{editor} \"$1\""), "sigo-document-editor"])
        .arg(&file_path)
        .stdin(Stdio::inherit())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit());

    let status = cmd.status().map_err(EditorError::Io)?;
    if !status.success() {
        return Err(EditorError::NonZeroExit(status.code()));
    }

    let mut read_opts = OpenOptions::new();
    read_opts.read(true);
    #[cfg(unix)]
    read_opts.custom_flags(libc::O_NOFOLLOW);
    let file = read_opts.open(&file_path).map_err(EditorError::Io)?;
    let meta = file.metadata().map_err(EditorError::Io)?;
    if !meta.is_file() || meta.len() > MAX_DOCUMENT_MARKDOWN_BYTES as u64 {
        return Err(EditorError::TooLarge);
    }
    let mut contents = Vec::new();
    file.take((MAX_DOCUMENT_MARKDOWN_BYTES as u64) + 1)
        .read_to_end(&mut contents)
        .map_err(EditorError::Io)?;
    if contents.len() > MAX_DOCUMENT_MARKDOWN_BYTES {
        return Err(EditorError::TooLarge);
    }
    String::from_utf8(contents).map_err(|_| EditorError::InvalidUtf8)
}

/// What the system launcher did with a link.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Launch {
    Opened,
    /// Nothing on this computer opens the link, or the launcher is missing.
    Refused,
    /// It runs on. `xdg-open` stays in front of a browser that it had to start.
    StillRunning,
}

const LAUNCH_WAIT: Duration = Duration::from_secs(5);

/// Runs the system launcher (`open` on macOS, `xdg-open` on Linux) with `SIGO_TOKEN` stripped.
pub async fn launch_url(args: &[&str]) -> Launch {
    let command = if cfg!(target_os = "macos") {
        "open"
    } else if cfg!(target_os = "linux") {
        "xdg-open"
    } else {
        return Launch::Refused;
    };

    let mut cmd = tokio::process::Command::new(command);
    cmd.args(args);
    run_launcher(cmd, LAUNCH_WAIT).await
}

/// Waits up to `wait` for the launcher and never ends it: the browser may be its child.
async fn run_launcher(mut cmd: tokio::process::Command, wait: Duration) -> Launch {
    sanitize_tokio_command(&mut cmd);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    // Ctrl-C in this terminal must not reach that browser.
    #[cfg(unix)]
    cmd.process_group(0);

    let Ok(mut child) = cmd.spawn() else {
        return Launch::Refused;
    };
    match tokio::time::timeout(wait, child.wait()).await {
        Ok(Ok(status)) if status.success() => Launch::Opened,
        Ok(_) => Launch::Refused,
        Err(_) => Launch::StillRunning,
    }
}

/// Opens an address in the default browser.
pub async fn launch_browser(url: &str) -> bool {
    launch_url(&[url]).await != Launch::Refused
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn sanitized_command_and_editor_strip_sigo_token() {
        // Run a child subshell where SIGO_TOKEN is explicitly injected into the shell wrapper,
        // and verify our sanitized helper removes SIGO_TOKEN while preserving unrelated env vars.
        let mut cmd = sanitized_command("/bin/sh");
        cmd.arg("-c")
            .arg("printf '%s|%s' \"${SIGO_TOKEN-UNSET}\" \"${SIGO_TEST_KEEP-UNSET}\"")
            .env("SIGO_TEST_KEEP", "kept");
        // Even if the parent had SIGO_TOKEN set, `sanitized_command` must have stripped it.
        // We also verify `sanitize_std_command` explicitly clears an env var set on the command.
        let mut cmd2 = Command::new("/bin/sh");
        cmd2.env("SIGO_TOKEN", "sigo_pat_secret_should_not_leak")
            .env("SIGO_TEST_KEEP", "kept");
        sanitize_std_command(&mut cmd2);
        let out = cmd2
            .arg("-c")
            .arg("printf '%s|%s' \"${SIGO_TOKEN-UNSET}\" \"${SIGO_TEST_KEEP-UNSET}\"")
            .output()
            .unwrap();
        assert!(out.status.success());
        assert_eq!(String::from_utf8(out.stdout).unwrap(), "UNSET|kept");

        let out_first = cmd.output().unwrap();
        assert!(out_first.status.success());
        assert!(
            String::from_utf8(out_first.stdout)
                .unwrap()
                .ends_with("|kept")
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_launcher_that_runs_on_is_not_ended() {
        let done = std::env::temp_dir().join(format!("sigo-launcher-{}", Uuid::new_v4()));
        let mut cmd = tokio::process::Command::new("/bin/sh");
        cmd.args(["-c", "sleep 0.5; : >\"$1\"", "_"]).arg(&done);
        let launch = run_launcher(cmd, Duration::from_millis(10)).await;
        assert_eq!(launch, Launch::StillRunning);
        let deadline = std::time::Instant::now() + Duration::from_secs(20);
        while !done.exists() {
            assert!(
                std::time::Instant::now() < deadline,
                "the launcher was ended"
            );
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        fs::remove_file(&done).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn launch_editor_edits_file_and_omits_sigo_token() {
        // Editor script writes whether SIGO_TOKEN was set into the edited file.
        let editor = "/bin/sh -c 'printf \"token=%s\\n\" \"${SIGO_TOKEN-UNSET}\" > \"$1\"' _";
        let edited = launch_editor_with_command("initial", editor).unwrap();
        assert_eq!(edited, "token=UNSET\n");
    }

    #[cfg(unix)]
    #[test]
    fn launch_editor_rejects_oversized_document() {
        let editor = "/bin/sh -c 'dd if=/dev/zero of=\"$1\" bs=1024 count=520 2>/dev/null' _";
        let err = launch_editor_with_command("initial", editor).unwrap_err();
        assert!(matches!(err, EditorError::TooLarge));
    }
}
