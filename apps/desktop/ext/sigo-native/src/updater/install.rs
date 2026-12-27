//! Replacing the installed app, with `nsh-updater` (NSH's own updater) doing the replacing.

use std::path::Path;

use nsh_updater::install::{Installation, Staged};
use sigo_desktop_updater::{AppInstaller, InstallError, PreparedUpdate, Relaunch, bundle_of};

/// Replaces the running `.app`.
pub(super) struct BundleInstaller;

/// `None` for a development host.
fn running_bundle() -> Option<Installation> {
    let executable = std::env::current_exe().ok()?;
    Installation::directory(bundle_of(&executable)?, &executable)
}

impl AppInstaller for BundleInstaller {
    /// Not for an app in a place the user cannot write, such as a disk image.
    fn can_install(&self) -> bool {
        running_bundle().is_some_and(|installation| {
            installation.remove_leftovers();
            installation.can_install()
        })
    }

    fn prepare(&self, archive: &Path) -> Result<Box<dyn PreparedUpdate>, InstallError> {
        let installation = running_bundle().ok_or("Sigo does not run from an app bundle")?;
        Ok(Box::new(StagedBundle(installation.stage(archive)?)))
    }
}

struct StagedBundle(Staged);

impl PreparedUpdate for StagedBundle {
    fn install(self: Box<Self>, relaunch: Relaunch) -> Result<(), InstallError> {
        if let Err(error) = relaunch.start(&self.0.finish()?) {
            tracing::warn!(%error, "the updated app does not start by itself");
        }
        Ok(())
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use std::fs;
    use std::path::PathBuf;
    use std::process::{Command, Stdio};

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
        let installation =
            Installation::directory(&installed, &installed.join("Contents/MacOS/Sigo")).unwrap();
        let inode = fs::metadata(&installed).unwrap().ino();

        let prepared = Box::new(StagedBundle(installation.stage(&downloaded).unwrap()));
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
        let installation =
            Installation::directory(&installed, &installed.join("Contents/MacOS/Sigo")).unwrap();
        assert!(installation.stage(&downloaded).is_err());
        assert_eq!(installed_version(&installed), "old");
        assert_eq!(entries(&root.join("Applications")), ["Sigo.app"]);
        fs::remove_dir_all(&root).unwrap();
    }
}
