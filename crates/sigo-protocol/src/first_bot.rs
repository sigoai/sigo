//! The Bot that the first message makes, before it exists (ADR-0118). The Runtime describes it, and
//! the Host daemon does while no Runtime runs, so both read it from here.

use serde_json::Value;

use crate::bots::v1::{BotAvatar, FirstBot};

pub const NAME: &str = "Nova";
pub const AVATAR: BotAvatar = BotAvatar { seed: 5, tone: 5 };

/// Without `model_readiness`, the coding plans are still being looked at.
pub fn message(model_readiness: Option<&Value>) -> FirstBot {
    FirstBot {
        name: NAME.to_owned(),
        avatar: Some(AVATAR),
        model_readiness_json: model_readiness.map(Value::to_string).unwrap_or_default(),
    }
}

/// `firstBot` of the `snapshot` and `bots_updated` events of `StreamBots`.
pub fn json(model_readiness: Option<Value>) -> Value {
    let mut bot = serde_json::json!({
        "name": NAME,
        "avatar": { "seed": AVATAR.seed, "tone": AVATAR.tone },
    });
    if let (Some(readiness), Some(fields)) = (model_readiness, bot.as_object_mut()) {
        fields.insert("modelReadiness".to_owned(), readiness);
    }
    bot
}
