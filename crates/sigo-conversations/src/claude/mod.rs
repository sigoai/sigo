//! Claude Code session discovery, JSONL transcript parser, subagent tailing,
//! next-message suggestion reader, and live conversation feed (ADR-0012, SIGO-845).

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant, UNIX_EPOCH};

use serde_json::{Map, Value};
use sigo_protocol::conversations::v1::{
    AskOption, AskQuestion, CommandEntry, CommandOutputEntry, ConversationAsk, ConversationEntry,
    ConversationUsage, MessageEntry, MessageKind, NoticeEntry, NoticeTone, PermissionEntry,
    PermissionFile, PermissionFileChange, PermissionOption, PlanEntry, PlanTask, PlanTaskStatus,
    ThinkingEntry, ToolCallEntry, ToolHunk, ToolInputPair, ToolKind, ToolResultEntry,
    ToolResultStatus, UnavailableReason, conversation_entry,
};
use sigo_types::time::{UnixMs, format_rfc3339_millis};
use tokio::sync::{mpsc, watch};

use crate::budget::{FRAME_ENTRIES_BUDGET, latest_within_budget, truncate_chars};
use crate::chat_bridge::acp::text_change_hunks;
use crate::tail::{ActiveTail, TranscriptLineResult, entry_at};
use crate::{ASK_MAX_QUESTIONS, PERMISSION_MAX_FILES};

/// Lines of output, excerpt, or diff kept per tool result.
pub const TOOL_OUTPUT_MAX_LINES: usize = 200;
/// Characters of output kept per tool result.
pub const TOOL_OUTPUT_MAX_CHARS: usize = 32 * 1024;
/// Characters kept for a background subagent's finish notice preview.
pub const NOTICE_RESULT_MAX_CHARS: usize = 2000;
/// Max tasks kept in a plan entry.
pub const PLAN_MAX_TASKS: usize = 50;
/// Max characters per task text in a plan entry.
pub const PLAN_TASK_MAX_CHARS: usize = 256;
/// Max characters for next-message suggestion.
pub const CONVERSATIONS_MAX_SUGGESTION_CHARS: usize = 500;

const INPUT_VALUE_MAX_CHARS: usize = 500;
const INPUT_MAX_KEYS: usize = 12;
const NESTED_LINE_MAX_CHARS: usize = 500;
const FIND_SUBAGENT_TIMEOUT: Duration = Duration::from_secs(30);

mod discovery;
mod entries;
mod feed;
mod parse;
mod permission;
#[cfg(test)]
mod tests;

pub(crate) use discovery::*;
pub(crate) use feed::*;
pub(crate) use parse::*;
