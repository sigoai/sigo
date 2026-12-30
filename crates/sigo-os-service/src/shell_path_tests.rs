use std::ops::Deref;

use super::*;

pub(crate) struct TestHome(PathBuf);

impl TestHome {
    pub(crate) fn new() -> Self {
        let path = std::env::temp_dir().join(format!("sigo-home-{}", Uuid::new_v4().simple()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
}

impl Deref for TestHome {
    type Target = Path;

    fn deref(&self) -> &Path {
        &self.0
    }
}

impl Drop for TestHome {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// The shells of this machine, and the file that each one gets in an empty home.
fn shells() -> Vec<(PathBuf, &'static str)> {
    [
        ("zsh", ZSH_FILE),
        ("bash", BASH_FILES[0]),
        ("fish", FISH_FILE),
    ]
    .into_iter()
    .filter_map(|(name, file)| {
        let program = ["/bin", "/usr/bin", "/usr/local/bin", "/opt/homebrew/bin"]
            .into_iter()
            .map(|directory| Path::new(directory).join(name))
            .find(|program| program.exists())?;
        Some((program, file))
    })
    .collect()
}

fn finds_the_command(shell: &Path, home: &Path) -> bool {
    let directory = home.join(COMMAND_DIR);
    let path = path_of(shell, home).expect("the shell answers");
    std::env::split_paths(&path).any(|entry| entry == directory)
}

#[test]
fn a_new_terminal_of_every_shell_finds_the_directory_until_it_is_taken_back() {
    let shells = shells();
    assert_ne!(shells, [], "no supported shell on this computer");
    for (shell, file) in shells {
        let home = TestHome::new();
        assert!(!finds_the_command(&shell, &home), "{}", shell.display());
        configure_shell(&home, &shell).unwrap();
        assert!(finds_the_command(&shell, &home), "{}", shell.display());
        let written = fs::read(home.join(file)).unwrap();
        configure_shell(&home, &shell).unwrap();
        assert_eq!(fs::read(home.join(file)).unwrap(), written);
        restore(&home).unwrap();
        assert!(!home.join(file).exists());
    }
}

#[test]
fn a_shell_that_has_the_directory_keeps_its_files() {
    for (shell, file) in shells() {
        if file == FISH_FILE {
            continue;
        }
        let home = TestHome::new();
        // Zsh reads this one only in an interactive shell.
        let own = if file == ZSH_FILE {
            ".zshrc"
        } else {
            ".profile"
        };
        fs::write(home.join(own), "export PATH=\"$HOME/.local/bin:$PATH\"\n").unwrap();
        configure_shell(&home, &shell).unwrap();
        assert!(!home.join(file).exists(), "{}", shell.display());
    }
}

#[test]
fn removing_the_line_gives_back_the_exact_file() {
    for contents in [&b"alias a=b\n"[..], b"alias a=b", b"# caf\xe9\n\n\n", b"\n"] {
        let home = TestHome::new();
        let file = home.join(".zshenv");
        fs::write(&file, contents).unwrap();
        append_block(&file).unwrap();
        append_block(&file).unwrap();
        let changed = fs::read(&file).unwrap();
        assert_eq!(changed.len(), contents.len() + POSIX_BLOCK.len());
        restore(&home).unwrap();
        assert_eq!(fs::read(&file).unwrap(), contents);
    }
}

#[test]
fn bash_keeps_reading_the_profile_that_exists() {
    let home = TestHome::new();
    fs::write(home.join(".profile"), "export MINE=1\n").unwrap();
    configure_shell(&home, Path::new("/bin/bash")).unwrap();
    assert!(!home.join(".bash_profile").exists());
    let profile = fs::read_to_string(home.join(".profile")).unwrap();
    assert!(profile.starts_with("export MINE=1\n"));
    assert!(profile.contains(POSIX_BLOCK));
}

#[test]
fn a_linked_dotfile_stays_a_link() {
    let home = TestHome::new();
    let repository = home.join("dotfiles");
    fs::create_dir(&repository).unwrap();
    fs::write(repository.join("zshenv"), "").unwrap();
    std::os::unix::fs::symlink("dotfiles/zshenv", home.join(".zshenv")).unwrap();
    append_block(&home.join(".zshenv")).unwrap();
    restore(&home).unwrap();
    assert!(home.join(".zshenv").is_symlink());
    assert_eq!(fs::read(repository.join("zshenv")).unwrap(), b"");
}

#[test]
fn an_unknown_shell_is_reported_and_changes_nothing() {
    let home = TestHome::new();
    assert!(configure_shell(&home, Path::new("/nowhere/nu")).is_err());
    assert_eq!(fs::read_dir(&*home).unwrap().count(), 0);
}
