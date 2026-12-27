//! Who controlled each terminal last, kept across idle groups and Host daemon restarts.
//!
//! A returning holder may resume only while nobody else took control since (ADR-0095). The lease
//! cannot answer that: it is gone once the other device hides, leaves, or the Host daemon stops.
//! The answer lives in `<state_dir>/terminal-control.pb`. A terminal without an entry has no known
//! last holder, so a lost or unreadable file refuses resumes; it never grants one.

use std::fs;
use std::io::{self, Write as _};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex as StdMutex, mpsc};
use std::thread::JoinHandle;

use tokio::sync::OnceCell;
use tokio_util::task::{TaskTracker, task_tracker::TaskTrackerToken};

use prost::Message;
use sigo_records::records::{ClientInstanceId, TerminalReference};
use sigo_types::sync::MutexExt;

use super::{Client, LastControl, PtyInstance};
use crate::handoff::{HandoffController, HandoffControllerExt};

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
            environment_id: terminal.environment_id.to_string(),
            core_id: terminal.core_id.to_string(),
            address: terminal.address.to_string(),
            pty_pid: last.pty.map_or(0, |pty| pty.pid),
            pty_created_ms: last.pty.map_or(0, |pty| pty.created_ms),
            client_instance: last.client.instance.0.to_vec(),
            ended_paste: last.ended_paste,
        })
    }

    fn is_for(&self, terminal: &TerminalReference) -> bool {
        self.address == terminal.address.as_str()
            && self.core_id == terminal.core_id.as_str()
            && self.environment_id == terminal.environment_id.as_str()
    }

    fn last_control(&self) -> Option<LastControl> {
        Some(LastControl {
            client: Client {
                caller: self.controller.as_ref()?.to_id()?,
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
    // Only the first mount or adoption after acquiring the instance lock may touch the file.
    writer: OnceCell<Option<Writer>>,
}

struct Writer {
    state: Arc<StdMutex<State>>,
    wake: Option<mpsc::SyncSender<()>>,
    thread: Option<JoinHandle<()>>,
    writes: TaskTracker,
}

struct State {
    terminals: Vec<LastControlEntry>,
    // A queued wake covers all changes up to the moment the writer takes this token.
    pending: Option<TaskTrackerToken>,
}

impl LastControls {
    pub(crate) fn new(state_dir: PathBuf) -> Self {
        Self {
            state_dir,
            writer: OnceCell::new(),
        }
    }

    pub(crate) async fn initialize(&self) {
        self.writer
            .get_or_init(|| async {
                let terminals = load(&self.state_dir).await;
                match Writer::start(self.state_dir.clone(), terminals) {
                    Ok(writer) => Some(writer),
                    Err(error) => {
                        tracing::warn!(%error, "could not start the terminal control writer");
                        // A stale file could grant a resume to an earlier holder after a restart.
                        let _ = tokio::fs::remove_file(self.state_dir.join(FILE)).await;
                        None
                    }
                }
            })
            .await;
    }

    pub(crate) fn get(&self, terminal: &TerminalReference) -> Option<LastControl> {
        self.writer
            .get()?
            .as_ref()?
            .state
            .lock_unpoisoned()
            .terminals
            .iter()
            .find(|entry| entry.is_for(terminal))
            .and_then(LastControlEntry::last_control)
    }

    pub(crate) fn record(&self, terminal: &TerminalReference, last: &LastControl) {
        let Some(Some(writer)) = self.writer.get() else {
            return;
        };
        let mut state = writer.state.lock_unpoisoned();
        state.terminals.retain(|entry| !entry.is_for(terminal));
        state
            .terminals
            .extend(LastControlEntry::new(terminal, last));
        let excess = state.terminals.len().saturating_sub(MAX_TERMINALS);
        state.terminals.drain(..excess);
        if state.pending.is_none()
            && writer
                .wake
                .as_ref()
                .is_some_and(|wake| wake.try_send(()).is_ok())
        {
            state.pending = Some(writer.writes.token());
        }
    }

    pub(crate) async fn flush(&self) {
        if let Some(Some(writer)) = self.writer.get() {
            writer.writes.wait().await;
        }
    }
}

impl Writer {
    fn start(state_dir: PathBuf, terminals: Vec<LastControlEntry>) -> io::Result<Self> {
        // The single owner serializes atomic replacements. Control never waits on the disk.
        // A full queue already has a wake for the latest state.
        let (wake, changes) = mpsc::sync_channel(1);
        let state = Arc::new(StdMutex::new(State {
            terminals,
            pending: None,
        }));
        let shared = Arc::clone(&state);
        #[expect(
            clippy::disallowed_methods,
            reason = "the control registry joins its writer on drop"
        )]
        let thread = std::thread::Builder::new()
            .name("sigo-last-control".into())
            .spawn(move || {
                while changes.recv().is_ok() {
                    let (terminals, _pending) = {
                        let mut state = shared.lock_unpoisoned();
                        (state.terminals.clone(), state.pending.take())
                    };
                    let file = LastControlFile {
                        version: FORMAT_VERSION,
                        terminals,
                    };
                    if let Err(error) = save(&state_dir, &file) {
                        tracing::warn!(%error, "could not record who controls a terminal");
                        // A stale file could let an earlier holder resume after a restart.
                        let _ = fs::remove_file(state_dir.join(FILE));
                    }
                }
            })?;
        let writes = TaskTracker::new();
        writes.close();
        Ok(Self {
            state,
            wake: Some(wake),
            thread: Some(thread),
            writes,
        })
    }
}

impl Drop for Writer {
    fn drop(&mut self) {
        self.wake.take();
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

async fn load(state_dir: &Path) -> Vec<LastControlEntry> {
    let bytes = match tokio::fs::read(state_dir.join(FILE)).await {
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
            device_id: "a".repeat(64).parse().unwrap(),
            enrollment: 2,
        }
    }

    fn state_dir(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("sigo-last-control-{name}-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    async fn open(dir: &Path) -> LastControls {
        let controls = LastControls::new(dir.to_owned());
        controls.initialize().await;
        controls
    }

    #[tokio::test]
    async fn dropping_the_registry_drains_the_last_change() {
        let dir = state_dir("writer");
        let controls = open(&dir).await;
        controls.record(&terminal("t1"), &held_by(desktop()));
        controls.record(&terminal("t1"), &held_by(phone()));
        assert_eq!(controls.get(&terminal("t1")), Some(held_by(phone())));
        drop(controls);
        let after = open(&dir).await;
        assert_eq!(after.get(&terminal("t1")), Some(held_by(phone())));
        fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn the_last_holder_survives_the_process() {
        let dir = state_dir("restart");
        let before = open(&dir).await;
        before.record(&terminal("t1"), &held_by(desktop()));
        before.record(&terminal("t2"), &held_by(desktop()));
        before.record(&terminal("t1"), &held_by(phone()));

        before.flush().await;
        let after = open(&dir).await;
        assert_eq!(after.get(&terminal("t1")), Some(held_by(phone())));
        assert_eq!(after.get(&terminal("t2")), Some(held_by(desktop())));
        assert_eq!(after.get(&terminal("t3")), None);
        fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn a_holder_that_cannot_return_replaces_the_one_before_it() {
        let dir = state_dir("anonymous");
        let controls = open(&dir).await;
        controls.record(&terminal("t1"), &held_by(desktop()));
        controls.record(
            &terminal("t1"),
            &held_by(ControllerId::Anonymous { channel: 1 }),
        );
        controls.flush().await;
        assert_eq!(open(&dir).await.get(&terminal("t1")), None);
        fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn an_unreadable_or_newer_file_names_no_holder() {
        let dir = state_dir("unreadable");
        let newer = LastControlFile {
            version: FORMAT_VERSION + 1,
            terminals: vec![LastControlEntry::new(&terminal("t1"), &held_by(desktop())).unwrap()],
        };
        for bytes in [b"not protobuf".to_vec(), newer.encode_to_vec()] {
            fs::write(dir.join(FILE), bytes).unwrap();
            assert_eq!(open(&dir).await.get(&terminal("t1")), None);
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn the_file_keeps_a_bounded_number_of_terminals() {
        let dir = state_dir("bounded");
        let controls = open(&dir).await;
        for n in 0..=MAX_TERMINALS {
            controls.record(&terminal(&n.to_string()), &held_by(desktop()));
        }
        assert_eq!(controls.get(&terminal("0")), None);
        assert!(controls.get(&terminal("1")).is_some());
        controls.flush().await;
        fs::remove_dir_all(dir).unwrap();
    }
}
