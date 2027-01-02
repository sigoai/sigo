//! Project domain records to the existing Bots wire contract.

pub use sigo_protocol::BOT_CONVERSATION_PROTOCOL_VERSION;
use sigo_protocol::bots::v1 as wire;

use crate::records as domain;

impl From<wire::BotAvatar> for domain::BotAvatar {
    fn from(value: wire::BotAvatar) -> Self {
        Self {
            seed: value.seed,
            tone: value.tone,
        }
    }
}

impl From<domain::BotAvatar> for wire::BotAvatar {
    fn from(value: domain::BotAvatar) -> Self {
        Self {
            seed: value.seed,
            tone: value.tone,
        }
    }
}

fn wire_guardrail(value: domain::BotGuardrailRule) -> wire::BotGuardrailRule {
    wire::BotGuardrailRule {
        id: value.id.into_inner(),
        label: value.label,
        description: value.description,
        enabled: value.enabled,
        non_delegable: value.non_delegable,
        pattern: value.pattern.unwrap_or_default(),
    }
}

impl From<domain::BotSummary> for wire::BotSummary {
    fn from(value: domain::BotSummary) -> Self {
        Self {
            owner_conversation_id: value.owner_conversation_id.into_inner(),
            owner_conversation_scope: Some("main".to_owned()),
            id: value.id.into_inner(),
            environment_id: value.environment_id.into_inner(),
            name: value.name,
            preset: value.preset,
            avatar: Some(value.avatar.into()),
            responsibility: value.responsibility,
            runtime: value.runtime,
            agent_driver: value.agent_driver,
            status: value.status,
            created_at: value.created_at,
            updated_at: value.updated_at,
            last_activity_at: value.last_activity_at,
            last_message_preview: value.last_message_preview,
            last_message_seq: value.last_message_seq,
            read_seq: value.read_seq,
            unread: value.unread,
            needs_you_count: value.needs_you_count,
            in_progress_count: value.in_progress_count,
            has_paused_at: value.paused_at.is_some(),
            paused_at: value.paused_at.unwrap_or_default(),
            soul_updated_at: value.soul_updated_at,
            soul_updated_by: value.soul_updated_by,
            memory_updated_at: value.memory_updated_at,
            memory_updated_by: value.memory_updated_by,
            memory_note_count: value.memory_note_count,
            autonomy_level: value.autonomy_level,
            guardrails: value.guardrails.into_iter().map(wire_guardrail).collect(),
        }
    }
}

impl From<domain::OutsideConversation> for wire::OutsideConversation {
    fn from(value: domain::OutsideConversation) -> Self {
        Self {
            id: value.id.into_inner(),
            title: value.title,
            source_label: value.source_label,
            last_activity_at: value.last_activity_at,
            working: value.working,
            ended: value.ended,
        }
    }
}

impl From<domain::BotConversationSummary> for wire::BotConversationSummary {
    fn from(value: domain::BotConversationSummary) -> Self {
        Self {
            id: value.id.into_inner(),
            scope: value.scope.as_str().to_owned(),
            title: value.title,
            title_source: value
                .title_source
                .map(|source| source.as_str().to_owned())
                .unwrap_or_default(),
            last_message_preview: value.last_message_preview,
            last_message_seq: value.last_message_seq,
            read_seq: value.read_seq,
            unread: value.unread,
            last_activity_at: value.last_activity_at,
            archived_at: value.archived_at,
            waiting_turn: value.waiting_turn.map(|wait| wire::BotTurnWait {
                turn_id: wait.turn_id.into_inner(),
                busy_owner_conversations: wait.busy_owner_conversations,
                busy_outside_conversations: wait.busy_outside_conversations,
            }),
            summary_failed: value.summary_failed,
        }
    }
}

impl From<domain::MessageWait> for wire::BotMessageWait {
    fn from(value: domain::MessageWait) -> Self {
        use domain::WaitReason as Reason;
        let mut wait = Self {
            turn_id: value.turn_id.into_inner(),
            asks: value.asks,
            since: value.since,
            messages: value
                .messages
                .into_iter()
                .map(|message| wire::WaitingBotMessage {
                    item_id: message.id.into_inner(),
                    can_edit: message.can_edit,
                    can_cancel: message.can_cancel,
                })
                .collect(),
            ..Self::default()
        };
        let reason = match value.reason {
            Reason::Limit {
                coding_plan,
                resets_at,
            } => {
                wait.coding_plan = coding_plan.unwrap_or_default();
                wait.resets_at = resets_at;
                "limit"
            }
            Reason::SignIn { coding_plan } => {
                wait.coding_plan = coding_plan;
                "sign_in"
            }
            Reason::NotInstalled { coding_plan } => {
                wait.coding_plan = coding_plan;
                "not_installed"
            }
            Reason::NoModel => "no_model",
            Reason::KeyRejected => "key_rejected",
            Reason::NoCredit { provider_name } => {
                wait.provider_name = provider_name;
                "no_credit"
            }
            Reason::Paused => "paused",
            Reason::Room => "room",
            Reason::ItsTurn => "its_turn",
        };
        Self {
            reason: reason.to_owned(),
            ..wait
        }
    }
}

impl From<domain::BotDocument> for wire::BotDocument {
    fn from(value: domain::BotDocument) -> Self {
        Self {
            kind: value.kind,
            file_name: value.file_name,
            content: value.content,
            updated_at: value.updated_at,
            updated_by: value.updated_by,
            undoable_changes: value.undoable_changes,
            undone_changes: value.undone_changes,
        }
    }
}

impl From<domain::BotReplyPart> for wire::BotReplyPart {
    fn from(value: domain::BotReplyPart) -> Self {
        Self {
            id: value.id.into_inner(),
            kind: value.kind,
            text: value.text,
        }
    }
}

impl From<domain::BotConversationItem> for wire::BotConversationItem {
    fn from(value: domain::BotConversationItem) -> Self {
        Self {
            kind: value.kind,
            id: value.id.into_inner(),
            bot_id: value.bot_id.into_inner(),
            conversation_id: value.conversation_id.into_inner(),
            seq: value.seq,
            turn_id: value
                .turn_id
                .map(sigo_types::id::TurnId::into_inner)
                .unwrap_or_default(),
            code: value.code,
            text: value.text,
            parts: value.parts.into_iter().map(Into::into).collect(),
            created_at: value.created_at,
            payload_json: value.payload_json,
            attachments: value.attachments.into_iter().map(Into::into).collect(),
            skipped_attachments: value
                .skipped_attachments
                .into_iter()
                .map(Into::into)
                .collect(),
            waits: value.waits,
            joining: value.joining,
        }
    }
}

pub(crate) fn domain_guardrail(
    value: wire::BotGuardrailRule,
) -> Result<domain::BotGuardrailRule, sigo_types::id::IdError> {
    Ok(domain::BotGuardrailRule {
        id: value.id.parse()?,
        label: value.label,
        description: value.description,
        enabled: value.enabled,
        non_delegable: value.non_delegable,
        pattern: (!value.pattern.is_empty()).then_some(value.pattern),
    })
}
