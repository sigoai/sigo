//! Frame byte-budgeting and entry truncation for Conversations channel responses
//! (ADR-0012, mirrors `contexts/conversations/src/server/frame-budget.ts`).

use prost::Message as _;
use sigo_protocol::conversations::v1::{ConversationEntry, conversation_entry};

/// Max size of one channel message (1 MiB, aligned with Relay stream tunnel default).
pub(crate) const MAX_CONVERSATIONS_MESSAGE_BYTES: usize = 1024 * 1024;
/// Room kept for the frame envelope around `entries`.
const ENVELOPE_BYTES: usize = 1024;
/// Bytes the `entries` list of one frame may take.
pub(crate) const FRAME_ENTRIES_BUDGET: usize = MAX_CONVERSATIONS_MESSAGE_BYTES - ENVELOPE_BYTES;
const TRUNCATED_MARKER: &str = "\n\n[Truncated: too long to show in Chat]";

/// Conservative serialized byte cost of one entry (accounts for both protobuf wire size and
/// JSON-equivalent overhead when bridged to text-framed test helpers).
fn entry_bytes(entry: &ConversationEntry) -> usize {
    // Protobuf field tag + length prefix + payload + generous margin for field names in JSON bridge.
    entry.encoded_len().saturating_add(96)
}

fn entry_text_mut(entry: &mut ConversationEntry) -> Option<&mut String> {
    match entry.kind.as_mut()? {
        conversation_entry::Kind::Message(m) => Some(&mut m.text),
        conversation_entry::Kind::Thinking(t) => Some(&mut t.text),
        conversation_entry::Kind::ToolCall(c) => Some(&mut c.text),
        conversation_entry::Kind::ToolResult(r) => Some(&mut r.text),
        conversation_entry::Kind::Notice(n) => Some(&mut n.text),
        conversation_entry::Kind::Command(c) => Some(&mut c.text),
        conversation_entry::Kind::CommandOutput(o) => Some(&mut o.text),
        // Permission requests and plans have bounded structured fields without free text.
        conversation_entry::Kind::Permission(_) | conversation_entry::Kind::Plan(_) => None,
    }
}

fn is_nested_entry(entry: &ConversationEntry) -> bool {
    match entry.kind.as_ref() {
        Some(conversation_entry::Kind::ToolCall(c)) => c.parent.is_some(),
        Some(conversation_entry::Kind::ToolResult(r)) => r.parent.is_some(),
        _ => false,
    }
}

/// Shortens an entry's `text` field on a valid UTF-8 character boundary so it fits within `budget`.
pub(crate) fn fit_entry(entry: &ConversationEntry, budget: usize) -> ConversationEntry {
    if entry_bytes(entry) <= budget {
        return entry.clone();
    }
    let mut cloned = entry.clone();
    let Some(text) = entry_text_mut(&mut cloned) else {
        return cloned;
    };
    let original = std::mem::take(text);
    let mut low = 0usize;
    let mut high = original.len();
    while low < high {
        let mid = low + (high - low).div_ceil(2);
        let boundary = floor_char_boundary(&original, mid);
        let mut candidate = cloned.clone();
        if let Some(t) = entry_text_mut(&mut candidate) {
            t.push_str(&original[..boundary]);
            t.push_str(TRUNCATED_MARKER);
        }
        if entry_bytes(&candidate) <= budget {
            if boundary == low {
                break;
            }
            low = boundary;
        } else {
            high = mid.saturating_sub(1);
        }
    }
    let final_end = floor_char_boundary(&original, low);
    if let Some(t) = entry_text_mut(&mut cloned) {
        t.push_str(&original[..final_end]);
        t.push_str(TRUNCATED_MARKER);
    }
    cloned
}

/// Returns the newest entries (at most `count` non-nested entries) that fit in one frame together,
/// preserving transcript order.
pub(crate) fn latest_within_budget(
    entries: &[ConversationEntry],
    count: usize,
    budget: usize,
) -> Vec<ConversationEntry> {
    let mut picked = Vec::new();
    let mut counted = 0usize;
    let mut used = 0usize;
    for original in entries.iter().rev() {
        let nested = is_nested_entry(original);
        if !nested && counted >= count {
            break;
        }
        let entry = fit_entry(original, budget);
        let size = entry_bytes(&entry);
        if used.saturating_add(size) > budget {
            break;
        }
        used = used.saturating_add(size);
        if !nested {
            counted += 1;
        }
        picked.push(entry);
    }
    picked.reverse();
    picked
}

/// Splits entries into consecutive chunks that each fit within `budget`, preserving order.
pub(crate) fn chunk_within_budget(
    entries: &[ConversationEntry],
    budget: usize,
) -> Vec<Vec<ConversationEntry>> {
    let mut chunks = Vec::new();
    let mut current = Vec::new();
    let mut used = 0usize;
    for original in entries {
        let entry = fit_entry(original, budget);
        let size = entry_bytes(&entry);
        if !current.is_empty() && used.saturating_add(size) > budget {
            chunks.push(std::mem::take(&mut current));
            used = 0;
        }
        current.push(entry);
        used = used.saturating_add(size);
    }
    if !current.is_empty() {
        chunks.push(current);
    }
    chunks
}

/// Safely finds the largest UTF-8 character boundary `<= idx`.
pub(crate) fn floor_char_boundary(s: &str, idx: usize) -> usize {
    if idx >= s.len() {
        return s.len();
    }
    let mut pos = idx;
    while pos > 0 && !s.is_char_boundary(pos) {
        pos -= 1;
    }
    pos
}

/// Truncates a string to at most `max_chars` Unicode scalar values.
pub(crate) fn truncate_chars(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        return s.to_owned();
    }
    s.chars().take(max_chars).collect()
}

#[cfg(test)]
mod tests {
    use sigo_protocol::conversations::v1::{MessageEntry, MessageKind, ToolCallEntry, ToolKind};

    use super::*;

    fn user_entry(id: &str, text: &str) -> ConversationEntry {
        ConversationEntry {
            kind: Some(conversation_entry::Kind::Message(MessageEntry {
                id: id.to_owned(),
                kind: MessageKind::User as i32,
                text: text.to_owned(),
                at: None,
                usage: None,
                continues: false,
                ask: None,
            })),
        }
    }

    #[test]
    fn fit_entry_truncates_oversized_utf8_text_cleanly() {
        let big = "你好世界".repeat(500);
        let entry = user_entry("e1", &big);
        let fitted = fit_entry(&entry, 512);
        assert!(entry_bytes(&fitted) <= 512);
        let Some(conversation_entry::Kind::Message(m)) = fitted.kind else {
            panic!("expected message");
        };
        assert!(m.text.ends_with(TRUNCATED_MARKER));
        assert!(m.text.len() < big.len());
    }

    #[test]
    fn latest_within_budget_does_not_count_nested_subagent_entries() {
        let nested = ConversationEntry {
            kind: Some(conversation_entry::Kind::ToolCall(ToolCallEntry {
                id: "sub-1".to_owned(),
                tool_use_id: "tu-sub".to_owned(),
                tool: ToolKind::Command as i32,
                name: "Bash".to_owned(),
                text: "ls".to_owned(),
                scope: None,
                file: None,
                input: Vec::new(),
                has_input: false,
                description: None,
                agent_type: None,
                ask: None,
                parent: Some("parent-agent".to_owned()),
                at: None,
                usage: None,
            })),
        };
        let entries = vec![
            user_entry("u1", "first"),
            nested,
            user_entry("u2", "second"),
        ];
        let latest = latest_within_budget(&entries, 2, FRAME_ENTRIES_BUDGET);
        assert_eq!(latest.len(), 3);
    }

    #[test]
    fn chunk_within_budget_splits_into_multiple_frames() {
        let entries: Vec<ConversationEntry> = (0..10)
            .map(|i| user_entry(&format!("u{i}"), &"x".repeat(200)))
            .collect();
        let chunks = chunk_within_budget(&entries, 800);
        assert!(chunks.len() > 1);
        let flattened: usize = chunks.iter().map(Vec::len).sum();
        assert_eq!(flattened, 10);
    }
}
