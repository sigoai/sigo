//! Unified Chat adapter interface and registry for native-TUI agents (ADR-0086, SIGO-1032).
//!
//! Each supported coding agent implements [`ChatAdapter`] with four core capabilities:
//! - [`ChatAdapter::resolve`]: resolve a terminal's foreground process/labels into a conversation
//!   (the only step replaced when `herdr-core` later reports session references directly).
//! - [`ChatAdapter::read`]: open and tail the transcript + hook/request feeds with `older()` paging.
//! - [`ChatAdapter::detect_open_question`] / [`ChatAdapter::detect_screen`]: detect pending
//!   questions, permission requests, and non-input terminal states (hook points for SIGO-1035/1036).
//! - [`ChatAdapter::answer`]: send answer keys for an open question or request.
//!
//! [`ChatAdapterRegistry`] enforces each adapter's declared [`VersionRange`] centrally so Channel
//! dispatch remains completely agent-agnostic.

use std::any::Any;
use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap};
use std::fmt;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use herdr_client::session::{CoreRpcCallOptions, CoreSession};
use herdr_client::types::{
    AgentStatusState, KeysResult, METHOD_TERMINAL_KEYS, Terminal, TerminalKeysParams,
};
use sigo_protocol::conversations::v1::{
    AnswerFailureReason, ConfigFailureReason, ConfigOption, ConversationCommand, ConversationEntry,
    MessageKind, NeedsTerminalReason, PermissionEntry, UnavailableReason, conversation_entry,
};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::agy::AgyAdapter;
use crate::agy::resolve::resolve_agy_home;
use crate::budget::{FRAME_ENTRIES_BUDGET, latest_within_budget};
use crate::claude::{ClaudeAdapter, parse_iso_unix_ms};
use crate::codex::CodexAdapter;
use crate::rpc::terminal::ANSWER_KEY_PAUSE_MS;
use crate::tail::ActiveTail;

/// Default timeout for terminal input RPCs (`terminal.keys`, `terminal.send`, `terminal.interrupt`).
pub(crate) const CORE_INPUT_TIMEOUT: Duration = Duration::from_secs(15);

/// Boxed `Send` future used across object-safe [`ChatAdapter`] methods.
pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Checks whether a semver string `major.minor.patch...` lies within `[from, below)`.
pub fn version_within(version: &str, from: [u32; 3], below: [u32; 3]) -> bool {
    let mut parts = version.split('.');
    let Some(major) = parts.next().and_then(|s| s.parse::<u32>().ok()) else {
        return false;
    };
    let Some(minor) = parts.next().and_then(|s| s.parse::<u32>().ok()) else {
        return false;
    };
    let Some(patch_raw) = parts.next() else {
        return false;
    };
    let patch_digits: String = patch_raw.chars().take_while(char::is_ascii_digit).collect();
    let Ok(patch) = patch_digits.parse::<u32>() else {
        return false;
    };
    let parsed = [major, minor, patch];
    parsed >= from && parsed < below
}

/// Verified agent semver range `[from, below)` declared by a [`ChatAdapter`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VersionRange {
    pub from: [u32; 3],
    pub below: [u32; 3],
}

impl VersionRange {
    pub const fn new(from: [u32; 3], below: [u32; 3]) -> Self {
        Self { from, below }
    }

    pub fn contains(self, version: &str) -> bool {
        version_within(version, self.from, self.below)
    }

    /// Validates an optional version string, returning `UnavailableReason::UnsupportedAgentVersion`
    /// when a version is present and outside `[from, below)`.
    pub fn check_optional(self, version: Option<&str>) -> Result<(), UnavailableReason> {
        if let Some(v) = version
            && !self.contains(v)
        {
            return Err(UnavailableReason::UnsupportedAgentVersion);
        }
        Ok(())
    }

    /// Validates a required version string, failing closed with
    /// `UnavailableReason::UnsupportedAgentVersion` when missing, unparseable, or outside
    /// `[from, below)` (ADR-0086).
    pub fn check_required(self, version: Option<&str>) -> Result<(), UnavailableReason> {
        match version {
            Some(v) if self.contains(v) => Ok(()),
            _ => Err(UnavailableReason::UnsupportedAgentVersion),
        }
    }
}

/// Resolves the Claude home directory (`SIGO_CLAUDE_HOME` override or `$HOME/.claude`).
pub(crate) fn resolve_claude_home() -> PathBuf {
    if let Some(override_dir) = std::env::var_os("SIGO_CLAUDE_HOME")
        && !override_dir.is_empty()
    {
        return PathBuf::from(override_dir);
    }
    if let Some(home) = std::env::var_os("HOME")
        && !home.is_empty()
    {
        return PathBuf::from(home).join(".claude");
    }
    PathBuf::from(".claude")
}

/// Shared daemon filesystem locations passed to adapters during resolution and feed startup.
#[derive(Debug, Clone)]
pub struct AdapterPaths {
    pub state_dir: PathBuf,
    pub claude_home: PathBuf,
    pub agy_home: PathBuf,
    pub hook_reports_dir: PathBuf,
}

impl AdapterPaths {
    pub fn for_state_dir(state_dir: &Path) -> Self {
        Self {
            state_dir: state_dir.to_path_buf(),
            claude_home: resolve_claude_home(),
            agy_home: resolve_agy_home(),
            hook_reports_dir: state_dir.join("codex-chat"),
        }
    }
}

/// Agent-agnostic snapshot of a terminal's process, status, and labels used for adapter dispatch.
#[derive(Debug, Clone, Default)]
pub struct TerminalFacts {
    pub app: Option<String>,
    pub state: Option<AgentStatusState>,
    pub pid: Option<u32>,
    pub cwd: Option<String>,
    pub argv: Vec<String>,
    pub remote_machine: bool,
    pub labels: BTreeMap<String, String>,
}

impl TerminalFacts {
    /// Builds facts from a local `herdr-core` terminal snapshot.
    ///
    /// When `fallback_to_terminal_pid` is true (used by explainer follow-up verification), falls
    /// back to `term.pid` if `term.foreground` is absent.
    pub fn from_local_terminal(term: &Terminal, fallback_to_terminal_pid: bool) -> Self {
        let app = term
            .status
            .as_ref()
            .and_then(|s| s.app.as_deref())
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);
        let state = term.status.as_ref().map(|s| s.state.clone());
        let pid = term
            .foreground
            .as_ref()
            .and_then(|fg| u32::try_from(fg.pid).ok())
            .filter(|&p| p > 0)
            .or_else(|| {
                (fallback_to_terminal_pid && term.foreground.is_none())
                    .then_some(term.pid)
                    .flatten()
                    .filter(|&p| p > 0)
            });
        let cwd = term
            .foreground
            .as_ref()
            .map(|fg| fg.cwd.as_str())
            .filter(|s| !s.is_empty())
            .or_else(|| (!term.cwd.is_empty()).then_some(term.cwd.as_str()))
            .map(ToOwned::to_owned);
        let argv = term
            .foreground
            .as_ref()
            .map(|fg| fg.argv.clone())
            .filter(|a| !a.is_empty())
            .unwrap_or_else(|| term.argv.clone());
        Self {
            app,
            state,
            pid,
            cwd,
            argv,
            remote_machine: false,
            labels: term.labels.clone(),
        }
    }

    /// Builds facts for a terminal hosted on a remote machine target.
    pub fn remote(app: Option<String>, state: Option<AgentStatusState>) -> Self {
        Self {
            app,
            state,
            pid: None,
            cwd: None,
            argv: Vec::new(),
            remote_machine: true,
            labels: BTreeMap::new(),
        }
    }

    /// True while the terminal reports an active working agent state.
    pub fn working(&self) -> bool {
        matches!(self.state, Some(AgentStatusState::Working))
    }

    /// Returns the non-empty value of a terminal label, if present.
    pub fn label(&self, key: &str) -> Option<&str> {
        self.labels
            .get(key)
            .map(String::as_str)
            .filter(|s| !s.is_empty())
    }
}

/// Resolved active conversation returned by [`ChatAdapter::resolve`].
///
/// Carries the canonical conversation ID, optional reported agent version (validated centrally
/// against [`ChatAdapter::version_range`]), optional local transcript path, and an adapter-private
/// metadata payload passed back into [`ChatAdapter::read`].
pub struct ResolvedSession {
    pub conversation_id: String,
    pub version: Option<String>,
    pub transcript_path: Option<PathBuf>,
    pub metadata: Box<dyn Any + Send + Sync>,
}

impl ResolvedSession {
    pub fn new(conversation_id: impl Into<String>) -> Self {
        Self {
            conversation_id: conversation_id.into(),
            version: None,
            transcript_path: None,
            metadata: Box::new(()),
        }
    }

    pub fn with_version(mut self, version: Option<String>) -> Self {
        self.version = version;
        self
    }

    pub fn with_transcript_path(mut self, path: Option<PathBuf>) -> Self {
        self.transcript_path = path;
        self
    }

    pub fn with_metadata<T: Any + Send + Sync + 'static>(mut self, metadata: T) -> Self {
        self.metadata = Box::new(metadata);
        self
    }
}

impl fmt::Debug for ResolvedSession {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ResolvedSession")
            .field("conversation_id", &self.conversation_id)
            .field("version", &self.version)
            .field("transcript_path", &self.transcript_path)
            .finish_non_exhaustive()
    }
}

/// Outcome of resolving a terminal's active conversation.
#[derive(Debug)]
pub enum ResolvedConversation {
    Open(ResolvedSession),
    NotStarted,
    Unavailable(UnavailableReason),
}

/// Outcome of [`ChatAdapterRegistry::resolve_with_adapter`], pairing the matched adapter with its
/// resolved session.
pub enum ResolvedWithAdapter {
    Open {
        adapter: Arc<dyn ChatAdapter>,
        session: ResolvedSession,
    },
    NotStarted {
        adapter: Arc<dyn ChatAdapter>,
    },
    Unavailable(UnavailableReason),
}

/// Live events emitted by an open adapter feed.
pub enum FeedEvent {
    Entries(Vec<ConversationEntry>),
    Config(Vec<ConfigOption>),
    /// The agent switched conversations inside the same terminal (for example `/clear` or
    /// `/resume`). Replaces the feed's history and emits a fresh `OpenedEvent`.
    Reopened {
        conversation_id: String,
        history: Vec<ConversationEntry>,
        latest_count: usize,
        initial_config: Vec<ConfigOption>,
    },
    Unreadable,
}

/// Shared feed state returned by [`ChatAdapter::read`] for live transcript tailing and `older()`
/// pagination.
pub struct OpenFeed {
    pub conversation_id: String,
    pub initial_entries: Vec<ConversationEntry>,
    pub initial_more: bool,
    pub initial_config: Vec<ConfigOption>,
    pub unreadable: bool,
    pub(crate) history: Vec<ConversationEntry>,
    pub(crate) from: usize,
    pub(crate) cancel: CancellationToken,
    pub(crate) tasks: TaskTracker,
    pub(crate) tails: Arc<StdMutex<Vec<ActiveTail>>>,
}

impl OpenFeed {
    /// Builds an `OpenFeed` from a full history vector, slicing the opening window using
    /// `latest_count` and `FRAME_ENTRIES_BUDGET`.
    pub fn from_history(
        conversation_id: String,
        history: Vec<ConversationEntry>,
        latest_count: usize,
    ) -> Self {
        Self::from_history_with_tasks(
            conversation_id,
            history,
            latest_count,
            CancellationToken::new(),
            TaskTracker::new(),
        )
    }

    /// Builds an `OpenFeed` from initial history together with background tasks that emit live
    /// [`FeedEvent`] updates until stopped.
    pub fn from_history_with_tasks(
        conversation_id: String,
        history: Vec<ConversationEntry>,
        latest_count: usize,
        cancel: CancellationToken,
        tasks: TaskTracker,
    ) -> Self {
        let latest = latest_within_budget(&history, latest_count, FRAME_ENTRIES_BUDGET);
        let from = history.len().saturating_sub(latest.len());
        Self {
            conversation_id,
            initial_entries: latest,
            initial_more: from > 0,
            initial_config: Vec::new(),
            unreadable: false,
            history,
            from,
            cancel,
            tasks,
            tails: Arc::new(StdMutex::new(Vec::new())),
        }
    }

    /// Returns the next older page of entries up to `count` and `FRAME_ENTRIES_BUDGET`.
    pub fn older(&mut self, count: usize) -> (Vec<ConversationEntry>, bool) {
        let page = latest_within_budget(
            self.history.get(..self.from).unwrap_or_default(),
            count,
            FRAME_ENTRIES_BUDGET,
        );
        self.from = self.from.saturating_sub(page.len());
        (page, self.from > 0)
    }

    /// Replaces conversation history after an in-place conversation switch (`/clear` or `/resume`),
    /// returning the opening window and whether older entries remain.
    pub fn reopen(
        &mut self,
        conversation_id: String,
        history: Vec<ConversationEntry>,
        latest_count: usize,
    ) -> (Vec<ConversationEntry>, bool) {
        let latest = latest_within_budget(&history, latest_count, FRAME_ENTRIES_BUDGET);
        let from = history.len().saturating_sub(latest.len());
        self.conversation_id = conversation_id;
        self.history = history;
        self.from = from;
        self.initial_more = from > 0;
        (latest, from > 0)
    }

    /// Cancels all background watchers and transcript tails immediately (zero idle wakeups).
    pub fn stop(&mut self) {
        self.cancel.cancel();
        self.tasks.close();
        if let Ok(mut guard) = self.tails.lock() {
            for tail in guard.iter_mut() {
                tail.stop();
            }
            guard.clear();
        }
    }
}

impl Drop for OpenFeed {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Parameters passed to [`ChatAdapter::read`] when opening a live conversation feed.
pub struct ReadFeedRequest {
    pub terminal: TerminalFacts,
    pub resolved: ResolvedSession,
    pub paths: AdapterPaths,
    pub latest_count: usize,
    pub poll_interval: Duration,
    pub event_tx: mpsc::UnboundedSender<FeedEvent>,
}

/// Pending question tracked from streamed transcript entries.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenQuestion {
    pub entry_id: String,
    pub at_ms: Option<u64>,
}

/// High-level state detected from a terminal screen snapshot (ADR-0086, SIGO-1035, SIGO-1036).
#[derive(Debug, Clone, PartialEq)]
pub enum ScreenState {
    /// Agent is at its normal input prompt (safe for `SendMessage` and `SetConfig`).
    Ready,
    /// Agent is displaying a recognized interactive prompt or question (safe for `AnswerQuestion`,
    /// not safe for `SendMessage` or `SetConfig`).
    RecognizedPrompt,
    /// Agent is displaying a recognized interactive permission request parsed from the screen
    /// (populated by SIGO-1036 for agy; safe for `AnswerQuestion`, not safe for `SendMessage`).
    PendingPermission(Box<PermissionEntry>),
    /// Agent is in a TUI state Chat cannot safely drive (update prompt, trust dialog, picker,
    /// sign-in flow, or unrecognized dialog).
    NeedsTerminal { reason: NeedsTerminalReason },
}

/// Returns true when `key` is a valid single-key answer for a screen-detected [`PermissionEntry`]
/// (an option's own key, `"enter"` for the default option, or `"esc"` when escape is supported).
pub fn permission_entry_allows_key(entry: &PermissionEntry, key: &str) -> bool {
    if key == "enter" {
        return true;
    }
    if key == "esc" {
        return entry.escape.is_some();
    }
    entry.options.iter().any(|opt| opt.key == key)
}

/// Default transcript question tracker shared by Claude Code, Codex, and test adapters.
pub fn default_detect_open_question(
    mut current: Option<OpenQuestion>,
    entries: &[ConversationEntry],
) -> Option<OpenQuestion> {
    for entry in entries {
        if let Some(conversation_entry::Kind::Message(m)) = entry.kind.as_ref() {
            if m.kind == MessageKind::Assistant as i32 && m.ask.is_some() {
                let at_ms =
                    m.at.as_deref()
                        .and_then(parse_iso_unix_ms)
                        .and_then(|ms| u64::try_from(ms).ok());
                current = Some(OpenQuestion {
                    entry_id: m.id.clone(),
                    at_ms,
                });
            } else if m.kind == MessageKind::User as i32
                || m.kind == MessageKind::NewConversation as i32
            {
                current = None;
            }
        }
    }
    current
}

/// Context passed to [`ChatAdapter::answer`] to press answer keys on a live terminal.
pub struct AnswerContext<'a> {
    pub session: &'a CoreSession,
    pub terminal_address: &'a str,
    pub entry_id: &'a str,
    pub keys: &'a [String],
    pub still_open: Box<dyn Fn() -> BoxFuture<'static, bool> + Send + Sync>,
}

/// Result of [`ChatAdapter::answer`], reporting how many keystrokes reached the terminal so the
/// coordinator can accurately credit or restore the Inbox handler.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AnswerOutcome {
    pub pressed: usize,
    pub result: Result<(), AnswerFailureReason>,
}

/// Default answer key delivery: pauses `ANSWER_KEY_PAUSE_MS` between keys, re-checks `still_open`
/// before each keystroke, and sends each key via `terminal.keys`.
pub(crate) async fn default_answer_keys(ctx: AnswerContext<'_>) -> AnswerOutcome {
    let opts = CoreRpcCallOptions {
        timeout: Some(CORE_INPUT_TIMEOUT),
        write: true,
    };
    let mut pressed = 0usize;
    for key in ctx.keys {
        if pressed > 0 {
            tokio::time::sleep(Duration::from_millis(ANSWER_KEY_PAUSE_MS)).await;
        }
        if !(ctx.still_open)().await {
            return AnswerOutcome {
                pressed,
                result: Err(AnswerFailureReason::Stale),
            };
        }
        match ctx
            .session
            .call_typed::<_, KeysResult>(
                METHOD_TERMINAL_KEYS,
                &TerminalKeysParams {
                    caller: None,
                    keys: vec![key.clone()],
                    terminal: ctx.terminal_address.to_owned(),
                },
                opts.clone(),
            )
            .await
        {
            Ok(_) => pressed += 1,
            Err(err) if err.is_write_outcome_unknown() => {
                return AnswerOutcome {
                    pressed,
                    result: Err(AnswerFailureReason::Unknown),
                };
            }
            Err(_) => {
                return AnswerOutcome {
                    pressed,
                    result: Err(AnswerFailureReason::Unavailable),
                };
            }
        }
    }
    AnswerOutcome {
        pressed,
        result: Ok(()),
    }
}

/// How `StopTurn` interrupts an active turn for a given agent.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StopAction {
    /// Call `herdr-core`'s `terminal.interrupt` RPC (default for Claude Code and Codex).
    Interrupt,
    /// Send explicit key sequences via `terminal.keys`.
    Keys(Vec<String>),
}

/// Unified adapter interface implemented by every Chat-capable agent in `sigo-daemon`.
pub trait ChatAdapter: Send + Sync + 'static {
    /// Canonical `status.app` identifier owned by this adapter (e.g. `"claude-code"`, `"codex"`).
    fn app(&self) -> &str;

    /// Verified semver range `[from, below)`. Reported versions outside this range are rejected
    /// with `UnavailableReason::UnsupportedAgentVersion`.
    fn version_range(&self) -> VersionRange;

    /// Whether stopping an active turn returns the pending user prompt to the agent's input line
    /// (decision 0119 §8).
    fn hands_back(&self) -> bool {
        false
    }

    /// Resolves a terminal's foreground process/labels into a conversation, `NotStarted`, or a
    /// concrete `UnavailableReason`.
    fn resolve<'a>(
        &'a self,
        terminal: &'a TerminalFacts,
        paths: &'a AdapterPaths,
    ) -> BoxFuture<'a, ResolvedConversation>;

    /// Opens and starts tailing the resolved conversation's transcript and hook/request feeds.
    fn read(&self, request: ReadFeedRequest) -> BoxFuture<'_, Result<OpenFeed, UnavailableReason>>;

    /// Updates the tracked pending transcript question from newly opened or appended entries.
    fn detect_open_question(
        &self,
        current: Option<OpenQuestion>,
        entries: &[ConversationEntry],
    ) -> Option<OpenQuestion> {
        default_detect_open_question(current, entries)
    }

    /// Whether `SendMessage`, `AnswerQuestion`, and `SetConfig` should inspect the terminal screen
    /// via [`Self::detect_screen`] before sending input (true by default per ADR-0086).
    fn checks_screen_before_send(&self) -> bool {
        true
    }

    /// Whether permission requests for this agent are detected solely from the terminal screen
    /// (zero hooks, ADR-0086). When `true`, `ReplyInbox` and `AnswerQuestion` re-read the terminal
    /// screen immediately before sending keys to confirm a recognized permission prompt is open.
    fn screen_only_permissions(&self) -> bool {
        false
    }

    /// Inspects a terminal screen snapshot for input readiness, recognized prompts, or blocking
    /// dialogs that require the terminal view.
    fn detect_screen(&self, _screen_text: &str) -> ScreenState {
        ScreenState::Ready
    }

    /// Reads user-typed draft text currently sitting in the agent's terminal input line, or `None`
    /// when the input line is empty or holds only placeholder/suggestion text (ADR-0086, SIGO-1037).
    fn read_input_draft(&self, _screen_text: &str) -> Option<String> {
        None
    }

    /// Text pasted into the agent's input for a Chat message, submitted by Enter right after.
    /// Adapters adjust it when the agent's own completion popup would take that Enter instead of
    /// submitting the message (SIGO-1302).
    fn paste_text<'a>(&self, text: &'a str) -> Cow<'a, str> {
        Cow::Borrowed(text)
    }

    /// Delivers answer keys for an open question or request to the live terminal.
    fn answer<'a>(&'a self, ctx: AnswerContext<'a>) -> BoxFuture<'a, AnswerOutcome> {
        Box::pin(default_answer_keys(ctx))
    }

    /// Lists slash commands/skills available for this agent terminal.
    fn commands<'a>(
        &'a self,
        _terminal: &'a TerminalFacts,
        _paths: &'a AdapterPaths,
    ) -> BoxFuture<'a, Vec<ConversationCommand>> {
        Box::pin(async { Vec::new() })
    }

    /// Whether this adapter extracts next-message suggestions from the terminal screen.
    fn supports_suggestion(&self) -> bool {
        false
    }

    /// Extracts a next-message suggestion from the current terminal screen text.
    fn suggestion(&self, _screen_text: &str) -> Option<String> {
        None
    }

    /// Declares how `StopTurn` interrupts an active turn.
    fn stop_action(&self) -> StopAction {
        StopAction::Interrupt
    }

    /// Whether this adapter supports Decision 0114 `SetConfig` operations.
    fn supports_config(&self) -> bool {
        false
    }

    /// Reads initial Decision 0114 agent settings before a conversation has started (`NotStarted`).
    /// Returns an empty list when the adapter has no settings or cannot read them.
    fn initial_config<'a>(
        &'a self,
        _terminal: &'a TerminalFacts,
        _paths: &'a AdapterPaths,
    ) -> BoxFuture<'a, Vec<ConfigOption>> {
        Box::pin(async { Vec::new() })
    }

    /// Applies a Decision 0114 agent setting change (wired in SIGO-1038).
    fn set_config<'a>(
        &'a self,
        _session: &'a CoreSession,
        _terminal_address: &'a str,
        _config_id: &'a str,
        _value: &'a str,
    ) -> BoxFuture<'a, Result<(), ConfigFailureReason>> {
        Box::pin(async { Err(ConfigFailureReason::Unavailable) })
    }
}

/// Registry of [`ChatAdapter`] implementations keyed by `status.app`.
#[derive(Clone)]
pub struct ChatAdapterRegistry {
    adapters: HashMap<String, Arc<dyn ChatAdapter>>,
}

impl ChatAdapterRegistry {
    /// Creates an empty adapter registry.
    pub fn new() -> Self {
        Self {
            adapters: HashMap::new(),
        }
    }

    /// Creates a registry pre-populated with all built-in production adapters.
    pub fn with_builtin_adapters() -> Self {
        let mut registry = Self::new();
        registry.register(Arc::new(ClaudeAdapter::new()));
        registry.register(Arc::new(CodexAdapter::new()));
        registry.register(Arc::new(AgyAdapter::new()));
        registry
    }

    /// Registers (or replaces) an adapter under its declared [`ChatAdapter::app`].
    pub fn register(&mut self, adapter: Arc<dyn ChatAdapter>) -> &mut Self {
        self.adapters.insert(adapter.app().to_owned(), adapter);
        self
    }

    /// Builder-style helper to register an adapter and return `self`.
    pub fn with_adapter(mut self, adapter: Arc<dyn ChatAdapter>) -> Self {
        self.register(adapter);
        self
    }

    /// Looks up the adapter registered for `app`.
    pub fn get(&self, app: &str) -> Option<Arc<dyn ChatAdapter>> {
        self.adapters.get(app).cloned()
    }

    /// Returns true if an adapter is registered for `app`.
    pub fn supports(&self, app: &str) -> bool {
        self.adapters.contains_key(app)
    }

    /// Resolves `terminal` through the matching adapter and enforces its declared [`VersionRange`].
    pub async fn resolve_with_adapter(
        &self,
        terminal: &TerminalFacts,
        paths: &AdapterPaths,
    ) -> ResolvedWithAdapter {
        if terminal.remote_machine {
            return ResolvedWithAdapter::Unavailable(UnavailableReason::MachineTarget);
        }
        let Some(app) = terminal.app.as_deref() else {
            return ResolvedWithAdapter::Unavailable(UnavailableReason::NotAgentTerminal);
        };
        let Some(adapter) = self.get(app) else {
            return ResolvedWithAdapter::Unavailable(UnavailableReason::UnsupportedAgent);
        };
        match adapter.resolve(terminal, paths).await {
            ResolvedConversation::Open(session) => {
                if let Err(reason) = adapter
                    .version_range()
                    .check_optional(session.version.as_deref())
                {
                    return ResolvedWithAdapter::Unavailable(reason);
                }
                ResolvedWithAdapter::Open { adapter, session }
            }
            ResolvedConversation::NotStarted => ResolvedWithAdapter::NotStarted { adapter },
            ResolvedConversation::Unavailable(reason) => ResolvedWithAdapter::Unavailable(reason),
        }
    }

    /// Convenience wrapper over [`Self::resolve_with_adapter`] when callers only need the resolved
    /// conversation outcome (e.g. `caller_conversation` and explainer follow-up verification).
    pub async fn resolve(
        &self,
        terminal: &TerminalFacts,
        paths: &AdapterPaths,
    ) -> ResolvedConversation {
        match self.resolve_with_adapter(terminal, paths).await {
            ResolvedWithAdapter::Open { session, .. } => ResolvedConversation::Open(session),
            ResolvedWithAdapter::NotStarted { .. } => ResolvedConversation::NotStarted,
            ResolvedWithAdapter::Unavailable(reason) => ResolvedConversation::Unavailable(reason),
        }
    }
}

impl Default for ChatAdapterRegistry {
    fn default() -> Self {
        Self::with_builtin_adapters()
    }
}

impl fmt::Debug for ChatAdapterRegistry {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let mut apps: Vec<&str> = self.adapters.keys().map(String::as_str).collect();
        apps.sort_unstable();
        f.debug_struct("ChatAdapterRegistry")
            .field("apps", &apps)
            .finish()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sigo_protocol::conversations::v1::{ConversationAsk, MessageEntry};

    struct StubAdapter {
        app: &'static str,
        range: VersionRange,
        version: Option<&'static str>,
    }

    impl ChatAdapter for StubAdapter {
        fn app(&self) -> &str {
            self.app
        }

        fn version_range(&self) -> VersionRange {
            self.range
        }

        fn resolve<'a>(
            &'a self,
            _terminal: &'a TerminalFacts,
            _paths: &'a AdapterPaths,
        ) -> BoxFuture<'a, ResolvedConversation> {
            let version = self.version.map(ToOwned::to_owned);
            Box::pin(async move {
                ResolvedConversation::Open(
                    ResolvedSession::new("stub-conv-1").with_version(version),
                )
            })
        }

        fn read(
            &self,
            request: ReadFeedRequest,
        ) -> BoxFuture<'_, Result<OpenFeed, UnavailableReason>> {
            Box::pin(async move {
                Ok(OpenFeed::from_history(
                    request.resolved.conversation_id,
                    Vec::new(),
                    request.latest_count,
                ))
            })
        }
    }

    fn local_facts(app: Option<&str>) -> TerminalFacts {
        TerminalFacts {
            app: app.map(ToOwned::to_owned),
            state: Some(AgentStatusState::Idle),
            pid: Some(1234),
            cwd: Some("/work".to_owned()),
            argv: Vec::new(),
            remote_machine: false,
            labels: BTreeMap::new(),
        }
    }

    #[test]
    fn version_range_checks_inclusive_lower_and_exclusive_upper_bounds() {
        let range = VersionRange::new([1, 5, 32], [1, 6, 0]);
        assert!(!range.contains("1.5.31"));
        assert!(range.contains("1.5.32"));
        assert!(range.contains("1.5.32-beta.1"));
        assert!(range.contains("1.5.99"));
        assert!(!range.contains("1.6.0"));
        assert!(!range.contains("not-a-version"));
        assert_eq!(range.check_optional(None), Ok(()));
        assert_eq!(range.check_optional(Some("1.5.40")), Ok(()));
        assert_eq!(
            range.check_optional(Some("1.6.0")),
            Err(UnavailableReason::UnsupportedAgentVersion)
        );
    }

    #[tokio::test]
    async fn registry_enforces_version_range_and_handles_remote_and_unknown_agents() {
        let registry = ChatAdapterRegistry::new()
            .with_adapter(Arc::new(StubAdapter {
                app: "good-agent",
                range: VersionRange::new([2, 0, 0], [3, 0, 0]),
                version: Some("2.4.1"),
            }))
            .with_adapter(Arc::new(StubAdapter {
                app: "old-agent",
                range: VersionRange::new([2, 0, 0], [3, 0, 0]),
                version: Some("1.9.9"),
            }));
        let paths = AdapterPaths::for_state_dir(Path::new("/tmp/sigo-test-state"));

        assert!(matches!(
            registry.resolve(&local_facts(Some("good-agent")), &paths).await,
            ResolvedConversation::Open(session) if session.conversation_id == "stub-conv-1"
        ));
        assert!(matches!(
            registry
                .resolve(&local_facts(Some("old-agent")), &paths)
                .await,
            ResolvedConversation::Unavailable(UnavailableReason::UnsupportedAgentVersion)
        ));
        assert!(matches!(
            registry
                .resolve(&local_facts(Some("unknown-agent")), &paths)
                .await,
            ResolvedConversation::Unavailable(UnavailableReason::UnsupportedAgent)
        ));
        assert!(matches!(
            registry.resolve(&local_facts(None), &paths).await,
            ResolvedConversation::Unavailable(UnavailableReason::NotAgentTerminal)
        ));
        assert!(matches!(
            registry
                .resolve(
                    &TerminalFacts::remote(Some("good-agent".to_owned()), None),
                    &paths
                )
                .await,
            ResolvedConversation::Unavailable(UnavailableReason::MachineTarget)
        ));
    }

    #[test]
    fn default_detect_open_question_tracks_and_clears_asked_entry() {
        let asked = ConversationEntry {
            kind: Some(conversation_entry::Kind::Message(MessageEntry {
                id: "ask-1".to_owned(),
                kind: MessageKind::Assistant as i32,
                text: "Proceed?".to_owned(),
                at: Some("2026-12-17T10:00:00.000Z".to_owned()),
                usage: None,
                continues: false,
                ask: Some(ConversationAsk {
                    question: "Proceed?".to_owned(),
                    ..Default::default()
                }),
            })),
        };
        let user = ConversationEntry {
            kind: Some(conversation_entry::Kind::Message(MessageEntry {
                id: "u-1".to_owned(),
                kind: MessageKind::User as i32,
                text: "Yes".to_owned(),
                at: None,
                usage: None,
                continues: false,
                ask: None,
            })),
        };

        let open = default_detect_open_question(None, &[asked]);
        assert_eq!(open.as_ref().map(|q| q.entry_id.as_str()), Some("ask-1"));
        assert!(open.as_ref().and_then(|q| q.at_ms).is_some());

        let cleared = default_detect_open_question(open, &[user]);
        assert!(cleared.is_none());
    }
}
