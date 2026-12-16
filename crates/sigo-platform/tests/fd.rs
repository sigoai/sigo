#![cfg(unix)]

use std::env;
use std::fs::File;
use std::io::{self, Read, Write};
use std::os::fd::AsRawFd;
use std::os::unix::net::UnixStream;
use std::process::Command;

use sigo_platform::fd::{InheritableFd, adopt_inherited_fd};

const CHILD_FD: &str = "SIGO_PLATFORM_TEST_INHERITED_FD";

/// Child-process half of [`inheritable_fd_reaches_an_exec_child`].
#[test]
fn adopt_fd_from_parent() {
    let Ok(number) = env::var(CHILD_FD) else {
        return;
    };
    let number = number.parse().unwrap();
    let mut stream = UnixStream::from(adopt_inherited_fd(number).unwrap());
    stream.write_all(b"from child").unwrap();

    // The adopted descriptor has one owner and is no longer inheritable.
    assert_not_inherited(number);
}

fn assert_not_inherited(number: u32) {
    let error = adopt_inherited_fd(number).unwrap_err();
    assert_eq!(error.kind(), io::ErrorKind::InvalidInput);
}

#[test]
fn inheritable_fd_reaches_an_exec_child() {
    let (mut ours, theirs) = UnixStream::pair().unwrap();
    let inheritable = InheritableFd::duplicate(&theirs).unwrap();
    drop(theirs);

    let output = Command::new(env::current_exe().unwrap())
        .args(["--exact", "adopt_fd_from_parent"])
        .env(CHILD_FD, inheritable.number().to_string())
        .output()
        .unwrap();
    assert!(output.status.success(), "{output:?}");
    drop(inheritable);

    // EOF after the message proves that the guard closed the parent's copy.
    let mut received = String::new();
    ours.read_to_string(&mut received).unwrap();
    assert_eq!(received, "from child");
}

#[test]
fn adoption_rejects_descriptors_owned_by_this_process() {
    for stdio in 0..=2 {
        assert_not_inherited(stdio);
    }
    assert_not_inherited(u32::MAX);

    // The standard library opens every descriptor close-on-exec, so it was not inherited.
    let file = File::open("/dev/null").unwrap();
    assert_not_inherited(u32::try_from(file.as_raw_fd()).unwrap());

    let guard = InheritableFd::duplicate(&file).unwrap();
    assert_not_inherited(guard.number());
}

#[test]
fn adoption_rejects_a_closed_descriptor() {
    // Far above the numbers that concurrent tests can allocate.
    let error = adopt_inherited_fd(1_000_000).unwrap_err();
    assert!(error.raw_os_error().is_some());
}
