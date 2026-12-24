//! Private anti-corruption layer translating `sigo_protocol::{conversations,terminals}::v1`
//! <-> pure domain types over `sigo-environment-client` (ADR-0086, ADR-0087 §9–10).

use prost::Message as _;
use sigo_environment_client::{
    ConversationsChannelReceiverPort, ConversationsChannelSenderPort, EnvironmentClient,
    EnvironmentConnectionSnapshot, RpcResponseStreamPort,
};
use sigo_protocol::conversations::v1::{
    AnswerFailureReason, AnswerQuestion, ChannelRequest, ChannelResponse, CloseConversation,
    ConfigFailureReason, ConfigOption, ConversationAsk, ConversationEntry, ImageCancel,
    ImageFailureReason, ImageSlice as ProtoImageSlice, ListCommands, LoadOlder, MessageKind,
    NeedsTerminalReason as ProtoNeedsTerminalReason, NoticeTone as ProtoNoticeTone,
    OpenConversation, PermissionFile, PlanTaskStatus as ProtoPlanTaskStatus, ReadSuggestion,
    SendFailureReason as ProtoSendFailureReason, SendMessage, SetConfig, StopFailureReason,
    StopTurn, ToolKind as ProtoToolKind, ToolResultStatus as ProtoToolResultStatus,
    UnavailableReason as ProtoUnavailableReason, channel_request, channel_response,
    conversation_entry,
};
use sigo_protocol::terminals::v1::{
    AgentLimitState, AgentLimitWindow, AgentLimitWindowKind, AgentRequest, AgentState,
    GetAgentLimitsRequest, GetAgentLimitsResponse, InboxEntry, InboxPermissionPrompt,
    InboxQuickReplyInput, InboxQuickReplyInputKind, InboxRequestStatus, PreviewInboxRequest,
    PreviewInboxResponse, ReplyInboxRequest, ReplyInboxResponse, StreamInboxRequest,
    StreamInboxResponse, TerminalRef, stream_inbox_response,
};
use std::fmt::Write as _;
use tokio::sync::watch;

use crate::agent_limits::{AgentLimits, LimitWindow, LimitWindowKind, LimitsAgent};
use crate::port::{
    BoxFuture, ConversationChannelReceiver, ConversationChannelSender, ConversationTransportPort,
    InboxStreamPort,
};
use crate::types::{
    AgentConfigChoice, AgentConfigMore, AgentConfigOption, AnswerFailureKind, ConfigFailureKind,
    ConversationAskDomain, ConversationAskOptionDomain, ConversationAskQuestionDomain,
    ConversationChannelCommand, ConversationChannelEvent, ConversationClientError,
    ConversationEntryDomain, ConversationTarget, ImageFailureKind, InboxAgentState,
    InboxPermissionDetail, InboxPermissionOptionDetail, InboxReplyOutcome, InboxReplyStatus,
    InboxRequestToken, InboxStreamEvent, MessageKindDomain, NeedsTerminalReason, NoticeTone,
    PermissionOption, PlanTask, PlanTaskStatus, SendFailureKind, SlashCommand, StopFailureKind,
    ToolHunkDomain, ToolInputPair, ToolKind, ToolStatus, UnavailableReason,
};

/// Formats domain diff hunks into a valid unified diff patch accepted by NSH `<DiffView patch={...} />`.
#[must_use]
pub fn format_unified_diff(path: &str, hunks: &[ToolHunkDomain]) -> String {
    let mut out = String::new();
    let clean_path = path.trim_start_matches("./");
    let _ = write!(out, "--- a/{clean_path}\n+++ b/{clean_path}\n");
    for hunk in hunks {
        let mut old_count = 0usize;
        let mut new_count = 0usize;
        for line in &hunk.lines {
            if line.starts_with('-') {
                old_count += 1;
            } else if line.starts_with('+') {
                new_count += 1;
            } else {
                old_count += 1;
                new_count += 1;
            }
        }
        let old_start = if old_count == 0 {
            0
        } else {
            hunk.old_start.max(1)
        };
        let new_start = if new_count == 0 {
            0
        } else {
            hunk.new_start.max(1)
        };
        let _ = writeln!(
            out,
            "@@ -{old_start},{old_count} +{new_start},{new_count} @@"
        );
        for line in &hunk.lines {
            if line.starts_with('+') || line.starts_with('-') || line.starts_with(' ') {
                out.push_str(line);
            } else {
                out.push(' ');
                out.push_str(line);
            }
            out.push('\n');
        }
    }
    out
}

fn format_permission_files_diff(files: &[PermissionFile]) -> Option<String> {
    let mut out = String::new();
    for file in files {
        if file.lines.is_empty() {
            continue;
        }
        let hunk = ToolHunkDomain {
            old_start: 1,
            new_start: 1,
            lines: file.lines.clone(),
        };
        out.push_str(&format_unified_diff(&file.path, &[hunk]));
    }
    if out.is_empty() { None } else { Some(out) }
}

/// Production [`ConversationTransportPort`] backed by [`EnvironmentClient`].
#[derive(Clone)]
pub struct EnvironmentConversationTransport {
    env: EnvironmentClient,
}

impl EnvironmentConversationTransport {
    /// Creates a new transport adapter wrapping `env`.
    #[must_use]
    pub fn new(env: EnvironmentClient) -> Self {
        Self { env }
    }
}

impl ConversationTransportPort for EnvironmentConversationTransport {
    fn open_channel(
        &self,
    ) -> BoxFuture<'_, Result<crate::port::ConversationChannelPair, ConversationClientError>> {
        let env = self.env.clone();
        Box::pin(async move {
            let stream = env.open_conversations_channel().await?;
            Ok::<crate::port::ConversationChannelPair, _>((
                Box::new(ProtoChannelSender {
                    inner: stream.sender,
                }),
                Box::new(ProtoChannelReceiver {
                    inner: stream.receiver,
                }),
            ))
        })
    }

    fn open_inbox_stream(
        &self,
        target: ConversationTarget,
    ) -> BoxFuture<'_, Result<Box<dyn InboxStreamPort>, ConversationClientError>> {
        let env = self.env.clone();
        Box::pin(async move {
            let req = StreamInboxRequest {
                resume_cursor: None,
                enable_resume: false,
            };
            let stream = env.open_inbox_stream(req.encode_to_vec()).await?;
            Ok::<Box<dyn InboxStreamPort>, _>(Box::new(ProtoInboxStream {
                stream,
                target,
                env,
            }))
        })
    }

    fn reply_inbox(
        &self,
        request: InboxRequestToken,
        keys: Vec<String>,
    ) -> BoxFuture<'_, Result<InboxReplyOutcome, ConversationClientError>> {
        let env = self.env.clone();
        Box::pin(async move {
            let input = if let [key] = keys.as_slice() {
                InboxQuickReplyInput {
                    kind: InboxQuickReplyInputKind::Key as i32,
                    value: key.clone(),
                    keys: Vec::new(),
                }
            } else {
                InboxQuickReplyInput {
                    kind: InboxQuickReplyInputKind::Keys as i32,
                    value: String::new(),
                    keys,
                }
            };
            let req = ReplyInboxRequest {
                request: Some(to_proto_agent_request(&request)),
                input: Some(input),
                question: String::new(),
            };
            let bytes = env.reply_inbox(req.encode_to_vec()).await?;
            let resp = ReplyInboxResponse::decode(bytes.as_slice()).map_err(|err| {
                ConversationClientError::Transport(format!("decode ReplyInboxResponse: {err}"))
            })?;
            Ok(InboxReplyOutcome {
                status: map_inbox_reply_status(resp.status),
            })
        })
    }

    fn preview_inbox(
        &self,
        request: InboxRequestToken,
    ) -> BoxFuture<'_, Result<Option<InboxPermissionDetail>, ConversationClientError>> {
        let env = self.env.clone();
        Box::pin(async move {
            let req = PreviewInboxRequest {
                request: Some(to_proto_agent_request(&request)),
            };
            let bytes = env.preview_inbox(req.encode_to_vec()).await?;
            let resp = PreviewInboxResponse::decode(bytes.as_slice()).map_err(|err| {
                ConversationClientError::Transport(format!("decode PreviewInboxResponse: {err}"))
            })?;
            Ok(resp.permission.map(map_inbox_permission))
        })
    }

    fn read_agent_limits(
        &self,
        core_id: String,
        agent: LimitsAgent,
    ) -> BoxFuture<'_, Result<Option<AgentLimits>, ConversationClientError>> {
        Box::pin(async move {
            let req = GetAgentLimitsRequest {
                core_id,
                agents: vec![agent.id().to_owned()],
            };
            let bytes = self.env.get_agent_limits(req.encode_to_vec()).await?;
            let resp = GetAgentLimitsResponse::decode(bytes.as_slice()).map_err(|err| {
                ConversationClientError::Transport(format!("decode GetAgentLimitsResponse: {err}"))
            })?;
            Ok(map_agent_limits(agent, resp))
        })
    }

    fn subscribe_connection(&self) -> Option<watch::Receiver<EnvironmentConnectionSnapshot>> {
        Some(self.env.subscribe())
    }
}

/// The windows `agent` reported. `None` when it reported nothing, or a run without limits (for
/// example an API key sign-in): neither has anything to show.
fn map_agent_limits(agent: LimitsAgent, resp: GetAgentLimitsResponse) -> Option<AgentLimits> {
    let entry = resp
        .entries
        .into_iter()
        .find(|entry| entry.agent == agent.id())?;
    if entry.state() != AgentLimitState::Reported {
        return None;
    }
    let windows: Vec<LimitWindow> = entry
        .windows
        .into_iter()
        .filter_map(map_limit_window)
        .collect();
    (!windows.is_empty()).then_some(AgentLimits {
        agent,
        reported_at_ms: entry.reported_at_ms,
        windows,
    })
}

fn map_limit_window(window: AgentLimitWindow) -> Option<LimitWindow> {
    let kind = match window.kind() {
        AgentLimitWindowKind::Session => LimitWindowKind::Session,
        AgentLimitWindowKind::Weekly => LimitWindowKind::Weekly,
        AgentLimitWindowKind::Other | AgentLimitWindowKind::Unspecified => LimitWindowKind::Other,
    };
    window.used_percent.is_finite().then_some(LimitWindow {
        kind,
        label: window.label.filter(|label| !label.trim().is_empty()),
        used_percent: window.used_percent.clamp(0.0, 100.0),
        resets_at_ms: window.has_resets_at.then_some(window.resets_at_ms),
    })
}

struct ProtoChannelSender {
    inner: Box<dyn ConversationsChannelSenderPort>,
}

impl ConversationChannelSender for ProtoChannelSender {
    fn send(
        &self,
        command: ConversationChannelCommand,
    ) -> BoxFuture<'_, Result<(), ConversationClientError>> {
        let proto = encode_channel_command(command);
        let bytes = proto.encode_to_vec();
        Box::pin(async move {
            self.inner
                .send_request_bytes(bytes)
                .await
                .map_err(ConversationClientError::from)
        })
    }

    fn close(&self) {
        self.inner.close_requests();
    }
}

struct ProtoChannelReceiver {
    inner: Box<dyn ConversationsChannelReceiverPort>,
}

impl ConversationChannelReceiver for ProtoChannelReceiver {
    fn recv(
        &mut self,
    ) -> BoxFuture<'_, Result<Option<ConversationChannelEvent>, ConversationClientError>> {
        Box::pin(async move {
            loop {
                match self.inner.recv_response_bytes().await? {
                    Some(bytes) => {
                        let resp = ChannelResponse::decode(bytes.as_slice()).map_err(|err| {
                            ConversationClientError::Transport(format!(
                                "decode ChannelResponse: {err}"
                            ))
                        })?;
                        if let Some(event) = map_channel_response(resp) {
                            return Ok(Some(event));
                        }
                    }
                    None => return Ok(None),
                }
            }
        })
    }

    fn cancel(&self) {
        self.inner.cancel();
    }
}

struct ProtoInboxStream {
    stream: Box<dyn RpcResponseStreamPort>,
    target: ConversationTarget,
    env: EnvironmentClient,
}

impl InboxStreamPort for ProtoInboxStream {
    fn recv(&mut self) -> BoxFuture<'_, Result<Option<InboxStreamEvent>, ConversationClientError>> {
        Box::pin(async move {
            loop {
                match self.stream.recv().await? {
                    Some(bytes) => {
                        let resp =
                            StreamInboxResponse::decode(bytes.as_slice()).map_err(|err| {
                                ConversationClientError::Transport(format!(
                                    "decode StreamInboxResponse: {err}"
                                ))
                            })?;
                        let Some(event) = resp.event else {
                            continue;
                        };
                        match event {
                            stream_inbox_response::Event::Snapshot(snap) => {
                                if let Some(entry) = snap
                                    .entries
                                    .into_iter()
                                    .find(|e| terminal_matches(e.reference.as_ref(), &self.target))
                                {
                                    return Ok(Some(
                                        build_inbox_stream_entry(&self.env, entry).await,
                                    ));
                                }
                            }
                            stream_inbox_response::Event::Entry(entry) => {
                                if terminal_matches(entry.reference.as_ref(), &self.target) {
                                    return Ok(Some(
                                        build_inbox_stream_entry(&self.env, entry).await,
                                    ));
                                }
                            }
                            stream_inbox_response::Event::Removed(rem) => {
                                if terminal_matches(rem.reference.as_ref(), &self.target) {
                                    return Ok(Some(InboxStreamEvent::Removed));
                                }
                            }
                            stream_inbox_response::Event::Resumed(_) => {}
                        }
                    }
                    None => return Ok(None),
                }
            }
        })
    }

    fn cancel(&self) {
        self.stream.cancel();
    }
}

async fn build_inbox_stream_entry(env: &EnvironmentClient, entry: InboxEntry) -> InboxStreamEvent {
    let state = map_agent_state(entry.state);
    let request = entry.request.as_ref().map(map_agent_request);
    let mut permission = entry.permission.map(map_inbox_permission);
    if state == InboxAgentState::NeedsYou
        && permission.is_none()
        && let Some(ref proto_req) = entry.request
    {
        let preview_req = PreviewInboxRequest {
            request: Some(proto_req.clone()),
        };
        if let Ok(bytes) = env.preview_inbox(preview_req.encode_to_vec()).await
            && let Ok(resp) = PreviewInboxResponse::decode(bytes.as_slice())
        {
            permission = resp.permission.map(map_inbox_permission);
        }
    }
    InboxStreamEvent::Entry(Box::new(crate::types::InboxStreamEntry {
        state,
        agent: entry.agent,
        message: entry.has_message.then_some(entry.message),
        request,
        permission,
    }))
}

fn terminal_matches(reference: Option<&TerminalRef>, target: &ConversationTarget) -> bool {
    reference.is_some_and(|r| {
        r.core_id == target.core_id
            && r.terminal_id == target.terminal_id
            && (target.environment_id.is_empty() || r.environment_id == target.environment_id)
    })
}

fn to_proto_terminal_ref(target: &ConversationTarget) -> TerminalRef {
    TerminalRef {
        environment_id: target.environment_id.clone(),
        core_id: target.core_id.clone(),
        terminal_id: target.terminal_id.clone(),
    }
}

fn to_proto_agent_request(token: &InboxRequestToken) -> AgentRequest {
    AgentRequest {
        reference: Some(to_proto_terminal_ref(&token.target)),
        created_at: token.created_at,
        turn: token.turn,
        blocked_at: token.blocked_at,
    }
}

fn map_agent_request(req: &AgentRequest) -> InboxRequestToken {
    let target = req
        .reference
        .as_ref()
        .map(|r| ConversationTarget {
            environment_id: r.environment_id.clone(),
            core_id: r.core_id.clone(),
            terminal_id: r.terminal_id.clone(),
        })
        .unwrap_or_default();
    InboxRequestToken {
        target,
        created_at: req.created_at,
        turn: req.turn,
        blocked_at: req.blocked_at,
    }
}

fn map_agent_state(raw: i32) -> InboxAgentState {
    match AgentState::try_from(raw).unwrap_or(AgentState::Unspecified) {
        AgentState::NeedsYou => InboxAgentState::NeedsYou,
        AgentState::InProgress => InboxAgentState::InProgress,
        AgentState::Done => InboxAgentState::Done,
        AgentState::Idle => InboxAgentState::Idle,
        AgentState::Error => InboxAgentState::Error,
        AgentState::Unspecified => InboxAgentState::Unknown,
    }
}

fn map_inbox_permission(perm: InboxPermissionPrompt) -> InboxPermissionDetail {
    InboxPermissionDetail {
        question: perm.question,
        command: perm.command,
        options: perm
            .options
            .into_iter()
            .map(|o| InboxPermissionOptionDetail {
                key: o.key,
                text: o.text,
            })
            .collect(),
        escape: perm.escape,
    }
}

fn map_inbox_reply_status(raw: i32) -> InboxReplyStatus {
    match InboxRequestStatus::try_from(raw).unwrap_or(InboxRequestStatus::Unspecified) {
        InboxRequestStatus::Sent => InboxReplyStatus::Sent,
        InboxRequestStatus::Handled => InboxReplyStatus::Handled,
        InboxRequestStatus::Superseded => InboxReplyStatus::Superseded,
        InboxRequestStatus::Unverifiable => InboxReplyStatus::Unverifiable,
        InboxRequestStatus::TerminalUnavailable => InboxReplyStatus::TerminalUnavailable,
        InboxRequestStatus::Current | InboxRequestStatus::Unspecified => InboxReplyStatus::Unknown,
    }
}

fn encode_channel_command(command: ConversationChannelCommand) -> ChannelRequest {
    match command {
        ConversationChannelCommand::Open { sub_id, target } => ChannelRequest {
            id: sub_id,
            payload: Some(channel_request::Payload::Open(OpenConversation {
                reference: Some(to_proto_terminal_ref(&target)),
                resume: None,
            })),
        },
        ConversationChannelCommand::Close { sub_id } => ChannelRequest {
            id: sub_id,
            payload: Some(channel_request::Payload::Close(CloseConversation {})),
        },
        ConversationChannelCommand::Send {
            sub_id,
            seq,
            text,
            replace_draft,
        } => ChannelRequest {
            id: sub_id,
            payload: Some(channel_request::Payload::Send(SendMessage {
                seq,
                text,
                replace_draft,
            })),
        },
        ConversationChannelCommand::Answer {
            sub_id,
            seq,
            entry_id,
            keys,
        } => ChannelRequest {
            id: sub_id,
            payload: Some(channel_request::Payload::Answer(AnswerQuestion {
                seq,
                entry: entry_id,
                keys,
            })),
        },
        ConversationChannelCommand::Stop { sub_id, seq } => ChannelRequest {
            id: sub_id,
            payload: Some(channel_request::Payload::Stop(StopTurn { seq })),
        },
        ConversationChannelCommand::LoadOlder { sub_id, seq } => ChannelRequest {
            id: sub_id,
            payload: Some(channel_request::Payload::Older(LoadOlder { seq })),
        },
        ConversationChannelCommand::ReadSuggestion { sub_id, seq } => ChannelRequest {
            id: sub_id,
            payload: Some(channel_request::Payload::Suggestion(ReadSuggestion { seq })),
        },
        ConversationChannelCommand::ListCommands { sub_id, seq } => ChannelRequest {
            id: sub_id,
            payload: Some(channel_request::Payload::Commands(ListCommands { seq })),
        },
        ConversationChannelCommand::SetConfig {
            sub_id,
            seq,
            config_id,
            value,
        } => ChannelRequest {
            id: sub_id,
            payload: Some(channel_request::Payload::SetConfig(SetConfig {
                seq,
                config_id,
                value,
            })),
        },
        ConversationChannelCommand::Image { sub_id, slice } => ChannelRequest {
            id: sub_id,
            payload: Some(channel_request::Payload::Image(ProtoImageSlice {
                seq: slice.seq,
                media_type: slice.media_type,
                total: slice.total,
                offset: slice.offset,
                data: slice.data,
                last: slice.last,
            })),
        },
        ConversationChannelCommand::CancelImage { sub_id, seq } => ChannelRequest {
            id: sub_id,
            payload: Some(channel_request::Payload::ImageCancel(ImageCancel { seq })),
        },
    }
}

fn map_channel_response(resp: ChannelResponse) -> Option<ConversationChannelEvent> {
    let payload = resp.payload?;
    Some(match payload {
        channel_response::Payload::Opened(ev) => ConversationChannelEvent::Opened {
            conversation_id: ev.conversation_id,
            entries: ev.entries.into_iter().filter_map(map_entry).collect(),
            more: ev.more,
        },
        channel_response::Payload::Entries(ev) => ConversationChannelEvent::Entries {
            entries: ev.entries.into_iter().filter_map(map_entry).collect(),
        },
        channel_response::Payload::Older(ev) => ConversationChannelEvent::Older {
            seq: ev.seq,
            entries: ev.entries.into_iter().filter_map(map_entry).collect(),
            more: ev.more,
        },
        channel_response::Payload::NotStarted(ev) => ConversationChannelEvent::NotStarted {
            config: ev.config.into_iter().map(map_config_option).collect(),
        },
        channel_response::Payload::Unavailable(ev) => ConversationChannelEvent::Unavailable {
            reason: map_unavailable_reason(ev.reason),
        },
        channel_response::Payload::NeedsTerminal(ev) => ConversationChannelEvent::NeedsTerminal {
            active: ev.active,
            reason: ev.reason.map(map_needs_terminal_reason),
        },
        channel_response::Payload::Config(ev) => ConversationChannelEvent::Config {
            options: ev.options.into_iter().map(map_config_option).collect(),
        },
        channel_response::Payload::Commands(ev) => ConversationChannelEvent::Commands {
            seq: ev.seq,
            commands: ev
                .commands
                .into_iter()
                .map(|c| SlashCommand {
                    name: c.name,
                    description: c.description,
                    terminal: c.terminal,
                    hint: c.hint,
                })
                .collect(),
        },
        channel_response::Payload::Sent(ev) => ConversationChannelEvent::Sent { seq: ev.seq },
        channel_response::Payload::SendFailed(ev) => ConversationChannelEvent::SendFailed {
            seq: ev.seq,
            reason: map_send_failure(ev.reason),
            draft: ev.draft,
        },
        channel_response::Payload::Answered(ev) => {
            ConversationChannelEvent::Answered { seq: ev.seq }
        }
        channel_response::Payload::AnswerFailed(ev) => ConversationChannelEvent::AnswerFailed {
            seq: ev.seq,
            reason: map_answer_failure(ev.reason),
        },
        channel_response::Payload::Stopped(ev) => ConversationChannelEvent::Stopped { seq: ev.seq },
        channel_response::Payload::StopFailed(ev) => ConversationChannelEvent::StopFailed {
            seq: ev.seq,
            reason: map_stop_failure(ev.reason),
        },
        channel_response::Payload::ConfigSet(ev) => {
            ConversationChannelEvent::ConfigSet { seq: ev.seq }
        }
        channel_response::Payload::ConfigFailed(ev) => ConversationChannelEvent::ConfigFailed {
            seq: ev.seq,
            reason: map_config_failure(ev.reason),
        },
        channel_response::Payload::ImageSaved(ev) => ConversationChannelEvent::ImageSaved {
            seq: ev.seq,
            path: ev.path,
        },
        channel_response::Payload::ImageFailed(ev) => ConversationChannelEvent::ImageFailed {
            seq: ev.seq,
            reason: map_image_failure(ev.reason),
        },
        channel_response::Payload::Suggestion(ev) => ConversationChannelEvent::Suggestion {
            seq: ev.seq,
            text: ev.text,
        },
        channel_response::Payload::Error(ev) => ConversationChannelEvent::Error {
            code: format!("ChannelError({})", ev.code),
        },
        channel_response::Payload::End(ev) => ConversationChannelEvent::End {
            reason: format!("ChannelEnded({})", ev.reason),
        },
        channel_response::Payload::Display(_) | channel_response::Payload::Unsupported(_) => {
            return None;
        }
    })
}

fn map_entry(entry: ConversationEntry) -> Option<ConversationEntryDomain> {
    let kind = entry.kind?;
    Some(match kind {
        conversation_entry::Kind::Message(msg) => ConversationEntryDomain::Message {
            id: msg.id,
            kind: match MessageKind::try_from(msg.kind).unwrap_or(MessageKind::Unspecified) {
                MessageKind::User => MessageKindDomain::User,
                MessageKind::Compaction => MessageKindDomain::Compaction,
                MessageKind::NewConversation => MessageKindDomain::NewConversation,
                MessageKind::Assistant | MessageKind::Unspecified => MessageKindDomain::Assistant,
            },
            text: msg.text,
            continues: msg.continues,
            ask: msg.ask.map(map_ask),
        },
        conversation_entry::Kind::Thinking(th) => ConversationEntryDomain::Thinking {
            id: th.id,
            text: th.text,
        },
        conversation_entry::Kind::ToolCall(tc) => ConversationEntryDomain::ToolCall {
            id: tc.id,
            tool_use_id: tc.tool_use_id,
            tool_kind: map_tool_kind(tc.tool),
            name: tc.name,
            text: tc.text,
            file: tc.file,
            input: tc
                .input
                .into_iter()
                .map(|pair| ToolInputPair {
                    key: pair.key,
                    value: pair.value,
                })
                .collect(),
            description: tc.description,
            ask: tc.ask.map(map_ask),
        },
        conversation_entry::Kind::ToolResult(tr) => ConversationEntryDomain::ToolResult {
            id: tr.id,
            tool_use_id: tr.tool_use_id,
            status: map_tool_status(tr.status),
            text: tr.text,
            line_count: tr.line_count,
            exit_code: tr.exit_code,
            hunks: tr
                .hunks
                .into_iter()
                .map(|h| ToolHunkDomain {
                    old_start: h.old_start,
                    new_start: h.new_start,
                    lines: h.lines,
                })
                .collect(),
            added: tr.added,
            removed: tr.removed,
            duration_ms: tr.has_duration_ms.then_some(tr.duration_ms),
        },
        conversation_entry::Kind::Permission(perm) => {
            let file_path = perm.files.first().map(|f| f.path.as_str());
            let domain_hunks: Vec<ToolHunkDomain> = perm
                .hunks
                .into_iter()
                .map(|h| ToolHunkDomain {
                    old_start: h.old_start,
                    new_start: h.new_start,
                    lines: h.lines,
                })
                .collect();
            let diff_patch = if !domain_hunks.is_empty() {
                Some(format_unified_diff(
                    file_path.unwrap_or("change.txt"),
                    &domain_hunks,
                ))
            } else if !perm.files.is_empty() {
                format_permission_files_diff(&perm.files)
            } else {
                None
            };
            let options = perm
                .options
                .into_iter()
                .map(|o| PermissionOption {
                    label: format!("{}. {}", o.key, o.text),
                    description: None,
                    keys: vec![o.key],
                })
                .collect();
            ConversationEntryDomain::Permission {
                id: perm.id,
                tool_use_id: perm.tool_use_id,
                question: perm.question,
                command: perm.command,
                options,
                escape: perm.escape,
                diff_patch,
            }
        }
        conversation_entry::Kind::Notice(n) => ConversationEntryDomain::Notice {
            id: n.id,
            text: n.text,
            tone: match ProtoNoticeTone::try_from(n.tone).unwrap_or(ProtoNoticeTone::Unspecified) {
                ProtoNoticeTone::Done => NoticeTone::Done,
                ProtoNoticeTone::Failed => NoticeTone::Failed,
                ProtoNoticeTone::Stopped => NoticeTone::Stopped,
                ProtoNoticeTone::Unspecified => NoticeTone::Info,
            },
            duration_ms: n.has_duration_ms.then_some(n.duration_ms),
        },
        conversation_entry::Kind::Command(cmd) => ConversationEntryDomain::Command {
            id: cmd.id,
            text: cmd.text,
        },
        conversation_entry::Kind::CommandOutput(out) => ConversationEntryDomain::CommandOutput {
            id: out.id,
            text: out.text,
        },
        conversation_entry::Kind::Plan(plan) => ConversationEntryDomain::Plan {
            id: plan.id,
            replace: plan.replace,
            tasks: plan
                .tasks
                .into_iter()
                .map(|t| PlanTask {
                    text: t.text.unwrap_or_else(|| t.key.clone()),
                    key: t.key,
                    active_label: t.active,
                    status: match ProtoPlanTaskStatus::try_from(t.status)
                        .unwrap_or(ProtoPlanTaskStatus::Unspecified)
                    {
                        ProtoPlanTaskStatus::InProgress => PlanTaskStatus::InProgress,
                        ProtoPlanTaskStatus::Completed => PlanTaskStatus::Completed,
                        ProtoPlanTaskStatus::Pending | ProtoPlanTaskStatus::Unspecified => {
                            PlanTaskStatus::Pending
                        }
                    },
                })
                .collect(),
        },
    })
}

fn map_ask(ask: ConversationAsk) -> ConversationAskDomain {
    ConversationAskDomain {
        header: ask.header,
        question: ask.question,
        options: ask
            .options
            .into_iter()
            .map(|o| ConversationAskOptionDomain {
                label: o.label,
                description: o.description,
                keys: o.keys,
            })
            .collect(),
        several: ask.several,
        questions: ask
            .questions
            .into_iter()
            .map(|q| ConversationAskQuestionDomain {
                header: q.header,
                question: q.question,
                options: q
                    .options
                    .into_iter()
                    .map(|o| ConversationAskOptionDomain {
                        label: o.label,
                        description: o.description,
                        keys: o.keys,
                    })
                    .collect(),
                multiple: q.multiple,
            })
            .collect(),
    }
}

fn map_config_option(opt: ConfigOption) -> AgentConfigOption {
    AgentConfigOption {
        id: opt.id,
        name: opt.name,
        category: opt.category,
        value: opt.value,
        label: opt.label,
        note: opt.note,
        more: opt.more.map(|m| AgentConfigMore {
            name: m.name,
            command: m.command,
        }),
        choices: opt
            .choices
            .into_iter()
            .map(|c| AgentConfigChoice {
                value: c.value,
                name: c.name,
                description: c.description,
                danger: c.danger,
            })
            .collect(),
    }
}

fn map_tool_kind(raw: i32) -> ToolKind {
    match ProtoToolKind::try_from(raw).unwrap_or(ProtoToolKind::Unspecified) {
        ProtoToolKind::Command => ToolKind::Command,
        ProtoToolKind::File => ToolKind::File,
        ProtoToolKind::Edit => ToolKind::Edit,
        ProtoToolKind::Search => ToolKind::Search,
        ProtoToolKind::Agent => ToolKind::Agent,
        ProtoToolKind::Other | ProtoToolKind::Unspecified => ToolKind::Other,
    }
}

fn map_tool_status(raw: i32) -> ToolStatus {
    match ProtoToolResultStatus::try_from(raw).unwrap_or(ProtoToolResultStatus::Unspecified) {
        ProtoToolResultStatus::Failed => ToolStatus::Failed,
        ProtoToolResultStatus::Interrupted => ToolStatus::Interrupted,
        ProtoToolResultStatus::Done | ProtoToolResultStatus::Unspecified => ToolStatus::Done,
    }
}

fn map_unavailable_reason(raw: i32) -> UnavailableReason {
    #[expect(
        deprecated,
        reason = "retired wire values still arrive from older cores and must map (P4)"
    )]
    match ProtoUnavailableReason::try_from(raw).unwrap_or(ProtoUnavailableReason::Unspecified) {
        ProtoUnavailableReason::NotAgentTerminal => UnavailableReason::NotAgentTerminal,
        ProtoUnavailableReason::UnsupportedAgent => UnavailableReason::UnsupportedAgent,
        ProtoUnavailableReason::NoForegroundProcess => UnavailableReason::NoForegroundProcess,
        ProtoUnavailableReason::NoConversationForPid => UnavailableReason::NoConversationForPid,
        ProtoUnavailableReason::InvalidTranscriptFile => UnavailableReason::InvalidTranscriptFile,
        ProtoUnavailableReason::TranscriptNotFound => UnavailableReason::TranscriptNotFound,
        ProtoUnavailableReason::MachineTarget => UnavailableReason::MachineTarget,
        ProtoUnavailableReason::UnsupportedAgentVersion => {
            UnavailableReason::UnsupportedAgentVersion
        }
        ProtoUnavailableReason::UnreadableTranscript => UnavailableReason::UnreadableTranscript,
        ProtoUnavailableReason::CodexDaemonMode => UnavailableReason::CodexDaemonMode,
        ProtoUnavailableReason::NotLaunchedBySigo
        | ProtoUnavailableReason::AgentSignedOut
        | ProtoUnavailableReason::Unspecified => UnavailableReason::Unknown,
    }
}

fn map_needs_terminal_reason(raw: i32) -> NeedsTerminalReason {
    match ProtoNeedsTerminalReason::try_from(raw).unwrap_or(ProtoNeedsTerminalReason::Unspecified) {
        ProtoNeedsTerminalReason::TrustDialog => NeedsTerminalReason::TrustDialog,
        ProtoNeedsTerminalReason::UpdatePrompt => NeedsTerminalReason::UpdatePrompt,
        ProtoNeedsTerminalReason::Picker => NeedsTerminalReason::Picker,
        ProtoNeedsTerminalReason::SignIn => NeedsTerminalReason::SignIn,
        ProtoNeedsTerminalReason::UnrecognizedPrompt | ProtoNeedsTerminalReason::Unspecified => {
            NeedsTerminalReason::UnrecognizedPrompt
        }
    }
}

fn map_send_failure(raw: i32) -> SendFailureKind {
    match ProtoSendFailureReason::try_from(raw).unwrap_or(ProtoSendFailureReason::Unspecified) {
        ProtoSendFailureReason::Blocked => SendFailureKind::Blocked,
        ProtoSendFailureReason::Forbidden => SendFailureKind::Forbidden,
        ProtoSendFailureReason::Unavailable => SendFailureKind::Unavailable,
        ProtoSendFailureReason::NotOpen => SendFailureKind::NotOpen,
        ProtoSendFailureReason::HasDraft => SendFailureKind::HasDraft,
        ProtoSendFailureReason::Unknown | ProtoSendFailureReason::Unspecified => {
            SendFailureKind::Unknown
        }
    }
}

fn map_answer_failure(raw: i32) -> AnswerFailureKind {
    match AnswerFailureReason::try_from(raw).unwrap_or(AnswerFailureReason::Unspecified) {
        AnswerFailureReason::Stale => AnswerFailureKind::Stale,
        AnswerFailureReason::Forbidden => AnswerFailureKind::Forbidden,
        AnswerFailureReason::Unavailable => AnswerFailureKind::Unavailable,
        AnswerFailureReason::NotOpen => AnswerFailureKind::NotOpen,
        AnswerFailureReason::Unknown | AnswerFailureReason::Unspecified => {
            AnswerFailureKind::Unknown
        }
    }
}

fn map_stop_failure(raw: i32) -> StopFailureKind {
    match StopFailureReason::try_from(raw).unwrap_or(StopFailureReason::Unspecified) {
        StopFailureReason::NotStopped => StopFailureKind::NotStopped,
        StopFailureReason::Forbidden => StopFailureKind::Forbidden,
        StopFailureReason::Unavailable => StopFailureKind::Unavailable,
        StopFailureReason::NotOpen => StopFailureKind::NotOpen,
        StopFailureReason::Unknown | StopFailureReason::Unspecified => StopFailureKind::Unknown,
    }
}

fn map_config_failure(raw: i32) -> ConfigFailureKind {
    match ConfigFailureReason::try_from(raw).unwrap_or(ConfigFailureReason::Unspecified) {
        ConfigFailureReason::Forbidden => ConfigFailureKind::Forbidden,
        ConfigFailureReason::Unavailable => ConfigFailureKind::Unavailable,
        ConfigFailureReason::NotOpen => ConfigFailureKind::NotOpen,
        ConfigFailureReason::Failed => ConfigFailureKind::Failed,
        ConfigFailureReason::Unknown | ConfigFailureReason::Unspecified => {
            ConfigFailureKind::Unknown
        }
    }
}

fn map_image_failure(raw: i32) -> ImageFailureKind {
    match ImageFailureReason::try_from(raw).unwrap_or(ImageFailureReason::Unspecified) {
        ImageFailureReason::Forbidden => ImageFailureKind::Forbidden,
        ImageFailureReason::Invalid => ImageFailureKind::Invalid,
        ImageFailureReason::Unavailable => ImageFailureKind::Unavailable,
        ImageFailureReason::NotOpen => ImageFailureKind::NotOpen,
        ImageFailureReason::Failed | ImageFailureReason::Unspecified => ImageFailureKind::Failed,
    }
}

#[cfg(test)]
mod tests {
    use sigo_protocol::conversations::v1::{
        ImageFailedEvent, ImageSavedEvent, StopFailedEvent, SuggestionEvent,
    };
    use sigo_protocol::terminals::v1::AgentLimitEntry;

    use super::*;

    fn limit_window(
        kind: AgentLimitWindowKind,
        used: f64,
        resets: Option<i64>,
    ) -> AgentLimitWindow {
        AgentLimitWindow {
            kind: kind as i32,
            label: None,
            used_percent: used,
            has_resets_at: resets.is_some(),
            resets_at_ms: resets.unwrap_or(0),
        }
    }

    fn limits_response(
        agent: &str,
        state: AgentLimitState,
        windows: Vec<AgentLimitWindow>,
    ) -> GetAgentLimitsResponse {
        GetAgentLimitsResponse {
            entries: vec![AgentLimitEntry {
                agent: agent.to_owned(),
                state: state as i32,
                has_reported_at: true,
                reported_at_ms: 1_700_000_100_000,
                windows,
            }],
        }
    }

    #[test]
    fn a_reported_limit_keeps_its_windows_and_a_reset_one_stays_at_zero() {
        // The Host answers 0% with the passed time for a window that has reset.
        let resp = limits_response(
            "claude-code",
            AgentLimitState::Reported,
            vec![
                limit_window(AgentLimitWindowKind::Session, 0.0, Some(1_600_000_000_000)),
                limit_window(AgentLimitWindowKind::Weekly, 82.5, None),
            ],
        );
        let limits = map_agent_limits(LimitsAgent::ClaudeCode, resp).expect("reported");
        assert_eq!(
            serde_json::to_value(&limits).unwrap(),
            serde_json::json!({
                "agent": "claude-code",
                "reportedAtMs": 1_700_000_100_000_i64,
                "windows": [
                    {"kind": "session", "label": null, "usedPercent": 0.0, "resetsAtMs": 1_600_000_000_000_i64},
                    {"kind": "weekly", "label": null, "usedPercent": 82.5, "resetsAtMs": null},
                ],
            })
        );
    }

    #[test]
    fn an_agent_without_a_report_has_no_limits() {
        let window = || vec![limit_window(AgentLimitWindowKind::Session, 34.0, None)];
        for resp in [
            GetAgentLimitsResponse { entries: vec![] },
            limits_response("codex", AgentLimitState::None, vec![]),
            limits_response("codex", AgentLimitState::Unreported, vec![]),
            limits_response("codex", AgentLimitState::Unspecified, window()),
            limits_response("codex", AgentLimitState::Reported, vec![]),
            limits_response("claude-code", AgentLimitState::Reported, window()),
        ] {
            assert_eq!(map_agent_limits(LimitsAgent::Codex, resp), None);
        }
    }

    #[test]
    fn a_limit_out_of_range_never_reaches_the_view() {
        let window = |used| limit_window(AgentLimitWindowKind::Session, used, None);
        let resp = limits_response(
            "codex",
            AgentLimitState::Reported,
            vec![window(f64::NAN), window(140.0), window(-3.0)],
        );
        let limits = map_agent_limits(LimitsAgent::Codex, resp).expect("reported");
        let used: Vec<f64> = limits.windows.iter().map(|w| w.used_percent).collect();
        assert_eq!(used, [100.0, 0.0]);
    }

    #[test]
    fn stop_failures_keep_their_reason_across_the_protocol_edge() {
        // Wire numbers from `StopFailureReason` in conversations.proto; 99 is a future value.
        for (raw, expected) in [
            (0, StopFailureKind::Unknown),
            (1, StopFailureKind::NotStopped),
            (2, StopFailureKind::Forbidden),
            (3, StopFailureKind::Unavailable),
            (4, StopFailureKind::NotOpen),
            (5, StopFailureKind::Unknown),
            (99, StopFailureKind::Unknown),
        ] {
            let event = map_channel_response(ChannelResponse {
                id: 1,
                payload: Some(channel_response::Payload::StopFailed(StopFailedEvent {
                    seq: 7,
                    reason: raw,
                })),
            });
            let Some(ConversationChannelEvent::StopFailed { seq: 7, reason }) = event else {
                panic!("expected StopFailed for {raw}, got {event:?}");
            };
            assert_eq!(reason, expected, "wire reason {raw}");
        }
    }

    #[test]
    fn image_messages_cross_the_protocol_edge() {
        let slice = crate::types::ImageSlice {
            seq: 3,
            media_type: String::from("image/png"),
            total: 5,
            offset: 2,
            data: vec![7, 8, 9],
            last: true,
        };
        let request =
            encode_channel_command(ConversationChannelCommand::Image { sub_id: 1, slice });
        assert_eq!(
            request,
            ChannelRequest {
                id: 1,
                payload: Some(channel_request::Payload::Image(ProtoImageSlice {
                    seq: 3,
                    media_type: String::from("image/png"),
                    total: 5,
                    offset: 2,
                    data: vec![7, 8, 9],
                    last: true,
                })),
            }
        );
        let saved = map_channel_response(ChannelResponse {
            id: 1,
            payload: Some(channel_response::Payload::ImageSaved(ImageSavedEvent {
                seq: 3,
                path: String::from("'/tmp/a.png'"),
            })),
        });
        assert_eq!(
            saved,
            Some(ConversationChannelEvent::ImageSaved {
                seq: 3,
                path: String::from("'/tmp/a.png'"),
            })
        );
        // Wire numbers from `ImageFailureReason` in conversations.proto; 99 is a future value.
        for (raw, reason) in [
            (0, ImageFailureKind::Failed),
            (1, ImageFailureKind::Forbidden),
            (2, ImageFailureKind::Invalid),
            (3, ImageFailureKind::Unavailable),
            (4, ImageFailureKind::NotOpen),
            (5, ImageFailureKind::Failed),
            (99, ImageFailureKind::Failed),
        ] {
            let failed = map_channel_response(ChannelResponse {
                id: 1,
                payload: Some(channel_response::Payload::ImageFailed(ImageFailedEvent {
                    seq: 3,
                    reason: raw,
                })),
            });
            assert_eq!(
                failed,
                Some(ConversationChannelEvent::ImageFailed { seq: 3, reason }),
                "wire reason {raw}"
            );
        }
    }

    #[test]
    fn suggestion_messages_cross_the_protocol_edge() {
        assert_eq!(
            encode_channel_command(ConversationChannelCommand::ReadSuggestion {
                sub_id: 1,
                seq: 4
            }),
            ChannelRequest {
                id: 1,
                payload: Some(channel_request::Payload::Suggestion(ReadSuggestion {
                    seq: 4
                })),
            }
        );
        for text in [Some(String::from("run the tests")), None] {
            let event = map_channel_response(ChannelResponse {
                id: 1,
                payload: Some(channel_response::Payload::Suggestion(SuggestionEvent {
                    seq: 4,
                    text: text.clone(),
                })),
            });
            assert_eq!(
                event,
                Some(ConversationChannelEvent::Suggestion { seq: 4, text })
            );
        }
    }
}
