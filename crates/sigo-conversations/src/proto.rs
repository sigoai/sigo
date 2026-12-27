//! The single conversion boundary for Chat state and caller identity.

use prost::Message as _;
use sigo_protocol::chat::v1 as wire;
use sigo_protocol::conversations::v1 as caller;
use sigo_protocol::terminals::v1::TerminalRef as WireTerminal;

use crate::chat::{
    ChatAgent, ChatAnswered, ChatBackground, ChatBackgroundItem, ChatChanged, ChatChoice,
    ChatCommand, ChatCommandKind, ChatCommandSource, ChatCommandsProblem, ChatDetail,
    ChatFileChange, ChatFull, ChatIdle, ChatLimitGroup, ChatLimitWindow, ChatLimits, ChatLine,
    ChatLineKind, ChatNotStarted, ChatNotice, ChatNoticeTone, ChatOption, ChatPanel, ChatPanelKey,
    ChatQuestion, ChatQuestionAnswer, ChatQueued, ChatRefusal, ChatRefusalCode, ChatReply,
    ChatRequest, ChatRequestKind, ChatRow, ChatSetting, ChatStatus, ChatStep, ChatStepKind,
    ChatSteps, ChatTask, ChatTasks, ChatTurnEnd, ChatUnavailable, ChatUnavailableReason,
    ChatWorkState, ChatWorking, ChatYou, Input, Kind, StatusPhase,
};
use crate::paint::{Screen, Span};
use crate::{CallerContext, CallerConversation, ChatTerminal};
use sigo_types::id::{AccountId, ChatSendId, CliSessionId, EnvironmentId};

impl From<ChatRow> for wire::ChatRow {
    fn from(value: ChatRow) -> Self {
        Self {
            id: value.id.into_inner(),
            at: value.at,
            end: value.end.map(Into::into),
            opens: value.opens,
            kind: Some(value.kind.into()),
        }
    }
}

impl From<ChatYou> for wire::ChatYou {
    fn from(value: ChatYou) -> Self {
        Self {
            text: value.text,
            images: value.images,
            command: value.command,
            send_id: value
                .send_id
                .map_or_else(String::new, ChatSendId::into_inner),
        }
    }
}

impl From<ChatReply> for wire::ChatReply {
    fn from(value: ChatReply) -> Self {
        Self { text: value.text }
    }
}

impl From<ChatSteps> for wire::ChatSteps {
    fn from(value: ChatSteps) -> Self {
        Self {
            line: value.line,
            problem: value.problem,
            running: value.running,
            step: value.step.map(Into::into),
        }
    }
}

impl From<ChatStepKind> for wire::ChatStepKind {
    fn from(value: ChatStepKind) -> Self {
        match value {
            ChatStepKind::Command => Self::Command,
            ChatStepKind::File => Self::File,
            ChatStepKind::Edit => Self::Edit,
            ChatStepKind::Search => Self::Search,
            ChatStepKind::Thinking => Self::Thinking,
            ChatStepKind::Question => Self::Question,
            ChatStepKind::Agent => Self::Agent,
            ChatStepKind::Other => Self::Other,
        }
    }
}

impl From<ChatWorkState> for wire::ChatWorkState {
    fn from(value: ChatWorkState) -> Self {
        match value {
            ChatWorkState::Unspecified => Self::Unspecified,
            ChatWorkState::Running => Self::Running,
            ChatWorkState::Done => Self::Done,
            ChatWorkState::Failed => Self::Failed,
            ChatWorkState::Stopped => Self::Stopped,
        }
    }
}

impl From<ChatStep> for wire::ChatStep {
    fn from(value: ChatStep) -> Self {
        Self {
            id: value.id.into_inner(),
            kind: wire::ChatStepKind::from(value.kind) as i32,
            verb: value.verb,
            subject: value.subject,
            note: value.note,
            problem: value.problem,
            added: value.added,
            removed: value.removed,
            state: wire::ChatWorkState::from(value.state) as i32,
            duration_ms: value.duration_ms,
            opens: value.opens,
        }
    }
}

impl From<ChatAgent> for wire::ChatAgent {
    fn from(value: ChatAgent) -> Self {
        Self {
            name: value.name,
            task: value.task,
            line: value.line,
            state: wire::ChatWorkState::from(value.state) as i32,
            background: value.background,
            tools: value.tools,
            duration_ms: value.duration_ms,
        }
    }
}

impl From<ChatNoticeTone> for wire::ChatNoticeTone {
    fn from(value: ChatNoticeTone) -> Self {
        match value {
            ChatNoticeTone::Plain => Self::Plain,
            ChatNoticeTone::Failed => Self::Failed,
            ChatNoticeTone::Divider => Self::Divider,
        }
    }
}

impl From<ChatNotice> for wire::ChatNotice {
    fn from(value: ChatNotice) -> Self {
        Self {
            text: value.text,
            code: value.code,
            tone: wire::ChatNoticeTone::from(value.tone) as i32,
        }
    }
}

impl From<ChatTurnEnd> for wire::ChatTurnEnd {
    fn from(value: ChatTurnEnd) -> Self {
        Self {
            at: value.at,
            duration_ms: value.duration_ms,
            files: value.files.into_iter().map(Into::into).collect(),
        }
    }
}

impl From<ChatFileChange> for wire::ChatFileChange {
    fn from(value: ChatFileChange) -> Self {
        Self {
            path: value.path,
            file: value.file,
            added: value.added,
            removed: value.removed,
            lines: value.lines.into_iter().map(Into::into).collect(),
        }
    }
}

impl From<ChatLineKind> for wire::ChatLineKind {
    fn from(value: ChatLineKind) -> Self {
        match value {
            ChatLineKind::Plain => Self::Plain,
            ChatLineKind::Added => Self::Added,
            ChatLineKind::Removed => Self::Removed,
            ChatLineKind::Head => Self::Head,
            ChatLineKind::Quiet => Self::Quiet,
        }
    }
}

impl From<ChatLine> for wire::ChatLine {
    fn from(value: ChatLine) -> Self {
        Self {
            text: value.text,
            number: value.number,
            kind: wire::ChatLineKind::from(value.kind) as i32,
        }
    }
}

impl From<ChatDetail> for wire::ChatDetail {
    fn from(value: ChatDetail) -> Self {
        Self {
            steps: value.steps.into_iter().map(Into::into).collect(),
            lines: value.lines.into_iter().map(Into::into).collect(),
            text: value.text,
            foot: value.foot,
            file: value.file,
            line: value.line,
            diff: value.diff,
        }
    }
}

impl From<ChatStatus> for wire::ChatStatus {
    fn from(value: ChatStatus) -> Self {
        Self {
            tasks: value.tasks.map(Into::into),
            background: value.background.map(Into::into),
            queued: value.queued.into_iter().map(Into::into).collect(),
            settings: value.settings.into_iter().map(Into::into).collect(),
            limits: value.limits.map(Into::into),
            answered: value.answered.map(Into::into),
            phase: Some(value.phase.into()),
        }
    }
}

impl From<ChatNotStarted> for wire::ChatNotStarted {
    fn from(value: ChatNotStarted) -> Self {
        Self {
            example: value.example,
        }
    }
}

impl From<ChatIdle> for wire::ChatIdle {
    fn from(value: ChatIdle) -> Self {
        Self {
            suggestion: value.suggestion,
            unsent_text: value.unsent_text,
        }
    }
}

impl From<ChatWorking> for wire::ChatWorking {
    fn from(value: ChatWorking) -> Self {
        Self {
            since: value.since,
            line: value.line,
            agents: value.agents,
        }
    }
}

impl From<ChatRequestKind> for wire::ChatRequestKind {
    fn from(value: ChatRequestKind) -> Self {
        match value {
            ChatRequestKind::Question => Self::Question,
            ChatRequestKind::Permission => Self::Permission,
            ChatRequestKind::List => Self::List,
        }
    }
}

impl From<ChatRequest> for wire::ChatRequest {
    fn from(value: ChatRequest) -> Self {
        Self {
            id: value.id.into_inner(),
            kind: wire::ChatRequestKind::from(value.kind) as i32,
            about: value.about,
            command: value.command,
            files: value.files.into_iter().map(Into::into).collect(),
            questions: value.questions.into_iter().map(Into::into).collect(),
            since: value.since,
        }
    }
}

impl From<ChatQuestion> for wire::ChatQuestion {
    fn from(value: ChatQuestion) -> Self {
        Self {
            id: value.id.into_inner(),
            text: value.text,
            several: value.several,
            options: value.options.into_iter().map(Into::into).collect(),
            own_words: value.own_words,
        }
    }
}

impl From<ChatOption> for wire::ChatOption {
    fn from(value: ChatOption) -> Self {
        Self {
            id: value.id.into_inner(),
            label: value.label,
            description: value.description,
        }
    }
}

impl From<ChatPanel> for wire::ChatPanel {
    fn from(value: ChatPanel) -> Self {
        Self {
            id: value.id.into_inner(),
            screen: Some(value.screen.as_ref().into()),
            keys: value.keys.into_iter().map(Into::into).collect(),
            link: value.link,
            title: value.title,
            text: value.text,
            secret: value.secret,
        }
    }
}

impl From<ChatPanelKey> for wire::ChatPanelKey {
    fn from(value: ChatPanelKey) -> Self {
        Self {
            key: value.key,
            label: value.label,
        }
    }
}

impl From<&Screen> for wire::ChatScreen {
    fn from(value: &Screen) -> Self {
        let place = |at: usize| i32::try_from(at).unwrap_or(-1);
        let (cursor_line, cursor_column) = value
            .cursor
            .map_or((-1, -1), |(row, column)| (place(row), place(column)));
        Self {
            lines: value
                .rows
                .iter()
                .map(|row| wire::ChatScreenLine {
                    spans: row.iter().map(Into::into).collect(),
                })
                .collect(),
            cursor_line,
            cursor_column,
        }
    }
}

impl From<&Span> for wire::ChatSpan {
    fn from(value: &Span) -> Self {
        Self {
            text: value.text.clone(),
            color: value.style.color,
            background: value.style.background,
            bold: value.style.bold,
            dim: value.style.dim,
            underline: value.style.underline,
            inverse: value.style.inverse,
        }
    }
}

impl From<ChatUnavailableReason> for wire::ChatUnavailableReason {
    fn from(value: ChatUnavailableReason) -> Self {
        match value {
            ChatUnavailableReason::Unspecified => Self::Unspecified,
            ChatUnavailableReason::NoAgent => Self::NoAgent,
            ChatUnavailableReason::NotReadable => Self::NotReadable,
            ChatUnavailableReason::NoTerminal => Self::NoTerminal,
        }
    }
}

impl From<ChatUnavailable> for wire::ChatUnavailable {
    fn from(value: ChatUnavailable) -> Self {
        Self {
            reason: wire::ChatUnavailableReason::from(value.reason) as i32,
            text: value.text,
            panel: value.panel.map(Into::into),
        }
    }
}

impl From<ChatTasks> for wire::ChatTasks {
    fn from(value: ChatTasks) -> Self {
        Self {
            line: value.line,
            now: value.now,
            tasks: value.tasks.into_iter().map(Into::into).collect(),
        }
    }
}

impl From<ChatTask> for wire::ChatTask {
    fn from(value: ChatTask) -> Self {
        Self {
            id: value.id,
            text: value.text,
            state: wire::ChatWorkState::from(value.state) as i32,
            since: value.since,
        }
    }
}

impl From<ChatBackground> for wire::ChatBackground {
    fn from(value: ChatBackground) -> Self {
        Self {
            line: value.line,
            items: value.items.into_iter().map(Into::into).collect(),
        }
    }
}

impl From<ChatBackgroundItem> for wire::ChatBackgroundItem {
    fn from(value: ChatBackgroundItem) -> Self {
        Self {
            id: value.id.into_inner(),
            text: value.text,
            state: wire::ChatWorkState::from(value.state) as i32,
            since: value.since,
        }
    }
}

impl From<ChatQueued> for wire::ChatQueued {
    fn from(value: ChatQueued) -> Self {
        Self {
            id: value.id.into_inner(),
            text: value.text,
            send_id: value
                .send_id
                .map_or_else(String::new, ChatSendId::into_inner),
        }
    }
}

impl From<ChatSetting> for wire::ChatSetting {
    fn from(value: ChatSetting) -> Self {
        Self {
            id: value.id,
            name: value.name,
            value: value.value,
            waiting: value.waiting,
            problem: value.problem,
        }
    }
}

impl From<ChatChoice> for wire::ChatChoice {
    fn from(value: ChatChoice) -> Self {
        Self {
            id: value.id,
            label: value.label,
            description: value.description,
            current: value.current,
        }
    }
}

impl From<ChatLimits> for wire::ChatLimits {
    fn from(value: ChatLimits) -> Self {
        Self {
            groups: value.groups.into_iter().map(Into::into).collect(),
            reported_at: value.reported_at,
            from_another: value.from_another,
            line: value.line,
            used_percent: value.used_percent,
            used_up: value.used_up,
            own: value.own,
        }
    }
}

impl From<ChatLimitGroup> for wire::ChatLimitGroup {
    fn from(value: ChatLimitGroup) -> Self {
        Self {
            name: value.name,
            windows: value.windows.into_iter().map(Into::into).collect(),
        }
    }
}

impl From<ChatLimitWindow> for wire::ChatLimitWindow {
    fn from(value: ChatLimitWindow) -> Self {
        Self {
            name: value.name,
            used_percent: value.used_percent,
            resets_at: value.resets_at,
            paid_credits: value.paid_credits,
        }
    }
}

impl From<ChatAnswered> for wire::ChatAnswered {
    fn from(value: ChatAnswered) -> Self {
        Self {
            request_id: value.request_id.into_inner(),
            question: value.question,
            answer: value.answer,
            device: value.device,
            at: value.at,
        }
    }
}

impl From<ChatFull> for wire::ChatFull {
    fn from(value: ChatFull) -> Self {
        Self {
            agent: value.agent,
            agent_name: value.agent_name,
            conversation: value
                .conversation
                .map_or_else(String::new, CliSessionId::into_inner),
            rows: value.rows.into_iter().map(Into::into).collect(),
            older: value.older,
            status: Some(value.status.into()),
            may_type: value.may_type,
        }
    }
}

impl From<ChatChanged> for wire::ChatChanged {
    fn from(value: ChatChanged) -> Self {
        Self {
            added: value.added.into_iter().map(Into::into).collect(),
            replaced: value.replaced.into_iter().map(Into::into).collect(),
            status: value.status.map(Into::into),
        }
    }
}

impl From<ChatCommandsProblem> for wire::ChatCommandsProblem {
    fn from(value: ChatCommandsProblem) -> Self {
        use wire::ChatCommandsProblemReason::{Failed, Unsupported};
        let reason = match &value {
            ChatCommandsProblem::TerminalGone | ChatCommandsProblem::Query { .. } => Failed,
            ChatCommandsProblem::RemoteMachine | ChatCommandsProblem::UnknownAgent => Unsupported,
        };
        Self {
            reason: reason as i32,
            text: value.to_string(),
        }
    }
}

impl From<ChatCommand> for wire::ChatCommand {
    fn from(value: ChatCommand) -> Self {
        Self {
            name: value.name,
            description: value.description,
            hint: value.hint,
            kind: wire::ChatCommandKind::from(value.kind) as i32,
            source: wire::ChatCommandSource::from(value.source) as i32,
            aliases: value.aliases,
        }
    }
}

impl From<ChatCommandKind> for wire::ChatCommandKind {
    fn from(value: ChatCommandKind) -> Self {
        match value {
            ChatCommandKind::Command => Self::Command,
            ChatCommandKind::Skill => Self::Skill,
        }
    }
}

impl From<ChatCommandSource> for wire::ChatCommandSource {
    fn from(value: ChatCommandSource) -> Self {
        match value {
            ChatCommandSource::Project => Self::Project,
            ChatCommandSource::Builtin => Self::Builtin,
            ChatCommandSource::Personal => Self::Personal,
            ChatCommandSource::Plugin => Self::Plugin,
            ChatCommandSource::System => Self::System,
        }
    }
}

impl From<ChatRefusalCode> for wire::ChatRefusalCode {
    fn from(value: ChatRefusalCode) -> Self {
        match value {
            ChatRefusalCode::Stale => Self::Stale,
            ChatRefusalCode::Draft => Self::Draft,
            ChatRefusalCode::Forbidden => Self::Forbidden,
            ChatRefusalCode::Busy => Self::Busy,
            ChatRefusalCode::NotSent => Self::NotSent,
            ChatRefusalCode::NotConfirmed => Self::NotConfirmed,
            ChatRefusalCode::FieldNotReadable => Self::FieldNotReadable,
        }
    }
}

impl From<ChatRefusal> for wire::ChatRefusal {
    fn from(value: ChatRefusal) -> Self {
        Self {
            code: wire::ChatRefusalCode::from(value.code) as i32,
            text: value.text,
            draft: value.draft,
        }
    }
}
impl TryFrom<WireTerminal> for ChatTerminal {
    type Error = sigo_types::id::IdError;

    fn try_from(value: WireTerminal) -> Result<Self, Self::Error> {
        Ok(Self {
            environment_id: value.environment_id.parse()?,
            core_id: value.core_id.parse()?,
            terminal_id: value.terminal_id.parse()?,
        })
    }
}

impl From<ChatTerminal> for WireTerminal {
    fn from(value: ChatTerminal) -> Self {
        Self {
            environment_id: value.environment_id.into_inner(),
            core_id: value.core_id.into_inner(),
            terminal_id: value.terminal_id.into_inner(),
        }
    }
}

impl From<CallerContext> for caller::GetCallerContextResponse {
    fn from(value: CallerContext) -> Self {
        Self {
            environment_id: value
                .environment_id
                .map_or_else(String::new, EnvironmentId::into_inner),
            account_id: value.account_id.map(AccountId::into_inner),
            service_origin: value.service_origin,
            terminal: value.terminal.map(Into::into),
            conversation: value.conversation.map(Into::into),
        }
    }
}

impl From<CallerConversation> for caller::CallerConversation {
    fn from(value: CallerConversation) -> Self {
        Self {
            agent: value.agent,
            id: value.id.into_inner(),
        }
    }
}

impl From<Kind> for wire::chat_row::Kind {
    fn from(value: Kind) -> Self {
        match value {
            Kind::You(you) => Self::You(you.into()),
            Kind::Reply(reply) => Self::Reply(reply.into()),
            Kind::Steps(steps) => Self::Steps(steps.into()),
            Kind::Agent(agent) => Self::Agent(agent.into()),
            Kind::Notice(notice) => Self::Notice(notice.into()),
        }
    }
}

impl From<StatusPhase> for wire::chat_status::Phase {
    fn from(value: StatusPhase) -> Self {
        match value {
            StatusPhase::NotStarted(start) => Self::NotStarted(start.into()),
            StatusPhase::Idle(idle) => Self::Idle(idle.into()),
            StatusPhase::Working(working) => Self::Working(working.into()),
            StatusPhase::Asking(request) => Self::Asking(wire::ChatAsking {
                request: Some(request.into()),
            }),
            StatusPhase::Panel(panel) => Self::Panel(panel.into()),
            StatusPhase::Unavailable(unavailable) => Self::Unavailable(unavailable.into()),
        }
    }
}

impl From<wire::chat_service_press_request::Input> for Input {
    fn from(value: wire::chat_service_press_request::Input) -> Self {
        match value {
            wire::chat_service_press_request::Input::Key(key) => Self::Key(key),
            wire::chat_service_press_request::Input::Text(text) => Self::Text(text),
        }
    }
}

impl TryFrom<wire::ChatQuestionAnswer> for ChatQuestionAnswer {
    type Error = sigo_types::id::IdError;

    fn try_from(value: wire::ChatQuestionAnswer) -> Result<Self, Self::Error> {
        Ok(Self {
            question_id: value.question_id.parse()?,
            option_ids: value
                .option_ids
                .into_iter()
                .map(TryInto::try_into)
                .collect::<Result<_, _>>()?,
            text: value.text,
        })
    }
}

impl From<crate::updates::Update> for wire::chat_service_watch_response::Update {
    fn from(value: crate::updates::Update) -> Self {
        match value {
            crate::updates::Update::Full(full) => Self::Full(full.into()),
            crate::updates::Update::Changed(changed) => Self::Changed(changed.into()),
        }
    }
}

/// Apply the same wire budget to pages even when a row has nested details.
pub(crate) fn row_bytes(row: &ChatRow) -> usize {
    wire::ChatRow::from(row.clone()).encoded_len()
}
