//! Cross-type Command palette search, ranking, partitioning, and scoping engine (`SIGO-1109`).
//!
//! Pure Rust with zero `nsh` dependencies so sorting, grouping, highlight span extraction, and
//! scope projection are deterministic and unit-tested in `sigo-shell-client`.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::slices::{
    InboxTarget, PaletteBotItem, PaletteComputerItem, PaletteInboxItem, PaletteIndexSlice,
    PaletteSpaceItem, PaletteTerminalItem, PaletteWebResultItem, PaletteWorkspaceItem,
};

/// One scope frame on the palette scope stack.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PaletteScope {
    /// Spaces-only scope (`⌘P`).
    Spaces,
    /// Commands-and-settings scope (`⇧⌘P`).
    Commands,
    /// Drilled inside a specific Space (`Tab` on a Space row).
    InsideSpace {
        #[serde(rename = "spaceId")]
        space_id: String,
    },
}

/// Command or native Settings entry supplied from `@sigo/commands` / `@sigo/keymap`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteCommandInput {
    pub id: String,
    /// `"command"` | `"settings-page"`.
    pub kind: String,
    pub title: String,
    pub subtitle: String,
    #[serde(default)]
    pub search_terms: Vec<String>,
    #[serde(default)]
    pub shortcut: Option<String>,
    /// What the entry needs before it can run. `None` when it can run now.
    #[serde(default)]
    pub unavailable_reason: Option<String>,
    /// Target command ID or settings page ID.
    pub target_id: String,
}

/// One pane inside a Space tab for `inside:<spaceId>` drill-in.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteInsidePaneInput {
    pub terminal_id: String,
    pub pane_id: Option<String>,
    pub title: String,
    pub subtitle: String,
    pub agent_state: Option<String>,
    pub program_key: Option<String>,
    pub is_agent: bool,
}

/// One tab inside a Space for `inside:<spaceId>` drill-in (`Tab 1 · main`, `Tab 2 · web`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteInsideTabInput {
    pub tab_id: String,
    pub name: String,
    pub shortcut: Option<String>,
    pub available: bool,
    #[serde(default)]
    pub panes: Vec<PaletteInsidePaneInput>,
}

/// Query request executed against the Rust palette index.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteQueryRequest {
    #[serde(default)]
    pub query: String,
    #[serde(default)]
    pub scope_stack: Vec<PaletteScope>,
    #[serde(default)]
    pub active_space_id: Option<String>,
    #[serde(default)]
    pub active_environment_id: Option<String>,
    #[serde(default)]
    pub active_core_id: Option<String>,
    #[serde(default)]
    pub quick_switch_phase: String,
    #[serde(default)]
    pub actions_open: bool,
    #[serde(default)]
    pub selected_id: Option<String>,
    #[serde(default)]
    pub recent_ids: Vec<String>,
    /// Rows of the items the user looks at now. Going to one of them goes nowhere (ADR-0065).
    #[serde(default)]
    pub current_ids: Vec<String>,
    #[serde(default)]
    pub favorite_ids: Vec<String>,
    #[serde(default)]
    pub commands: Vec<PaletteCommandInput>,
    #[serde(default)]
    pub inside_tabs: Vec<PaletteInsideTabInput>,
}

/// Scope pill displayed inside the 60px search bar.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteScopeChip {
    pub key: String,
    pub label: String,
    pub aria: String,
}

/// Leading visual descriptor for a 40px palette row.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteRowLead {
    /// `"tile"` | `"icon"` | `"page"` | `"label-dot"`.
    pub kind: String,
    /// Single uppercase letter (`tile`), vector icon name (`icon`), or label color key (`label-dot`).
    pub value: String,
    /// Deterministic tile tone `1..=4` when `kind == "tile"`.
    pub tone: u8,
}

/// Highlighted text split (`pre`, matched `hit`, `post`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteTextSpan {
    pub pre: String,
    pub hit: String,
    pub post: String,
}

/// One projected 40px row inside a palette section.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteResultRow {
    pub id: String,
    /// Canonical item kind: `"space"`, `"tab"`, `"terminal"`, `"computer"`, `"inbox"`, `"bot"`,
    /// `"bot-conversation"`, `"workspace"`, `"task"`, `"project"`, `"document"`, `"explainer"`, `"label"`, `"command"`,
    /// `"settings-page"`.
    pub item_kind: String,
    /// Right-aligned kind label (empty in single-kind scopes such as `spaces` or `commands`).
    pub kind_label: String,
    pub lead: PaletteRowLead,
    pub title: PaletteTextSpan,
    pub full_title: String,
    pub meta_match: Option<PaletteTextSpan>,
    pub meta: String,
    pub open_count_label: Option<String>,
    /// `"attention"` | `"active"` | `"done"` | `"error"` | `None`.
    pub status_dot: Option<String>,
    pub kbd: Option<String>,
    pub disabled: bool,
    pub current: bool,
    pub enterable: bool,
    pub target_id: String,
    pub target_route: String,
    /// What an `"inbox"` row opens. `None` on every other kind.
    pub inbox_target: Option<InboxTarget>,
    /// Pane that shows the terminal in the layout of its computer. `None` when no pane does, and
    /// on every row that is not a terminal.
    pub pane_id: Option<String>,
    /// What `Copy terminal ID` copies: `<machine>/<id>` for a terminal of a Remote machine
    /// (Decision 0144). `None` on every row that is not a terminal.
    pub copy_id: Option<String>,
    pub environment_id: String,
    /// The core of a Space row or of a terminal in the index. `None` on every other row; a terminal
    /// listed from the layout in front is on that core.
    pub core_id: Option<String>,
    pub space_id: Option<String>,
    pub space_name: Option<String>,
}

/// One labeled group of palette rows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteResultGroup {
    pub id: String,
    pub label: String,
    pub rows: Vec<PaletteResultRow>,
}

/// Complete projected view for `DeskPalette`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaletteQueryResult {
    pub placeholder: String,
    pub list_label: String,
    pub chips: Vec<PaletteScopeChip>,
    pub groups: Vec<PaletteResultGroup>,
    pub default_selected_id: String,
    pub hints_left: Vec<String>,
    pub hints_right: Vec<String>,
}

#[derive(Debug, Clone)]
struct Candidate {
    row: PaletteResultRow,
    search_fields: Vec<String>,
    pane_name: Option<String>,
    kind_rank: u8,
    is_needs_you: bool,
    is_web_section: bool,
    web_section_label: Option<&'static str>,
}

/// Deterministic 1..=4 tile tone from an item key.
#[must_use]
#[expect(clippy::cast_possible_truncation, reason = "hash % 4 + 1 is in 1..=4")]
pub fn tile_tone_for_key(key: &str) -> u8 {
    let mut hash: u32 = 2_166_136_261;
    for byte in key.as_bytes() {
        hash ^= u32::from(*byte);
        hash = hash.wrapping_mul(16_777_619);
    }
    ((hash % 4) + 1) as u8
}

/// First uppercase ASCII/Unicode character for a 22x22 letter tile.
#[must_use]
pub fn tile_initial(name: &str) -> String {
    name.trim()
        .chars()
        .find(|ch| ch.is_alphanumeric())
        .map_or_else(|| String::from("S"), |ch| ch.to_uppercase().to_string())
}

/// Splits `text` around the first case-insensitive occurrence of `needle`, returning `None` if
/// `needle` is empty or not found.
#[must_use]
pub fn split_highlight(text: &str, needle: &str) -> Option<PaletteTextSpan> {
    let trimmed = needle.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lower_text = text.to_lowercase();
    let lower_needle = trimmed.to_lowercase();
    let byte_start = lower_text.find(&lower_needle)?;
    let byte_end = byte_start + lower_needle.len();
    // Guard against Unicode case-folding length shifts.
    if !text.is_char_boundary(byte_start) || !text.is_char_boundary(byte_end) {
        return None;
    }
    Some(PaletteTextSpan {
        pre: text[..byte_start].to_string(),
        hit: text[byte_start..byte_end].to_string(),
        post: text[byte_end..].to_string(),
    })
}

fn plain_span(text: &str) -> PaletteTextSpan {
    PaletteTextSpan {
        pre: text.to_owned(),
        hit: String::new(),
        post: String::new(),
    }
}

fn status_dot_for_agent_state(state: Option<&str>) -> Option<String> {
    match state {
        Some("Needs you" | "Error") => Some(String::from("attention")),
        Some("In progress") => Some(String::from("active")),
        Some("Done") => Some(String::from("done")),
        _ => None,
    }
}

fn is_word_boundary_match(text_lower: &str, idx: usize) -> bool {
    if idx == 0 {
        return true;
    }
    text_lower[..idx]
        .chars()
        .next_back()
        .is_some_and(|ch| !ch.is_alphanumeric())
}

/// Scores a candidate against a lowercased query. Returns `None` when the query does not match.
fn score_candidate(
    cand: &Candidate,
    query: &str,
    query_lower: &str,
    recent_rank: Option<usize>,
) -> Option<(u16, Option<PaletteTextSpan>, Option<PaletteTextSpan>)> {
    let title_lower = cand.row.full_title.to_lowercase();
    let mut best_tier: Option<u16> = None;
    let mut title_span: Option<PaletteTextSpan> = None;
    let mut meta_span: Option<PaletteTextSpan> = None;

    if title_lower == query_lower {
        best_tier = Some(500);
        title_span = split_highlight(&cand.row.full_title, query);
    } else if title_lower.starts_with(query_lower) {
        best_tier = Some(420);
        title_span = split_highlight(&cand.row.full_title, query);
    } else if let Some(idx) = title_lower.find(query_lower) {
        let tier = if is_word_boundary_match(&title_lower, idx) {
            360
        } else {
            300
        };
        best_tier = Some(tier);
        title_span = split_highlight(&cand.row.full_title, query);
    }

    if let Some(pane_name) = &cand.pane_name
        && let Some(span) = split_highlight(pane_name, query)
    {
        meta_span = Some(span);
        if best_tier.is_none() {
            best_tier = Some(280);
        }
    }

    if best_tier.is_none() {
        for field in &cand.search_fields {
            if field.to_lowercase().contains(query_lower) {
                best_tier = Some(200);
                if meta_span.is_none() && cand.row.meta.to_lowercase().contains(query_lower) {
                    meta_span = split_highlight(&cand.row.meta, query);
                }
                break;
            }
        }
    }

    let tier = best_tier?;
    let kind_bonus = u16::from(20u8.saturating_sub(cand.kind_rank));
    let recent_bonus = recent_rank.map_or(0, |idx| {
        30u16.saturating_sub(u16::try_from(idx).unwrap_or(u16::MAX))
    });
    Some((tier + kind_bonus + recent_bonus, title_span, meta_span))
}

fn canonical_space_subtitle(space: &PaletteSpaceItem) -> String {
    let mut parts: Vec<&str> = Vec::new();
    if !space.computer_name.is_empty() {
        parts.push(&space.computer_name);
    }
    if let Some(machine) = &space.machine_name {
        parts.push(machine);
    }
    if let Some(branch) = &space.branch
        && !branch.is_empty()
    {
        parts.push(branch);
    } else if !space.folder.is_empty() {
        parts.push(&space.folder);
    }
    if parts.is_empty() {
        String::from("This computer")
    } else {
        parts.join(" · ")
    }
}

/// Environment, core and ID. Two cores can use one Space ID.
type SpaceKey<'a> = (&'a str, &'a str, &'a str);

fn space_key(space: &PaletteSpaceItem) -> SpaceKey<'_> {
    (&space.environment_id, &space.core_id, &space.space_id)
}

fn space_candidate(
    space: &PaletteSpaceItem,
    request: &PaletteQueryRequest,
    status_dot: Option<String>,
    computer_offline: bool,
) -> Candidate {
    let display_name = if space.display_name.trim().is_empty() {
        String::from("Space")
    } else {
        space.display_name.clone()
    };
    let is_current = request.active_space_id.as_ref() == Some(&space.space_id)
        && request.active_core_id.as_ref() == Some(&space.core_id)
        && request.active_environment_id.as_ref() == Some(&space.environment_id);
    let mut meta = canonical_space_subtitle(space);
    if computer_offline {
        meta = if space.computer_name.is_empty() {
            String::from("Offline")
        } else {
            format!("{} · Offline", space.computer_name)
        };
    }
    let mut search_fields = vec![
        space.computer_name.clone(),
        space.folder.clone(),
        space.space_id.clone(),
    ];
    search_fields.extend(space.branch.clone());
    search_fields.extend(space.machine_name.clone());
    let id = format!(
        "space:{}:{}:{}",
        space.environment_id, space.core_id, space.space_id
    );
    Candidate {
        row: PaletteResultRow {
            id,
            item_kind: String::from("space"),
            kind_label: String::from("Space"),
            lead: PaletteRowLead {
                kind: String::from("tile"),
                value: tile_initial(&display_name),
                tone: tile_tone_for_key(&space.space_id),
            },
            title: plain_span(&display_name),
            full_title: display_name.clone(),
            meta_match: None,
            meta,
            open_count_label: None,
            status_dot,
            kbd: None,
            disabled: false,
            current: is_current,
            enterable: true,
            target_id: space.space_id.clone(),
            target_route: String::new(),
            inbox_target: None,
            pane_id: None,
            copy_id: None,
            environment_id: space.environment_id.clone(),
            core_id: Some(space.core_id.clone()),
            space_id: Some(space.space_id.clone()),
            space_name: Some(display_name),
        },
        search_fields,
        pane_name: None,
        kind_rank: 1,
        is_needs_you: false,
        is_web_section: false,
        web_section_label: None,
    }
}

/// Two cores can use one terminal ID, so a row ID has all of the key.
fn terminal_row_id(environment_id: &str, core_id: &str, terminal_id: &str) -> String {
    format!("terminal:{environment_id}:{core_id}:{terminal_id}")
}

fn terminal_copy_id(terminal: &PaletteTerminalItem) -> String {
    match terminal.machine_name.as_deref().map(str::trim) {
        Some(machine) if terminal.is_remote_machine && !machine.is_empty() => {
            format!("{machine}/{}", terminal.terminal_id)
        }
        _ => terminal.terminal_id.clone(),
    }
}

fn terminal_candidate(terminal: &PaletteTerminalItem) -> Candidate {
    let title = if !terminal.title.trim().is_empty() {
        terminal.title.clone()
    } else if let Some(program) = &terminal.program_name {
        program.clone()
    } else {
        String::from("Terminal")
    };
    let state = terminal.agent_state.as_deref();
    let status_dot = status_dot_for_agent_state(state);
    let state_meta = match state {
        Some("Needs you") => Some("Waiting for reply"),
        Some("Error") => Some("Error"),
        Some("In progress") => Some("Working"),
        Some("Done") => Some("Done"),
        _ => None,
    };
    let mut meta_parts: Vec<&str> = Vec::new();
    if let Some(sm) = state_meta {
        meta_parts.push(sm);
    }
    if let Some(space_name) = &terminal.space_name
        && !space_name.is_empty()
    {
        meta_parts.push(space_name);
    } else if !terminal.computer_name.is_empty() {
        meta_parts.push(&terminal.computer_name);
    }
    if let Some(machine_name) = &terminal.machine_name
        && terminal.is_remote_machine
        && !machine_name.is_empty()
    {
        meta_parts.push(machine_name);
    }
    let meta = meta_parts.join(" · ");
    let tile_source = terminal
        .space_name
        .as_deref()
        .filter(|s| !s.is_empty())
        .unwrap_or(&title);
    let tile_key = terminal
        .space_id
        .as_deref()
        .unwrap_or(&terminal.terminal_id);
    let mut search_fields = vec![terminal.computer_name.clone()];
    if let Some(space_name) = &terminal.space_name {
        search_fields.push(space_name.clone());
    }
    if let Some(program_name) = &terminal.program_name {
        search_fields.push(program_name.clone());
    }
    if let Some(machine_name) = &terminal.machine_name {
        search_fields.push(machine_name.clone());
    }
    if let Some(st) = state {
        search_fields.push(st.to_owned());
    }
    let id = terminal_row_id(
        &terminal.environment_id,
        &terminal.core_id,
        &terminal.terminal_id,
    );
    Candidate {
        row: PaletteResultRow {
            id,
            item_kind: String::from("terminal"),
            kind_label: String::from("Terminal"),
            lead: PaletteRowLead {
                kind: String::from("tile"),
                value: tile_initial(tile_source),
                tone: tile_tone_for_key(tile_key),
            },
            title: plain_span(&title),
            full_title: title,
            meta_match: None,
            meta,
            open_count_label: None,
            status_dot,
            kbd: None,
            disabled: false,
            current: false,
            enterable: false,
            target_id: terminal.terminal_id.clone(),
            target_route: String::new(),
            inbox_target: None,
            pane_id: terminal.pane_id.clone(),
            copy_id: Some(terminal_copy_id(terminal)),
            environment_id: terminal.environment_id.clone(),
            core_id: Some(terminal.core_id.clone()),
            space_id: terminal.space_id.clone(),
            space_name: terminal.space_name.clone(),
        },
        search_fields,
        pane_name: None,
        kind_rank: 2,
        is_needs_you: matches!(state, Some("Needs you" | "Error")),
        is_web_section: false,
        web_section_label: None,
    }
}

fn computer_candidate(computer: &PaletteComputerItem) -> Candidate {
    let name = if computer.name.trim().is_empty() {
        String::from("Computer")
    } else {
        computer.name.clone()
    };
    let meta = if computer.is_self {
        if computer.online {
            String::from("This computer · Online")
        } else {
            String::from("This computer · Offline")
        }
    } else if computer.online {
        match computer.latency_ms {
            Some(ms) => format!("Online · {ms} ms"),
            None => String::from("Online"),
        }
    } else {
        String::from("Offline")
    };
    let id = format!("computer:{}", computer.environment_id);
    Candidate {
        row: PaletteResultRow {
            id,
            item_kind: String::from("computer"),
            kind_label: String::from("Computer"),
            lead: PaletteRowLead {
                kind: String::from("icon"),
                value: String::from("laptop"),
                tone: 0,
            },
            title: plain_span(&name),
            full_title: name,
            meta_match: None,
            meta,
            open_count_label: None,
            status_dot: if computer.online {
                None
            } else {
                Some(String::from("attention"))
            },
            kbd: None,
            disabled: false,
            current: false,
            enterable: false,
            target_id: computer.environment_id.clone(),
            target_route: String::new(),
            inbox_target: None,
            pane_id: None,
            copy_id: None,
            environment_id: computer.environment_id.clone(),
            core_id: None,
            space_id: None,
            space_name: None,
        },
        search_fields: vec![computer.status.clone()],
        pane_name: None,
        kind_rank: 5,
        is_needs_you: false,
        is_web_section: false,
        web_section_label: None,
    }
}

fn inbox_candidate(entry: &PaletteInboxItem, terminals: &[PaletteTerminalItem]) -> Candidate {
    let title = if !entry.title.trim().is_empty() {
        entry.title.clone()
    } else if !entry.agent.trim().is_empty() {
        entry.agent.clone()
    } else if entry.target.as_terminal().is_some() {
        String::from("Terminal")
    } else {
        String::from("Task")
    };
    let state_label = match entry.state.as_str() {
        "Needs you" => "Waiting for reply",
        other => other,
    };
    let mut meta_parts: Vec<&str> = Vec::new();
    if !state_label.is_empty() {
        meta_parts.push(state_label);
    }
    if !entry.space_name.is_empty() {
        meta_parts.push(&entry.space_name);
    } else if !entry.computer_name.is_empty() {
        meta_parts.push(&entry.computer_name);
    }
    let meta = meta_parts.join(" · ");
    let tile_source = if entry.space_name.is_empty() {
        &title
    } else {
        &entry.space_name
    };
    let (id, target_id, kind_label, tone_key, disabled) = match &entry.target {
        InboxTarget::Terminal(target) => (
            format!(
                "inbox:{}:{}:{}",
                target.environment_id, target.core_id, target.terminal_id
            ),
            target.terminal_id.clone(),
            "Terminal",
            &entry.space_name,
            entry.computer_offline,
        ),
        // The Bot page explains an offline Computer itself, so the row stays usable.
        InboxTarget::BotConversation(target) => (
            format!("inbox:bot:{}:{}", target.bot_id, target.task_id),
            target.task_id.clone(),
            "Bot",
            &target.bot_id,
            false,
        ),
        // Its card explains an offline Computer as well.
        InboxTarget::LocalTask(target) => (
            format!("inbox:task:{}:{}", target.bot_id, target.task_id),
            target.task_id.clone(),
            "Bot",
            &target.bot_id,
            false,
        ),
    };
    let indexed = entry.target.as_terminal().and_then(|target| {
        terminals.iter().find(|terminal| {
            terminal.environment_id == target.environment_id
                && terminal.core_id == target.core_id
                && terminal.terminal_id == target.terminal_id
        })
    });
    Candidate {
        row: PaletteResultRow {
            id,
            item_kind: String::from("inbox"),
            kind_label: String::from(kind_label),
            lead: PaletteRowLead {
                kind: String::from("tile"),
                value: tile_initial(tile_source),
                tone: tile_tone_for_key(tone_key),
            },
            title: plain_span(&title),
            full_title: title,
            meta_match: None,
            meta,
            open_count_label: None,
            status_dot: status_dot_for_agent_state(Some(&entry.state)),
            kbd: None,
            disabled,
            current: false,
            enterable: false,
            target_id,
            target_route: String::new(),
            inbox_target: Some(entry.target.clone()),
            pane_id: indexed.and_then(|terminal| terminal.pane_id.clone()),
            copy_id: entry
                .target
                .as_terminal()
                .map(|target| indexed.map_or_else(|| target.terminal_id.clone(), terminal_copy_id)),
            environment_id: entry.target.environment_id().to_owned(),
            core_id: entry
                .target
                .as_terminal()
                .map(|target| target.core_id.clone()),
            space_id: None,
            space_name: if entry.space_name.is_empty() {
                None
            } else {
                Some(entry.space_name.clone())
            },
        },
        search_fields: vec![
            entry.agent.clone(),
            entry.space_name.clone(),
            entry.computer_name.clone(),
            entry.state.clone(),
        ],
        pane_name: None,
        kind_rank: 3,
        is_needs_you: matches!(entry.state.as_str(), "Needs you" | "Error"),
        is_web_section: false,
        web_section_label: None,
    }
}

fn bot_candidate(bot: &PaletteBotItem) -> Candidate {
    let name = if bot.name.trim().is_empty() {
        String::from("Bot")
    } else {
        bot.name.clone()
    };
    let meta = if bot.status.is_empty() {
        String::from("Bot")
    } else {
        format!("Bot · {}", bot.status)
    };
    let status_dot = match bot.status.as_str() {
        "needs_you" | "Needs you" | "error" => Some(String::from("attention")),
        "active" | "running" | "In progress" => Some(String::from("active")),
        _ => None,
    };
    let id = format!("bot:{}", bot.bot_id);
    Candidate {
        row: PaletteResultRow {
            id,
            item_kind: String::from("bot"),
            kind_label: String::from("Bot"),
            lead: PaletteRowLead {
                kind: String::from("tile"),
                value: tile_initial(&name),
                tone: tile_tone_for_key(&bot.bot_id),
            },
            title: plain_span(&name),
            full_title: name,
            meta_match: None,
            meta,
            open_count_label: None,
            status_dot,
            kbd: None,
            disabled: false,
            current: false,
            enterable: false,
            target_id: bot.bot_id.clone(),
            target_route: bot.route.clone(),
            inbox_target: None,
            pane_id: None,
            copy_id: None,
            environment_id: bot.environment_id.clone(),
            core_id: None,
            space_id: None,
            space_name: None,
        },
        search_fields: vec![String::from("bot"), bot.status.clone()],
        pane_name: None,
        kind_rank: 2,
        is_needs_you: matches!(bot.status.as_str(), "needs_you" | "Needs you"),
        is_web_section: false,
        web_section_label: None,
    }
}

/// The one conversation of a Bot, found by its latest message. It opens the page of the Bot. The
/// Bot row already says that the Bot needs an answer, so this one does not say it again.
fn bot_conversation_candidate(bot: &PaletteBotItem) -> Option<Candidate> {
    let latest = bot.last_message_preview.trim();
    if latest.is_empty() {
        return None;
    }
    let mut candidate = bot_candidate(bot);
    let bot_name = std::mem::replace(&mut candidate.row.full_title, latest.to_owned());
    candidate.row.id = format!("bot-conversation:{}", bot.bot_id);
    candidate.row.item_kind = String::from("bot-conversation");
    candidate.row.kind_label = String::from("Conversation");
    candidate.row.title = plain_span(latest);
    candidate.row.meta.clone_from(&bot_name);
    candidate.row.status_dot = None;
    candidate.search_fields = vec![bot_name];
    candidate.kind_rank = 3;
    candidate.is_needs_you = false;
    Some(candidate)
}

fn workspace_candidate(ws: &PaletteWorkspaceItem) -> Candidate {
    let name = if ws.name.trim().is_empty() {
        String::from("Workspace")
    } else {
        ws.name.clone()
    };
    let meta = if ws.shared {
        String::from("Shared workspace")
    } else {
        String::from("Personal workspace")
    };
    let id = format!("workspace:{}", ws.workspace_id);
    Candidate {
        row: PaletteResultRow {
            id,
            item_kind: String::from("workspace"),
            kind_label: String::from("Workspace"),
            lead: PaletteRowLead {
                kind: String::from("icon"),
                value: String::from("globe"),
                tone: 0,
            },
            title: plain_span(&name),
            full_title: name,
            meta_match: None,
            meta: meta.clone(),
            open_count_label: None,
            status_dot: None,
            kbd: None,
            disabled: false,
            current: false,
            enterable: false,
            target_id: ws.workspace_id.clone(),
            target_route: ws.route.clone(),
            inbox_target: None,
            pane_id: None,
            copy_id: None,
            environment_id: String::new(),
            core_id: None,
            space_id: None,
            space_name: None,
        },
        search_fields: vec![String::from("workspace"), meta],
        pane_name: None,
        kind_rank: 4,
        is_needs_you: false,
        is_web_section: false,
        web_section_label: None,
    }
}

fn web_result_candidate(item: &PaletteWebResultItem) -> Candidate {
    let (item_kind, kind_label, lead, section_label) = match item.kind.as_str() {
        "project" => (
            "project",
            "Project",
            PaletteRowLead {
                kind: String::from("icon"),
                value: String::from("target"),
                tone: 0,
            },
            "Projects",
        ),
        "document" => (
            "document",
            "Document",
            PaletteRowLead {
                kind: String::from("page"),
                value: String::from("file"),
                tone: 0,
            },
            "Documents",
        ),
        "explainer" => (
            "explainer",
            "Explainer",
            PaletteRowLead {
                kind: String::from("page"),
                value: String::from("book-open"),
                tone: 0,
            },
            "Explainers",
        ),
        "label" => (
            "label",
            "Label",
            PaletteRowLead {
                kind: String::from("label-dot"),
                value: String::from("label-blue"),
                tone: 0,
            },
            "Labels",
        ),
        _ => (
            "task",
            "Task",
            PaletteRowLead {
                kind: String::from("icon"),
                value: String::from("check-circle-2"),
                tone: 0,
            },
            "Tasks",
        ),
    };
    let title = if item.title.trim().is_empty() {
        kind_label.to_owned()
    } else {
        item.title.clone()
    };
    let meta = if item.subtitle.is_empty() {
        item.workspace_name.clone()
    } else {
        item.subtitle.clone()
    };
    let id = format!("{item_kind}:{}", item.id);
    Candidate {
        row: PaletteResultRow {
            id,
            item_kind: item_kind.to_owned(),
            kind_label: kind_label.to_owned(),
            lead,
            title: plain_span(&title),
            full_title: title,
            meta_match: None,
            meta,
            open_count_label: None,
            status_dot: None,
            kbd: None,
            disabled: false,
            current: false,
            enterable: false,
            target_id: item.id.clone(),
            target_route: item.route.clone(),
            inbox_target: None,
            pane_id: None,
            copy_id: None,
            environment_id: String::new(),
            core_id: None,
            space_id: None,
            space_name: None,
        },
        search_fields: vec![
            item.subtitle.clone(),
            item.workspace_name.clone(),
            item.kind.clone(),
        ],
        pane_name: None,
        kind_rank: 3,
        is_needs_you: false,
        is_web_section: true,
        web_section_label: Some(section_label),
    }
}

fn command_candidate(cmd: &PaletteCommandInput) -> Candidate {
    let is_settings = cmd.kind == "settings-page";
    let kind_label = if is_settings { "Settings" } else { "Command" };
    let icon_name = if is_settings { "settings" } else { "command" };
    let kbd = cmd
        .shortcut
        .clone()
        .filter(|s| !s.is_empty() && s != "Unbound");
    Candidate {
        row: PaletteResultRow {
            id: cmd.id.clone(),
            item_kind: if is_settings {
                String::from("settings-page")
            } else {
                String::from("command")
            },
            kind_label: kind_label.to_owned(),
            lead: PaletteRowLead {
                kind: String::from("icon"),
                value: icon_name.to_owned(),
                tone: 0,
            },
            title: plain_span(&cmd.title),
            full_title: cmd.title.clone(),
            meta_match: None,
            meta: cmd
                .unavailable_reason
                .clone()
                .unwrap_or_else(|| cmd.subtitle.clone()),
            open_count_label: None,
            status_dot: None,
            kbd,
            disabled: cmd.unavailable_reason.is_some(),
            current: false,
            enterable: false,
            target_id: cmd.target_id.clone(),
            target_route: String::new(),
            inbox_target: None,
            pane_id: None,
            copy_id: None,
            environment_id: String::new(),
            core_id: None,
            space_id: None,
            space_name: None,
        },
        search_fields: cmd.search_terms.clone(),
        pane_name: None,
        kind_rank: if is_settings { 7 } else { 6 },
        is_needs_you: false,
        is_web_section: false,
        web_section_label: None,
    }
}

fn build_chips(scope_stack: &[PaletteScope], index: &PaletteIndexSlice) -> Vec<PaletteScopeChip> {
    scope_stack
        .iter()
        .enumerate()
        .map(|(idx, scope)| match scope {
            PaletteScope::Spaces => PaletteScopeChip {
                key: format!("spaces-{idx}"),
                label: String::from("Spaces"),
                aria: String::from("Remove Spaces scope"),
            },
            PaletteScope::Commands => PaletteScopeChip {
                key: format!("commands-{idx}"),
                label: String::from("Commands"),
                aria: String::from("Remove Commands scope"),
            },
            PaletteScope::InsideSpace { space_id } => {
                let name = index
                    .spaces
                    .iter()
                    .find(|s| s.space_id == *space_id)
                    .map(|s| s.display_name.clone())
                    .filter(|n| !n.is_empty())
                    .unwrap_or_else(|| String::from("Space"));
                PaletteScopeChip {
                    key: format!("inside-{space_id}-{idx}"),
                    aria: format!("Leave {name}"),
                    label: name,
                }
            }
        })
        .collect()
}

fn compute_hints(
    request: &PaletteQueryRequest,
    top_scope: Option<&PaletteScope>,
    active_row: Option<&PaletteResultRow>,
    has_results: bool,
) -> (Vec<String>, Vec<String>) {
    if request.actions_open {
        return (
            vec![String::from("↑↓ Select"), String::from("↵ Choose")],
            vec![String::from("esc Back")],
        );
    }

    if request.quick_switch_phase == "switching" {
        return (
            vec![String::from("⌘P Next"), String::from("Release ⌘ Open")],
            vec![String::from("esc Cancel")],
        );
    }

    let trimmed = request.query.trim();
    if !has_results {
        let right = if !trimmed.is_empty() {
            vec![String::from("esc Clear")]
        } else if top_scope.is_some() {
            vec![String::from("⌫ All results")]
        } else {
            vec![String::from("esc Close")]
        };
        return (Vec::new(), right);
    }

    match top_scope {
        Some(PaletteScope::Spaces) => (
            vec![String::from("↑↓ Select"), String::from("↵ Open")],
            vec![if trimmed.is_empty() {
                String::from("⌫ All results")
            } else {
                String::from("esc Clear")
            }],
        ),
        Some(PaletteScope::Commands) => (
            vec![String::from("↑↓ Select"), String::from("↵ Run")],
            vec![if trimmed.is_empty() {
                String::from("⌫ All results")
            } else {
                String::from("esc Clear")
            }],
        ),
        Some(PaletteScope::InsideSpace { .. }) => (
            if active_row.is_some_and(|row| row.item_kind == "terminal") {
                vec![
                    String::from("↑↓ Select"),
                    String::from("↵ Open"),
                    String::from("⌘↵ Open in right pane"),
                ]
            } else {
                vec![String::from("↑↓ Select"), String::from("↵ Open")]
            },
            vec![if trimmed.is_empty() {
                String::from("esc Back")
            } else {
                String::from("esc Clear")
            }],
        ),
        None => {
            let mut left = vec![String::from("↑↓ Select")];
            if let Some(row) = active_row {
                match row.item_kind.as_str() {
                    "label" => left.push(String::from("↵ Open filtered All tasks")),
                    "explainer" => left.push(String::from("↵ Open at match")),
                    "command" => {
                        left.push(String::from("↵ Run"));
                        left.push(String::from("⌘K Actions"));
                    }
                    "terminal" | "inbox" => {
                        left.push(String::from("↵ Open"));
                        let has_terminal = !matches!(
                            row.inbox_target,
                            Some(InboxTarget::BotConversation(_) | InboxTarget::LocalTask(_))
                        );
                        if !trimmed.is_empty() && has_terminal {
                            left.push(String::from("⌘↵ Open in right pane"));
                        }
                        left.push(String::from("⌘K Actions"));
                    }
                    _ => {
                        left.push(String::from("↵ Open"));
                        left.push(String::from("⌘K Actions"));
                    }
                }
            }
            let right = vec![if trimmed.is_empty() {
                String::from("esc Close")
            } else {
                String::from("esc Clear")
            }];
            (left, right)
        }
    }
}

/// Projects the Command palette groups, rows, highlight spans, scope chips, and footer hints
/// from the Rust `PaletteIndexSlice` and query request.
#[must_use]
pub fn query_palette(
    index: &PaletteIndexSlice,
    request: &PaletteQueryRequest,
) -> PaletteQueryResult {
    let chips = build_chips(&request.scope_stack, index);
    let top_scope = request.scope_stack.last();
    let trimmed = request.query.trim();
    let query_lower = trimmed.to_lowercase();

    let recent_map: HashMap<&str, usize> = request
        .recent_ids
        .iter()
        .enumerate()
        .map(|(i, id)| (id.as_str(), i))
        .collect();
    let favorite_set: HashSet<&str> = request.favorite_ids.iter().map(String::as_str).collect();
    let offline_envs: HashSet<&str> = index
        .computers
        .iter()
        .filter(|c| !c.online)
        .map(|c| c.environment_id.as_str())
        .collect();

    // Compute highest-priority status dot per Space from indexed terminals.
    let mut space_dots: HashMap<SpaceKey<'_>, String> = HashMap::new();
    for term in &index.terminals {
        if let Some(space_id) = term.space_id.as_deref()
            && let Some(dot) = status_dot_for_agent_state(term.agent_state.as_deref())
        {
            let key = (
                term.environment_id.as_str(),
                term.core_id.as_str(),
                space_id,
            );
            let replace = match space_dots.get(&key).map(String::as_str) {
                None => true,
                Some("done") => dot == "active" || dot == "attention",
                Some("active") => dot == "attention",
                _ => false,
            };
            if replace {
                space_dots.insert(key, dot);
            }
        }
    }

    let (placeholder, list_label, groups) = match top_scope {
        Some(PaletteScope::InsideSpace { space_id }) => {
            let space_name = index
                .spaces
                .iter()
                .find(|s| s.space_id == *space_id)
                .map(|s| s.display_name.clone())
                .filter(|n| !n.is_empty())
                .unwrap_or_else(|| String::from("Space"));
            let groups = project_inside_space(index, request, space_id, &space_name, trimmed);
            (
                format!("Search in {space_name}"),
                format!("Tabs and terminals in {space_name}"),
                groups,
            )
        }
        Some(PaletteScope::Spaces) => {
            let groups = project_spaces_scope(
                index,
                request,
                trimmed,
                &query_lower,
                &recent_map,
                &space_dots,
                &offline_envs,
            );
            (
                String::from("Search Spaces"),
                String::from("Spaces"),
                groups,
            )
        }
        Some(PaletteScope::Commands) => {
            let groups = project_commands_scope(request, trimmed, &query_lower, &recent_map);
            (
                String::from("Search Commands"),
                String::from("Commands"),
                groups,
            )
        }
        None => {
            let groups = project_root_scope(
                index,
                request,
                trimmed,
                &query_lower,
                &recent_map,
                &favorite_set,
                &space_dots,
                &offline_envs,
            );
            let label = if trimmed.is_empty() {
                String::from("Recent, Needs you, and Favorites")
            } else {
                String::from("Results")
            };
            (String::from("Search or run a command"), label, groups)
        }
    };

    let flat_rows: Vec<&PaletteResultRow> = groups.iter().flat_map(|g| g.rows.iter()).collect();
    let default_selected_id = if matches!(top_scope, Some(PaletteScope::Spaces)) {
        flat_rows
            .iter()
            .find(|r| !r.current && !r.disabled)
            .or_else(|| flat_rows.first())
            .map(|r| r.id.clone())
            .unwrap_or_default()
    } else if top_scope.is_none() && trimmed.is_empty() {
        // Return goes to the previous place, and does nothing without one (ADR-0065).
        flat_rows
            .iter()
            .filter(|r| !r.disabled && !request.current_ids.contains(&r.id))
            .filter_map(|r| Some((recent_map.get(r.id.as_str())?, r)))
            .min_by_key(|(rank, _)| **rank)
            .map(|(_, r)| r.id.clone())
            .unwrap_or_default()
    } else {
        flat_rows
            .iter()
            .find(|r| !r.disabled)
            .or_else(|| flat_rows.first())
            .map(|r| r.id.clone())
            .unwrap_or_default()
    };

    let active_row = request
        .selected_id
        .as_deref()
        .filter(|id| !id.is_empty())
        .and_then(|id| flat_rows.iter().copied().find(|r| r.id == id))
        .or_else(|| {
            flat_rows
                .iter()
                .copied()
                .find(|r| r.id == default_selected_id)
        });

    let (hints_left, hints_right) =
        compute_hints(request, top_scope, active_row, !flat_rows.is_empty());

    PaletteQueryResult {
        placeholder,
        list_label,
        chips,
        groups,
        default_selected_id,
        hints_left,
        hints_right,
    }
}

fn project_spaces_scope(
    index: &PaletteIndexSlice,
    request: &PaletteQueryRequest,
    trimmed: &str,
    query_lower: &str,
    recent_map: &HashMap<&str, usize>,
    space_dots: &HashMap<SpaceKey<'_>, String>,
    offline_envs: &HashSet<&str>,
) -> Vec<PaletteResultGroup> {
    let mut non_current: Vec<(u16, usize, PaletteResultRow)> = Vec::new();
    let mut current_rows: Vec<(u16, usize, PaletteResultRow)> = Vec::new();

    for (idx, space) in index.spaces.iter().enumerate() {
        let mut cand = space_candidate(
            space,
            request,
            space_dots.get(&space_key(space)).cloned(),
            offline_envs.contains(space.environment_id.as_str()),
        );
        cand.row.kind_label.clear();
        if cand.row.current {
            cand.row.meta = if cand.row.meta.is_empty() {
                String::from("Current")
            } else {
                format!("{} · Current", cand.row.meta)
            };
        }

        let score = if trimmed.is_empty() {
            let recent_bonus = recent_map.get(cand.row.id.as_str()).map_or(0, |r| {
                100u16.saturating_sub(u16::try_from(*r).unwrap_or(u16::MAX))
            });
            Some(recent_bonus)
        } else {
            score_candidate(
                &cand,
                trimmed,
                query_lower,
                recent_map.get(cand.row.id.as_str()).copied(),
            )
            .map(|(s, t_span, m_span)| {
                if let Some(span) = t_span {
                    cand.row.title = span;
                }
                if let Some(span) = m_span {
                    cand.row.meta_match = Some(span);
                }
                s
            })
        };

        if let Some(s) = score {
            if cand.row.current {
                current_rows.push((s, idx, cand.row));
            } else {
                non_current.push((s, idx, cand.row));
            }
        }
    }

    non_current.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    current_rows.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));

    let mut rows: Vec<PaletteResultRow> = non_current.into_iter().map(|(_, _, r)| r).collect();
    rows.extend(current_rows.into_iter().map(|(_, _, r)| r));

    if rows.is_empty() {
        return Vec::new();
    }

    vec![PaletteResultGroup {
        id: String::from("spaces"),
        label: String::from("Spaces"),
        rows,
    }]
}

fn project_commands_scope(
    request: &PaletteQueryRequest,
    trimmed: &str,
    query_lower: &str,
    recent_map: &HashMap<&str, usize>,
) -> Vec<PaletteResultGroup> {
    let mut scored: Vec<(u16, usize, PaletteResultRow)> = Vec::new();
    for (idx, cmd) in request.commands.iter().enumerate() {
        let mut cand = command_candidate(cmd);
        cand.row.kind_label.clear();
        if trimmed.is_empty() {
            let recent_bonus = recent_map.get(cand.row.id.as_str()).map_or(0, |r| {
                100u16.saturating_sub(u16::try_from(*r).unwrap_or(u16::MAX))
            });
            scored.push((recent_bonus, idx, cand.row));
        } else if let Some((s, t_span, m_span)) = score_candidate(
            &cand,
            trimmed,
            query_lower,
            recent_map.get(cand.row.id.as_str()).copied(),
        ) {
            if let Some(span) = t_span {
                cand.row.title = span;
            }
            if let Some(span) = m_span {
                cand.row.meta_match = Some(span);
            }
            scored.push((s, idx, cand.row));
        }
    }
    scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    let rows: Vec<PaletteResultRow> = scored.into_iter().map(|(_, _, r)| r).collect();
    if rows.is_empty() {
        return Vec::new();
    }
    vec![PaletteResultGroup {
        id: String::from("commands"),
        label: String::from("Commands"),
        rows,
    }]
}

fn project_inside_space(
    index: &PaletteIndexSlice,
    request: &PaletteQueryRequest,
    space_id: &str,
    space_name: &str,
    trimmed: &str,
) -> Vec<PaletteResultGroup> {
    let query_lower = trimmed.to_lowercase();
    let tile_letter = tile_initial(space_name);
    let tone = tile_tone_for_key(space_id);
    let mut groups: Vec<PaletteResultGroup> = Vec::new();

    if !request.inside_tabs.is_empty() {
        for (tab_idx, tab) in request.inside_tabs.iter().enumerate() {
            let mut rows: Vec<PaletteResultRow> = Vec::new();
            let tab_kbd = tab.shortcut.clone().or_else(|| {
                if tab_idx < 9 {
                    Some(format!("⌘{}", tab_idx + 1))
                } else {
                    None
                }
            });

            if tab.panes.is_empty() {
                let title = if tab.name.trim().is_empty() {
                    format!("Tab {}", tab_idx + 1)
                } else {
                    tab.name.clone()
                };
                if trimmed.is_empty() || title.to_lowercase().contains(&query_lower) {
                    let span =
                        split_highlight(&title, trimmed).unwrap_or_else(|| plain_span(&title));
                    rows.push(PaletteResultRow {
                        id: format!("tab:{}", tab.tab_id),
                        item_kind: String::from("tab"),
                        kind_label: String::new(),
                        lead: PaletteRowLead {
                            kind: String::from("tile"),
                            value: tile_letter.clone(),
                            tone,
                        },
                        title: span,
                        full_title: title,
                        meta_match: None,
                        meta: String::new(),
                        open_count_label: None,
                        status_dot: None,
                        kbd: tab_kbd,
                        disabled: !tab.available,
                        current: false,
                        enterable: false,
                        target_id: tab.tab_id.clone(),
                        target_route: String::new(),
                        inbox_target: None,
                        pane_id: None,
                        copy_id: None,
                        environment_id: request.active_environment_id.clone().unwrap_or_default(),
                        core_id: request.active_core_id.clone(),
                        space_id: Some(space_id.to_owned()),
                        space_name: Some(space_name.to_owned()),
                    });
                }
            } else {
                for (pane_idx, pane) in tab.panes.iter().enumerate() {
                    let title = if pane.title.trim().is_empty() {
                        String::from("Terminal")
                    } else {
                        pane.title.clone()
                    };
                    let matches = trimmed.is_empty()
                        || title.to_lowercase().contains(&query_lower)
                        || pane.subtitle.to_lowercase().contains(&query_lower)
                        || tab.name.to_lowercase().contains(&query_lower);
                    if !matches {
                        continue;
                    }
                    let span =
                        split_highlight(&title, trimmed).unwrap_or_else(|| plain_span(&title));
                    rows.push(PaletteResultRow {
                        id: terminal_row_id(
                            request.active_environment_id.as_deref().unwrap_or_default(),
                            request.active_core_id.as_deref().unwrap_or_default(),
                            &pane.terminal_id,
                        ),
                        item_kind: String::from("terminal"),
                        kind_label: String::new(),
                        lead: PaletteRowLead {
                            kind: String::from("tile"),
                            value: tile_letter.clone(),
                            tone,
                        },
                        title: span,
                        full_title: title,
                        meta_match: None,
                        meta: pane.subtitle.clone(),
                        open_count_label: None,
                        status_dot: status_dot_for_agent_state(pane.agent_state.as_deref()),
                        kbd: if pane_idx == 0 { tab_kbd.clone() } else { None },
                        disabled: !tab.available,
                        current: false,
                        enterable: false,
                        target_id: pane.terminal_id.clone(),
                        target_route: String::new(),
                        inbox_target: None,
                        pane_id: pane.pane_id.clone(),
                        copy_id: Some(
                            index
                                .terminals
                                .iter()
                                .find(|terminal| {
                                    terminal.pane_id.is_some()
                                        && terminal.pane_id == pane.pane_id
                                        && request.active_environment_id.as_deref()
                                            == Some(terminal.environment_id.as_str())
                                        && terminal.terminal_id == pane.terminal_id
                                })
                                .map_or_else(|| pane.terminal_id.clone(), terminal_copy_id),
                        ),
                        environment_id: request.active_environment_id.clone().unwrap_or_default(),
                        core_id: request.active_core_id.clone(),
                        space_id: Some(space_id.to_owned()),
                        space_name: Some(space_name.to_owned()),
                    });
                }
            }

            if !rows.is_empty() {
                groups.push(PaletteResultGroup {
                    id: format!("tab-group-{}", tab.tab_id),
                    label: format!("Tab {} · {}", tab_idx + 1, tab.name),
                    rows,
                });
            }
        }
        return groups;
    }

    // Fallback: list indexed terminals belonging to `space_id`.
    let mut rows: Vec<PaletteResultRow> = Vec::new();
    for term in &index.terminals {
        if term.space_id.as_deref() != Some(space_id) {
            continue;
        }
        let mut cand = terminal_candidate(term);
        cand.row.kind_label.clear();
        if !trimmed.is_empty() {
            let Some((_, t_span, _)) = score_candidate(&cand, trimmed, &query_lower, None) else {
                continue;
            };
            if let Some(span) = t_span {
                cand.row.title = span;
            }
        }
        rows.push(cand.row);
    }
    if !rows.is_empty() {
        groups.push(PaletteResultGroup {
            id: format!("space-terminals-{space_id}"),
            label: format!("Tab 1 · {space_name}"),
            rows,
        });
    }
    groups
}

#[expect(
    clippy::too_many_arguments,
    reason = "parameter struct waits for a second use"
)]
fn project_root_scope(
    index: &PaletteIndexSlice,
    request: &PaletteQueryRequest,
    trimmed: &str,
    query_lower: &str,
    recent_map: &HashMap<&str, usize>,
    favorite_set: &HashSet<&str>,
    space_dots: &HashMap<SpaceKey<'_>, String>,
    offline_envs: &HashSet<&str>,
) -> Vec<PaletteResultGroup> {
    let mut all_candidates: Vec<Candidate> = Vec::new();
    let mut listed_terminals: HashSet<(&str, &str, &str)> = HashSet::new();

    for space in &index.spaces {
        all_candidates.push(space_candidate(
            space,
            request,
            space_dots.get(&space_key(space)).cloned(),
            offline_envs.contains(space.environment_id.as_str()),
        ));
    }
    for term in &index.terminals {
        listed_terminals.insert((&term.environment_id, &term.core_id, &term.terminal_id));
        all_candidates.push(terminal_candidate(term));
    }
    for entry in &index.inbox {
        let listed = entry.target.as_terminal().is_some_and(|target| {
            listed_terminals.contains(&(
                target.environment_id.as_str(),
                target.core_id.as_str(),
                target.terminal_id.as_str(),
            ))
        });
        if !listed {
            all_candidates.push(inbox_candidate(entry, &index.terminals));
        }
    }
    for bot in &index.bots {
        all_candidates.push(bot_candidate(bot));
        all_candidates.extend(bot_conversation_candidate(bot));
    }
    for ws in &index.workspaces {
        all_candidates.push(workspace_candidate(ws));
    }
    for computer in &index.computers {
        all_candidates.push(computer_candidate(computer));
    }
    for cmd in &request.commands {
        all_candidates.push(command_candidate(cmd));
    }
    for web_item in &index.web_results {
        all_candidates.push(web_result_candidate(web_item));
    }

    if trimmed.is_empty() {
        return project_empty_root(
            &all_candidates,
            recent_map,
            favorite_set,
            &request.current_ids,
        );
    }

    let mut native_scored: Vec<(u16, u8, String, PaletteResultRow)> = Vec::new();
    let mut web_sections: HashMap<&'static str, Vec<(u16, String, PaletteResultRow)>> =
        HashMap::new();

    for mut cand in all_candidates {
        let Some((score, t_span, m_span)) = score_candidate(
            &cand,
            trimmed,
            query_lower,
            recent_map.get(cand.row.id.as_str()).copied(),
        ) else {
            continue;
        };
        if let Some(span) = t_span {
            cand.row.title = span;
        }
        if let Some(span) = m_span {
            cand.row.meta_match = Some(span);
        }
        if cand.is_web_section
            && let Some(section) = cand.web_section_label
        {
            web_sections.entry(section).or_default().push((
                score,
                cand.row.full_title.to_lowercase(),
                cand.row,
            ));
        } else {
            native_scored.push((
                score,
                cand.kind_rank,
                cand.row.full_title.to_lowercase(),
                cand.row,
            ));
        }
    }

    native_scored.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| a.1.cmp(&b.1))
            .then_with(|| a.2.cmp(&b.2))
    });

    let mut groups: Vec<PaletteResultGroup> = Vec::new();
    if !native_scored.is_empty() {
        groups.push(PaletteResultGroup {
            id: String::from("results"),
            label: String::from("Results"),
            rows: native_scored.into_iter().map(|(_, _, _, r)| r).collect(),
        });
    }

    // Append Web surface sections in canonical order (absent when Web SPA is not ready).
    for section in ["Tasks", "Projects", "Documents", "Explainers", "Labels"] {
        if let Some(mut items) = web_sections.remove(section) {
            items.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
            groups.push(PaletteResultGroup {
                id: format!("web-{}", section.to_lowercase()),
                label: section.to_owned(),
                rows: items.into_iter().map(|(_, _, r)| r).collect(),
            });
        }
    }

    groups
}

fn project_empty_root(
    all_candidates: &[Candidate],
    recent_map: &HashMap<&str, usize>,
    favorite_set: &HashSet<&str>,
    current_ids: &[String],
) -> Vec<PaletteResultGroup> {
    let mut used_ids: HashSet<String> = HashSet::new();
    let mut groups: Vec<PaletteResultGroup> = Vec::new();

    // 1. Recent
    let mut recent_rows: Vec<(usize, PaletteResultRow)> = all_candidates
        .iter()
        .filter(|c| !current_ids.contains(&c.row.id))
        .filter_map(|c| {
            recent_map
                .get(c.row.id.as_str())
                .map(|rank| (*rank, c.row.clone()))
        })
        .collect();
    recent_rows.sort_by_key(|(rank, _)| *rank);
    let mut recent: Vec<PaletteResultRow> =
        recent_rows.into_iter().take(4).map(|(_, r)| r).collect();

    if recent.is_empty() {
        // Fresh workspace without visits yet: surface primary Spaces/Bots/Terminals.
        for cand in all_candidates.iter().filter(|c| {
            matches!(
                c.row.item_kind.as_str(),
                "space" | "bot" | "terminal" | "workspace"
            ) && !current_ids.contains(&c.row.id)
        }) {
            if recent.len() >= 4 {
                break;
            }
            recent.push(cand.row.clone());
        }
    }
    for row in &recent {
        used_ids.insert(row.id.clone());
    }
    if !recent.is_empty() {
        groups.push(PaletteResultGroup {
            id: String::from("recent"),
            label: String::from("Recent"),
            rows: recent,
        });
    }

    // 2. Needs you
    let needs_you: Vec<PaletteResultRow> = all_candidates
        .iter()
        .filter(|c| c.is_needs_you && !used_ids.contains(&c.row.id))
        .map(|c| c.row.clone())
        .collect();
    for row in &needs_you {
        used_ids.insert(row.id.clone());
    }
    if !needs_you.is_empty() {
        groups.push(PaletteResultGroup {
            id: String::from("needs-you"),
            label: String::from("Needs you"),
            rows: needs_you,
        });
    }

    // 3. Favorites
    let favorites: Vec<PaletteResultRow> = all_candidates
        .iter()
        .filter(|c| favorite_set.contains(c.row.id.as_str()) && !used_ids.contains(&c.row.id))
        .map(|c| c.row.clone())
        .collect();
    for row in &favorites {
        used_ids.insert(row.id.clone());
    }
    if !favorites.is_empty() {
        groups.push(PaletteResultGroup {
            id: String::from("favorites"),
            label: String::from("Favorites"),
            rows: favorites,
        });
    }

    // Fallback so an empty workspace still exposes Commands.
    if groups.is_empty() {
        let commands: Vec<PaletteResultRow> = all_candidates
            .iter()
            .filter(|c| matches!(c.row.item_kind.as_str(), "command" | "settings-page"))
            .take(6)
            .map(|c| c.row.clone())
            .collect();
        if !commands.is_empty() {
            groups.push(PaletteResultGroup {
                id: String::from("commands"),
                label: String::from("Commands"),
                rows: commands,
            });
        }
    }

    groups
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_index() -> PaletteIndexSlice {
        PaletteIndexSlice {
            computers: vec![
                PaletteComputerItem {
                    environment_id: String::from("env-mac"),
                    name: String::from("MacBook Pro"),
                    is_self: true,
                    status: String::from("online"),
                    online: true,
                    last_seen_at_ms: None,
                    latency_ms: Some(4),
                },
                PaletteComputerItem {
                    environment_id: String::from("env-mini"),
                    name: String::from("Mac mini"),
                    is_self: false,
                    status: String::from("offline"),
                    online: false,
                    last_seen_at_ms: None,
                    latency_ms: None,
                },
            ],
            spaces: vec![
                PaletteSpaceItem {
                    core_id: String::from("core"),
                    machine_name: None,
                    environment_id: String::from("env-mac"),
                    computer_name: String::from("MacBook Pro"),
                    space_id: String::from("sp-sigo"),
                    display_name: String::from("sigo"),
                    branch: Some(String::from("main")),
                    nested: false,
                    parent_space_id: None,
                    folder: String::from("~/repos/sigo"),
                },
                PaletteSpaceItem {
                    core_id: String::from("core"),
                    machine_name: None,
                    environment_id: String::from("env-mini"),
                    computer_name: String::from("Mac mini"),
                    space_id: String::from("sp-edgex"),
                    display_name: String::from("edgex-web"),
                    branch: Some(String::from("feat/security-hardening")),
                    nested: false,
                    parent_space_id: None,
                    folder: String::from("~/repos/edgex-web"),
                },
                PaletteSpaceItem {
                    core_id: String::from("core"),
                    machine_name: None,
                    environment_id: String::from("env-mac"),
                    computer_name: String::from("MacBook Pro"),
                    space_id: String::from("sp-berth"),
                    display_name: String::from("berth"),
                    branch: Some(String::from("main")),
                    nested: false,
                    parent_space_id: None,
                    folder: String::from("~/repos/berth"),
                },
            ],
            terminals: vec![PaletteTerminalItem {
                environment_id: String::from("env-mac"),
                computer_name: String::from("MacBook Pro"),
                core_id: String::from("core-1"),
                terminal_id: String::from("t7"),
                pane_id: Some(String::from("p-1")),
                space_id: Some(String::from("sp-sigo")),
                space_name: Some(String::from("sigo")),
                title: String::from("claude — SIGO-13 wrap-up"),
                program_key: Some(String::from("claude")),
                program_name: Some(String::from("Claude")),
                is_agent: true,
                agent_state: Some(String::from("Needs you")),
                is_remote_machine: false,
                machine_name: None,
            }],
            inbox: Vec::new(),
            bots: vec![PaletteBotItem {
                bot_id: String::from("bot-rev"),
                environment_id: String::from("env-mac"),
                name: String::from("Reviewer"),
                status: String::from("In progress"),
                unread: true,
                route: String::from("/?bot=bot-rev&env=env-mac"),
                last_message_preview: String::from("Two tests still fail in checkout"),
            }],
            workspaces: vec![PaletteWorkspaceItem {
                workspace_id: String::from("ws-sigo"),
                name: String::from("Sigo Core"),
                shared: true,
                route: String::from("/workspaces/ws-sigo"),
            }],
            web_results: Vec::new(),
        }
    }

    fn sample_commands() -> Vec<PaletteCommandInput> {
        vec![
            PaletteCommandInput {
                id: String::from("command:sign-out"),
                kind: String::from("command"),
                title: String::from("Sign out"),
                subtitle: String::new(),
                search_terms: vec![String::from("logout")],
                shortcut: None,
                unavailable_reason: None,
                target_id: String::from("sign-out"),
            },
            PaletteCommandInput {
                id: String::from("command:close-pane"),
                kind: String::from("command"),
                title: String::from("Close pane"),
                subtitle: String::new(),
                search_terms: vec![String::from("pane")],
                shortcut: Some(String::from("⌘W")),
                unavailable_reason: None,
                target_id: String::from("close-pane"),
            },
            PaletteCommandInput {
                id: String::from("settings-page:general"),
                kind: String::from("settings-page"),
                title: String::from("General"),
                subtitle: String::from("Settings"),
                search_terms: vec![String::from("settings"), String::from("general")],
                shortcut: None,
                unavailable_reason: None,
                target_id: String::from("general"),
            },
        ]
    }

    #[test]
    fn empty_root_groups_recent_needs_you_and_favorites() {
        let index = sample_index();
        let res = query_palette(
            &index,
            &PaletteQueryRequest {
                recent_ids: vec![
                    String::from("space:env-mac:core:sp-sigo"),
                    String::from("bot:bot-rev"),
                ],
                favorite_ids: vec![String::from("space:env-mac:core:sp-berth")],
                commands: sample_commands(),
                ..Default::default()
            },
        );
        let group_labels: Vec<&str> = res.groups.iter().map(|g| g.label.as_str()).collect();
        assert_eq!(group_labels, vec!["Recent", "Needs you", "Favorites"]);
        assert_eq!(res.groups[0].rows[0].full_title, "sigo");
        assert_eq!(res.groups[1].rows[0].full_title, "claude — SIGO-13 wrap-up");
        assert_eq!(
            res.groups[1].rows[0].status_dot.as_deref(),
            Some("attention")
        );
        assert_eq!(res.groups[2].rows[0].full_title, "berth");
        assert_eq!(res.hints_right, vec!["esc Close"]);
    }

    fn empty_root(recent: &[&str], current: &[&str]) -> PaletteQueryResult {
        let ids = |ids: &[&str]| ids.iter().map(|id| String::from(*id)).collect();
        query_palette(
            &sample_index(),
            &PaletteQueryRequest {
                recent_ids: ids(recent),
                current_ids: ids(current),
                commands: sample_commands(),
                ..Default::default()
            },
        )
    }

    #[test]
    fn return_on_an_empty_palette_goes_to_the_previous_place_and_not_to_the_one_in_front() {
        let here = "space:env-mac:core:sp-sigo";
        let agent = "terminal:env-mac:core-1:t7";
        let before = "space:env-mac:core:sp-berth";
        let res = empty_root(&[here, agent, before], &[here, agent]);
        assert_eq!(res.default_selected_id, before);
        assert_eq!(res.groups[0].label, "Recent");
        let recent: Vec<&str> = res.groups[0].rows.iter().map(|r| r.id.as_str()).collect();
        assert_eq!(recent, [before]);
        // The terminal in front still says that it needs the user.
        assert_eq!(res.groups[1].rows[0].id, agent);
    }

    #[test]
    fn an_empty_palette_with_no_previous_place_selects_nothing() {
        let here = "space:env-mac:core:sp-sigo";
        for recent in [&[][..], &[here][..]] {
            let res = empty_root(recent, &[here]);
            assert_eq!(res.default_selected_id, "");
            assert!(
                res.groups
                    .iter()
                    .all(|g| g.rows.iter().all(|r| r.id != here))
            );
        }
    }

    #[test]
    fn terminals_and_spaces_with_one_id_on_two_computers_are_two_rows() {
        let mut index = sample_index();
        let mut other = index.terminals[0].clone();
        other.environment_id = String::from("env-mini");
        other.agent_state = None;
        index.terminals.push(other);
        let mut space = index.spaces[0].clone();
        space.environment_id = String::from("env-mini");
        index.spaces.push(space);
        let res = query_palette(
            &index,
            &PaletteQueryRequest {
                query: String::from("sigo"),
                active_environment_id: Some(String::from("env-mac")),
                active_core_id: Some(index.spaces[0].core_id.clone()),
                active_space_id: Some(index.spaces[0].space_id.clone()),
                ..Default::default()
            },
        );
        let rows: Vec<&PaletteResultRow> = res.groups.iter().flat_map(|g| &g.rows).collect();
        let ids: HashSet<&str> = rows.iter().map(|r| r.id.as_str()).collect();
        assert_eq!(ids.len(), rows.len());
        assert!(ids.contains("terminal:env-mac:core-1:t7"));
        assert!(ids.contains("terminal:env-mini:core-1:t7"));
        let current: Vec<&str> = rows
            .iter()
            .filter(|r| r.current)
            .map(|r| r.environment_id.as_str())
            .collect();
        assert_eq!(current, ["env-mac"]);
    }

    #[test]
    fn unavailable_command_shows_its_reason_and_is_not_selected_first() {
        let mut commands = sample_commands();
        commands.truncate(2);
        commands[1].id = String::from("command:toggle-pane-zoom");
        commands[1].title = String::from("Close other pane");
        commands[1].subtitle = String::from("Current pane");
        commands[0].title = String::from("Close all panes");
        commands[1].unavailable_reason = Some(String::from("Requires a split pane"));
        commands.reverse();
        let res = query_palette(
            &PaletteIndexSlice::default(),
            &PaletteQueryRequest {
                query: String::from("close"),
                commands,
                ..Default::default()
            },
        );
        let rows = &res.groups[0].rows;
        let blocked = rows
            .iter()
            .find(|row| row.id == "command:toggle-pane-zoom")
            .expect("unavailable command stays listed");
        assert!(blocked.disabled);
        assert_eq!(blocked.meta, "Requires a split pane");
        assert_eq!(res.default_selected_id, "command:sign-out");
    }

    #[test]
    fn cross_type_search_ranks_prefix_over_substring_and_appends_web_sections_only_when_present() {
        let mut index = sample_index();
        // Without web_results (SPA not ready), only native Results appear.
        let res_no_web = query_palette(
            &index,
            &PaletteQueryRequest {
                query: String::from("sig"),
                commands: sample_commands(),
                ..Default::default()
            },
        );
        assert_eq!(res_no_web.groups.len(), 1);
        assert_eq!(res_no_web.groups[0].label, "Results");
        // Prefix match "sigo" ranks ahead of substring match "claude — SIGO-13 wrap-up".
        assert_eq!(res_no_web.groups[0].rows[0].full_title, "sigo");
        assert_eq!(res_no_web.groups[0].rows[0].title.hit, "sig");
        assert_eq!(res_no_web.groups[0].rows[0].title.post, "o");

        // With web_results (SPA ready), Tasks / Documents / Explainers append as separate sections.
        index.web_results = vec![
            PaletteWebResultItem {
                kind: String::from("task"),
                id: String::from("SIGO-723"),
                title: String::from("SIGO-723 Project lifecycle"),
                subtitle: String::from("Sigo · In progress"),
                route: String::from("/tasks/SIGO-723"),
                workspace_id: String::from("ws-sigo"),
                workspace_name: String::from("Sigo"),
                unread: false,
            },
            PaletteWebResultItem {
                kind: String::from("explainer"),
                id: String::from("exp-1"),
                title: String::from("Signal routing in Sigo"),
                subtitle: String::from("acme-app"),
                route: String::from("/explainers/exp-1"),
                workspace_id: String::from("ws-sigo"),
                workspace_name: String::from("Sigo"),
                unread: false,
            },
        ];
        let res_with_web = query_palette(
            &index,
            &PaletteQueryRequest {
                query: String::from("sig"),
                commands: sample_commands(),
                ..Default::default()
            },
        );
        let labels: Vec<&str> = res_with_web
            .groups
            .iter()
            .map(|g| g.label.as_str())
            .collect();
        assert_eq!(labels, vec!["Results", "Tasks", "Explainers"]);
        assert_eq!(res_with_web.hints_right, vec!["esc Clear"]);
    }

    fn search(index: &PaletteIndexSlice, query: &str) -> PaletteQueryResult {
        query_palette(
            index,
            &PaletteQueryRequest {
                query: query.to_owned(),
                ..Default::default()
            },
        )
    }

    #[test]
    fn a_bot_conversation_is_found_by_its_latest_message_and_opens_the_bot() {
        let mut index = sample_index();
        let found = search(&index, "checkout");
        let row = &found.groups[0].rows[0];
        assert_eq!(row.id, "bot-conversation:bot-rev");
        assert_eq!(row.item_kind, "bot-conversation");
        assert_eq!(row.kind_label, "Conversation");
        assert_eq!(row.full_title, "Two tests still fail in checkout");
        assert_eq!(row.title.hit, "checkout");
        assert_eq!(row.meta, "Reviewer");
        assert_eq!(row.target_id, "bot-rev");
        assert_eq!(row.environment_id, "env-mac");
        assert_eq!(row.target_route, "/?bot=bot-rev&env=env-mac");

        // The name of the Bot finds both, the Bot first.
        let by_name = search(&index, "reviewer");
        let ids: Vec<&str> = by_name.groups[0]
            .rows
            .iter()
            .map(|row| row.id.as_str())
            .collect();
        assert_eq!(ids, ["bot:bot-rev", "bot-conversation:bot-rev"]);

        // A Bot nobody wrote to has no conversation to find.
        index.bots[0].last_message_preview = String::from("  ");
        assert_eq!(search(&index, "reviewer").groups[0].rows.len(), 1);
    }

    #[test]
    fn a_project_is_found_in_its_own_section_and_opens_its_page() {
        let mut index = sample_index();
        index.web_results = vec![PaletteWebResultItem {
            kind: String::from("project"),
            id: String::from("pr-1"),
            title: String::from("Signal routing"),
            subtitle: String::from("Payments · In progress"),
            route: String::from("/?workspaces=ws-1&project=signal-routing-0123456789ab"),
            workspace_id: String::from("ws-1"),
            workspace_name: String::from("Payments"),
            unread: false,
        }];
        let found = search(&index, "signal");
        assert_eq!(found.groups.len(), 1);
        assert_eq!(found.groups[0].label, "Projects");
        let row = &found.groups[0].rows[0];
        assert_eq!(row.id, "project:pr-1");
        assert_eq!(row.item_kind, "project");
        assert_eq!(row.kind_label, "Project");
        assert_eq!(row.meta, "Payments · In progress");
        assert_eq!(row.target_id, "pr-1");
        assert_eq!(
            row.target_route,
            "/?workspaces=ws-1&project=signal-routing-0123456789ab"
        );
    }

    #[test]
    fn spaces_scope_places_current_space_at_bottom_and_supports_switching_hints() {
        let index = sample_index();
        let res = query_palette(
            &index,
            &PaletteQueryRequest {
                scope_stack: vec![PaletteScope::Spaces],
                active_space_id: Some(String::from("sp-sigo")),
                active_core_id: Some(String::from("core")),
                active_environment_id: Some(String::from("env-mac")),
                quick_switch_phase: String::from("switching"),
                ..Default::default()
            },
        );
        assert_eq!(res.chips.len(), 1);
        assert_eq!(res.chips[0].label, "Spaces");
        assert_eq!(res.groups.len(), 1);
        let rows = &res.groups[0].rows;
        assert_eq!(rows.len(), 3);
        let last = rows.last().unwrap();
        assert_eq!(last.target_id, "sp-sigo");
        assert!(last.current);
        assert!(last.meta.contains("Current"));
        assert_ne!(res.default_selected_id, last.id);
        assert_eq!(res.hints_left, vec!["⌘P Next", "Release ⌘ Open"]);
        assert_eq!(res.hints_right, vec!["esc Cancel"]);
    }

    #[test]
    fn inside_space_groups_by_tab_with_tab_shortcuts_and_back_hint() {
        let index = sample_index();
        let res = query_palette(
            &index,
            &PaletteQueryRequest {
                scope_stack: vec![PaletteScope::InsideSpace {
                    space_id: String::from("sp-sigo"),
                }],
                inside_tabs: vec![
                    PaletteInsideTabInput {
                        tab_id: String::from("tb-1"),
                        name: String::from("main"),
                        shortcut: Some(String::from("⌘1")),
                        available: true,
                        panes: vec![PaletteInsidePaneInput {
                            terminal_id: String::from("t7"),
                            pane_id: Some(String::from("p-1")),
                            title: String::from("claude — SIGO-13 wrap-up"),
                            subtitle: String::from("Waiting for reply"),
                            agent_state: Some(String::from("Needs you")),
                            program_key: Some(String::from("claude")),
                            is_agent: true,
                        }],
                    },
                    PaletteInsideTabInput {
                        tab_id: String::from("tb-2"),
                        name: String::from("web"),
                        shortcut: Some(String::from("⌘2")),
                        available: true,
                        panes: vec![PaletteInsidePaneInput {
                            terminal_id: String::from("t8"),
                            pane_id: Some(String::from("p-2")),
                            title: String::from("pnpm dev"),
                            subtitle: String::from("~/repos/sigo"),
                            agent_state: None,
                            program_key: None,
                            is_agent: false,
                        }],
                    },
                    PaletteInsideTabInput {
                        tab_id: String::from("tb-3"),
                        name: String::from("logs"),
                        shortcut: None,
                        available: true,
                        panes: Vec::new(),
                    },
                ],
                ..Default::default()
            },
        );
        assert_eq!(res.placeholder, "Search in sigo");
        assert_eq!(res.chips[0].label, "sigo");
        assert_eq!(res.chips[0].aria, "Leave sigo");
        assert_eq!(res.groups.len(), 3);
        assert_eq!(res.groups[0].label, "Tab 1 · main");
        assert_eq!(res.groups[0].rows[0].item_kind, "terminal");
        assert_eq!(res.groups[0].rows[0].pane_id.as_deref(), Some("p-1"));
        // A tab whose panes are not known is a tab, not a terminal.
        assert_eq!(res.groups[2].rows[0].item_kind, "tab");
        assert_eq!(res.groups[2].rows[0].target_id, "tb-3");
        assert_eq!(res.groups[0].rows[0].kbd.as_deref(), Some("⌘1"));
        assert_eq!(res.groups[1].label, "Tab 2 · web");
        assert_eq!(res.groups[1].rows[0].kbd.as_deref(), Some("⌘2"));
        assert_eq!(res.hints_right, vec!["esc Back"]);
    }

    #[test]
    fn terminal_rows_carry_their_pane_and_the_id_to_copy() {
        let mut index = sample_index();
        index.terminals[0].is_remote_machine = true;
        index.terminals[0].machine_name = Some(String::from("vps-tokyo"));
        let inbox = |core_id: &str| PaletteInboxItem {
            target: InboxTarget::Terminal(crate::TerminalTarget {
                environment_id: String::from("env-mac"),
                core_id: String::from(core_id),
                terminal_id: String::from("t7"),
            }),
            computer_name: String::from("MacBook Pro"),
            computer_offline: false,
            group: String::from("Needs you"),
            state: String::from("Needs you"),
            title: String::from("wrap-up"),
            agent: String::from("claude"),
            space_name: String::from("sigo"),
        };
        let row = terminal_candidate(&index.terminals[0]).row;
        assert_eq!(row.pane_id.as_deref(), Some("p-1"));
        assert_eq!(row.copy_id.as_deref(), Some("vps-tokyo/t7"));
        assert_eq!(row.core_id.as_deref(), Some("core-1"));
        let same = inbox_candidate(&inbox("core-1"), &index.terminals).row;
        assert_eq!(same.pane_id.as_deref(), Some("p-1"));
        assert_eq!(same.copy_id.as_deref(), Some("vps-tokyo/t7"));
        // The same ID on another core is another terminal.
        let other = inbox_candidate(&inbox("core-2"), &index.terminals).row;
        assert_eq!(other.pane_id, None);
        assert_eq!(other.copy_id.as_deref(), Some("t7"));
    }

    #[test]
    fn a_space_row_offers_no_second_window() {
        let res = query_palette(
            &sample_index(),
            &PaletteQueryRequest {
                query: String::from("sigo"),
                ..Default::default()
            },
        );
        assert_eq!(res.default_selected_id, "space:env-mac:core:sp-sigo");
        assert_eq!(res.hints_left, vec!["↑↓ Select", "↵ Open", "⌘K Actions"]);
    }

    #[test]
    fn commands_scope_filters_commands_and_settings_and_omits_kind_label() {
        let index = sample_index();
        let res = query_palette(
            &index,
            &PaletteQueryRequest {
                query: String::from("pane"),
                scope_stack: vec![PaletteScope::Commands],
                commands: sample_commands(),
                ..Default::default()
            },
        );
        assert_eq!(res.chips[0].label, "Commands");
        assert_eq!(res.groups.len(), 1);
        assert_eq!(res.groups[0].rows.len(), 1);
        assert_eq!(res.groups[0].rows[0].full_title, "Close pane");
        assert_eq!(res.groups[0].rows[0].title.hit, "pane");
        assert_eq!(res.groups[0].rows[0].kind_label, "");
        assert_eq!(res.groups[0].rows[0].kbd.as_deref(), Some("⌘W"));
    }

    #[test]
    fn actions_open_overrides_footer_hints_to_choose_and_back() {
        let index = sample_index();
        let res = query_palette(
            &index,
            &PaletteQueryRequest {
                query: String::from("sig"),
                actions_open: true,
                commands: sample_commands(),
                ..Default::default()
            },
        );
        assert_eq!(res.hints_left, vec!["↑↓ Select", "↵ Choose"]);
        assert_eq!(res.hints_right, vec!["esc Back"]);
    }
}
