//! Shared terminal label helpers matching `herdr-app` `docs/labels.md` (ADR-0072).

use crate::types::AgentStatusState;
use std::collections::BTreeMap;

/// Shared pin label: present and non-empty means pinned; write empty string (`""`) to unpin.
pub const HERDR_PINNED_LABEL: &str = "herdr.pinned";
/// Shared turn counter last seen by a human across clients. Missing is NOT `0`.
pub const HERDR_SEEN_LABEL: &str = "herdr.seen";
/// Space placement hint shared with `herdr-app`.
pub const HERDR_SPACE_LABEL: &str = "herdr.space";
/// Tab placement hint shared with `herdr-app`.
pub const HERDR_TAB_LABEL: &str = "herdr.tab";
/// Sigo bot-owned terminal marker label.
pub const SIGO_BOT_LABEL: &str = "sigo.bot";
/// The **Attempt** a Bot terminal was started for.
pub const SIGO_BOT_ATTEMPT_LABEL: &str = "sigo.bot_attempt";
/// The same on a terminal that a Sigo from before Attempts started. An Attempt that was made from
/// that work kept its ID, so the value names the Attempt.
pub const SIGO_BOT_EARLIER_ATTEMPT_LABEL: &str = "sigo.bot_run";
/// Sigo scratch terminal marker label.
pub const SIGO_SCRATCH_LABEL: &str = "sigo.scratch";
/// The first thing the user asked in the session of this terminal, written by the Host.
pub const SIGO_PROMPT_LABEL: &str = "sigo.prompt";

/// Agent attention classification derived from `herdr.seen` and OSC 7501 status (`docs/labels.md`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AgentAttention {
    /// `blocked` or `error`.
    NeedsYou,
    /// `working`.
    InProgress,
    /// Not `blocked`/`error`/`working` and `turn > herdr.seen`.
    Done,
    /// Not `blocked`/`error`/`working` and `turn <= herdr.seen`.
    Idle,
    /// No `herdr.seen` label is present yet; caller falls back to its own local seen rules.
    Unshared,
}

/// Present and non-empty `herdr.pinned` means pinned (`docs/labels.md`).
pub fn is_pinned(labels: &BTreeMap<String, String>) -> bool {
    labels
        .get(HERDR_PINNED_LABEL)
        .is_some_and(|value| !value.is_empty())
}

/// Build the `terminal.label` patch for pinning (`"1"`) or unpinning (`""`, which removes the key).
pub fn pin_label_patch(pinned: bool) -> BTreeMap<String, String> {
    let mut patch = BTreeMap::new();
    patch.insert(
        HERDR_PINNED_LABEL.to_owned(),
        if pinned {
            "1".to_owned()
        } else {
            String::new()
        },
    );
    patch
}

/// Parse `herdr.seen=<turn>`. Missing or unparseable returns `None` (a missing label is NOT `0`).
pub fn parse_seen_turn(labels: &BTreeMap<String, String>) -> Option<u64> {
    let raw = labels.get(HERDR_SEEN_LABEL)?;
    if raw.is_empty() || !raw.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    raw.parse::<u64>().ok()
}

/// Build the `terminal.label` patch marking `turn` as seen (`herdr.seen=<turn>`).
pub fn seen_label_patch(turn: u64) -> BTreeMap<String, String> {
    let mut patch = BTreeMap::new();
    patch.insert(HERDR_SEEN_LABEL.to_owned(), turn.to_string());
    patch
}

/// Whether a foreground viewer should write `herdr.seen=<turn>`: write only to raise it,
/// or when the label is missing so externally started terminals join shared seen state.
pub fn should_write_seen(current_seen: Option<u64>, turn: u64) -> bool {
    match current_seen {
        None => true,
        Some(seen) => turn > seen,
    }
}

/// Build the one permitted lower write ("mark unread"): `herdr.seen=<turn - 1>`.
/// At turn 0 nothing has finished yet, so returns `None`.
pub fn mark_unread_patch(turn: u64) -> Option<BTreeMap<String, String>> {
    turn.checked_sub(1).map(seen_label_patch)
}

/// Classify an agent terminal per `herdr-app` `docs/labels.md`:
/// 1. `blocked` or `error` -> `NeedsYou`
/// 2. `working` -> `InProgress`
/// 3. Otherwise -> `Done` when `turn > herdr.seen`, `Idle` when `turn <= herdr.seen`,
///    or `Unshared` when `herdr.seen` is absent.
pub fn classify_agent_attention(
    status_state: Option<&AgentStatusState>,
    turn: u64,
    seen_turn: Option<u64>,
) -> AgentAttention {
    match status_state {
        Some(AgentStatusState::Blocked | AgentStatusState::Error) => AgentAttention::NeedsYou,
        Some(AgentStatusState::Working) => AgentAttention::InProgress,
        _ => match seen_turn {
            Some(seen) if turn > seen => AgentAttention::Done,
            Some(_) => AgentAttention::Idle,
            None => AgentAttention::Unshared,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pin_and_unpin_follow_herdr_labels_doc() {
        let mut labels = BTreeMap::new();
        assert!(!is_pinned(&labels));
        labels.insert(HERDR_PINNED_LABEL.into(), String::new());
        assert!(!is_pinned(&labels));
        labels.insert(HERDR_PINNED_LABEL.into(), "1".into());
        assert!(is_pinned(&labels));

        assert_eq!(
            pin_label_patch(true)
                .get(HERDR_PINNED_LABEL)
                .map(String::as_str),
            Some("1")
        );
        assert_eq!(
            pin_label_patch(false)
                .get(HERDR_PINNED_LABEL)
                .map(String::as_str),
            Some("")
        );
    }

    #[test]
    fn seen_turn_rules_follow_herdr_labels_doc() {
        let empty = BTreeMap::new();
        assert_eq!(parse_seen_turn(&empty), None);
        for invalid in ["", "+1", "-1", " 2", "2 ", "abc"] {
            let mut bad = BTreeMap::new();
            bad.insert(HERDR_SEEN_LABEL.into(), invalid.into());
            assert_eq!(
                parse_seen_turn(&bad),
                None,
                "invalid herdr.seen={invalid:?} must return None"
            );
        }
        let mut valid = BTreeMap::new();
        valid.insert(HERDR_SEEN_LABEL.into(), "0".into());
        assert_eq!(parse_seen_turn(&valid), Some(0));
        assert!(should_write_seen(None, 0));
        assert!(!should_write_seen(Some(2), 2));
        assert!(!should_write_seen(Some(3), 2));
        assert!(should_write_seen(Some(2), 3));

        assert_eq!(mark_unread_patch(0), None);
        assert_eq!(
            mark_unread_patch(3)
                .unwrap()
                .get(HERDR_SEEN_LABEL)
                .map(String::as_str),
            Some("2")
        );

        assert_eq!(
            classify_agent_attention(Some(&AgentStatusState::Blocked), 1, Some(1)),
            AgentAttention::NeedsYou
        );
        assert_eq!(
            classify_agent_attention(Some(&AgentStatusState::Error), 0, Some(0)),
            AgentAttention::NeedsYou
        );
        assert_eq!(
            classify_agent_attention(Some(&AgentStatusState::Working), 5, Some(1)),
            AgentAttention::InProgress
        );
        assert_eq!(
            classify_agent_attention(Some(&AgentStatusState::Idle), 2, Some(1)),
            AgentAttention::Done
        );
        assert_eq!(
            classify_agent_attention(Some(&AgentStatusState::Done), 2, Some(2)),
            AgentAttention::Idle
        );
        assert_eq!(
            classify_agent_attention(Some(&AgentStatusState::Idle), 2, None),
            AgentAttention::Unshared
        );
    }
}
