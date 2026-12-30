//! Which images one request to a model holds, and what they count for (ADR-0124).

use sigo_types::id::BotId;

use super::compaction::estimate_tokens;
use super::provider::{BrainMessage, ResolvedBrainTarget};
use crate::attachments::{Attachments, Sight};

/// The newest ones. What is older is named and not shown. Above 20, Anthropic also holds every image
/// to a lower size.
const MAX_REQUEST_IMAGES: usize = 20;

/// What an image counts for in an estimate, whatever its size. A screenshot of 16:9 in the form for
/// the model is 2,000 by 1,125 pixels. Read on 2026-12-30:
/// - Claude 4.7 and later: a token for each 28 by 28 pixels, 72 * 41 = 2,952. Older models take at
///   most 1,568 (platform.claude.com/docs/en/build-with-claude/vision).
/// - GPT-5 and later: at most 2,500 patches at 1.2 tokens, 3,000
///   (developers.openai.com/api/docs/guides/images-vision).
/// - Gemini: 258 for each tile, below 2,000 (aistudio.google.com/docs/image-understanding).
pub(crate) const IMAGE_TOKENS: usize = 3_000;

/// Ten images of the largest form, so that one message always goes in whole. In base64 it is 56 MB.
/// A request may have 128 MB at Anthropic, 512 MB at OpenAI and 100 MB at Kimi.
const MAX_IMAGE_BYTES: u64 = 40 * 1024 * 1024;

/// In base64 it is 18 MB. Google takes 20 MB with everything else in the request. `OpenRouter` and a
/// custom endpoint can lead to such a platform and document no limit of their own.
const MAX_IMAGE_BYTES_ELSEWHERE: u64 = 13 * 1024 * 1024;

fn max_image_bytes(target: &ResolvedBrainTarget) -> u64 {
    match target {
        ResolvedBrainTarget::SubscriptionCli { .. } => MAX_IMAGE_BYTES,
        ResolvedBrainTarget::HttpApi { provider, .. } => match provider.as_str() {
            "anthropic" | "openai" | "kimi" => MAX_IMAGE_BYTES,
            _ => MAX_IMAGE_BYTES_ELSEWHERE,
        },
    }
}

/// Decides for every message of the context what the model sees of it, from the newest back. The
/// first image that does not fit ends it.
pub(super) async fn choose(
    attachments: &Attachments,
    bot: &BotId,
    target: &ResolvedBrainTarget,
    messages: &mut [BrainMessage],
) {
    if !target.sees_images() {
        return;
    }
    let mut images_left = MAX_REQUEST_IMAGES;
    let mut bytes_left = max_image_bytes(target);
    for message in messages.iter_mut().rev() {
        let mut shown = Vec::new();
        for one in message.attachments.iter().rev() {
            if images_left == 0 {
                break;
            }
            match attachments.size_for_model(bot, one).await {
                Ok(Some(size)) => {
                    if let Some(rest) = bytes_left.checked_sub(size) {
                        bytes_left = rest;
                        images_left -= 1;
                        shown.push(one.id.clone());
                    } else {
                        images_left = 0;
                    }
                }
                Ok(None) => {}
                Err(error) => {
                    tracing::warn!(%error, id = %one.id, "A model does not get a picture");
                }
            }
        }
        message.sight = Sight::Sees(shown);
    }
}

pub(super) fn estimate_message_tokens(message: &BrainMessage) -> usize {
    let images = match &message.sight {
        Sight::Blind => 0,
        Sight::Sees(shown) => shown.len(),
    };
    estimate_tokens(&message.announced_text()) + images * IMAGE_TOKENS
}
