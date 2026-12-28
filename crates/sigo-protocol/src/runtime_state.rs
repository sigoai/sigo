//! Atomic owner-only `runtime-state.pb` persistence and incremental snapshot merging (ADR-0082).

use std::fs;
use std::io::{self, Write as _};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::SystemTime;

use prost::Message as _;

use crate::runtime::v1::{
    RuntimeBotList, RuntimeBotPushAlertList, RuntimeConnectorDegradationList, RuntimeRoutineList,
    RuntimeStateSnapshot, RuntimeTerminalLoanList, WatchRuntimeStateResponse,
};

/// File name of the compact Runtime state snapshot inside `<state_dir>`.
pub const RUNTIME_STATE_FILE: &str = "runtime-state.pb";

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(1);

/// Returns `<state_dir>/runtime-state.pb`.
pub fn runtime_state_path(state_dir: &Path) -> PathBuf {
    state_dir.join(RUNTIME_STATE_FILE)
}

/// Reads `<state_dir>/runtime-state.pb`; a missing file means no configured Bot or Routine.
pub fn read_runtime_state(state_dir: &Path) -> io::Result<Option<RuntimeStateSnapshot>> {
    let path = runtime_state_path(state_dir);
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(err),
    };
    RuntimeStateSnapshot::decode(bytes.as_slice())
        .map(Some)
        .map_err(|err| io::Error::new(io::ErrorKind::InvalidData, err))
}

/// Atomically writes the snapshot as an owner-only (`0600`) file, or removes it when it has no
/// content at all so an unconfigured Computer carries no runtime-state file.
///
/// A running Bot turn is not written: it ends with the Runtime process, and the file outlives that.
///
/// `as_of` becomes the modification time of the file. A caller that computed the snapshot from
/// other files passes their modification time from before it read them, so that a reader comparing
/// the times sees a later change to those files. `None` keeps the time of this write.
pub fn write_runtime_state(
    state_dir: &Path,
    snapshot: &RuntimeStateSnapshot,
    as_of: Option<SystemTime>,
) -> io::Result<()> {
    let snapshot = &RuntimeStateSnapshot {
        bot_turn_running: false,
        ..snapshot.clone()
    };
    if snapshot_is_empty(snapshot) {
        return remove_runtime_state(state_dir);
    }
    ensure_private_state_dir(state_dir)?;
    let bytes = snapshot.encode_to_vec();
    let target = runtime_state_path(state_dir);
    let unique = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let staged = state_dir.join(format!(
        "{RUNTIME_STATE_FILE}.tmp-{}-{unique}",
        std::process::id()
    ));
    let write_result = (|| -> io::Result<()> {
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt as _;
            options.mode(0o600);
        }
        let mut file = options.open(&staged)?;
        file.write_all(&bytes)?;
        if let Some(as_of) = as_of {
            file.set_modified(as_of)?;
        }
        file.sync_all()?;
        drop(file);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            fs::set_permissions(&staged, fs::Permissions::from_mode(0o600))?;
        }
        fs::rename(&staged, &target)?;
        Ok(())
    })();
    if write_result.is_err() {
        let _ = fs::remove_file(&staged);
    }
    write_result
}

/// Removes `<state_dir>/runtime-state.pb` if present.
pub fn remove_runtime_state(state_dir: &Path) -> io::Result<()> {
    match fs::remove_file(runtime_state_path(state_dir)) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(err),
    }
}

fn snapshot_is_empty(snapshot: &RuntimeStateSnapshot) -> bool {
    !snapshot.has_configured_work
        && !snapshot.has_webhook_endpoints
        && !snapshot
            .demand
            .as_ref()
            .is_some_and(|demand| demand.wake_now || demand.next_wake_at_ms.is_some())
        && snapshot.bots.is_empty()
        && snapshot.routines.is_empty()
        && snapshot.push_alerts.is_empty()
        && snapshot.degraded_connectors.is_empty()
        && snapshot.loans.is_empty()
        && snapshot.model_facts.is_none()
        && snapshot
            .live_activity
            .as_ref()
            .is_none_or(|live| live.running == 0 && live.waiting == 0)
}

fn ensure_private_state_dir(state_dir: &Path) -> io::Result<()> {
    if state_dir.exists() {
        return Ok(());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt as _;
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(state_dir)
    }
    #[cfg(not(unix))]
    {
        fs::create_dir_all(state_dir)
    }
}

/// Computes the minimal incremental update that turns `previous` into `next`.
pub fn diff_runtime_state(
    previous: Option<&RuntimeStateSnapshot>,
    next: &RuntimeStateSnapshot,
) -> WatchRuntimeStateResponse {
    let Some(previous) = previous else {
        return WatchRuntimeStateResponse {
            revision: next.revision,
            has_configured_work: Some(next.has_configured_work),
            has_webhook_endpoints: Some(next.has_webhook_endpoints),
            demand: next.demand,
            bots: Some(RuntimeBotList {
                items: next.bots.clone(),
            }),
            routines: Some(RuntimeRoutineList {
                items: next.routines.clone(),
            }),
            push_alerts: Some(RuntimeBotPushAlertList {
                items: next.push_alerts.clone(),
            }),
            live_activity: next.live_activity.clone(),
            degraded_connectors: Some(RuntimeConnectorDegradationList {
                items: next.degraded_connectors.clone(),
            }),
            bot_turn_running: Some(next.bot_turn_running),
            loans: Some(RuntimeTerminalLoanList {
                items: next.loans.clone(),
            }),
            model_facts: next.model_facts.clone(),
        };
    };
    let mut update = WatchRuntimeStateResponse {
        revision: next.revision,
        ..Default::default()
    };
    if previous.has_configured_work != next.has_configured_work {
        update.has_configured_work = Some(next.has_configured_work);
    }
    if previous.has_webhook_endpoints != next.has_webhook_endpoints {
        update.has_webhook_endpoints = Some(next.has_webhook_endpoints);
    }
    if previous.demand != next.demand {
        update.demand = next.demand;
    }
    if previous.bots != next.bots {
        update.bots = Some(RuntimeBotList {
            items: next.bots.clone(),
        });
    }
    if previous.routines != next.routines {
        update.routines = Some(RuntimeRoutineList {
            items: next.routines.clone(),
        });
    }
    if previous.push_alerts != next.push_alerts {
        update.push_alerts = Some(RuntimeBotPushAlertList {
            items: next.push_alerts.clone(),
        });
    }
    if previous.live_activity != next.live_activity {
        update.live_activity.clone_from(&next.live_activity);
    }
    if previous.degraded_connectors != next.degraded_connectors {
        update.degraded_connectors = Some(RuntimeConnectorDegradationList {
            items: next.degraded_connectors.clone(),
        });
    }
    if previous.bot_turn_running != next.bot_turn_running {
        update.bot_turn_running = Some(next.bot_turn_running);
    }
    if previous.loans != next.loans {
        update.loans = Some(RuntimeTerminalLoanList {
            items: next.loans.clone(),
        });
    }
    if previous.model_facts != next.model_facts {
        // An update without it means no change.
        update.model_facts = Some(next.model_facts.clone().unwrap_or_default());
    }
    update
}

/// Applies an incremental update produced by [`diff_runtime_state`] onto the previous snapshot.
pub fn apply_runtime_state_update(
    current: &RuntimeStateSnapshot,
    update: &WatchRuntimeStateResponse,
) -> RuntimeStateSnapshot {
    let mut next = current.clone();
    next.revision = update.revision;
    if let Some(value) = update.has_configured_work {
        next.has_configured_work = value;
    }
    if let Some(value) = update.has_webhook_endpoints {
        next.has_webhook_endpoints = value;
    }
    if update.demand.is_some() {
        next.demand = update.demand;
    }
    if update.model_facts.is_some() {
        next.model_facts.clone_from(&update.model_facts);
    }
    if let Some(list) = &update.bots {
        next.bots.clone_from(&list.items);
    }
    if let Some(list) = &update.routines {
        next.routines.clone_from(&list.items);
    }
    if let Some(list) = &update.push_alerts {
        next.push_alerts.clone_from(&list.items);
    }
    if update.live_activity.is_some() {
        next.live_activity.clone_from(&update.live_activity);
    }
    if let Some(list) = &update.degraded_connectors {
        next.degraded_connectors.clone_from(&list.items);
    }
    if let Some(value) = update.bot_turn_running {
        next.bot_turn_running = value;
    }
    if let Some(list) = &update.loans {
        next.loans.clone_from(&list.items);
    }
    next
}

/// Applies an update onto an optional snapshot, replaying the full state from the first update.
pub fn merge_runtime_state_update(
    current: Option<RuntimeStateSnapshot>,
    update: &WatchRuntimeStateResponse,
) -> RuntimeStateSnapshot {
    match current {
        Some(current) => apply_runtime_state_update(&current, update),
        None => apply_runtime_state_update(&RuntimeStateSnapshot::default(), update),
    }
}
