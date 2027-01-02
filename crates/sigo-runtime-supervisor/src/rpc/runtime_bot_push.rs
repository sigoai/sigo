//! Zero-boot `BotPushSnapshotPort` adapter reading Bot DecisionCards, Routine hit outputs, and
//! Task Live Activity counts from the Runtime-owned `<state_dir>/runtime-state.pb` snapshot
//! (ADR-0082).
//!
//! The Host daemon never opens `bots.sqlite`: when no snapshot exists the Computer has no
//! configured Bot or Routine and this source returns empty alerts without spawning Runtime.

#[cfg(test)]
use std::path::PathBuf;
use std::sync::Arc;

use sigo_notifications::{
    BotLiveActivitySummary, BotPushAlert, BotPushCategory, BotPushOption, BotPushSnapshotPort,
};
use sigo_protocol::runtime::v1::{RuntimeBotPushAlert, RuntimeStateSnapshot};
#[cfg(test)]
use sigo_protocol::runtime_state::read_runtime_state;
use sigo_types::time::UnixMs;

use sigo_host_state::now_ms_u64;

fn parse_push_category(kind: &str) -> Option<BotPushCategory> {
    match kind {
        "guardrail" => Some(BotPushCategory::Guardrail),
        "delivery" => Some(BotPushCategory::Delivery),
        "error" => Some(BotPushCategory::Error),
        "question" => Some(BotPushCategory::Question),
        "pairing" => Some(BotPushCategory::Pairing),
        "reply" => Some(BotPushCategory::Reply),
        _ => None,
    }
}

fn map_alert(alert: &RuntimeBotPushAlert, now_ms: u64) -> Option<BotPushAlert> {
    let category = parse_push_category(&alert.category)?;
    if alert
        .expires_at_ms
        .is_some_and(|expires_at| expires_at <= now_ms)
    {
        return None;
    }
    Some(BotPushAlert {
        key: alert.key.parse().ok()?,
        category,
        environment_id: alert.environment_id.parse().ok()?,
        bot_id: alert.bot_id.parse().ok()?,
        bot_name: alert.bot_name.clone(),
        // Without it a tap still opens the Bot at the card.
        conversation_id: alert
            .conversation_id
            .as_deref()
            .and_then(|id| id.parse().ok()),
        card_id: alert.card_id.parse().ok()?,
        card_version: alert.card_version,
        task_id: alert.task_id.as_deref().map(str::parse).transpose().ok()?,
        task_number: alert.task_number,
        title: alert.title.clone(),
        message: alert.message.clone(),
        tail: alert.tail.clone(),
        options: alert
            .options
            .iter()
            .map(|option| BotPushOption {
                key: option.key.clone().into(),
                label: option.label.clone(),
            })
            .collect(),
        created_at: UnixMs(i64::try_from(alert.created_at).unwrap_or(i64::MAX)),
        resolved: alert.resolved,
    })
}

/// `BotPushSnapshotPort` backed by the Runtime `runtime-state.pb` snapshot or the Host daemon's
/// live `WatchRuntimeState` cache (never opens SQLite and never starts Runtime).
#[derive(Clone)]
pub struct RuntimeStateBotPushSource {
    read_state: Arc<dyn Fn() -> Option<RuntimeStateSnapshot> + Send + Sync>,
}

impl RuntimeStateBotPushSource {
    /// Live source backed by the supervisor's incrementally updated snapshot cache.
    pub fn new(
        read_state: impl Fn() -> Option<RuntimeStateSnapshot> + Send + Sync + 'static,
    ) -> Self {
        Self {
            read_state: Arc::new(read_state),
        }
    }

    /// File-backed source for tests and offline readers.
    #[cfg(test)]
    pub(crate) fn from_state_dir(state_dir: PathBuf) -> Self {
        Self {
            read_state: Arc::new(move || read_runtime_state(&state_dir).ok().flatten()),
        }
    }

    fn snapshot(&self) -> Option<RuntimeStateSnapshot> {
        (self.read_state)()
    }
}

impl BotPushSnapshotPort for RuntimeStateBotPushSource {
    fn list_alerts(&self) -> Vec<BotPushAlert> {
        let Some(snapshot) = self.snapshot() else {
            return Vec::new();
        };
        let now_ms = now_ms_u64();
        snapshot
            .push_alerts
            .iter()
            .filter_map(|alert| map_alert(alert, now_ms))
            .collect()
    }

    fn live_activity(&self) -> BotLiveActivitySummary {
        let Some(snapshot) = self.snapshot() else {
            return BotLiveActivitySummary::default();
        };
        match snapshot.live_activity {
            Some(activity) => BotLiveActivitySummary {
                running: activity.running,
                waiting: activity.waiting,
                front_title: activity.front_title,
                front_message: activity.front_message,
                front_since: activity
                    .front_since
                    .map(|at| UnixMs(i64::try_from(at).unwrap_or(i64::MAX))),
            },
            None => BotLiveActivitySummary::default(),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use uuid::Uuid;

    use sigo_protocol::runtime::v1::{
        RuntimeBotPushAlert, RuntimeBotPushOption, RuntimeLiveActivity, RuntimeStateSnapshot,
    };
    use sigo_protocol::runtime_state::write_runtime_state;

    use sigo_notifications::BotCardId;

    use super::*;

    fn temp_dir(prefix: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("{prefix}-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn alert(
        card_id: &str,
        category: &str,
        resolved: bool,
        expires_at_ms: Option<u64>,
        created_at: u64,
    ) -> RuntimeBotPushAlert {
        RuntimeBotPushAlert {
            key: format!("bot:env-test:bot_1:{card_id}"),
            category: category.to_owned(),
            environment_id: "env-test".to_owned(),
            bot_id: "bot_1".to_owned(),
            bot_name: "Iris".to_owned(),
            card_id: card_id.to_owned(),
            card_version: 1,
            task_id: Some("t2".to_owned()),
            task_number: (category == "guardrail").then_some(2),
            title: "Iris".to_owned(),
            message: "#2 Merge main · Guardrail".to_owned(),
            tail: vec!["Approval required.".to_owned()],
            options: if category == "question" {
                vec![RuntimeBotPushOption {
                    key: "a".to_owned(),
                    label: "main".to_owned(),
                }]
            } else {
                Vec::new()
            },
            created_at,
            resolved,
            expires_at_ms,
            conversation_id: (category == "guardrail").then(|| "side_1".to_owned()),
        }
    }

    #[test]
    fn pairing_is_a_security_notice_with_no_quick_reply() {
        let raw = alert("pairing:account", "pairing", false, Some(200), 100);
        let notice = map_alert(&raw, 101).unwrap();
        assert_eq!(notice.category, BotPushCategory::Pairing);
        assert_eq!(notice.options, Vec::<BotPushOption>::new());
        assert!(map_alert(&raw, 200).is_none());
    }

    #[test]
    fn missing_snapshot_returns_empty_and_never_creates_file() {
        let dir = temp_dir("sigo-bot-push-empty");
        let source = RuntimeStateBotPushSource::from_state_dir(dir.clone());
        assert_eq!(source.list_alerts(), Vec::<BotPushAlert>::new());
        assert_eq!(source.live_activity(), BotLiveActivitySummary::default());
        assert!(!dir.join("runtime-state.pb").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn maps_alerts_live_activity_mute_and_expiry_from_snapshot() {
        let dir = temp_dir("sigo-bot-push-full");
        let now = now_ms_u64();
        let snapshot = RuntimeStateSnapshot {
            revision: 3,
            has_configured_work: true,
            demand: None,
            bots: Vec::new(),
            routines: Vec::new(),
            push_alerts: vec![
                alert("c1", "guardrail", false, None, now),
                alert("c2", "question", true, None, now),
                alert(
                    "routine:fresh:turn-1",
                    "delivery",
                    false,
                    Some(now + 60_000),
                    now,
                ),
                alert(
                    "routine:expired:turn-2",
                    "delivery",
                    false,
                    Some(now - 1),
                    now - 1,
                ),
            ],
            live_activity: Some(RuntimeLiveActivity {
                running: 1,
                waiting: 2,
                front_title: Some("Iris".to_owned()),
                front_message: Some("#2 Approve deploy".to_owned()),
                front_since: Some(now),
            }),
            degraded_connectors: Vec::new(),
            ..Default::default()
        };
        write_runtime_state(&dir, &snapshot, None).unwrap();

        let source = RuntimeStateBotPushSource::from_state_dir(dir.clone());
        let alerts = source.list_alerts();
        assert_eq!(alerts.len(), 3);
        let guardrail = alerts
            .iter()
            .find(|a| a.category == BotPushCategory::Guardrail)
            .unwrap();
        assert_eq!(guardrail.card_id, "c1".parse().unwrap());
        assert_eq!(guardrail.conversation_id, Some("side_1".parse().unwrap()));
        assert!(!guardrail.resolved);
        assert_eq!(guardrail.message, "#2 Merge main · Guardrail");
        let muted_question = alerts
            .iter()
            .find(|a| a.category == BotPushCategory::Question)
            .unwrap();
        assert_eq!(muted_question.card_id, "c2".parse().unwrap());
        assert!(muted_question.resolved);
        assert_eq!(muted_question.options.len(), 1);
        let routine = alerts
            .iter()
            .find(|a| matches!(a.card_id, BotCardId::Routine { .. }))
            .unwrap();
        assert_eq!(
            serde_json::to_string(&routine.card_id).unwrap(),
            r#""routine:fresh:turn-1""#
        );
        assert_eq!(
            routine.key,
            "bot:env-test:bot_1:routine:fresh:turn-1".parse().unwrap()
        );

        let live = source.live_activity();
        assert_eq!(live.running, 1);
        assert_eq!(live.waiting, 2);
        assert_eq!(live.front_title.as_deref(), Some("Iris"));
        assert_eq!(live.front_message.as_deref(), Some("#2 Approve deploy"));
        assert_eq!(live.front_since, Some(UnixMs(i64::try_from(now).unwrap())));
        let _ = fs::remove_dir_all(&dir);
    }
}
