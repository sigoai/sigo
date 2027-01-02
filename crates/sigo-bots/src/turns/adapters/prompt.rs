//! The prompt that a coding-plan CLI gets for one turn, before it takes the form of that CLI.

use crate::attachments::ModelPicture;
use crate::turns::provider::{BrainMessage, ProviderInvokeRequest};
use crate::turns::system_prompt::MEMORY_UPDATE;

/// The texts joined are the whole prompt as text. Each picture stands right after the message that
/// it came with.
pub(super) struct Prompt(Vec<PromptPart>);

pub(super) enum PromptPart {
    /// Never blank: the model API refuses a blank text block.
    Text(String),
    Picture(ModelPicture),
}

impl Prompt {
    pub(super) fn nothing() -> Self {
        Self(Vec::new())
    }

    /// `with_system` for a CLI that gets the system prompt as part of its first message.
    pub(super) async fn of(req: &ProviderInvokeRequest, with_system: bool) -> Self {
        let mut prompt = Self(Vec::new());
        if with_system && !req.mode_delta && !req.system_prompt.is_empty() {
            prompt.say(&format!("<system>\n{}\n</system>", req.system_prompt));
        }
        prompt.add(req, &req.messages).await;
        prompt
    }

    /// What is sent into the turn that `req` began.
    pub(super) async fn joining(req: &ProviderInvokeRequest, messages: &[BrainMessage]) -> Self {
        let mut prompt = Self(Vec::new());
        prompt.add(req, messages).await;
        prompt
    }

    async fn add(&mut self, req: &ProviderInvokeRequest, messages: &[BrainMessage]) {
        let prompt = self;
        for message in messages {
            match message.role.as_str() {
                "user" => {
                    let shown = req.shown(message).await;
                    prompt.say(&format!("[User]: {}", shown.text));
                    let pictures = shown.pictures.into_iter().map(PromptPart::Picture);
                    prompt.0.extend(pictures);
                }
                MEMORY_UPDATE => prompt.say(&message.text),
                "assistant" => prompt.say(&format!("[Assistant]: {}", message.text)),
                _ => {
                    let name = message.tool_name.as_deref().unwrap_or("tool");
                    let call = message.tool_call_id.as_ref().map_or("", |id| id.as_str());
                    prompt.say(&format!("[ToolResult {name} ({call})]: {}", message.text));
                }
            }
        }
    }

    /// One more entry, with a blank line before it.
    fn say(&mut self, entry: &str) {
        match self.0.last_mut() {
            None => self.0.push(PromptPart::Text(entry.to_owned())),
            Some(PromptPart::Text(text)) => {
                text.push_str("\n\n");
                text.push_str(entry);
            }
            Some(PromptPart::Picture(_)) => {
                self.0.push(PromptPart::Text(format!("\n\n{entry}")));
            }
        }
    }

    pub(super) fn parts(&self) -> &[PromptPart] {
        &self.0
    }

    /// For a CLI that takes no pictures.
    pub(super) fn text(&self) -> String {
        let texts = self.0.iter().filter_map(|part| match part {
            PromptPart::Text(text) => Some(text.as_str()),
            PromptPart::Picture(_) => None,
        });
        texts.collect()
    }
}

#[cfg(test)]
impl From<&str> for Prompt {
    fn from(text: &str) -> Self {
        Self(vec![PromptPart::Text(text.to_owned())])
    }
}
