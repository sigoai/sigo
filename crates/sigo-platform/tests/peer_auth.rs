#![cfg(unix)]

use std::fs::File;
use std::io::{Read, Write};
use std::os::fd::AsFd;
use std::os::unix::net::{UnixListener, UnixStream};
use std::process::Command;
use std::{env, fs, process};

use sigo_platform::host::effective_user_id;
use sigo_platform::peer_auth::{FakePeerAuth, PeerAuth, SystemPeerAuth};
use sigo_platform::process::inspect_process;

const CONNECT_TO: &str = "SIGO_PLATFORM_TEST_PEER_SOCKET";

/// Child-process half of [`identifies_the_process_that_connected`].
#[test]
fn connect_to_parent() {
    let Some(path) = env::var_os(CONNECT_TO) else {
        return;
    };
    let mut stream = UnixStream::connect(path).unwrap();
    stream.write_all(b"!").unwrap();
    // Stay alive until the parent has finished its inspection.
    let _ = stream.read(&mut [0]);
}

#[test]
fn identifies_the_process_that_connected() {
    let path = env::temp_dir().join(format!("sigo-peer-{}.sock", process::id()));
    let _ = fs::remove_file(&path);
    let listener = UnixListener::bind(&path).unwrap();
    let mut child = Command::new(env::current_exe().unwrap())
        .args(["--exact", "connect_to_parent"])
        .env(CONNECT_TO, &path)
        .spawn()
        .unwrap();
    let (mut stream, _) = listener.accept().unwrap();
    stream.read_exact(&mut [0]).unwrap();

    let peer = SystemPeerAuth.identify(stream.as_fd()).unwrap();
    assert_eq!(peer.pid, child.id());
    assert_eq!(peer.parent, process::id());
    assert_eq!(peer.uid, effective_user_id());
    assert!(SystemPeerAuth.is_same_process(peer.pid, peer.start_time_us));
    assert!(!SystemPeerAuth.is_same_process(peer.pid, peer.start_time_us + 1));

    drop(stream);
    assert!(child.wait().unwrap().success());
    assert!(!SystemPeerAuth.is_same_process(peer.pid, peer.start_time_us));
    fs::remove_file(&path).unwrap();
}

#[test]
fn rejects_a_descriptor_that_is_not_a_socket() {
    let file = File::open("/dev/null").unwrap();
    assert!(SystemPeerAuth.identify(file.as_fd()).is_err());
}

#[test]
fn fake_reports_the_configured_peer() {
    let (stream, _other) = UnixStream::pair().unwrap();
    let mut peer = inspect_process(process::id()).unwrap();
    peer.uid += 1;
    let auth = FakePeerAuth(peer.clone());
    assert_eq!(auth.identify(stream.as_fd()).unwrap(), peer);
    assert!(auth.is_same_process(peer.pid, peer.start_time_us));
}
