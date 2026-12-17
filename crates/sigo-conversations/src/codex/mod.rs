//! Codex SessionStart/PermissionRequest hook reading, rollout JSONL parsing,
//! paginated fork base history, and live conversation feed (ADR-0012, decision 0131, SIGO-845).

use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, UNIX_EPOCH};

use serde_json::{Map, Value};
use sigo_protocol::conversations::v1::{
    AskOption, ConversationAsk, ConversationEntry, MessageEntry, MessageKind, NoticeEntry,
    NoticeTone, PermissionEntry, PermissionFile, PermissionFileChange, PermissionOption,
    ThinkingEntry, ToolCallEntry, ToolHunk, ToolKind, ToolResultEntry, ToolResultStatus,
    UnavailableReason, conversation_entry,
};
use sigo_types::sync::MutexExt;
use sigo_types::time::{UnixMs, format_rfc3339_millis};
use tokio::sync::{mpsc, watch};

use crate::budget::{FRAME_ENTRIES_BUDGET, latest_within_budget, truncate_chars};
use crate::claude::{
    TOOL_OUTPUT_MAX_CHARS, TOOL_OUTPUT_MAX_LINES, cut_output, first_string_value, input_lines,
    kept_hunks, parse_ask_question, version_within,
};
use crate::tail::{ActiveTail, TranscriptLineResult, entry_at};
use crate::{ASK_MAX_QUESTIONS, PERMISSION_MAX_FILES};

mod discovery;
mod entries;
mod feed;
mod parse;
#[cfg(test)]
mod tests;

pub(crate) use discovery::*;
pub(crate) use entries::*;
pub(crate) use feed::*;
pub(crate) use parse::*;
