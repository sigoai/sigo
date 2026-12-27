//! Project a terminal session into the state shared by its Chat views.

use std::sync::Arc;

use super::{SETTINGS, Seen, Sent, Session};
use crate::chat::{
    ChatIdle, ChatNotStarted, ChatSetting, ChatStatus, ChatUnavailable, ChatUnavailableReason,
    ChatWorking, StatusPhase,
};
use crate::limits::to_chat;
use crate::look::{Look, same_words};
use crate::phase::Phase;
use crate::updates::Snapshot;
use crate::words::now_ms;

impl Session {
    /// What clients are told.
    pub(crate) fn snapshot(&self) -> Snapshot {
        let (Some(adapter), Some(seen), None) = (self.adapter, &self.seen, &self.nothing) else {
            let nothing = self.nothing.as_ref();
            return Snapshot {
                agent: self.facts.app.clone().unwrap_or_default(),
                status: ChatStatus {
                    phase: StatusPhase::Unavailable(ChatUnavailable {
                        reason: nothing
                            .map_or(ChatUnavailableReason::Unspecified, |nothing| nothing.reason),
                        text: nothing.map_or("", |nothing| nothing.text).to_owned(),
                        panel: self.panel.clone(),
                    }),
                    ..Default::default()
                },
                ..Default::default()
            };
        };
        let folded = &seen.folded;
        let mut waiting: Vec<&Sent> = self.sends.waiting.iter().collect();
        let queued = folded
            .queued
            .iter()
            .cloned()
            .map(|mut queued| {
                let of = waiting
                    .iter()
                    .position(|sent| same_words(&queued.text, &sent.text));
                if let Some(at) = of {
                    queued.send_id = Some(waiting.remove(at).id.clone());
                }
                queued
            })
            .collect();
        Snapshot {
            agent: adapter.app.to_owned(),
            agent_name: adapter.name.to_owned(),
            conversation: seen.conversation.clone(),
            epoch: seen.epoch,
            rows: Arc::clone(&self.rows),
            older: seen.older,
            status: ChatStatus {
                phase: self.phase(seen),
                tasks: folded.tasks.clone(),
                background: folded.background.clone(),
                queued,
                settings: self.settings(seen),
                limits: self
                    .limits
                    .as_ref()
                    .map(|reading| to_chat(reading, now_ms())),
                answered: self.answered.clone(),
            },
        }
    }

    fn phase(&self, seen: &Seen) -> StatusPhase {
        if let Some(why) = seen.unreadable {
            return StatusPhase::Unavailable(ChatUnavailable {
                reason: ChatUnavailableReason::NotReadable,
                text: why.to_owned(),
                panel: self.panel.clone(),
            });
        }
        if let Some(panel) = &self.panel {
            return StatusPhase::Panel(panel.clone());
        }
        if let Some(request) = &self.request {
            return StatusPhase::Asking(request.clone());
        }
        let folded = &seen.folded;
        match &seen.phase {
            Phase::Idle { example, .. }
                if seen.conversation.is_none() && folded.rows.is_empty() =>
            {
                StatusPhase::NotStarted(ChatNotStarted {
                    example: example.clone(),
                })
            }
            Phase::Idle { suggestion, .. } => StatusPhase::Idle(ChatIdle {
                suggestion: suggestion.clone(),
                unsent_text: matches!(seen.look, Look::Ready { draft: Some(_), .. }),
            }),
            _ => StatusPhase::Working(ChatWorking {
                // The record of a turn that has just begun still ends with the one before.
                since: if folded.open_turn {
                    folded.since
                } else {
                    self.facts.state_ms
                },
                line: folded.line.clone(),
                agents: folded.agents,
            }),
        }
    }

    fn settings(&self, seen: &Seen) -> Vec<ChatSetting> {
        SETTINGS
            .iter()
            .filter_map(|(id, name)| {
                let now = seen.settings.iter().find(|setting| setting.id == *id)?;
                let chosen = self.chosen.get(id);
                let taken = chosen
                    .and_then(|chosen| chosen.taken.as_ref())
                    .filter(|(_, before)| *before == now.value);
                Some(ChatSetting {
                    id: (*id).to_owned(),
                    name: (*name).to_owned(),
                    value: taken.map_or(&now.value, |(label, _)| label).clone(),
                    waiting: chosen
                        .and_then(|chosen| chosen.waiting.as_ref())
                        .map(|(_, label)| label.clone())
                        .unwrap_or_default(),
                    problem: chosen
                        .map(|chosen| chosen.problem.clone())
                        .unwrap_or_default(),
                })
            })
            .collect()
    }
}
