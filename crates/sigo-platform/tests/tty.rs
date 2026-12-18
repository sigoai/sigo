#![cfg(unix)]

use std::fs::File;
use std::io::{Read, Write};
use std::os::fd::OwnedFd;
use std::os::unix::net::UnixStream;
use std::process::{Command, Stdio};
use std::time::Duration;

use sigo_platform::tty::{
    RawMode, RawTerminalGuard, TerminalSize, open_pseudo_terminal, read_timeout, terminal_size,
};

/// Runs `stty` on `terminal`, which makes it an independent witness of the settings.
fn stty(terminal: &File, args: &[&str]) -> String {
    let output = Command::new("stty")
        .args(args)
        .stdin(Stdio::from(terminal.try_clone().unwrap()))
        .output()
        .unwrap();
    assert!(output.status.success(), "{output:?}");
    String::from_utf8(output.stdout).unwrap()
}

/// Returns the controlling side and the terminal side of a new pseudo-terminal.
fn pseudo_terminal() -> (File, File) {
    let (controller, terminal) = open_pseudo_terminal().unwrap();
    (File::from(controller), File::from(terminal))
}

/// Every setting except `pendin`, which macOS sets by itself while typed input awaits reprocessing.
fn settings(terminal: &File) -> String {
    stty(terminal, &["-a"])
        .split_whitespace()
        .filter(|word| word.trim_start_matches('-') != "pendin")
        .collect::<Vec<_>>()
        .join(" ")
}

fn enabled(terminal: &File, setting: &str) -> bool {
    stty(terminal, &["-a"])
        .split(|c: char| c.is_whitespace() || c == ';')
        .any(|word| word == setting)
}

#[test]
fn every_mode_restores_the_original_settings() {
    for mode in [
        RawMode::Full,
        RawMode::KeysWithOutputProcessing,
        RawMode::KeysWithSignals,
    ] {
        let (_controller, terminal) = pseudo_terminal();
        let before = settings(&terminal);
        let guard = RawTerminalGuard::enter(&terminal, mode).unwrap();
        assert!(!enabled(&terminal, "icanon"), "{mode:?}");
        assert!(!enabled(&terminal, "echo"), "{mode:?}");
        assert_eq!(enabled(&terminal, "isig"), mode == RawMode::KeysWithSignals);
        assert_eq!(enabled(&terminal, "opost"), mode != RawMode::Full);
        drop(guard);
        assert_eq!(settings(&terminal), before, "{mode:?}");
    }
}

#[test]
fn leaving_the_chat_mode_keeps_typed_input() {
    let (mut controller, mut terminal) = pseudo_terminal();
    let guard = RawTerminalGuard::enter(&terminal, RawMode::KeysWithOutputProcessing).unwrap();
    controller.write_all(b"typed ahead\n").unwrap();
    drop(guard);
    let mut line = [0; 12];
    terminal.read_exact(&mut line).unwrap();
    assert_eq!(&line, b"typed ahead\n");
}

#[test]
fn only_a_terminal_has_modes_and_a_size() {
    let file = File::open("/dev/null").unwrap();
    assert!(RawTerminalGuard::enter(&file, RawMode::Full).is_err());
    assert_eq!(terminal_size(&file), None);

    let (_controller, terminal) = pseudo_terminal();
    stty(&terminal, &["cols", "0", "rows", "0"]);
    assert_eq!(terminal_size(&terminal), None);
    stty(&terminal, &["cols", "132", "rows", "43"]);
    let expected = TerminalSize {
        columns: 132,
        rows: 43,
    };
    assert_eq!(terminal_size(&terminal), Some(expected));
}

#[test]
fn reads_report_timeout_data_and_end_of_input() {
    let (ours, mut theirs) = UnixStream::pair().unwrap();
    let input = OwnedFd::from(ours);
    let mut buffer = [0; 8];
    let mut read = |timeout| read_timeout(&input, &mut buffer, timeout).unwrap();
    assert_eq!(read(Duration::from_millis(1)), None);
    theirs.write_all(b"abc").unwrap();
    assert_eq!(read(Duration::from_secs(5)), Some(3));
    drop(theirs);
    assert_eq!(read(Duration::from_secs(5)), Some(0));
    assert_eq!(&buffer[..3], b"abc");
}
