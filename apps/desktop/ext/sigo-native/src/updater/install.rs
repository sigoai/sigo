//! Replacing the installed app, with `nsh-updater` (NSH's own updater) doing the replacing.
//!
//! An update is unpacked and checked as soon as it is downloaded. Installing it then only renames,
//! so a restart or a quit never waits for `tar` or `codesign`.

use std::path::Path;
#[cfg(any(test, feature = "automation"))]
use std::path::PathBuf;
use std::process::{Command, Stdio};

use nsh_updater::install::{Installation, Staged};

/// How long the new version waits for this one to exit. An app that hangs as it quits must not
/// keep the new one away.
const EXIT_WAIT_SECS: u32 = 10;

/// How Sigo comes back after an install.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Relaunch {
    /// In front, because the user asked for it.
    Front,
    /// With its window, but behind the app in use.
    Behind,
    /// In the menu bar only. Not coming back would take the menu of this computer away.
    Hidden,
    /// Not at all: the user quit.
    Never,
}

/// What replaces the running app.
#[derive(Debug, Clone)]
pub(crate) enum Installer {
    Bundle(Installation),
    /// Writes one line for each install to `test-installs.log` instead of replacing the app under
    /// test, so that a spec can read it after the app is gone.
    #[cfg(any(test, feature = "automation"))]
    Recorded {
        log: PathBuf,
        fails: std::sync::Arc<std::sync::atomic::AtomicBool>,
    },
}

/// An update that is checked and waits beside the app. Dropping it removes it.
#[derive(Debug)]
pub(super) enum PreparedUpdate {
    Bundle(Staged),
    #[cfg(any(test, feature = "automation"))]
    Recorded {
        log: PathBuf,
        fails: std::sync::Arc<std::sync::atomic::AtomicBool>,
    },
}

impl Installer {
    /// The running `.app`. `None` for a development host and for an app in a place the user cannot
    /// write, such as a disk image: those get the download page.
    pub(super) fn current() -> Option<Self> {
        let executable = std::env::current_exe().ok()?;
        let bundle = executable.ancestors().nth(3)?;
        if bundle.extension()? != "app" {
            return None;
        }
        let installation = Installation::directory(bundle, &executable)?;
        installation.remove_leftovers();
        installation
            .can_install()
            .then_some(Self::Bundle(installation))
    }

    #[cfg(any(test, feature = "automation"))]
    pub(super) fn recorded(data_dir: &Path) -> Self {
        Self::Recorded {
            log: data_dir.join("test-installs.log"),
            fails: std::sync::Arc::default(),
        }
    }

    /// Unpacks and checks a downloaded archive. It takes seconds.
    pub(super) fn prepare(&self, archive: &Path) -> Result<PreparedUpdate, nsh_updater::Error> {
        match self {
            Self::Bundle(installation) => installation.stage(archive).map(PreparedUpdate::Bundle),
            #[cfg(any(test, feature = "automation"))]
            Self::Recorded { log, fails } => Ok(PreparedUpdate::Recorded {
                log: log.clone(),
                fails: std::sync::Arc::clone(fails),
            }),
        }
    }
}

impl PreparedUpdate {
    /// Puts the update in the place of the app, and has it start once this process is gone. On a
    /// failure the installed app is as it was.
    pub(super) fn install(self, relaunch: Relaunch) -> Result<(), nsh_updater::Error> {
        match self {
            Self::Bundle(staged) => {
                let executable = staged.finish()?;
                if let Some(bundle) = executable.ancestors().nth(3)
                    && let Some(mut command) =
                        relaunch_command(bundle, relaunch, std::process::id())
                    && let Err(error) = command.spawn()
                {
                    tracing::warn!(%error, "the updated app does not start by itself");
                }
                Ok(())
            }
            #[cfg(any(test, feature = "automation"))]
            Self::Recorded { log, fails } => {
                use std::io::Write as _;
                if fails.load(std::sync::atomic::Ordering::Acquire) {
                    return Err(nsh_updater::Error::Install("asked to fail".to_owned()));
                }
                let mut log = std::fs::OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(log)?;
                writeln!(log, "{relaunch:?}")?;
                Ok(())
            }
        }
    }
}

/// Opens `bundle` once process `pid` has exited, so that two copies of Sigo never run side by side
/// (as `nsh_core::restart` does, which can only bring an app back in front).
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

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use std::fs;

    use super::*;

    fn run(command: &mut Command) {
        assert!(command.status().unwrap().success(), "{command:?}");
    }

    /// A minimal signed `Sigo.app` in `dir` whose program prints `version`.
    fn signed_app(dir: &Path, version: &str) -> PathBuf {
        use std::os::unix::fs::PermissionsExt as _;
        let app = dir.join("Sigo.app");
        let programs = app.join("Contents/MacOS");
        fs::create_dir_all(&programs).unwrap();
        fs::write(
            app.join("Contents/Info.plist"),
            "<?xml version=\"1.0\"?><plist version=\"1.0\"><dict>\
             <key>CFBundleExecutable</key><string>Sigo</string>\
             <key>CFBundleIdentifier</key><string>sh.sigo.test</string></dict></plist>",
        )
        .unwrap();
        let program = programs.join("Sigo");
        fs::write(&program, format!("#!/bin/sh\necho {version}\n")).unwrap();
        fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap();
        run(Command::new("/usr/bin/codesign")
            .args(["--force", "--sign", "-"])
            .arg(&app)
            .stderr(Stdio::null()));
        app
    }

    fn archive(app: &Path, to: &Path) {
        run(Command::new("/usr/bin/tar")
            .arg("-czf")
            .arg(to)
            .arg("-C")
            .arg(app.parent().unwrap())
            .arg("Sigo.app"));
    }

    fn installed_version(app: &Path) -> String {
        let output = Command::new(app.join("Contents/MacOS/Sigo"))
            .output()
            .unwrap();
        String::from_utf8(output.stdout).unwrap().trim().to_owned()
    }

    fn entries(dir: &Path) -> Vec<String> {
        let mut names: Vec<_> = fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn a_prepared_update_replaces_the_app_only_when_it_installs() {
        use std::os::unix::fs::MetadataExt as _;
        let root = std::env::temp_dir().join(format!("sigo-install-{}", uuid::Uuid::new_v4()));
        let installed = signed_app(&root.join("Applications"), "old");
        let downloaded = root.join("update.tar.gz");
        archive(&signed_app(&root.join("build"), "new"), &downloaded);
        let installer = Installer::Bundle(
            Installation::directory(&installed, &installed.join("Contents/MacOS/Sigo")).unwrap(),
        );
        let inode = fs::metadata(&installed).unwrap().ino();

        let prepared = installer.prepare(&downloaded).unwrap();
        assert_eq!(installed_version(&installed), "old");
        prepared.install(Relaunch::Never).unwrap();
        assert_eq!(installed_version(&installed), "new");
        // The Dock follows the directory of the bundle.
        assert_eq!(fs::metadata(&installed).unwrap().ino(), inode);
        assert_eq!(entries(&root.join("Applications")), ["Sigo.app"]);
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn an_update_with_a_broken_signature_is_refused_before_it_is_offered() {
        let root = std::env::temp_dir().join(format!("sigo-install-{}", uuid::Uuid::new_v4()));
        let installed = signed_app(&root.join("Applications"), "old");
        let changed = signed_app(&root.join("build"), "new");
        fs::write(
            changed.join("Contents/MacOS/Sigo"),
            "#!/bin/sh\necho evil\n",
        )
        .unwrap();
        let downloaded = root.join("update.tar.gz");
        archive(&changed, &downloaded);
        let installer = Installer::Bundle(
            Installation::directory(&installed, &installed.join("Contents/MacOS/Sigo")).unwrap(),
        );
        assert!(installer.prepare(&downloaded).is_err());
        assert_eq!(installed_version(&installed), "old");
        assert_eq!(entries(&root.join("Applications")), ["Sigo.app"]);
        fs::remove_dir_all(&root).unwrap();
    }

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
