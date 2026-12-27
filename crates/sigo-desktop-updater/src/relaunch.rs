//! Starting the installed version once this one is gone.

use std::io;
use std::path::Path;
use std::process::{Command, Stdio};

/// How long the new version waits for this one to exit. An app that hangs as it quits must not
/// keep the new one away.
const EXIT_WAIT_SECS: u32 = 10;

/// How Sigo comes back after an install.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Relaunch {
    /// In front, because the user asked for it.
    Front,
    /// With its window, but behind the app in use.
    Behind,
    /// In the menu bar only. Not coming back would take the menu of this computer away.
    Hidden,
    /// Not at all: the user quit.
    Never,
}

impl Relaunch {
    /// Has the app of `executable` start once this process has exited.
    pub fn start(self, executable: &Path) -> io::Result<()> {
        match bundle_of(executable)
            .and_then(|bundle| relaunch_command(bundle, self, std::process::id()))
        {
            Some(mut command) => command.spawn().map(drop),
            None => Ok(()),
        }
    }
}

/// The `.app` that `executable` runs from: `None` for a development host.
#[must_use]
pub fn bundle_of(executable: &Path) -> Option<&Path> {
    let bundle = executable.ancestors().nth(3)?;
    (bundle.extension()? == "app").then_some(bundle)
}

/// Opens `bundle` once process `pid` has exited, so that two copies of Sigo never run side by side
/// (as NSH's own restart does, which can only bring an app back in front).
fn relaunch_command(bundle: &Path, relaunch: Relaunch, pid: u32) -> Option<Command> {
    let wait = format!(
        "n=0; while kill -0 {pid} 2>/dev/null && [ $n -lt {} ]; do sleep 0.1; n=$((n+1)); done; \
         exec /usr/bin/open -n \"$@\"",
        EXIT_WAIT_SECS * 10
    );
    let mut command = Command::new("/bin/sh");
    command.args(["-c", &wait, "sigo-relaunch"]);
    match relaunch {
        Relaunch::Never => return None,
        Relaunch::Front => command.arg(bundle),
        Relaunch::Behind => command.arg("-g").arg(bundle),
        Relaunch::Hidden => command.arg("-g").arg(bundle).args(["--args", "--hidden"]),
    };
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt as _;
        // Whatever ends the group of this process must not end the wait.
        command.process_group(0);
    }
    Some(command)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_new_version_starts_after_this_one_and_as_quietly_as_asked() {
        let bundle = Path::new("/Applications/Sigo.app");
        let arguments = |relaunch| {
            relaunch_command(bundle, relaunch, 42).map(|command| {
                command
                    .get_args()
                    .skip(3)
                    .map(|argument| argument.to_str().unwrap().to_owned())
                    .collect::<Vec<_>>()
            })
        };
        assert_eq!(
            arguments(Relaunch::Front).unwrap(),
            ["/Applications/Sigo.app"]
        );
        assert_eq!(
            arguments(Relaunch::Behind).unwrap(),
            ["-g", "/Applications/Sigo.app"]
        );
        assert_eq!(
            arguments(Relaunch::Hidden).unwrap(),
            ["-g", "/Applications/Sigo.app", "--args", "--hidden"]
        );
        assert_eq!(arguments(Relaunch::Never), None);
    }
}
