use std::collections::{HashMap, HashSet};

use serde_json::Value;
use sigo_bots::{DecisionCardView, OwnerScope, UnreadReply};
use sigo_routines::PushableRoutineReport;
use sigo_types::id::{
    BotId, ConversationId, DecisionCardId, EnvironmentId, RoutineId, TaskId, TurnId,
};

use super::Bot;

pub(super) const PUSH_TTL_MS: u64 = 24 * 60 * 60 * 1000;
/// An answer is news for this long. After that, as when this computer slept, its mark in the list is
/// enough.
pub(super) const REPLY_IS_NEWS_MS: u64 = 10 * 60 * 1000;

#[derive(Clone, PartialEq, Eq)]
pub(super) enum AlertSource {
    Pairing(String),
    Decision(DecisionCardId),
    /// The second part names the decision within its Task, so that the next one is another alert.
    Task(TaskId, String),
    RoutineTurn(RoutineId, TurnId),
    /// An answer that nobody has looked at.
    Reply {
        turn: TurnId,
        /// The Routine hit that leads to its conversation, when it is in one of a Routine.
        hit: Option<(RoutineId, TurnId)>,
    },
}

#[derive(Clone, PartialEq, Eq)]
pub(super) struct Alert {
    pub(super) source: AlertSource,
    pub(super) category: &'static str,
    pub(super) environment_id: EnvironmentId,
    pub(super) bot_id: BotId,
    pub(super) bot_name: String,
    /// The Side conversation that the card is in. A card in any other conversation names none.
    pub(super) conversation_id: Option<ConversationId>,
    pub(super) card_version: u64,
    pub(super) task_id: Option<TaskId>,
    pub(super) task_number: Option<u64>,
    pub(super) message: String,
    pub(super) tail: Vec<String>,
    pub(super) options: Vec<(String, String)>,
    pub(super) created_at: u64,
    pub(super) resolved: bool,
    /// The owner muted the Bot. Nothing is sent then, though the decision still waits.
    pub(super) muted: bool,
    pub(super) expires_at_ms: Option<u64>,
}

#[derive(Clone, PartialEq, Eq)]
pub(super) struct LiveActivity {
    pub(super) running: u32,
    pub(super) waiting: u32,
    pub(super) front_title: Option<String>,
    pub(super) front_message: Option<String>,
    pub(super) front_since: Option<u64>,
}

/// A Local Task that is not done, with what it asks its owner.
pub(super) struct ShownTask {
    pub(super) id: TaskId,
    pub(super) bot_id: BotId,
    pub(super) title: String,
    pub(super) working: bool,
    pub(super) needs_you: bool,
    pub(super) asks: Vec<TaskAsk>,
}

/// One open decision of a Local Task.
pub(super) struct TaskAsk {
    pub(super) category: &'static str,
    /// The name of the decision within its Task.
    pub(super) name: String,
    pub(super) subtitle: &'static str,
    pub(super) line: String,
    pub(super) since: i64,
}

fn parse_push_category(kind: &str) -> Option<&'static str> {
    match kind {
        // The phone needs no category for it: like a guardrail it is urgent, and it cannot be answered
        // from the lock screen.
        "guardrail" | "connector" => Some("guardrail"),
        "new_bot" => Some("new_bot"),
        "delivery" => Some("delivery"),
        "error" => Some("error"),
        "question" => Some("question"),
        _ => None,
    }
}

fn format_card_subtitle(category: &str, payload: &Value, task_number: Option<u64>) -> String {
    let title = payload
        .get("title")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .unwrap_or("Bot decision");
    let prefix = match task_number {
        Some(num) => format!("#{num} "),
        None => String::new(),
    };
    let suffix = match category {
        "guardrail" => "Guardrail",
        "delivery" => "delivery",
        "error" => "failed",
        "question" => "question",
        _ => "alert",
    };
    format!("{prefix}{title} · {suffix}")
}

fn format_card_tail(category: &str, payload: &Value) -> Vec<String> {
    match category {
        "guardrail" => {
            let lead = payload
                .get("detail")
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty())
                .or_else(|| payload.get("ruleLabel").and_then(Value::as_str))
                .unwrap_or("Approval required.")
                .to_owned();
            vec![lead, "Open Sigo to review, then approve.".to_owned()]
        }
        "delivery" => {
            let first = payload
                .get("summary")
                .and_then(Value::as_array)
                .and_then(|arr| arr.first())
                .and_then(Value::as_str)
                .filter(|value| !value.is_empty());
            match first {
                Some(line) => vec![format!("{line} Ready for your review.")],
                None => vec!["Ready for your review.".to_owned()],
            }
        }
        "error" => {
            let summary = payload
                .get("summary")
                .and_then(Value::as_str)
                .unwrap_or("Bot turn failed.")
                .to_owned();
            vec![summary]
        }
        "question" => {
            let prompt = payload
                .get("prompt")
                .and_then(Value::as_str)
                .unwrap_or("Bot asked a question.")
                .to_owned();
            vec![prompt]
        }
        _ => Vec::new(),
    }
}

/// The title of a card about a connection says it all. What comes next is the same for each.
fn connector_alert_text(payload: &Value) -> (String, Vec<String>) {
    let title = payload.get("title").and_then(Value::as_str);
    (
        title.unwrap_or("A connector needs you").to_owned(),
        vec!["The Bot waits, and goes on by itself after that.".to_owned()],
    )
}

fn extract_question_options(category: &str, payload: &Value) -> Vec<(String, String)> {
    if category != "question" {
        return Vec::new();
    }
    let Some(arr) = payload.get("options").and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter()
        .filter(|item| item.get("typed").and_then(Value::as_bool) != Some(true))
        .take(3)
        .filter_map(|item| {
            let key = item.get("key")?.as_str()?.to_owned();
            let label = item.get("label")?.as_str()?.to_owned();
            Some((key, label))
        })
        .collect()
}

/// A pairing is a security notice. Muting the Bot only affects its own decisions and work.
pub(super) fn pairing(
    environment: &EnvironmentId,
    bot: &Bot,
    account: &sigo_chat_apps::AccountPresence,
) -> Option<Alert> {
    let created_at = u64::try_from(account.paired_at_ms?).ok()?;
    Some(Alert {
        source: AlertSource::Pairing(account.id.clone()),
        category: "pairing",
        environment_id: environment.clone(),
        bot_id: bot.id.clone(),
        bot_name: bot.name.clone(),
        conversation_id: None,
        card_version: 1,
        task_id: None,
        task_number: None,
        message: format!(
            "{} paired. Remove the account in Sigo if this was not you.",
            account.app.label()
        ),
        tail: Vec::new(),
        options: Vec::new(),
        created_at,
        resolved: false,
        muted: false,
        expires_at_ms: Some(created_at.saturating_add(PUSH_TTL_MS)),
    })
}

/// One alert for each turn. The Host decides when it is sent, and it is gone once somebody has read it.
pub(super) fn replies(
    environment: &EnvironmentId,
    bots: &HashMap<&BotId, &Bot>,
    replies: &[UnreadReply],
    reports: &[PushableRoutineReport],
) -> Vec<Alert> {
    let alert = |reply: &UnreadReply| {
        let bot = bots.get(&reply.bot_id)?;
        let created_at = u64::try_from(reply.finished_at).ok()?;
        let hit = reports
            .iter()
            .find(|report| report.conversation_id == reply.conversation_id)
            .map(|report| (report.routine_id.clone(), report.turn_id.clone()));
        let (message, tail) = match &reply.title {
            Some(title) => (title.clone(), vec![reply.text.clone()]),
            None => (reply.text.clone(), Vec::new()),
        };
        Some(Alert {
            source: AlertSource::Reply {
                turn: reply.turn_id.clone(),
                hit,
            },
            category: "reply",
            environment_id: environment.clone(),
            bot_id: reply.bot_id.clone(),
            bot_name: bot.name.clone(),
            conversation_id: (reply.scope == OwnerScope::Side)
                .then(|| reply.conversation_id.clone()),
            card_version: 1,
            task_id: reply.task_id.clone(),
            task_number: None,
            message,
            tail,
            options: Vec::new(),
            created_at,
            resolved: false,
            muted: bot.notifications_muted,
            expires_at_ms: Some(created_at.saturating_add(REPLY_IS_NEWS_MS)),
        })
    };
    replies.iter().filter_map(alert).collect()
}

pub(super) fn build_alerts(
    environment_id: &EnvironmentId,
    bots: &HashMap<&BotId, &Bot>,
    cards: &[DecisionCardView],
    side_conversations: &HashSet<ConversationId>,
    tasks: &[ShownTask],
    reports: &[PushableRoutineReport],
) -> Vec<Alert> {
    let mut alerts = Vec::new();
    for card in cards {
        let Some(category) = parse_push_category(&card.kind) else {
            continue;
        };
        let Some(bot) = bots.get(&card.bot_id) else {
            continue;
        };
        let payload = &card.payload;
        let task_number = card.task_number.map(u64::from);
        let connector = (card.kind == "connector").then(|| connector_alert_text(payload));
        let (message, tail) = if card.kind == "new_bot" {
            (
                "A Bot proposal is waiting for you in Sigo.".to_owned(),
                Vec::new(),
            )
        } else {
            connector.unwrap_or_else(|| {
                (
                    format_card_subtitle(category, payload, task_number),
                    format_card_tail(category, payload),
                )
            })
        };
        alerts.push(Alert {
            category,
            environment_id: environment_id.clone(),
            bot_id: card.bot_id.clone(),
            bot_name: bot.name.clone(),
            conversation_id: side_conversations.get(&card.conversation_id).cloned(),
            source: AlertSource::Decision(card.id.clone()),
            card_version: u64::from(card.version.max(1)),
            task_id: card.task_id.clone(),
            task_number,
            message,
            tail,
            options: extract_question_options(category, payload),
            created_at: u64::try_from(card.created_at).unwrap_or(0),
            resolved: card.status != "pending",
            muted: bot.notifications_muted,
            expires_at_ms: None,
        });
    }
    alerts.extend(build_task_alerts(environment_id, bots, tasks));
    for output in reports {
        let Some(bot) = bots.get(&output.bot_id) else {
            continue;
        };
        let source = AlertSource::RoutineTurn(output.routine_id.clone(), output.turn_id.clone());
        let tail_line = output
            .report
            .trim()
            .lines()
            .next()
            .unwrap_or_default()
            .to_owned();
        let created_at = u64::try_from(output.created_at).unwrap_or(0);
        alerts.push(Alert {
            category: "delivery",
            environment_id: environment_id.clone(),
            bot_id: output.bot_id.clone(),
            bot_name: bot.name.clone(),
            conversation_id: None,
            source,
            card_version: 1,
            task_id: None,
            task_number: None,
            message: output.routine_name.clone(),
            tail: vec![tail_line],
            options: Vec::new(),
            created_at,
            resolved: bot.status == "paused",
            muted: !output.is_failure && bot.notifications_muted,
            expires_at_ms: Some(created_at.saturating_add(PUSH_TTL_MS)),
        });
    }
    alerts
}

/// One alert for each open decision. It is withdrawn when the decision is gone from the snapshot. It has
/// no options: an answer on the lock screen would go to a decision card, and these have none.
fn build_task_alerts(
    environment_id: &EnvironmentId,
    bots: &HashMap<&BotId, &Bot>,
    tasks: &[ShownTask],
) -> Vec<Alert> {
    let mut alerts = Vec::new();
    for task in tasks {
        let Some(bot) = bots.get(&task.bot_id) else {
            continue;
        };
        for ask in &task.asks {
            alerts.push(Alert {
                source: AlertSource::Task(task.id.clone(), ask.name.clone()),
                category: ask.category,
                environment_id: environment_id.clone(),
                bot_id: task.bot_id.clone(),
                bot_name: bot.name.clone(),
                conversation_id: None,
                card_version: 1,
                task_id: Some(task.id.clone()),
                task_number: None,
                message: format!("{} · {}", task.title, ask.subtitle),
                tail: vec![ask.line.clone()],
                options: Vec::new(),
                created_at: u64::try_from(ask.since).unwrap_or(0),
                resolved: false,
                muted: bot.notifications_muted,
                expires_at_ms: None,
            });
        }
    }
    alerts
}

/// A Task counts once in `waiting`, also when a decision card asks about it too.
pub(super) fn build_live_activity(
    bots: &HashMap<&BotId, &Bot>,
    tasks: &[ShownTask],
    cards: &[DecisionCardView],
) -> LiveActivity {
    let mut running = 0u32;
    let mut waiting = 0u32;
    let mut waiting_tasks: HashSet<&TaskId> = HashSet::new();
    let mut latest_since: Option<u64> = None;
    let mut front_title: Option<String> = None;
    let mut front_message: Option<String> = None;

    for task in tasks {
        let Some(bot) = bots.get(&task.bot_id) else {
            continue;
        };
        if task.working {
            running = running.saturating_add(1);
        } else if task.needs_you {
            waiting = waiting.saturating_add(1);
            waiting_tasks.insert(&task.id);
            let latest = task.asks.iter().map(|ask| ask.since).max();
            let ts = latest.and_then(|at| u64::try_from(at).ok()).unwrap_or(0);
            if latest_since.is_none_or(|prev| ts > prev) {
                latest_since = Some(ts);
                front_title = Some(bot.name.clone());
                front_message = Some(task.title.clone());
            }
        }
    }

    for card in cards {
        if card.status != "pending" || card.kind == "new_bot" {
            continue;
        }
        let Some(category) = parse_push_category(&card.kind) else {
            continue;
        };
        let Some(bot) = bots.get(&card.bot_id) else {
            continue;
        };
        if bot.notifications_muted {
            continue;
        }
        if card
            .task_id
            .as_ref()
            .is_none_or(|id| waiting_tasks.insert(id))
        {
            waiting = waiting.saturating_add(1);
        }
        let ts = u64::try_from(card.created_at).unwrap_or(0);
        if latest_since.is_none_or(|prev| ts > prev) {
            let task_number = card.task_number.map(u64::from);
            latest_since = Some(ts);
            front_title = Some(bot.name.clone());
            front_message = Some(if card.kind == "connector" {
                connector_alert_text(&card.payload).0
            } else {
                format_card_subtitle(category, &card.payload, task_number)
            });
        }
    }

    LiveActivity {
        running,
        waiting,
        front_title,
        front_message,
        front_since: latest_since,
    }
}
