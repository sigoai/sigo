//! The login item that versions before SIGO-1213 added through System Events.

#[cfg(target_os = "macos")]
use sigo_desktop_supervisor::login_item::LoginItemError;

/// Removes that login item and returns how many there were. macOS may ask the user for Automation
/// permission, so only the one-time migration may call this.
#[cfg(target_os = "macos")]
pub(super) fn remove_system_events_item() -> Result<u32, LoginItemError> {
    const SCRIPT: &str = r#"tell application "System Events"
set itemCount to count of (every login item whose name is "Sigo")
if itemCount > 0 then delete (every login item whose name is "Sigo")
return itemCount
end tell"#;
    let output = std::process::Command::new("/usr/bin/osascript")
        .args(["-e", SCRIPT])
        .stdin(std::process::Stdio::null())
        .output()
        .map_err(|error| LoginItemError::ScriptNotRun(error.to_string()))?;
    if !output.status.success() {
        return Err(LoginItemError::Refused(
            String::from_utf8_lossy(&output.stderr).trim().to_owned(),
        ));
    }
    let answer = String::from_utf8_lossy(&output.stdout);
    answer
        .trim()
        .parse()
        .map_err(|_| LoginItemError::UnexpectedAnswer(answer.trim().to_owned()))
}
