//! The model and the effort of an agent, which a person can choose in Chat.

use std::time::Duration;

use tokio::time::{Instant, sleep};

use super::{Session, seat, stale, unknown_text};
use crate::adapter::{Change, Choices, Setting};
use crate::chat::{ChatChoice, ChatRefusal};
use crate::constants::may_be_typed;
use crate::look::same_words;
use crate::ports::InputFailure;

const CHANGES_WITHIN: Duration = Duration::from_secs(2);

pub(super) const SETTINGS: &[(&str, &str)] = &[("model", "Model"), ("effort", "Effort")];

/// What a person chose for one setting.
#[derive(Default)]
pub(super) struct Chosen {
    /// The choice and its label, until the agent is ready to take it.
    pub(super) waiting: Option<(String, String)>,
    /// The label of a choice that was taken, and what the agent said before. It shows until the agent says something else.
    pub(super) taken: Option<(String, String)>,
    pub(super) problem: String,
    /// What the agent's own list had, and what it said then of the other settings.
    pub(super) choices: Option<(Vec<Setting>, Vec<ChatChoice>)>,
}

impl Session {
    /// The choices of a setting, and the command that opens the agent's own longer list.
    pub(crate) async fn read_choices(
        &mut self,
        setting: &str,
    ) -> Result<(Vec<ChatChoice>, &'static str), ChatRefusal> {
        self.refresh().await;
        let Some(&(id, _)) = SETTINGS.iter().find(|(id, _)| *id == setting) else {
            return Err(stale());
        };
        let known = self
            .with_files(move |files, stops| files.settings.choices(id, stops))
            .await
            .ok_or_else(|| ChatRefusal::from(InputFailure::Unavailable))?;
        let command = match known {
            Choices::Known(choices, more) => return Ok((choices, more)),
            Choices::OnScreen(command) => command,
        };
        let now = self.settings_now();
        // What can be chosen for one may hang on the other.
        let others = |settings: &[Setting]| -> Vec<Setting> {
            settings.iter().filter(|it| it.id != id).cloned().collect()
        };
        let kept = self
            .chosen
            .get(id)
            .and_then(|chosen| chosen.choices.clone());
        let choices = match kept {
            Some((for_these, choices)) if for_these == others(&now) => choices,
            _ => {
                let (host, terminal, adapter) = self.seat()?;
                let seat = seat(&host, &terminal, adapter);
                self.empty_field()?;
                let choices = seat.read_choices(command).await?;
                self.chosen.entry(id).or_default().choices = Some((others(&now), choices.clone()));
                choices
            }
        };
        let value = now
            .iter()
            .find(|setting| setting.id == id)
            .map(|setting| setting.value.as_str())
            .filter(|value| !value.is_empty());
        let marked = choices
            .into_iter()
            .map(|choice| ChatChoice {
                current: value.map_or(choice.current, |value| names(&choice, value)),
                ..choice
            })
            .collect();
        Ok((marked, ""))
    }

    pub(super) fn settings_now(&self) -> Vec<Setting> {
        self.seen
            .as_ref()
            .map(|seen| seen.settings.clone())
            .unwrap_or_default()
    }

    pub(crate) async fn set(&mut self, setting: &str, choice: &str) -> Result<(), ChatRefusal> {
        self.refresh().await;
        self.seat()?;
        let Some(&(id, _)) = SETTINGS.iter().find(|(id, _)| *id == setting) else {
            return Err(stale());
        };
        if choice.is_empty() || !may_be_typed(choice) {
            return Err(unknown_text());
        }
        let label = self.label_of(id, choice).await;
        let chosen = self.chosen.entry(id).or_default();
        chosen.problem.clear();
        chosen.taken = None;
        chosen.waiting = Some((choice.to_owned(), label));
        // One that cannot be made now waits until the agent is ready.
        self.apply_waiting().await;
        Ok(())
    }

    async fn label_of(&mut self, id: &'static str, choice: &str) -> String {
        let choices = match self
            .chosen
            .get(id)
            .and_then(|chosen| chosen.choices.clone())
        {
            Some((_, choices)) => choices,
            None => match self
                .with_files(move |files, stops| files.settings.choices(id, stops))
                .await
            {
                Some(Choices::Known(choices, _)) => choices,
                _ => Vec::new(),
            },
        };
        choices
            .iter()
            .find(|known| known.id == choice)
            .map_or_else(|| choice.to_owned(), |known| known.label.clone())
    }

    pub(crate) fn has_waiting(&self) -> bool {
        self.chosen.values().any(|chosen| chosen.waiting.is_some())
    }

    /// Makes the changes that waited for the agent, one after the other.
    pub(crate) async fn apply_waiting(&mut self) {
        for (id, _) in SETTINGS {
            if self.empty_field().is_err() {
                return;
            }
            let Some((choice, label)) = self
                .chosen
                .get_mut(id)
                .and_then(|chosen| chosen.waiting.take())
            else {
                continue;
            };
            self.apply(id, choice, label).await;
        }
    }

    async fn apply(&mut self, id: &'static str, choice: String, label: String) {
        let Ok((host, terminal, adapter)) = self.seat() else {
            return;
        };
        let value = |session: &Self| -> String {
            let now = session.settings_now();
            now.into_iter()
                .find(|setting| setting.id == id)
                .map(|setting| setting.value)
                .unwrap_or_default()
        };
        let before = value(self);
        let change = self
            .with_files(move |files, stops| files.settings.change(id, &choice, stops))
            .await
            .flatten();
        let typed = matches!(change, Some(Change::Type(_)));
        let mut took = match &change {
            Some(change) => seat(&host, &terminal, adapter).change(change).await.is_ok(),
            None => false,
        };
        let end = Instant::now() + CHANGES_WITHIN;
        while took {
            self.refresh().await;
            if value(self) != before || same_words(&value(self), &label) {
                break;
            }
            if self.empty_field().is_err() {
                // It asks something first.
                break;
            }
            // An agent that does not say what it uses shows nothing to wait for.
            let silent = !typed && before.is_empty();
            if silent || Instant::now() >= end {
                // A typed command shows at once. Its own list says that it took the row by closing.
                took = !typed;
                break;
            }
            sleep(Duration::from_millis(100)).await;
        }
        let chosen = self.chosen.entry(id).or_default();
        if took {
            chosen.taken = Some((label, before));
        } else {
            chosen.problem = if before.is_empty() {
                format!("{} did not take it", adapter.name)
            } else {
                format!("{} kept {before}", adapter.name)
            };
        }
    }
}

fn names(choice: &ChatChoice, value: &str) -> bool {
    choice.id == value || same_words(&choice.label, value)
}
