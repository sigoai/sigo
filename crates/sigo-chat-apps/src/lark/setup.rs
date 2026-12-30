//! How far the owner has come in Lark's console, as far as Lark lets an app read it (ADR-0119).

use super::api::{Published, Scope};

/// What the owner imports, each with the wider permissions that contain it.
const PERMISSIONS: [(&str, &[&str]); 11] = [
    ("im:message.p2p_msg:readonly", &["im:message.p2p_msg"]),
    (
        "im:message.group_at_msg:readonly",
        &["im:message.group_at_msg"],
    ),
    (WHOLE_GROUP, &["im:message.group_msg:readonly"]),
    (
        READ_MESSAGES,
        &["im:message", "im:message.history:readonly"],
    ),
    ("im:message:send_as_bot", &["im:message", "im:message:send"]),
    (
        "im:message:update",
        &["im:message", "im:message:send_as_bot"],
    ),
    ("im:message.reactions:write_only", &["im:message"]),
    (FILES, &[]),
    ("im:chat:read", &["im:chat", "im:chat:readonly"]),
    (
        "im:chat.members:read",
        &["im:chat", "im:chat:readonly", "im:chat.group_info:readonly"],
    ),
    (
        "im:chat.members:bot_access",
        &["im:chat", "im:chat:readonly"],
    ),
];

/// Without it the Bot works, and every message in a group needs a mention.
const WHOLE_GROUP: &str = "im:message.group_msg";

/// Without it the Bot reads no message that somebody quotes.
pub(super) const READ_MESSAGES: &str = "im:message:readonly";

/// Without it the Bot gets no picture and no file.
pub(super) const FILES: &str = "im:resource";

const EVENTS: [&str; 3] = [
    "im.message.receive_v1",
    "im.chat.member.bot.added_v1",
    "im.chat.member.bot.deleted_v1",
];

/// The newest version that matters to the owner.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Version {
    None,
    /// An administrator has not decided yet.
    Waiting {
        name: String,
    },
    Refused {
        name: String,
    },
    Published {
        name: String,
        missing_events: Vec<&'static str>,
    },
}

/// What Lark said. An absent part is one it did not let Sigo read.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Setup {
    pub missing_permissions: Option<Vec<&'static str>>,
    pub version: Option<Version>,
}

/// What an account that is connected and not paired waits for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Stage {
    Unfinished,
    WaitingForApproval,
}

impl Setup {
    /// `None` when nothing that Sigo can read is missing, so that only the pairing is left.
    pub(crate) fn stage(&self) -> Option<Stage> {
        let permitted = self
            .missing_permissions
            .as_ref()
            .map(|missing| missing.iter().all(|name| *name == WHOLE_GROUP));
        let published = match &self.version {
            None => None,
            Some(Version::Waiting { .. }) => return Some(Stage::WaitingForApproval),
            Some(Version::None | Version::Refused { .. }) => Some(false),
            Some(Version::Published { missing_events, .. }) => Some(missing_events.is_empty()),
        };
        match (permitted, published) {
            (Some(false), _) | (_, Some(false)) | (None, None) => Some(Stage::Unfinished),
            _ => None,
        }
    }
}

pub(super) fn missing_permissions(scopes: &[Scope]) -> Vec<&'static str> {
    let granted = |name: &str| {
        scopes
            .iter()
            .any(|scope| scope.name == name && scope.granted())
    };
    PERMISSIONS
        .iter()
        .filter(|(name, wider)| !granted(name) && !wider.iter().any(|name| granted(name)))
        .map(|(name, _)| *name)
        .collect()
}

/// `versions` are newest first.
pub(super) fn version(versions: &[Published]) -> Version {
    const APPROVED: i64 = 1;
    const REFUSED: i64 = 2;
    const IN_REVIEW: i64 = 3;
    let missing = |version: &Published| {
        let events = EVENTS.iter().copied();
        events
            .filter(|event| !version.has_event(event))
            .collect::<Vec<_>>()
    };
    let in_use = versions
        .iter()
        .position(|version| version.status == APPROVED);
    // Only what came after the version in use can still change something.
    let newer = versions.get(..in_use.unwrap_or(versions.len()));
    let later = |status| {
        newer
            .into_iter()
            .flatten()
            .find(|version| version.status == status)
    };
    let in_use = in_use.and_then(|index| versions.get(index));
    if let Some(version) = in_use {
        let missing_events = missing(version);
        if missing_events.is_empty() || (later(IN_REVIEW).is_none() && later(REFUSED).is_none()) {
            return Version::Published {
                name: version.version.clone(),
                missing_events,
            };
        }
    }
    if let Some(version) = later(IN_REVIEW) {
        return Version::Waiting {
            name: version.version.clone(),
        };
    }
    later(REFUSED).map_or(Version::None, |version| Version::Refused {
        name: version.version.clone(),
    })
}

#[cfg(test)]
mod tests {
    use super::{EVENTS, PERMISSIONS};

    /// The owner copies the names from the dialog, and Sigo looks for these.
    #[test]
    fn the_dialog_and_the_check_name_the_same_permissions_and_events() {
        let dialog = include_str!("../../../../contexts/chat-apps/src/lark-console.ts");
        let listed: Vec<_> = dialog
            .lines()
            .filter_map(|line| line.trim().strip_prefix("\"im")?.strip_suffix("\","))
            .map(|rest| format!("im{rest}"))
            .collect();
        let checked: Vec<_> = PERMISSIONS
            .iter()
            .map(|(name, _)| *name)
            .chain(EVENTS)
            .collect();
        assert_eq!(listed, checked);
    }
}
