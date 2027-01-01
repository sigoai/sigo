//! One typed request and result per synchronous palette query.

use crate::binding_id::{JsId, OptionalJsId};
use crate::bindings::labels::AgentLabel;
use crate::bindings::shortcuts::snapshot::QuickSwitchPhase;
use crate::{InboxTargetVm, ShellError};
use nsh_core::prelude::{JsObject, PropEnum};
use sigo_shell_client::{
    PaletteCommandInput, PaletteHint, PaletteHintAction, PaletteInsidePaneInput, PaletteInsideTabInput, PaletteQueryRequest,
    PaletteQueryResult, PaletteScope, PaletteTextSpan,
};
use sigo_types::id::{CoreId, EnvironmentId, PaletteItemId, PaneId, SpaceId, TabId, TerminalId};

#[derive(Debug, JsObject)]
#[prop(tag = "kind", exact)]
pub(crate) enum PaletteScopeInput {
    Spaces,
    Commands,
    InsideSpace { space_id: JsId<SpaceId> },
}

#[derive(Debug, PropEnum)]
pub(crate) enum PaletteCommandKind {
    Command,
    #[prop(rename = "settings-page")]
    SettingsPage,
}

#[derive(Debug, JsObject)]
#[prop(exact)]
pub(crate) struct PaletteCommandEntry {
    id: JsId<PaletteItemId>,
    kind: PaletteCommandKind,
    title: String,
    subtitle: String,
    search_terms: Vec<String>,
    shortcut: Option<String>,
    unavailable_reason: Option<String>,
    target_id: JsId<PaletteItemId>,
}

#[derive(Debug, JsObject)]
#[prop(exact)]
pub(crate) struct PalettePaneEntry {
    terminal_id: JsId<TerminalId>,
    pane_id: Option<JsId<PaneId>>,
    title: String,
    subtitle: String,
    agent_state: Option<AgentLabel>,
    program_key: Option<String>,
    is_agent: bool,
}

#[derive(Debug, JsObject)]
#[prop(exact)]
pub(crate) struct PaletteTabEntry {
    tab_id: JsId<TabId>,
    name: String,
    shortcut: Option<String>,
    available: bool,
    panes: Vec<PalettePaneEntry>,
}

#[derive(Debug, JsObject)]
#[prop(exact)]
pub struct PaletteQuery {
    query: String,
    scope_stack: Vec<PaletteScopeInput>,
    active_space_id: Option<JsId<SpaceId>>,
    active_environment_id: Option<JsId<EnvironmentId>>,
    active_core_id: Option<JsId<CoreId>>,
    range_environment_id: Option<JsId<EnvironmentId>>,
    quick_switch_phase: QuickSwitchPhase,
    actions_open: bool,
    selected_id: Option<JsId<PaletteItemId>>,
    recent_ids: Vec<JsId<PaletteItemId>>,
    current_ids: Vec<JsId<PaletteItemId>>,
    favorite_ids: Vec<JsId<PaletteItemId>>,
    commands: Vec<PaletteCommandEntry>,
    inside_tabs: Vec<PaletteTabEntry>,
}

impl From<PaletteQuery> for PaletteQueryRequest {
    fn from(request: PaletteQuery) -> Self {
        Self {
            query: request.query,
            scope_stack: request
                .scope_stack
                .into_iter()
                .map(|scope| match scope {
                    PaletteScopeInput::Spaces => PaletteScope::Spaces,
                    PaletteScopeInput::Commands => PaletteScope::Commands,
                    PaletteScopeInput::InsideSpace { space_id } => PaletteScope::InsideSpace {
                        space_id: space_id.into_inner(),
                    },
                })
                .collect(),
            active_space_id: request.active_space_id.map(JsId::into_inner),
            active_environment_id: request.active_environment_id.map(JsId::into_inner),
            active_core_id: request.active_core_id.map(JsId::into_inner),
            range_environment_id: request.range_environment_id.map(JsId::into_inner),
            quick_switch_phase: request.quick_switch_phase.js_name().to_owned(),
            actions_open: request.actions_open,
            selected_id: request.selected_id.map(JsId::into_inner),
            recent_ids: request
                .recent_ids
                .into_iter()
                .map(JsId::into_inner)
                .collect(),
            current_ids: request
                .current_ids
                .into_iter()
                .map(JsId::into_inner)
                .collect(),
            favorite_ids: request
                .favorite_ids
                .into_iter()
                .map(JsId::into_inner)
                .collect(),
            commands: request
                .commands
                .into_iter()
                .map(|entry| PaletteCommandInput {
                    id: entry.id.into_inner(),
                    kind: entry.kind.js_name().to_owned(),
                    title: entry.title,
                    subtitle: entry.subtitle,
                    search_terms: entry.search_terms,
                    shortcut: entry.shortcut,
                    unavailable_reason: entry.unavailable_reason,
                    target_id: entry.target_id.into_inner().into(),
                })
                .collect(),
            inside_tabs: request
                .inside_tabs
                .into_iter()
                .map(|tab| PaletteInsideTabInput {
                    tab_id: tab.tab_id.into_inner(),
                    name: tab.name,
                    shortcut: tab.shortcut,
                    available: tab.available,
                    panes: tab
                        .panes
                        .into_iter()
                        .map(|pane| PaletteInsidePaneInput {
                            terminal_id: pane.terminal_id.into_inner(),
                            pane_id: pane.pane_id.map(JsId::into_inner),
                            title: pane.title,
                            subtitle: pane.subtitle,
                            agent_state: pane.agent_state.map(|state| state.js_name().to_owned()),
                            program_key: pane.program_key,
                            is_agent: pane.is_agent,
                        })
                        .collect(),
                })
                .collect(),
        }
    }
}

#[derive(Debug, PropEnum)]
pub(crate) enum PaletteKind {
    Space,
    Tab,
    Terminal,
    Computer,
    Inbox,
    Bot,
    #[prop(rename = "bot-conversation")]
    BotConversation,
    Workspace,
    Task,
    Project,
    Document,
    Explainer,
    Label,
    Command,
    #[prop(rename = "settings-page")]
    SettingsPage,
    #[prop(rename = "search-all")]
    SearchAll,
}
impl TryFrom<&str> for PaletteKind {
    type Error = ShellError;
    fn try_from(value: &str) -> Result<Self, ShellError> {
        match value {
            "space" => Ok(Self::Space),
            "tab" => Ok(Self::Tab),
            "terminal" => Ok(Self::Terminal),
            "computer" => Ok(Self::Computer),
            "inbox" => Ok(Self::Inbox),
            "bot" => Ok(Self::Bot),
            "bot-conversation" => Ok(Self::BotConversation),
            "workspace" => Ok(Self::Workspace),
            "task" => Ok(Self::Task),
            "project" => Ok(Self::Project),
            "document" => Ok(Self::Document),
            "explainer" => Ok(Self::Explainer),
            "label" => Ok(Self::Label),
            "command" => Ok(Self::Command),
            "settings-page" => Ok(Self::SettingsPage),
            "search-all" => Ok(Self::SearchAll),
            _ => Err(ShellError::InvalidIntent(
                "Refresh the palette and try again.".into(),
            )),
        }
    }
}

#[derive(Debug, PropEnum)]
pub(crate) enum PaletteLeadKind {
    Space,
    Program,
    Bot,
    Icon,
    Page,
    #[prop(rename = "label-dot")]
    LabelDot,
}
impl TryFrom<&str> for PaletteLeadKind {
    type Error = ShellError;
    fn try_from(value: &str) -> Result<Self, ShellError> {
        match value {
            "space" => Ok(Self::Space),
            "program" => Ok(Self::Program),
            "bot" => Ok(Self::Bot),
            "icon" => Ok(Self::Icon),
            "page" => Ok(Self::Page),
            "label-dot" => Ok(Self::LabelDot),
            _ => Err(ShellError::InvalidIntent(
                "Refresh the palette and try again.".into(),
            )),
        }
    }
}

#[derive(Debug, PropEnum)]
pub(crate) enum PaletteDot {
    Attention,
    Active,
    Done,
    Error,
}
impl TryFrom<&str> for PaletteDot {
    type Error = ShellError;
    fn try_from(value: &str) -> Result<Self, ShellError> {
        match value {
            "attention" => Ok(Self::Attention),
            "active" => Ok(Self::Active),
            "done" => Ok(Self::Done),
            "error" => Ok(Self::Error),
            _ => Err(ShellError::InvalidIntent(
                "Refresh the palette and try again.".into(),
            )),
        }
    }
}

#[derive(Debug, JsObject)]
pub(crate) struct PaletteChip {
    key: String,
    label: String,
    aria: String,
}

#[derive(Debug, JsObject)]
pub(crate) struct PaletteHighlight {
    pre: String,
    hit: String,
    post: String,
}

impl From<PaletteTextSpan> for PaletteHighlight {
    fn from(span: PaletteTextSpan) -> Self {
        Self {
            pre: span.pre,
            hit: span.hit,
            post: span.post,
        }
    }
}

#[derive(Debug, JsObject)]
pub(crate) struct PaletteLead {
    kind: PaletteLeadKind,
    value: String,
    tone: u32,
}

#[derive(Debug, JsObject)]
pub(crate) struct PaletteRow {
    id: JsId<PaletteItemId>,
    item_kind: PaletteKind,
    kind_label: String,
    lead: PaletteLead,
    title: PaletteHighlight,
    full_title: String,
    meta_match: Option<PaletteHighlight>,
    meta: String,
    open_count_label: Option<String>,
    status_dot: Option<PaletteDot>,
    kbd: Option<String>,
    disabled: bool,
    current: bool,
    enterable: bool,
    target_id: String,
    target_route: String,
    inbox_target: Option<InboxTargetVm>,
    pane_id: Option<JsId<PaneId>>,
    copy_id: Option<String>,
    environment_id: OptionalJsId<EnvironmentId>,
    core_id: Option<JsId<CoreId>>,
    space_id: Option<JsId<SpaceId>>,
    space_name: Option<String>,
}

#[derive(Debug, PropEnum)]
pub(crate) enum PaletteFootAction {
    Choose,
    Actions,
}

#[derive(Debug, JsObject)]
pub(crate) struct PaletteFootHint {
    label: String,
    keys: Vec<String>,
    action: Option<PaletteFootAction>,
}

impl From<PaletteHint> for PaletteFootHint {
    fn from(hint: PaletteHint) -> Self {
        Self {
            label: hint.label,
            keys: hint.keys,
            action: hint.action.map(|action| match action {
                PaletteHintAction::Choose => PaletteFootAction::Choose,
                PaletteHintAction::Actions => PaletteFootAction::Actions,
            }),
        }
    }
}

#[derive(Debug, JsObject)]
pub(crate) struct PaletteGroup {
    id: String,
    label: String,
    rows: Vec<PaletteRow>,
}

#[derive(Debug, JsObject)]
pub struct PaletteResult {
    placeholder: String,
    list_label: String,
    chips: Vec<PaletteChip>,
    groups: Vec<PaletteGroup>,
    default_selected_id: OptionalJsId<PaletteItemId>,
    hints: Vec<PaletteFootHint>,
}

impl TryFrom<PaletteQueryResult> for PaletteResult {
    type Error = ShellError;

    fn try_from(result: PaletteQueryResult) -> Result<Self, Self::Error> {
        let mut groups = Vec::with_capacity(result.groups.len());
        for group in result.groups {
            let mut rows = Vec::with_capacity(group.rows.len());
            for row in group.rows {
                rows.push(PaletteRow {
                    id: row.id.into(),
                    item_kind: row.item_kind.as_str().try_into()?,
                    kind_label: row.kind_label,
                    lead: PaletteLead {
                        kind: row.lead.kind.as_str().try_into()?,
                        value: row.lead.value,
                        tone: row.lead.tone,
                    },
                    title: row.title.into(),
                    full_title: row.full_title,
                    meta_match: row.meta_match.map(Into::into),
                    meta: row.meta,
                    open_count_label: row.open_count_label,
                    status_dot: row
                        .status_dot
                        .as_deref()
                        .map(PaletteDot::try_from)
                        .transpose()?,
                    kbd: row.kbd,
                    disabled: row.disabled,
                    current: row.current,
                    enterable: row.enterable,
                    target_id: row.target_id.as_str().to_owned(),
                    target_route: row.target_route,
                    inbox_target: row.inbox_target.map(Into::into),
                    pane_id: row.pane_id.map(Into::into),
                    copy_id: row.copy_text,
                    environment_id: row.environment_id.into(),
                    core_id: row.core_id.map(Into::into),
                    space_id: row.space_id.map(Into::into),
                    space_name: row.space_name,
                });
            }
            groups.push(PaletteGroup {
                id: group.id.into_string(),
                label: group.label,
                rows,
            });
        }
        Ok(Self {
            placeholder: result.placeholder,
            list_label: result.list_label,
            chips: result
                .chips
                .into_iter()
                .map(|chip| PaletteChip {
                    key: chip.key,
                    label: chip.label,
                    aria: chip.aria,
                })
                .collect(),
            groups,
            default_selected_id: result.default_selected_id.into(),
            hints: result.hints.into_iter().map(Into::into).collect(),
        })
    }
}
