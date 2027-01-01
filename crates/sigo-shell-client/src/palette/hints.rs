use super::{
    InboxTarget, PaletteHint, PaletteHintAction, PaletteIndexSlice, PaletteQueryRequest,
    PaletteResultRow, PaletteScope, PaletteScopeChip, SEARCH_ALL,
};

pub(super) fn build_chips(
    scope_stack: &[PaletteScope],
    index: &PaletteIndexSlice,
) -> Vec<PaletteScopeChip> {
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

fn hint(label: impl Into<String>, keys: &[&str], action: Option<PaletteHintAction>) -> PaletteHint {
    PaletteHint {
        label: label.into(),
        keys: keys.iter().map(|key| String::from(*key)).collect(),
        action,
    }
}

fn choose(label: impl Into<String>) -> PaletteHint {
    hint(label, &["↵"], Some(PaletteHintAction::Choose))
}

/// What Return does with the row, in words that name what opens.
fn choose_row(row: &PaletteResultRow) -> PaletteHint {
    choose(match row.item_kind.as_str() {
        "space" => "Open Space",
        "tab" => "Open tab",
        "terminal" => "Open terminal",
        "computer" => "Show computer",
        "bot" => "Open Bot",
        "bot-conversation" => "Open conversation",
        "workspace" => "Open Workspace",
        "task" => "Open Task",
        "project" => "Open Project",
        "document" => "Open Document",
        "explainer" => "Open at match",
        "label" => "Show Tasks",
        "command" => "Run command",
        "settings-page" => "Open settings",
        SEARCH_ALL => "Search",
        "inbox" if row.inbox_target.as_ref().is_some_and(has_terminal) => "Open terminal",
        _ => "Open",
    })
}

fn has_terminal(target: &InboxTarget) -> bool {
    !matches!(
        target,
        InboxTarget::BotConversation(_) | InboxTarget::LocalTask(_)
    )
}

/// The one thing Return does, and what else there is. Moving and leaving need no words.
pub(super) fn compute_hints(
    request: &PaletteQueryRequest,
    top_scope: Option<&PaletteScope>,
    active_row: Option<&PaletteResultRow>,
) -> Vec<PaletteHint> {
    if request.actions_open {
        return vec![choose("Choose")];
    }
    if request.quick_switch_phase == "switching" {
        return vec![
            hint("Next", &["⌘", "P"], None),
            hint("Let go to open", &["⌘"], None),
        ];
    }
    let Some(row) = active_row.filter(|row| !row.disabled) else {
        return Vec::new();
    };
    let mut hints = vec![choose_row(row)];
    let opens_right = match top_scope {
        Some(PaletteScope::InsideSpace { .. }) => row.item_kind == "terminal",
        Some(_) => false,
        None => {
            !request.query.trim().is_empty()
                && (row.item_kind == "terminal"
                    || row.inbox_target.as_ref().is_some_and(has_terminal))
        }
    };
    if opens_right {
        hints.push(hint("On the right", &["⌘", "↵"], None));
    }
    if top_scope.is_none() && !matches!(row.item_kind.as_str(), "label" | "explainer" | SEARCH_ALL)
    {
        hints.push(hint(
            "Actions",
            &["⌘", "K"],
            Some(PaletteHintAction::Actions),
        ));
    }
    hints
}
