//! Who controlled each terminal last, kept across idle groups and Host daemon restarts.
//!
//! A returning holder may resume only while nobody else took control since (ADR-0095). The lease
//! cannot answer that: it is gone once the other device hides, leaves, or the Host daemon stops.
//! The answer lives in `<state_dir>/terminal-control.pb`. A terminal without an entry has no known
//! last holder, so a lost or unreadable file refuses resumes; it never grants one.

use std::fs;
use std::io::{self, Write as _};
use std::path::{Path, PathBuf};
use std::sync::Mutex as StdMutex;

use prost::Message;
use sigo_records::records::{ClientInstanceId, TerminalReference};
use sigo_types::sync::MutexExt;

use super::{Client, LastControl, PtyInstance};
use crate::handoff::HandoffController;

const FILE: &str = "terminal-control.pb";
/// Version 2 adds the client instance and the ended paste.
const FORMAT_VERSION: u32 = 2;
/// The oldest entries go first; their holders then need the user's attention to take control.
const MAX_TERMINALS: usize = 512;

#[derive(Clone, PartialEq, Eq, Message)]
struct LastControlFile {
    #[prost(uint32, tag = "1")]
    version: u32,
    /// Oldest take first.
    #[prost(message, repeated, tag = "2")]
    terminals: Vec<LastControlEntry>,
}

#[derive(Clone, PartialEq, Eq, Message)]
struct LastControlEntry {
    #[prost(oneof = "HandoffController", tags = "1, 2")]
    controller: Option<HandoffController>,
    #[prost(string, tag = "3")]
    environment_id: String,
    #[prost(string, tag = "4")]
    core_id: String,
    #[prost(string, tag = "5")]
    address: String,
    /// `0` when core did not report the program.
    #[prost(uint32, tag = "6")]
    pty_pid: u32,
    #[prost(uint64, tag = "7")]
    pty_created_ms: u64,
    #[prost(bytes = "vec", tag = "8")]
    client_instance: Vec<u8>,
    #[prost(bool, tag = "9")]
    ended_paste: bool,
}

impl LastControlEntry {
    /// `None` for a holder that can never return: such a terminal has no entry.
    fn new(terminal: &TerminalReference, last: &LastControl) -> Option<Self> {
        Some(Self {
            controller: Some(HandoffController::from_id(&last.client.caller)?),
            environment_id: terminal.environment_id.clone(),
            core_id: terminal.core_id.clone(),
            address: terminal.address.clone(),
            pty_pid: last.pty.map_or(0, |pty| pty.pid),
            pty_created_ms: last.pty.map_or(0, |pty| pty.created_ms),
            client_instance: last.client.instance.0.to_vec(),
            ended_paste: last.ended_paste,
        })
    }

    fn is_for(&self, terminal: &TerminalReference) -> bool {
        self.address == terminal.address
            && self.core_id == terminal.core_id
            && self.environment_id == terminal.environment_id
    }

    fn last_control(&self) -> Option<LastControl> {
        Some(LastControl {
            client: Client {
                caller: self.controller.as_ref()?.to_id(),
                instance: ClientInstanceId(self.client_instance.as_slice().try_into().ok()?),
            },
            pty: (self.pty_pid != 0).then_some(PtyInstance {
                pid: self.pty_pid,
                created_ms: self.pty_created_ms,
            }),
            ended_paste: self.ended_paste,
        })
    }
}

pub(crate) struct LastControls {
    state_dir: PathBuf,
    /// Read on first use: a Host daemon that finds another one running never touches the file.
    terminals: StdMutex<Option<Vec<LastControlEntry>>>,
}

impl LastControls {
    pub(crate) fn new(state_dir: PathBuf) -> Self {
        Self {
            state_dir,
            terminals: StdMutex::new(None),
        }
    }

    pub(crate) fn get(&self, terminal: &TerminalReference) -> Option<LastControl> {
        self.terminals
            .lock_unpoisoned()
            .get_or_insert_with(|| load(&self.state_dir))
            .iter()
            .find(|entry| entry.is_for(terminal))
            .and_then(LastControlEntry::last_control)
    }

    /// Records a change of who controlled the terminal last. Changes are rare, so each one rewrites the file.
    pub(crate) fn record(&self, terminal: &TerminalReference, last: &LastControl) {
        let mut guard = self.terminals.lock_unpoisoned();
        let terminals = guard.get_or_insert_with(|| load(&self.state_dir));
        terminals.retain(|entry| !entry.is_for(terminal));
        terminals.extend(LastControlEntry::new(terminal, last));
        let excess = terminals.len().saturating_sub(MAX_TERMINALS);
        terminals.drain(..excess);
        let file = LastControlFile {
            version: FORMAT_VERSION,
            terminals: terminals.clone(),
        };
        if let Err(error) = save(&self.state_dir, &file) {
            tracing::warn!(%error, "could not record who controls a terminal");
            // A stale file could let an earlier holder resume after a restart.
            let _ = fs::remove_file(self.state_dir.join(FILE));
        }
    }
}

fn load(state_dir: &Path) -> Vec<LastControlEntry> {
    let bytes = match fs::read(state_dir.join(FILE)) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Vec::new(),
        Err(error) => {
            tracing::warn!(%error, "could not read who controlled the terminals last");
            return Vec::new();
        }
    };
    match LastControlFile::decode(bytes.as_slice()) {
        Ok(file) if file.version == FORMAT_VERSION => file.terminals,
        Ok(file) => {
            tracing::warn!(version = file.version, "ignoring {FILE} of another version");
            Vec::new()
        }
        Err(error) => {
            tracing::warn!(%error, "ignoring an unreadable {FILE}");
            Vec::new()
        }
    }
}

/// Replaces the file. It is not synced to disk: it must outlive this process, not the computer,
/// because no program in a terminal outlives the computer either.
fn save(state_dir: &Path, file: &LastControlFile) -> io::Result<()> {
    let tmp = state_dir.join(format!("{FILE}.{}.tmp", std::process::id()));
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(&tmp)?.write_all(&file.encode_to_vec())?;
    fs::rename(&tmp, state_dir.join(FILE))
}

#[cfg(test)]
mod tests {
    use super::super::ControllerId;
    use super::*;

    fn terminal(address: &str) -> TerminalReference {
        TerminalReference {
            environment_id: "local".into(),
            core_id: "core".into(),
            address: address.into(),
        }
    }

    fn held_by(caller: ControllerId) -> LastControl {
        LastControl {
            client: Client {
                caller,
                instance: ClientInstanceId([1; 16]),
            },
            pty: Some(PtyInstance {
                pid: 7,
                created_ms: 70,
            }),
            ended_paste: true,
        }
    }

    fn desktop() -> ControllerId {
        ControllerId::Local {
            pid: 100,
            start_time_us: 1,
        }
    }

    fn phone() -> ControllerId {
        ControllerId::Device {
            device_id: "phone".into(),
            enrollment: 2,
        }
    }

    fn state_dir(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("sigo-last-control-{name}-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn the_last_holder_survives_the_process() {
        let dir = state_dir("restart");
        let before = LastControls::new(dir.clone());
        before.record(&terminal("t1"), &held_by(desktop()));
        before.record(&terminal("t2"), &held_by(desktop()));
        before.record(&terminal("t1"), &held_by(phone()));

        let after = LastControls::new(dir.clone());
        assert_eq!(after.get(&terminal("t1")), Some(held_by(phone())));
        assert_eq!(after.get(&terminal("t2")), Some(held_by(desktop())));
        assert_eq!(after.get(&terminal("t3")), None);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_holder_that_cannot_return_replaces_the_one_before_it() {
        let dir = state_dir("anonymous");
        let controls = LastControls::new(dir.clone());
        controls.record(&terminal("t1"), &held_by(desktop()));
        controls.record(
            &terminal("t1"),
            &held_by(ControllerId::Anonymous { channel: 1 }),
        );
        assert_eq!(LastControls::new(dir.clone()).get(&terminal("t1")), None);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn an_unreadable_or_newer_file_names_no_holder() {
        let dir = state_dir("unreadable");
        let newer = LastControlFile {
            version: FORMAT_VERSION + 1,
            terminals: vec![LastControlEntry::new(&terminal("t1"), &held_by(desktop())).unwrap()],
        };
        for bytes in [b"not protobuf".to_vec(), newer.encode_to_vec()] {
            fs::write(dir.join(FILE), bytes).unwrap();
            assert_eq!(LastControls::new(dir.clone()).get(&terminal("t1")), None);
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_file_keeps_a_bounded_number_of_terminals() {
        let dir = state_dir("bounded");
        let controls = LastControls::new(dir.clone());
        for n in 0..=MAX_TERMINALS {
            controls.record(&terminal(&n.to_string()), &held_by(desktop()));
        }
        assert_eq!(controls.get(&terminal("0")), None);
        assert!(controls.get(&terminal("1")).is_some());
        fs::remove_dir_all(dir).unwrap();
    }
}
