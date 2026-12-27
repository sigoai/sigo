use super::{
    InboxTarget, PaletteIndexSlice, PaletteQueryRequest, PaletteResultRow, PaletteScope,
    PaletteScopeChip, SEARCH_ALL,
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

pub(super) fn compute_hints(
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
                    SEARCH_ALL => left.push(String::from("↵ Search")),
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
