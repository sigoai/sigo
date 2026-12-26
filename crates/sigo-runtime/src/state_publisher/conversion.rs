//! Runtime state file and stream projections (ADR-0082).

use std::io;
use std::path::Path;
use std::time::SystemTime;

use sigo_protocol::runtime::v1::{
    RuntimeBot, RuntimeBotPushAlert, RuntimeBotPushOption, RuntimeConnectorDegradation,
    RuntimeDemand, RuntimeLiveActivity, RuntimeRoutine, RuntimeStateSnapshot,
    WatchRuntimeStateResponse,
};
use sigo_protocol::runtime_state::{diff_runtime_state, write_runtime_state};

use super::alerts::{Alert, AlertSource};
use super::{RuntimeStatePublisher, Snapshot};
use crate::{namespace, store_modified};

pub(super) fn persist(
    state_dir: &Path,
    snapshot: &Snapshot,
    store_modified: Option<SystemTime>,
) -> io::Result<()> {
    write_runtime_state(state_dir, &snapshot.into(), store_modified)
}

impl RuntimeStatePublisher {
    /// Returns the latest delta turning `previous` into the current snapshot.
    pub(crate) fn delta_from(
        previous: Option<&Snapshot>,
        next: &Snapshot,
    ) -> WatchRuntimeStateResponse {
        diff_runtime_state(
            previous.map(RuntimeStateSnapshot::from).as_ref(),
            &next.into(),
        )
    }
}

impl From<&Snapshot> for RuntimeStateSnapshot {
    fn from(snapshot: &Snapshot) -> Self {
        let activity = &snapshot.live_activity;
        Self {
            revision: snapshot.revision,
            has_configured_work: !snapshot.bots.is_empty() || !snapshot.routines.is_empty(),
            has_webhook_endpoints: snapshot.has_webhook_endpoints,
            demand: Some(RuntimeDemand {
                wake_now: snapshot.wake_now,
                next_wake_at_ms: snapshot.next_wake_at_ms,
            }),
            bots: snapshot
                .bots
                .iter()
                .map(|bot| RuntimeBot {
                    id: bot.id.to_string(),
                    name: bot.name.clone(),
                    status: bot.status.clone(),
                    notifications_muted: bot.notifications_muted,
                })
                .collect(),
            routines: snapshot
                .routines
                .iter()
                .map(|routine| RuntimeRoutine {
                    id: routine.id.to_string(),
                    bot_id: routine.bot_id.to_string(),
                    name: routine.name.clone(),
                    enabled: routine.enabled,
                    trigger_kind: routine.trigger_kind.to_owned(),
                    next_run_at_ms: routine.next_run_at_ms,
                })
                .collect(),
            push_alerts: snapshot.push_alerts.iter().map(Into::into).collect(),
            live_activity: Some(RuntimeLiveActivity {
                running: activity.running,
                waiting: activity.waiting,
                front_title: activity.front_title.clone(),
                front_message: activity.front_message.clone(),
                front_since: activity.front_since,
            }),
            degraded_connectors: snapshot
                .degraded_connectors
                .iter()
                .map(|item| RuntimeConnectorDegradation {
                    connection_id: item.connection_id.to_string(),
                    connector_id: item.connector_id.to_string(),
                    display_name: item.display_name.clone(),
                    message: item.message.clone(),
                    recovery_action: item.recovery_action.clone(),
                })
                .collect(),
            bot_turn_running: snapshot.bot_turn_running,
        }
    }
}

impl From<&Alert> for RuntimeBotPushAlert {
    fn from(alert: &Alert) -> Self {
        let card_id = match &alert.source {
            AlertSource::Decision(card) => card.to_string(),
            AlertSource::RoutineTurn(routine, turn) => format!("routine:{routine}:{turn}"),
            AlertSource::RoutineOutput(routine, output) => format!("routine:{routine}:{output}"),
        };
        Self {
            key: format!("bot:{}:{}:{card_id}", alert.environment_id, alert.bot_id),
            category: alert.category.to_owned(),
            environment_id: alert.environment_id.to_string(),
            bot_id: alert.bot_id.to_string(),
            bot_name: alert.bot_name.clone(),
            card_id,
            card_version: alert.card_version,
            task_id: alert.task_id.as_ref().map(ToString::to_string),
            task_number: alert.task_number,
            title: alert.bot_name.clone(),
            message: alert.message.clone(),
            tail: alert.tail.clone(),
            options: alert
                .options
                .iter()
                .map(|(key, label)| RuntimeBotPushOption {
                    key: key.clone(),
                    label: label.clone(),
                })
                .collect(),
            created_at: alert.created_at,
            resolved: alert.resolved,
            expires_at_ms: alert.expires_at_ms,
        }
    }
}

/// Connector degradations: reads the fresh `runtime-state.pb` snapshot when available and
/// otherwise inspects the Runtime store directly.
pub(crate) fn connector_degradations(state_dir: &Path) -> Vec<sigo_host_state::DegradedCapability> {
    use sigo_host_state::{DegradedCapability, DegradedCode};

    let snapshot_path = sigo_protocol::runtime_state::runtime_state_path(state_dir);
    let snapshot = sigo_protocol::runtime_state::read_runtime_state(state_dir)
        .ok()
        .flatten();
    let snapshot_time = std::fs::metadata(&snapshot_path).and_then(|meta| meta.modified());
    let snapshot_is_fresh = match (snapshot_time, store_modified(state_dir)) {
        (Ok(snapshot), Some(store)) => snapshot >= store,
        (Ok(_), None) => true,
        _ => false,
    };
    if let Some(snapshot) = snapshot.filter(|_| snapshot_is_fresh) {
        return snapshot
            .degraded_connectors
            .into_iter()
            .map(|item| DegradedCapability {
                module: format!("connector:{}", item.connection_id),
                code: DegradedCode::CredentialUnavailable,
                message: item.message,
                recovery_action: item.recovery_action,
            })
            .collect();
    }
    namespace::inspect_connectors(state_dir)
        .into_iter()
        .map(|item| DegradedCapability {
            module: format!("connector:{}", item.connection_id),
            code: DegradedCode::CredentialUnavailable,
            message: item.message,
            recovery_action: item.recovery_action,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::super::{Bot, Routine, alerts::build_alerts};
    use super::*;
    use sigo_bots::DecisionCardView;
    use sigo_rpc::generated::Message;
    use std::collections::HashMap;

    #[test]
    fn persisted_snapshot_excludes_process_state_but_turn_delta_includes_it() {
        let state_dir = std::env::temp_dir().join(format!("sigo-state-{}", uuid::Uuid::new_v4()));
        let mut snapshot = Snapshot {
            revision: 3,
            has_webhook_endpoints: false,
            wake_now: false,
            next_wake_at_ms: Some(42),
            bots: vec![Bot {
                id: "bot".parse().unwrap(),
                name: "Iris".to_owned(),
                status: "active".to_owned(),
                notifications_muted: true,
            }],
            routines: vec![Routine {
                id: "job".parse().unwrap(),
                bot_id: "bot".parse().unwrap(),
                name: "Audit".to_owned(),
                enabled: true,
                trigger_kind: "schedule",
                next_run_at_ms: Some(42),
            }],
            push_alerts: Vec::new(),
            live_activity: super::super::alerts::build_live_activity(&HashMap::new(), &[], &[]),
            degraded_connectors: Vec::new(),
            bot_turn_running: false,
        };
        let previous = snapshot.clone();
        snapshot.revision = 4;
        snapshot.bot_turn_running = true;
        persist(&state_dir, &snapshot, None).unwrap();
        let bytes = std::fs::read(state_dir.join("runtime-state.pb")).unwrap();
        std::fs::remove_dir_all(state_dir).unwrap();
        assert_eq!(
            bytes,
            b"\x08\x04\x10\x01\x22\x02\x10\x2a\x2a\x15\x0a\x03bot\x12\x04Iris\x1a\x06active\x20\x01\x32\x1f\x0a\x03job\x12\x03bot\x1a\x05Audit\x20\x01\x2a\x08schedule\x30\x2a\x42\x00"
        );
        let delta = RuntimeStatePublisher::delta_from(Some(&previous), &snapshot);
        assert_eq!(delta.encode_to_vec(), b"\x08\x04\x50\x01");
    }

    #[test]
    fn decision_alert_preserves_protobuf_identity_and_optional_fields() {
        let card: DecisionCardView = serde_json::from_str(
            r#"{"id":"card1","botId":"bot1","taskId":"task1","taskNumber":3,"kind":"question","status":"pending","version":1,"payload":{"title":"Why","prompt":"Check"},"createdAt":42,"updatedAt":42}"#,
        ).unwrap();
        let bot = Bot {
            id: "bot1".parse().unwrap(),
            name: "Iris".to_owned(),
            status: "active".to_owned(),
            notifications_muted: false,
        };
        let bots = HashMap::from([(&bot.id, &bot)]);
        let alerts = build_alerts(&"env".parse().unwrap(), &bots, &[card], &[]);
        let alert = RuntimeBotPushAlert::from(&alerts[0]);
        assert_eq!(alert.encode_to_vec(), b"\x0a\x12bot:env:bot1:card1\x12\x08question\x1a\x03env\x22\x04bot1\x2a\x04Iris\x32\x05card1\x38\x01\x42\x05task1\x48\x03\x52\x04Iris\x5a\x12#3 Why \xc2\xb7 question\x62\x05Check\x70\x2a");
    }
}
