use std::os::unix::fs::PermissionsExt;
use std::process::Command;

use super::*;
use crate::shell_path::tests::TestHome;

fn install_runtime(home: &Path, version: &str) {
    let store = runtime_store_dir(home);
    let release = store.join("versions").join(version);
    fs::create_dir_all(&release).unwrap();
    let executable = release.join("sigo");
    fs::write(
        &executable,
        format!("#!/bin/sh\necho \"{version} $*\"\nexit 7\n"),
    )
    .unwrap();
    fs::set_permissions(&executable, fs::Permissions::from_mode(0o755)).unwrap();
    let _ = fs::remove_file(store.join("current"));
    symlink(format!("versions/{version}"), store.join("current")).unwrap();
}

fn path_text(command: &SigoCommand) -> String {
    command.path.to_string_lossy().into_owned()
}

#[test]
fn the_command_follows_the_selected_runtime() {
    let home = TestHome::new();
    let command = SigoCommand::of_home(&home);
    assert_eq!(command.state().unwrap(), CommandState::Missing);
    install_runtime(&home, "1.0.0");
    let installed = CommandOutcome::Installed {
        path: path_text(&command),
    };
    assert_eq!(command.install(), installed);
    assert_eq!(command.install(), installed);
    for version in ["1.0.0", "2.0.0"] {
        install_runtime(&home, version);
        let output = Command::new(&command.path)
            .args(["a b", "c"])
            .output()
            .unwrap();
        assert_eq!(output.stdout, format!("{version} a b c\n").into_bytes());
        assert_eq!(output.status.code(), Some(7));
    }
    command.remove().unwrap();
    assert_eq!(command.state().unwrap(), CommandState::Missing);
    command.remove().unwrap();
}

#[test]
fn the_script_of_an_older_sigo_is_replaced() {
    let home = TestHome::new();
    let command = SigoCommand::of_home(&home);
    fs::create_dir_all(home.join(".local/bin")).unwrap();
    fs::write(
        &command.path,
        "#!/bin/sh\n# Installed by Sigo. Resolve current once before executing it.\nunset CDPATH\n",
    )
    .unwrap();
    assert_eq!(command.state().unwrap(), CommandState::Outdated);
    command.install();
    assert_eq!(command.state().unwrap(), CommandState::Installed);
    assert_eq!(fs::read_dir(home.join(".local/bin")).unwrap().count(), 1);
}

#[test]
fn a_command_of_someone_else_is_never_changed() {
    let home = TestHome::new();
    let command = SigoCommand::of_home(&home);
    let occupied = CommandOutcome::Occupied {
        path: path_text(&command),
    };
    fs::create_dir_all(home.join(".local/bin")).unwrap();
    fs::write(&command.path, "another program").unwrap();
    assert_eq!(command.install(), occupied);
    command.remove().unwrap();
    assert_eq!(fs::read(&command.path).unwrap(), b"another program");

    // Also a link that leads nowhere.
    fs::remove_file(&command.path).unwrap();
    symlink("/nowhere/sigo", &command.path).unwrap();
    assert_eq!(command.install(), occupied);
    command.remove().unwrap();
    assert_eq!(
        fs::read_link(&command.path).unwrap(),
        Path::new("/nowhere/sigo")
    );
}

#[test]
fn a_directory_that_cannot_be_written_is_reported() {
    let home = TestHome::new();
    fs::write(home.join(".local"), "a file").unwrap();
    assert!(matches!(
        SigoCommand::of_home(&home).install(),
        CommandOutcome::Failed { .. }
    ));
}

#[test]
fn nothing_is_installed_without_a_runtime() {
    let home = TestHome::new();
    assert_eq!(install_command(&home), None);
    assert_eq!(fs::read_dir(&*home).unwrap().count(), 0);
}
