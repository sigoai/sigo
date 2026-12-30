//! Puts `~/.local/bin` on the `PATH` of new terminals, the way rustup and uv do: only when the
//! person's shell does not have it, with one line that Sigo can find again.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use sigo_platform::process::{Signal, detach_from_terminal, signal_process_group};
use uuid::Uuid;

/// Where the command is, below the home directory.
pub(crate) const COMMAND_DIR: &str = ".local/bin";

/// Desktop opens after the installation, so a slow shell counts as one without an answer.
const SHELL_TIMEOUT: Duration = Duration::from_secs(5);
const SHELL_POLL: Duration = Duration::from_millis(20);
const MARKER: &str = "sigo-path:";
const BASE_PATH: &str = "/usr/bin:/bin:/usr/sbin:/sbin";

/// The blank line belongs to it, so removing the block gives back the exact file.
const POSIX_BLOCK: &str = r#"
case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) export PATH="$HOME/.local/bin:$PATH" ;; esac # Added by Sigo
"#;
const FISH_CONFIG: &str = "fish_add_path --global \"$HOME/.local/bin\" # Added by Sigo\n";
const FISH_FILE: &str = ".config/fish/conf.d/sigo.fish";

const ZSH_FILE: &str = ".zshenv";
/// Bash reads only the first of these that exists.
const BASH_FILES: [&str; 3] = [".bash_profile", ".bash_login", ".profile"];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Shell {
    Zsh,
    Bash,
    Fish,
}

impl Shell {
    fn of(program: &Path) -> Option<Self> {
        match program.file_name()?.to_str()? {
            "zsh" => Some(Self::Zsh),
            "bash" => Some(Self::Bash),
            "fish" => Some(Self::Fish),
            _ => None,
        }
    }
}

/// Changes nothing when new terminals already find the directory.
pub(crate) fn configure(home: &Path) -> io::Result<()> {
    configure_shell(home, &login_shell())
}

fn configure_shell(home: &Path, program: &Path) -> io::Result<()> {
    let directory = home.join(COMMAND_DIR);
    let has_it = path_of(program, home).is_some_and(|path| {
        std::env::split_paths(&path).any(|entry| entry.as_path() == directory.as_path())
    });
    if has_it {
        return Ok(());
    }
    // Without an answer the line is still right: it does nothing when the directory is there.
    match Shell::of(program) {
        Some(Shell::Zsh) => append_block(&home.join(ZSH_FILE)),
        Some(Shell::Bash) => {
            let first = BASH_FILES
                .iter()
                .map(|name| home.join(name))
                .find(|file| file.exists());
            append_block(&first.unwrap_or_else(|| home.join(BASH_FILES[0])))
        }
        Some(Shell::Fish) => {
            let file = home.join(FISH_FILE);
            if let Some(directory) = file.parent() {
                fs::create_dir_all(directory)?;
            }
            fs::write(file, FISH_CONFIG)
        }
        None => Err(io::Error::new(
            io::ErrorKind::Unsupported,
            format!("Sigo cannot configure {}.", program.display()),
        )),
    }
}

/// Takes back what [`configure`] wrote, for every shell: the login shell can have changed.
pub(crate) fn restore(home: &Path) -> io::Result<()> {
    let mut result = Ok(());
    for name in [ZSH_FILE].iter().chain(&BASH_FILES) {
        result = result.and(remove_block(&home.join(name)));
    }
    let fish = home.join(FISH_FILE);
    if fs::read(&fish).is_ok_and(|contents| contents == FISH_CONFIG.as_bytes()) {
        result = result.and(fs::remove_file(fish));
    }
    result
}

fn append_block(file: &Path) -> io::Result<()> {
    match fs::read(file) {
        Ok(contents) if find(&contents, POSIX_BLOCK.trim_ascii()).is_some() => return Ok(()),
        Ok(_) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    OpenOptions::new()
        .create(true)
        .append(true)
        .open(file)?
        .write_all(POSIX_BLOCK.as_bytes())
}

fn remove_block(file: &Path) -> io::Result<()> {
    let contents = match fs::read(file) {
        Ok(contents) => contents,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    // Bytes, because a person's file does not have to be UTF-8.
    let Some((before, after)) = split_around(&contents, POSIX_BLOCK)
        .or_else(|| split_around(&contents, POSIX_BLOCK.trim_start()))
    else {
        return Ok(());
    };
    let rest = [before, after].concat();
    if rest.is_empty() && !file.is_symlink() {
        return fs::remove_file(file);
    }
    // A symlink into a dotfiles repository stays one.
    let file = fs::canonicalize(file)?;
    let staged = file.with_file_name(format!(".sigo-{}", Uuid::new_v4().simple()));
    fs::copy(&file, &staged)
        .and_then(|_| fs::write(&staged, rest))
        .and_then(|()| fs::rename(&staged, &file))
        .inspect_err(|_| {
            let _ = fs::remove_file(&staged);
        })
}

fn split_around<'a>(contents: &'a [u8], block: &str) -> Option<(&'a [u8], &'a [u8])> {
    let (before, rest) = contents.split_at_checked(find(contents, block)?)?;
    Some((before, rest.get(block.len()..)?))
}

fn find(contents: &[u8], block: &str) -> Option<usize> {
    contents
        .windows(block.len())
        .position(|window| window == block.as_bytes())
}

fn login_shell() -> PathBuf {
    let from_environment = std::env::var_os("SHELL").map(PathBuf::from);
    let from_account = || {
        let user = sigo_platform::host::current_user().ok()??;
        Some(user.shell)
    };
    from_environment
        .filter(|shell| shell.is_absolute())
        .or_else(from_account)
        .unwrap_or_else(|| PathBuf::from("/bin/sh"))
}

/// The `PATH` of a new terminal, or `None` when the shell does not tell it in time.
fn path_of(shell: &Path, home: &Path) -> Option<String> {
    // A program that the profile leaves behind can hold a pipe open. A file has no such end.
    let answer = std::env::temp_dir().join(format!("sigo-path-{}", Uuid::new_v4().simple()));
    let path = ask(shell, home, &answer)
        .inspect_err(|error| tracing::warn!(%error, "the login shell did not tell its PATH"))
        .ok();
    let _ = fs::remove_file(answer);
    path
}

fn ask(shell: &Path, home: &Path, answer: &Path) -> io::Result<String> {
    let output = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(answer)?;
    let mut command = Command::new(shell);
    command
        .args(["-l", "-i", "-c"])
        .arg(format!("printf '\\n{MARKER}%s\\n' \"$PATH\""))
        .env("HOME", home)
        .env("PATH", BASE_PATH)
        .env("TERM", "dumb")
        .stdin(Stdio::null())
        .stdout(output)
        .stderr(Stdio::null());
    // An interactive shell would stop to wait for the terminal that Sigo was started from.
    detach_from_terminal(&mut command);
    let mut child = command.spawn()?;
    let deadline = Instant::now() + SHELL_TIMEOUT;
    while child.try_wait()?.is_none() {
        if Instant::now() >= deadline {
            let _ = signal_process_group(child.id(), Signal::Kill);
            child.wait()?;
            return Err(io::ErrorKind::TimedOut.into());
        }
        std::thread::sleep(SHELL_POLL);
    }
    let printed = fs::read(answer)?;
    String::from_utf8_lossy(&printed)
        .lines()
        .rev()
        .find_map(|line| line.strip_prefix(MARKER))
        .map(str::to_owned)
        .ok_or_else(|| io::ErrorKind::InvalidData.into())
}

#[cfg(test)]
#[path = "shell_path_tests.rs"]
pub(crate) mod tests;
