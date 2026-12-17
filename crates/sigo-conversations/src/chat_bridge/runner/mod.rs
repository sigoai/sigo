//! Chat bridge runner (`sigo chat <agent>`): drives an ACP agent subprocess, renders the
//! terminal view with OSC 7501 status updates, and serves the conversation over a local Unix
//! socket to Host daemon (ADR-0012, SIGO-498, SIGO-512, SIGO-860).

use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use serde_json::{Value, json};
use sigo_protocol::conversations::v1::{
    CommandEntry, ConfigOption, ConversationCommand, ConversationEntry, MessageEntry, MessageKind,
    NoticeEntry, NoticeTone, PermissionEntry, PermissionOption, PlanEntry, ThinkingEntry,
    ToolResultStatus, conversation_entry,
};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::UnixListener;
use tokio::process::Command;
use tokio::sync::{mpsc, oneshot};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::chat_bridge::acp::{
    AcpConnection, AcpError, AcpIncoming, AcpToolCall, acp_plan_tasks, build_acp_tool_call_entry,
    build_acp_tool_result_entry, merge_tool_call, parse_acp_commands, parse_acp_config_options,
    parse_tool_call, tool_call_change,
};
use crate::chat_bridge::protocol::{
    BridgeAgent, BridgeMessage, BridgeRequest, BridgeUnavailable, PERMISSION_KEYS,
    parse_bridge_request, serialize_bridge_message,
};
use crate::chat_bridge::store::{
    ConfigChoices, claim_conversation, record_session, recorded_session, release_conversation,
};
use crate::chat_bridge::tty::{CTRL_C, ESC, LineEditor, TtyController};
use crate::claude::version_within;
use crate::time::now_iso_utc;

const VERSION_TIMEOUT: Duration = Duration::from_secs(5);
const STOP_WAIT_TIMEOUT: Duration = Duration::from_secs(5);
const KEPT_IMAGES: usize = 16;

/// Output sink for the Chat bridge (stdout in normal CLI mode, JSON record emitter in `--json` mode,
/// or in-memory buffer in tests).
pub type BridgeOutputFn = Arc<dyn Fn(&str) + Send + Sync>;

/// Options for running the Chat bridge.
pub struct ChatBridgeOptions {
    pub agent: BridgeAgent,
    pub socket_path: PathBuf,
    pub cwd: PathBuf,
    pub conversation_file: Option<PathBuf>,
    pub output: BridgeOutputFn,
    /// Optional injected stdin byte stream (for tests). When `None`, reads real stdin + OS signals.
    pub stdin_rx: Option<mpsc::UnboundedReceiver<Vec<u8>>>,
    /// Whether to install OS signal listeners (`SIGINT`/`SIGTERM`/`SIGHUP`). True for CLI, false for in-process tests.
    pub handle_signals: bool,
}

mod run;
mod state;
pub use run::run_chat_bridge;
