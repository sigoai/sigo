#![cfg(unix)]

use std::io::{self, BufRead, BufReader, Read};
use std::os::unix::process::{CommandExt, ExitStatusExt};
use std::process::{Child, Command, Stdio, id};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use sigo_platform::process::{
    Signal, executable_path, inspect_process, is_process_alive, signal_process,
    signal_process_group,
};

/// Number the kernel reports for each signal, fixed by POSIX and both supported platforms.
const SIGINT: i32 = 2;
const SIGKILL: i32 = 9;
const SIGTERM: i32 = 15;

/// Kills and reaps the child even when an assertion fails.
struct Sleeper(Child);

impl Sleeper {
    fn start() -> Self {
        Self(
            Command::new("sleep")
                .arg("60")
                .process_group(0)
                .spawn()
                .unwrap(),
        )
    }
}

impl Drop for Sleeper {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn unix_now_ms() -> i64 {
    let since_epoch = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
    i64::try_from(since_epoch.as_millis()).unwrap()
}

#[test]
fn each_signal_terminates_the_process_with_its_posix_number() {
    for (signal, number) in [
        (Signal::Interrupt, SIGINT),
        (Signal::Kill, SIGKILL),
        (Signal::Terminate, SIGTERM),
    ] {
        let mut child = Sleeper::start();
        signal_process(child.0.id(), signal).unwrap();
        assert_eq!(child.0.wait().unwrap().signal(), Some(number));
    }
}

#[test]
fn liveness_follows_the_process_lifetime() {
    assert!(is_process_alive(id()));
    // PID 1 exists but belongs to root, so the probe is denied rather than missing.
    assert!(is_process_alive(1));

    let mut child = Sleeper::start();
    let pid = child.0.id();
    assert!(is_process_alive(pid));
    child.0.kill().unwrap();
    child.0.wait().unwrap();
    assert!(!is_process_alive(pid));
    assert!(signal_process(pid, Signal::Terminate).is_err());
}

#[test]
fn group_signal_reaches_every_member() {
    let mut leader = Command::new("sh")
        .args(["-c", "sleep 60 & echo ready; wait"])
        .process_group(0)
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdout = BufReader::new(leader.stdout.take().unwrap());
    let mut ready = String::new();
    stdout.read_line(&mut ready).unwrap();
    assert_eq!(ready, "ready\n");

    signal_process_group(leader.id(), Signal::Kill).unwrap();

    assert_eq!(leader.wait().unwrap().signal(), Some(SIGKILL));
    // The background `sleep` also holds this pipe, so EOF proves that it died too.
    let mut rest = Vec::new();
    stdout.read_to_end(&mut rest).unwrap();
    assert_eq!(rest, Vec::<u8>::new());
}

#[test]
fn wildcard_targets_are_rejected() {
    // `kill` treats 0 and negative values as "every process in my group" or "every process".
    for pid in [0, u32::MAX, i32::MAX as u32 + 1] {
        let error = signal_process(pid, Signal::Terminate).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidInput);
        assert!(!is_process_alive(pid));
        assert_eq!(inspect_process(pid), None);
    }
    for group in [0, 1, u32::MAX] {
        let error = signal_process_group(group, Signal::Terminate).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidInput);
    }
}

#[test]
fn inspection_reports_lineage_owner_and_start_time() {
    let before_ms = unix_now_ms();
    let child = Sleeper::start();
    let pid = child.0.id();

    let identity = inspect_process(pid).expect("the child is alive");

    assert_eq!(identity.pid, pid);
    assert_eq!(identity.parent, id());
    assert_eq!(identity.group, pid);
    let uid = Command::new("id").arg("-u").output().unwrap().stdout;
    assert_eq!(
        identity.uid.to_string(),
        String::from_utf8(uid).unwrap().trim()
    );
    // Linux derives this value from clock ticks and uptime, both rounded.
    assert!((before_ms - 1_000..=unix_now_ms() + 1_000).contains(&identity.started_at_ms));
    assert_eq!(
        inspect_process(pid).map(|again| again.started),
        Some(identity.started)
    );
}

#[test]
fn inspection_ignores_zombies() {
    let mut child = Sleeper::start();
    let pid = child.0.id();
    child.0.kill().unwrap();

    // The child stays a zombie until `wait`, so its PID still exists.
    let deadline = Instant::now() + Duration::from_secs(10);
    while inspect_process(pid).is_some() {
        assert!(Instant::now() < deadline, "the zombie is still reported");
        thread::sleep(Duration::from_millis(5));
    }
    assert!(is_process_alive(pid));
    child.0.wait().unwrap();
}

#[test]
fn a_running_executable_has_a_path_until_its_file_is_gone() {
    let own = std::env::current_exe().unwrap().canonicalize().unwrap();
    assert_eq!(executable_path(id()).unwrap().canonicalize().unwrap(), own);

    let copy = std::env::temp_dir().join(format!("sigo-executable-{}", id()));
    std::fs::copy("/bin/sleep", &copy).unwrap();
    let child = Sleeper(Command::new(&copy).arg("60").spawn().unwrap());
    let path = executable_path(child.0.id());
    std::fs::remove_file(&copy).unwrap();
    assert_eq!(path.unwrap().file_name(), copy.file_name());
    assert_eq!(executable_path(child.0.id()), None);
}
