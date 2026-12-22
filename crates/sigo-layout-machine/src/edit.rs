//! Pure, order-preserving in-place layout edits, CAS convergence helpers, topic JSON patch
//! application, and rapid-close coalescing (`sigo-layout-machine`, ADR-0087).

use alloc::borrow::ToOwned;
use alloc::collections::{BTreeMap, BTreeSet};
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Number, Value};

use crate::model::{
    LayoutMachineError, MovePaneTarget, MovePaneZone, SplitChildSize, SplitDirection,
    empty_layout_value, layout_ids,
};

/// Agent launch preset matching `LayoutService` (`sigo.layout.v1.AgentPreset`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AgentPreset {
    Claude,
    Codex,
    OpenCode,
    Antigravity,
}

impl AgentPreset {
    #[must_use]
    pub const fn label(self) -> &'static str {
        match self {
            Self::Claude => "Claude Code",
            Self::Codex => "Codex",
            Self::OpenCode => "OpenCode",
            Self::Antigravity => "Antigravity",
        }
    }
}

/// Terminal launch mode for `CreateTerminal`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TerminalLaunch {
    Shell,
    Command { command: String },
    AgentPreset { preset: AgentPreset },
}

/// Placement target for `CreateTerminal`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum CreateTerminalPlacement {
    Space {
        #[serde(default)]
        name: Option<String>,
        #[serde(default)]
        folder: Option<String>,
    },
    Tab {
        #[serde(rename = "spaceId")]
        space_id: String,
    },
    TabCurrentDirectory {
        #[serde(rename = "spaceId")]
        space_id: String,
        #[serde(default)]
        terminal: Option<String>,
    },
    Split {
        #[serde(rename = "spaceId")]
        space_id: String,
        #[serde(rename = "tabId")]
        tab_id: String,
        #[serde(rename = "paneId")]
        pane_id: String,
        direction: SplitDirection,
    },
    SplitCurrentDirectory {
        #[serde(rename = "spaceId")]
        space_id: String,
        #[serde(rename = "tabId")]
        tab_id: String,
        #[serde(rename = "paneId")]
        pane_id: String,
        direction: SplitDirection,
        #[serde(default)]
        terminal: Option<String>,
    },
}

/// Disposition when closing a pane or tab.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum CloseDisposition {
    #[default]
    Keep,
    End,
    EndIfIdle,
}

/// Persisted snapshot of a closed pane or tab for single-step Reopen Closed (`DP-060`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClosedEntry {
    /// Unique restore intent UUID for idempotent replay.
    pub id: String,
    /// Display label for the undo toast (e.g. `"zsh"` or `"Main"`).
    pub label: String,
    /// `true` when an entire tab was closed; `false` when a single pane was closed.
    pub is_tab: bool,
    /// JSON string of the Space containing only the affected Tab before close.
    pub closed_space_json: String,
    /// Closed pane ID, or `None` when the whole Tab was closed.
    pub pane_id: Option<String>,
    /// Original zero-based index of the Space.
    pub space_index: usize,
    /// Original zero-based index of the Tab within the Space.
    pub tab_index: usize,
    /// Terminals in the closed subtree that were already shown elsewhere at close time.
    pub shared_terminals: Vec<String>,
}

/// Parameters for creating a new Git worktree alongside a new terminal (`CreateTerminalIntent`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewWorktreeSpec {
    pub name: String,
    pub branch: String,
}

/// Pure domain layout edit intents mirrored 1:1 onto `LayoutService/EditLayout`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum LayoutIntent {
    #[serde(rename_all = "camelCase")]
    CreateTerminal {
        id: String,
        placement: CreateTerminalPlacement,
        run: TerminalLaunch,
        #[serde(default)]
        worktree: Option<String>,
        #[serde(default)]
        new_worktree: Option<NewWorktreeSpec>,
        #[serde(default)]
        name: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    SplitPane {
        id: String,
        space_id: String,
        tab_id: String,
        pane_id: String,
        terminal: String,
        direction: SplitDirection,
        #[serde(default)]
        title: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    OpenFilePane {
        id: String,
        space_id: String,
        tab_id: String,
        pane_id: String,
        path: String,
        direction: SplitDirection,
    },
    #[serde(rename_all = "camelCase")]
    ClosePane {
        space_id: String,
        tab_id: String,
        pane_id: String,
        #[serde(default)]
        disposition: CloseDisposition,
    },
    #[serde(rename_all = "camelCase")]
    CollapseFinishedShell {
        space_id: String,
        tab_id: String,
        pane_id: String,
        terminal: String,
        created_ms: u64,
        finished_ms: u64,
    },
    #[serde(rename_all = "camelCase")]
    CloseTab {
        space_id: String,
        tab_id: String,
        #[serde(default)]
        disposition: CloseDisposition,
    },
    #[serde(rename_all = "camelCase")]
    Rename {
        space_id: String,
        #[serde(default)]
        tab_id: Option<String>,
        name: String,
    },
    #[serde(rename_all = "camelCase")]
    RenamePane {
        space_id: String,
        tab_id: String,
        pane_id: String,
        name: String,
    },
    #[serde(rename_all = "camelCase")]
    MoveTab {
        space_id: String,
        tab_id: String,
        index: usize,
    },
    #[serde(rename_all = "camelCase")]
    ResizeSplit {
        space_id: String,
        tab_id: String,
        split_id: String,
        sizes: Vec<SplitChildSize>,
    },
    #[serde(rename_all = "camelCase")]
    ReorderSpaces { order: Vec<String> },
    #[serde(rename_all = "camelCase")]
    MovePane {
        #[serde(default)]
        id: Option<String>,
        space_id: String,
        tab_id: String,
        pane_id: String,
        target: MovePaneTarget,
    },
    #[serde(rename_all = "camelCase")]
    RestoreClosed { entry: ClosedEntry },
}

/// Started terminal info needed when applying `CreateTerminal` purely in-memory.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StartedTerminal {
    pub address: String,
    pub cwd: Option<String>,
}

/// Result of applying a single [`LayoutIntent`] against a versioned JSON document.
#[derive(Clone, Debug, PartialEq)]
pub enum PureEditOutcome {
    Conflict {
        current_version: u64,
    },
    Settled {
        obsolete: bool,
        created_space_id: Option<String>,
        created_tab_id: Option<String>,
        created_pane_id: Option<String>,
        focused_pane_id: Option<String>,
        after: Option<Value>,
    },
}

/// Applies `intent` at `expected_version` against `(current_version, current_doc)` in place on an
/// order-preserving JSON clone so unknown keys and unknown node types survive untouched.
#[must_use]
pub fn apply_layout_intent(
    current_version: u64,
    current_doc: Option<&Value>,
    expected_version: u64,
    intent: &LayoutIntent,
    started: Option<&StartedTerminal>,
) -> PureEditOutcome {
    if current_version != expected_version {
        return PureEditOutcome::Conflict { current_version };
    }

    let mut doc = current_doc.cloned().unwrap_or_else(empty_layout_value);

    match intent {
        LayoutIntent::CreateTerminal {
            id,
            placement,
            name,
            ..
        } => {
            if already_placed(&doc, id) {
                return settled_noop(false);
            }
            let Some(started) = started else {
                return settled_noop(true);
            };
            let ids = layout_ids(id);
            match apply_create_terminal(&mut doc, id, placement, name.as_deref(), started) {
                Some((space_id, tab_id, pane_id)) => PureEditOutcome::Settled {
                    obsolete: false,
                    created_space_id: space_id,
                    created_tab_id: tab_id,
                    created_pane_id: Some(pane_id.clone()),
                    focused_pane_id: Some(pane_id),
                    after: Some(doc),
                },
                None => {
                    let _ = ids;
                    settled_noop(true)
                }
            }
        }
        LayoutIntent::SplitPane {
            id,
            space_id,
            tab_id,
            pane_id,
            terminal,
            direction,
            title,
        } => {
            let ids = layout_ids(id);
            let Some(tab_root) = find_tab_root_mut(&mut doc, space_id, tab_id) else {
                return settled_noop(true);
            };
            if find_node_by_id(tab_root, &ids.pane_id).is_some() {
                return settled_noop(false);
            }
            let new_block = make_terminal_block(&ids.pane_id, terminal, title.as_deref());
            if !split_pane_in_tree(tab_root, pane_id, new_block, *direction, &ids.group_id) {
                return settled_noop(true);
            }
            PureEditOutcome::Settled {
                obsolete: false,
                created_space_id: None,
                created_tab_id: None,
                created_pane_id: Some(ids.pane_id.clone()),
                focused_pane_id: Some(ids.pane_id),
                after: Some(doc),
            }
        }
        LayoutIntent::OpenFilePane {
            id,
            space_id,
            tab_id,
            pane_id,
            path,
            direction,
        } => {
            let ids = layout_ids(id);
            let Some(tab_root) = find_tab_root_mut(&mut doc, space_id, tab_id) else {
                return settled_noop(true);
            };
            if let Some(existing) = find_file_pane_id(tab_root, path) {
                return PureEditOutcome::Settled {
                    obsolete: false,
                    created_space_id: None,
                    created_tab_id: None,
                    created_pane_id: None,
                    focused_pane_id: Some(existing),
                    after: None,
                };
            }
            let new_block = make_file_block(&ids.pane_id, path);
            if !split_pane_in_tree(tab_root, pane_id, new_block, *direction, &ids.group_id) {
                return settled_noop(true);
            }
            PureEditOutcome::Settled {
                obsolete: false,
                created_space_id: None,
                created_tab_id: None,
                created_pane_id: Some(ids.pane_id.clone()),
                focused_pane_id: Some(ids.pane_id),
                after: Some(doc),
            }
        }
        LayoutIntent::ClosePane {
            space_id,
            tab_id,
            pane_id,
            ..
        }
        | LayoutIntent::CollapseFinishedShell {
            space_id,
            tab_id,
            pane_id,
            ..
        } => {
            if let LayoutIntent::CollapseFinishedShell { terminal, .. } = intent {
                let bound = find_tab_root(&doc, space_id, tab_id)
                    .and_then(|root| find_node_by_id(root, pane_id))
                    .and_then(|pane| pane.pointer("/content/terminal"))
                    .and_then(Value::as_str);
                if bound != Some(terminal.as_str()) {
                    return settled_noop(true);
                }
            }
            let (changed, next_focus) = close_pane_in_doc(&mut doc, space_id, tab_id, pane_id);
            if !changed {
                return settled_noop(true);
            }
            PureEditOutcome::Settled {
                obsolete: false,
                created_space_id: None,
                created_tab_id: None,
                created_pane_id: None,
                focused_pane_id: next_focus,
                after: Some(doc),
            }
        }
        LayoutIntent::CloseTab {
            space_id, tab_id, ..
        } => {
            let (changed, next_focus) = close_tab_in_doc(&mut doc, space_id, tab_id);
            if !changed {
                return settled_noop(true);
            }
            PureEditOutcome::Settled {
                obsolete: false,
                created_space_id: None,
                created_tab_id: None,
                created_pane_id: None,
                focused_pane_id: next_focus,
                after: Some(doc),
            }
        }
        LayoutIntent::Rename {
            space_id,
            tab_id,
            name,
        } => {
            let Some(spaces) = doc.get_mut("spaces").and_then(Value::as_array_mut) else {
                return settled_noop(true);
            };
            let Some(space) = spaces
                .iter_mut()
                .find(|s| s.get("id").and_then(Value::as_str) == Some(space_id.as_str()))
            else {
                return settled_noop(true);
            };
            let target_obj = match tab_id {
                Some(tid) => {
                    let Some(tabs) = space.get_mut("tabs").and_then(Value::as_array_mut) else {
                        return settled_noop(true);
                    };
                    let Some(tab) = tabs
                        .iter_mut()
                        .find(|t| t.get("id").and_then(Value::as_str) == Some(tid.as_str()))
                    else {
                        return settled_noop(true);
                    };
                    tab.as_object_mut()
                }
                None => space.as_object_mut(),
            };
            let Some(obj) = target_obj else {
                return settled_noop(true);
            };
            let trimmed = name.trim();
            let unchanged = if trimmed.is_empty() {
                obj.get("name").is_none_or(Value::is_null)
            } else {
                obj.get("name").and_then(Value::as_str) == Some(trimmed)
            };
            if unchanged {
                return settled_noop(false);
            }
            if trimmed.is_empty() {
                obj.remove("name");
            } else {
                obj.insert(String::from("name"), Value::String(trimmed.to_owned()));
            }
            PureEditOutcome::Settled {
                obsolete: false,
                created_space_id: None,
                created_tab_id: None,
                created_pane_id: None,
                focused_pane_id: None,
                after: Some(doc),
            }
        }
        LayoutIntent::RenamePane {
            space_id,
            tab_id,
            pane_id,
            name,
        } => {
            let Some(tab_root) = find_tab_root_mut(&mut doc, space_id, tab_id) else {
                return settled_noop(true);
            };
            let Some(pane) = find_node_by_id_mut(tab_root, pane_id) else {
                return settled_noop(true);
            };
            let Some(obj) = pane.as_object_mut() else {
                return settled_noop(true);
            };
            let trimmed = name.trim();
            let unchanged = if trimmed.is_empty() {
                obj.get("title").is_none_or(Value::is_null)
            } else {
                obj.get("title").and_then(Value::as_str) == Some(trimmed)
            };
            if unchanged {
                return settled_noop(false);
            }
            if trimmed.is_empty() {
                obj.remove("title");
            } else {
                obj.insert(String::from("title"), Value::String(trimmed.to_owned()));
            }
            PureEditOutcome::Settled {
                obsolete: false,
                created_space_id: None,
                created_tab_id: None,
                created_pane_id: None,
                focused_pane_id: Some(pane_id.clone()),
                after: Some(doc),
            }
        }
        LayoutIntent::MoveTab {
            space_id,
            tab_id,
            index,
        } => {
            let Some(spaces) = doc.get_mut("spaces").and_then(Value::as_array_mut) else {
                return settled_noop(true);
            };
            let Some(space) = spaces
                .iter_mut()
                .find(|s| s.get("id").and_then(Value::as_str) == Some(space_id.as_str()))
            else {
                return settled_noop(true);
            };
            let Some(tabs) = space.get_mut("tabs").and_then(Value::as_array_mut) else {
                return settled_noop(true);
            };
            let Some(current_idx) = tabs
                .iter()
                .position(|t| t.get("id").and_then(Value::as_str) == Some(tab_id.as_str()))
            else {
                return settled_noop(true);
            };
            let target_idx = (*index).min(tabs.len().saturating_sub(1));
            if current_idx == target_idx {
                return settled_noop(false);
            }
            let tab = tabs.remove(current_idx);
            tabs.insert(target_idx, tab);
            PureEditOutcome::Settled {
                obsolete: false,
                created_space_id: None,
                created_tab_id: None,
                created_pane_id: None,
                focused_pane_id: None,
                after: Some(doc),
            }
        }
        LayoutIntent::ResizeSplit {
            space_id,
            tab_id,
            split_id,
            sizes,
        } => {
            let Some(tab_root) = find_tab_root_mut(&mut doc, space_id, tab_id) else {
                return settled_noop(true);
            };
            let Some(split) = find_node_by_id_mut(tab_root, split_id) else {
                return settled_noop(true);
            };
            let Some(children) = split.get_mut("children").and_then(Value::as_array_mut) else {
                return settled_noop(true);
            };
            let weights: BTreeMap<&str, f64> = sizes
                .iter()
                .filter(|s| s.weight.is_finite() && s.weight > 0.0)
                .map(|s| (s.id.as_str(), s.weight))
                .collect();
            let mut changed = false;
            for child in children.iter_mut() {
                let Some(cid) = child.get("id").and_then(Value::as_str).map(str::to_owned) else {
                    continue;
                };
                if let Some(&weight) = weights.get(cid.as_str())
                    && let Some(num) = Number::from_f64(weight)
                    && let Some(cobj) = child.as_object_mut()
                {
                    let existing = cobj
                        .get("size")
                        .and_then(|s| s.get("weight"))
                        .and_then(Value::as_f64);
                    if existing.is_none_or(|prev| (prev - weight).abs() > 1e-6) {
                        let size_entry = cobj
                            .entry(String::from("size"))
                            .or_insert_with(|| Value::Object(Map::new()));
                        if !size_entry.is_object() {
                            *size_entry = Value::Object(Map::new());
                        }
                        if let Some(sobj) = size_entry.as_object_mut() {
                            sobj.insert(String::from("weight"), Value::Number(num));
                            changed = true;
                        }
                    }
                }
            }
            if !changed {
                return settled_noop(false);
            }
            PureEditOutcome::Settled {
                obsolete: false,
                created_space_id: None,
                created_tab_id: None,
                created_pane_id: None,
                focused_pane_id: None,
                after: Some(doc),
            }
        }
        LayoutIntent::ReorderSpaces { order } => {
            let Some(spaces) = doc.get_mut("spaces").and_then(Value::as_array_mut) else {
                return settled_noop(true);
            };
            let before_ids: Vec<String> = spaces
                .iter()
                .filter_map(|s| s.get("id").and_then(Value::as_str).map(str::to_owned))
                .collect();
            let mut rank: BTreeMap<&str, usize> = BTreeMap::new();
            for (idx, id) in order.iter().enumerate() {
                rank.entry(id.as_str()).or_insert(idx);
            }
            spaces.sort_by_key(|s| {
                s.get("id")
                    .and_then(Value::as_str)
                    .and_then(|id| rank.get(id).copied())
                    .unwrap_or(usize::MAX)
            });
            let after_ids: Vec<String> = spaces
                .iter()
                .filter_map(|s| s.get("id").and_then(Value::as_str).map(str::to_owned))
                .collect();
            if before_ids == after_ids {
                return settled_noop(false);
            }
            PureEditOutcome::Settled {
                obsolete: false,
                created_space_id: None,
                created_tab_id: None,
                created_pane_id: None,
                focused_pane_id: None,
                after: Some(doc),
            }
        }
        LayoutIntent::MovePane {
            id,
            space_id,
            tab_id,
            pane_id,
            target,
        } => {
            let Some(tab_root) = find_tab_root_mut(&mut doc, space_id, tab_id) else {
                return settled_noop(true);
            };
            if target.pane_id == *pane_id {
                return settled_noop(false);
            }
            if target.zone == MovePaneZone::Center {
                if !swap_panes(tab_root, pane_id, &target.pane_id) {
                    return settled_noop(true);
                }
            } else {
                let Some(extracted) = remove_node_from_tree(tab_root, pane_id) else {
                    return settled_noop(true);
                };
                let direction = match target.zone {
                    MovePaneZone::Left => SplitDirection::Left,
                    MovePaneZone::Right => SplitDirection::Right,
                    MovePaneZone::Top => SplitDirection::Up,
                    MovePaneZone::Bottom => SplitDirection::Down,
                    MovePaneZone::Center => SplitDirection::Right,
                };
                let group_id = id
                    .as_deref()
                    .map_or_else(|| format!("g_move_{pane_id}"), |u| layout_ids(u).group_id);
                let inserted = if target.pane_id == "root" {
                    let prev_root = tab_root.clone();
                    let children = if direction.inserts_before() {
                        vec![extracted, prev_root]
                    } else {
                        vec![prev_root, extracted]
                    };
                    *tab_root =
                        make_split_node(&group_id, direction.axis().as_doc_type(), children);
                    true
                } else {
                    split_pane_in_tree(tab_root, &target.pane_id, extracted, direction, &group_id)
                };
                if !inserted {
                    return settled_noop(true);
                }
            }
            PureEditOutcome::Settled {
                obsolete: false,
                created_space_id: None,
                created_tab_id: None,
                created_pane_id: None,
                focused_pane_id: Some(pane_id.clone()),
                after: Some(doc),
            }
        }
        LayoutIntent::RestoreClosed { entry } => {
            let Ok(closed_space) = serde_json::from_str::<Value>(&entry.closed_space_json) else {
                return settled_noop(true);
            };
            match restore_closed_in_doc(&mut doc, entry, &closed_space, &BTreeSet::new()) {
                Some(restored_pane) => PureEditOutcome::Settled {
                    obsolete: false,
                    created_space_id: None,
                    created_tab_id: None,
                    created_pane_id: None,
                    focused_pane_id: Some(restored_pane),
                    after: Some(doc),
                },
                None => settled_noop(true),
            }
        }
    }
}

/// Captures a [`ClosedEntry`] snapshot before closing a pane or tab so Reopen Closed (`DP-060`)
/// can restore the exact Space/Tab/Pane structure and detect shared terminals.
#[must_use]
pub fn capture_closed_entry(
    doc: &Value,
    restore_id: String,
    space_id: &str,
    tab_id: &str,
    pane_id: Option<&str>,
) -> Option<ClosedEntry> {
    let spaces = doc.get("spaces")?.as_array()?;
    let (space_index, space) = spaces
        .iter()
        .enumerate()
        .find(|(_, s)| s.get("id").and_then(Value::as_str) == Some(space_id))?;
    let tabs = space.get("tabs")?.as_array()?;
    let (tab_index, tab) = tabs
        .iter()
        .enumerate()
        .find(|(_, t)| t.get("id").and_then(Value::as_str) == Some(tab_id))?;

    let mut closed_terminals = Vec::new();
    let label = match pane_id {
        Some(pid) => {
            let pane = find_node_by_id(tab.get("root")?, pid)?;
            collect_terminals_in_value(pane, &mut closed_terminals);
            pane.get("title")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .or_else(|| closed_terminals.first().map(String::as_str))
                .unwrap_or(pid)
                .to_owned()
        }
        None => {
            collect_terminals_in_value(tab.get("root")?, &mut closed_terminals);
            tab.get("name")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .unwrap_or(tab_id)
                .to_owned()
        }
    };

    // Count all terminal occurrences across the entire document to identify shared terminals.
    let mut counts: BTreeMap<String, usize> = BTreeMap::new();
    for sp in spaces {
        if let Some(sp_tabs) = sp.get("tabs").and_then(Value::as_array) {
            for tb in sp_tabs {
                if let Some(root) = tb.get("root") {
                    let mut ts = Vec::new();
                    collect_terminals_in_value(root, &mut ts);
                    for t in ts {
                        *counts.entry(t).or_insert(0) += 1;
                    }
                }
            }
        }
    }
    let mut closed_counts: BTreeMap<String, usize> = BTreeMap::new();
    for t in &closed_terminals {
        *closed_counts.entry(t.clone()).or_insert(0) += 1;
    }
    let shared_terminals: Vec<String> = closed_counts
        .into_iter()
        .filter(|(t, c)| counts.get(t).copied().unwrap_or(0) > *c)
        .map(|(t, _)| t)
        .collect();

    let mut single_tab_space = space.clone();
    if let Some(obj) = single_tab_space.as_object_mut() {
        obj.insert(String::from("tabs"), Value::Array(vec![tab.clone()]));
    }
    let closed_space_json = serde_json::to_string(&single_tab_space).ok()?;

    Some(ClosedEntry {
        id: restore_id,
        label,
        is_tab: pane_id.is_none(),
        closed_space_json,
        pane_id: pane_id.map(str::to_owned),
        space_index,
        tab_index,
        shared_terminals,
    })
}

/// Applies a bounded `WatchLayout` JSON topic patch (`op: "set" | "remove"`) to a cached view value.
pub fn apply_topic_patch(view: &mut Value, patch_json: &str) -> Result<(), LayoutMachineError> {
    let ops: Vec<Value> = serde_json::from_str(patch_json)
        .map_err(|err| LayoutMachineError::InvalidPatch(err.to_string()))?;
    for op in ops {
        let obj = op
            .as_object()
            .ok_or_else(|| LayoutMachineError::InvalidPatch(String::from("op must be object")))?;
        let kind = obj
            .get("op")
            .and_then(Value::as_str)
            .ok_or_else(|| LayoutMachineError::InvalidPatch(String::from("missing op kind")))?;
        let path = obj
            .get("path")
            .and_then(Value::as_array)
            .ok_or_else(|| LayoutMachineError::InvalidPatch(String::from("missing path array")))?;
        match kind {
            "set" => {
                let value = obj.get("value").cloned().unwrap_or(Value::Null);
                apply_patch_set(view, path, value)?;
            }
            "remove" => {
                apply_patch_remove(view, path)?;
            }
            other => {
                return Err(LayoutMachineError::InvalidPatch(format!(
                    "unsupported patch op '{other}'"
                )));
            }
        }
    }
    Ok(())
}

/// Rapid consecutive pane/tab close coalescer (`DP-062`).
///
/// Deduplicates repeated closes and collapses a burst of sibling pane closes that empty a whole
/// tab into a single `CloseTab` write so rapid consecutive closes emit at most one document write.
#[derive(Clone, Debug, Default)]
pub struct CloseCoalescer {
    pending: Vec<LayoutIntent>,
}

impl CloseCoalescer {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    pub fn push(&mut self, intent: LayoutIntent) {
        if !self.pending.contains(&intent) {
            self.pending.push(intent);
        }
    }

    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.pending.is_empty()
    }

    /// Drains queued closes, collapsing bursts that close every pane of a tab into one `CloseTab`.
    pub fn drain_coalesced(&mut self, doc: Option<&Value>) -> Vec<LayoutIntent> {
        let queued = core::mem::take(&mut self.pending);
        if queued.len() <= 1 {
            return queued;
        }
        let Some(doc) = doc else {
            return queued;
        };

        // Group `ClosePane` intents by `(space_id, tab_id)` with identical disposition.
        let mut by_tab: BTreeMap<(String, String), Vec<(String, CloseDisposition)>> =
            BTreeMap::new();
        for intent in &queued {
            if let LayoutIntent::ClosePane {
                space_id,
                tab_id,
                pane_id,
                disposition,
            } = intent
            {
                by_tab
                    .entry((space_id.clone(), tab_id.clone()))
                    .or_default()
                    .push((pane_id.clone(), *disposition));
            }
        }

        let mut collapse_tabs: BTreeMap<(String, String), CloseDisposition> = BTreeMap::new();
        for ((space_id, tab_id), panes) in &by_tab {
            let Some(first_disp) = panes.first().map(|(_, d)| *d) else {
                continue;
            };
            if !panes.iter().all(|(_, d)| *d == first_disp) {
                continue;
            }
            if let Some(root) = find_tab_root(doc, space_id, tab_id) {
                let mut all_ids = Vec::new();
                collect_block_ids(root, &mut all_ids);
                let closed_set: BTreeSet<&str> = panes.iter().map(|(id, _)| id.as_str()).collect();
                if !all_ids.is_empty() && all_ids.iter().all(|id| closed_set.contains(id.as_str()))
                {
                    collapse_tabs.insert((space_id.clone(), tab_id.clone()), first_disp);
                }
            }
        }

        let mut emitted_tabs: BTreeSet<(String, String)> = BTreeSet::new();
        let mut result = Vec::with_capacity(queued.len());
        for intent in queued {
            match intent {
                LayoutIntent::ClosePane {
                    space_id,
                    tab_id,
                    pane_id,
                    disposition,
                } => {
                    let key = (space_id.clone(), tab_id.clone());
                    if let Some(&tab_disp) = collapse_tabs.get(&key) {
                        if emitted_tabs.insert(key) {
                            result.push(LayoutIntent::CloseTab {
                                space_id,
                                tab_id,
                                disposition: tab_disp,
                            });
                        }
                    } else {
                        result.push(LayoutIntent::ClosePane {
                            space_id,
                            tab_id,
                            pane_id,
                            disposition,
                        });
                    }
                }
                other => result.push(other),
            }
        }
        result
    }
}

fn apply_patch_set(
    target: &mut Value,
    path: &[Value],
    value: Value,
) -> Result<(), LayoutMachineError> {
    let Some((last, parents)) = path.split_last() else {
        *target = value;
        return Ok(());
    };
    let mut cursor = target;
    for segment in parents {
        cursor = step_mut(cursor, segment)?;
    }
    if let Some(key) = last.as_str() {
        let obj = cursor.as_object_mut().ok_or_else(|| {
            LayoutMachineError::InvalidPatch(format!("expected object before key '{key}'"))
        })?;
        obj.insert(key.to_owned(), value);
        Ok(())
    } else if let Some(idx) = last.as_u64() {
        let arr = cursor.as_array_mut().ok_or_else(|| {
            LayoutMachineError::InvalidPatch(format!("expected array before index {idx}"))
        })?;
        let slot = usize::try_from(idx)
            .ok()
            .and_then(|i| arr.get_mut(i))
            .ok_or_else(|| {
                LayoutMachineError::InvalidPatch(format!("array index {idx} out of bounds"))
            })?;
        *slot = value;
        Ok(())
    } else {
        Err(LayoutMachineError::InvalidPatch(String::from(
            "invalid path segment",
        )))
    }
}

fn apply_patch_remove(target: &mut Value, path: &[Value]) -> Result<(), LayoutMachineError> {
    let Some((last, parents)) = path.split_last() else {
        *target = Value::Null;
        return Ok(());
    };
    let mut cursor = target;
    for segment in parents {
        cursor = step_mut(cursor, segment)?;
    }
    if let Some(key) = last.as_str() {
        if let Some(obj) = cursor.as_object_mut() {
            obj.remove(key);
        }
        Ok(())
    } else if let Some(idx) = last.as_u64() {
        if let Some(arr) = cursor.as_array_mut()
            && let Ok(idx) = usize::try_from(idx)
            && idx < arr.len()
        {
            arr.remove(idx);
        }
        Ok(())
    } else {
        Err(LayoutMachineError::InvalidPatch(String::from(
            "invalid path segment",
        )))
    }
}

fn step_mut<'a>(
    cursor: &'a mut Value,
    segment: &Value,
) -> Result<&'a mut Value, LayoutMachineError> {
    if let Some(key) = segment.as_str() {
        let obj = cursor.as_object_mut().ok_or_else(|| {
            LayoutMachineError::InvalidPatch(format!("expected object at '{key}'"))
        })?;
        Ok(obj
            .entry(key.to_owned())
            .or_insert_with(|| Value::Object(Map::new())))
    } else if let Some(idx) = segment.as_u64() {
        let arr = cursor.as_array_mut().ok_or_else(|| {
            LayoutMachineError::InvalidPatch(format!("expected array at index {idx}"))
        })?;
        usize::try_from(idx)
            .ok()
            .and_then(|i| arr.get_mut(i))
            .ok_or_else(|| LayoutMachineError::InvalidPatch(format!("index {idx} out of bounds")))
    } else {
        Err(LayoutMachineError::InvalidPatch(String::from(
            "invalid path segment",
        )))
    }
}

fn settled_noop(obsolete: bool) -> PureEditOutcome {
    PureEditOutcome::Settled {
        obsolete,
        created_space_id: None,
        created_tab_id: None,
        created_pane_id: None,
        focused_pane_id: None,
        after: None,
    }
}

fn already_placed(doc: &Value, intent_id: &str) -> bool {
    let ids = layout_ids(intent_id);
    let Some(spaces) = doc.get("spaces").and_then(Value::as_array) else {
        return false;
    };
    for space in spaces {
        if space.get("id").and_then(Value::as_str) == Some(ids.space_id.as_str()) {
            return true;
        }
        if let Some(tabs) = space.get("tabs").and_then(Value::as_array) {
            for tab in tabs {
                if tab.get("id").and_then(Value::as_str) == Some(ids.tab_id.as_str()) {
                    return true;
                }
                if let Some(root) = tab.get("root")
                    && find_node_by_id(root, &ids.pane_id).is_some()
                {
                    return true;
                }
            }
        }
    }
    false
}

fn apply_create_terminal(
    doc: &mut Value,
    intent_id: &str,
    placement: &CreateTerminalPlacement,
    name: Option<&str>,
    started: &StartedTerminal,
) -> Option<(Option<String>, Option<String>, String)> {
    let ids = layout_ids(intent_id);
    let block = make_terminal_block(&ids.pane_id, &started.address, name);
    match placement {
        CreateTerminalPlacement::Space {
            name: sp_name,
            folder,
        } => {
            let spaces = doc.get_mut("spaces")?.as_array_mut()?;
            let mut tab = Map::new();
            tab.insert(String::from("id"), Value::String(ids.tab_id.clone()));
            tab.insert(
                String::from("name"),
                Value::String(name.unwrap_or("Main").to_owned()),
            );
            tab.insert(String::from("root"), block);

            let resolved_folder = folder.as_deref().or(started.cwd.as_deref()).unwrap_or("");
            let resolved_name = sp_name
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .map(str::to_owned)
                .or_else(|| {
                    resolved_folder
                        .rsplit('/')
                        .find(|seg| !seg.is_empty())
                        .map(str::to_owned)
                })
                .unwrap_or_else(|| String::from("Space"));

            let mut space = Map::new();
            space.insert(String::from("id"), Value::String(ids.space_id.clone()));
            space.insert(String::from("name"), Value::String(resolved_name));
            space.insert(
                String::from("folder"),
                Value::String(resolved_folder.to_owned()),
            );
            space.insert(String::from("tabs"), Value::Array(vec![Value::Object(tab)]));
            spaces.push(Value::Object(space));
            Some((Some(ids.space_id), Some(ids.tab_id), ids.pane_id))
        }
        CreateTerminalPlacement::Tab { space_id }
        | CreateTerminalPlacement::TabCurrentDirectory { space_id, .. } => {
            let spaces = doc.get_mut("spaces")?.as_array_mut()?;
            let space = spaces
                .iter_mut()
                .find(|s| s.get("id").and_then(Value::as_str) == Some(space_id.as_str()))?;
            let tabs = space.get_mut("tabs")?.as_array_mut()?;
            let mut tab = Map::new();
            tab.insert(String::from("id"), Value::String(ids.tab_id.clone()));
            if let Some(label) = name {
                tab.insert(String::from("name"), Value::String(label.to_owned()));
            }
            tab.insert(String::from("root"), block);
            tabs.push(Value::Object(tab));
            Some((None, Some(ids.tab_id), ids.pane_id))
        }
        CreateTerminalPlacement::Split {
            space_id,
            tab_id,
            pane_id,
            direction,
        }
        | CreateTerminalPlacement::SplitCurrentDirectory {
            space_id,
            tab_id,
            pane_id,
            direction,
            ..
        } => {
            let root = find_tab_root_mut(doc, space_id, tab_id)?;
            if !split_pane_in_tree(root, pane_id, block, *direction, &ids.group_id) {
                return None;
            }
            Some((None, None, ids.pane_id))
        }
    }
}

fn make_terminal_block(pane_id: &str, terminal: &str, title: Option<&str>) -> Value {
    let mut content = Map::new();
    content.insert(String::from("terminal"), Value::String(terminal.to_owned()));
    let mut block = Map::new();
    block.insert(String::from("id"), Value::String(pane_id.to_owned()));
    block.insert(String::from("type"), Value::String(String::from("block")));
    if let Some(t) = title
        && !t.trim().is_empty()
    {
        block.insert(String::from("title"), Value::String(t.trim().to_owned()));
    }
    block.insert(String::from("content"), Value::Object(content));
    Value::Object(block)
}

fn make_file_block(pane_id: &str, path: &str) -> Value {
    let mut file = Map::new();
    file.insert(String::from("path"), Value::String(path.to_owned()));
    let mut content = Map::new();
    content.insert(String::from("file"), Value::Object(file));
    let mut block = Map::new();
    block.insert(String::from("id"), Value::String(pane_id.to_owned()));
    block.insert(String::from("type"), Value::String(String::from("block")));
    block.insert(String::from("content"), Value::Object(content));
    Value::Object(block)
}

fn make_split_node(id: &str, axis_type: &str, children: Vec<Value>) -> Value {
    let mut node = Map::new();
    node.insert(String::from("id"), Value::String(id.to_owned()));
    node.insert(String::from("type"), Value::String(axis_type.to_owned()));
    node.insert(String::from("children"), Value::Array(children));
    Value::Object(node)
}

fn find_tab_root<'a>(doc: &'a Value, space_id: &str, tab_id: &str) -> Option<&'a Value> {
    let spaces = doc.get("spaces")?.as_array()?;
    let space = spaces
        .iter()
        .find(|s| s.get("id").and_then(Value::as_str) == Some(space_id))?;
    let tabs = space.get("tabs")?.as_array()?;
    let tab = tabs
        .iter()
        .find(|t| t.get("id").and_then(Value::as_str) == Some(tab_id))?;
    tab.get("root")
}

fn find_tab_root_mut<'a>(
    doc: &'a mut Value,
    space_id: &str,
    tab_id: &str,
) -> Option<&'a mut Value> {
    let spaces = doc.get_mut("spaces")?.as_array_mut()?;
    let space = spaces
        .iter_mut()
        .find(|s| s.get("id").and_then(Value::as_str) == Some(space_id))?;
    let tabs = space.get_mut("tabs")?.as_array_mut()?;
    let tab = tabs
        .iter_mut()
        .find(|t| t.get("id").and_then(Value::as_str) == Some(tab_id))?;
    tab.get_mut("root")
}

fn find_node_by_id<'a>(node: &'a Value, id: &str) -> Option<&'a Value> {
    if node.get("id").and_then(Value::as_str) == Some(id) {
        return Some(node);
    }
    if let Some(children) = node.get("children").and_then(Value::as_array) {
        for child in children {
            if let Some(found) = find_node_by_id(child, id) {
                return Some(found);
            }
        }
    }
    None
}

fn find_node_by_id_mut<'a>(node: &'a mut Value, id: &str) -> Option<&'a mut Value> {
    if node.get("id").and_then(Value::as_str) == Some(id) {
        return Some(node);
    }
    if let Some(children) = node.get_mut("children").and_then(Value::as_array_mut) {
        for child in children {
            if let Some(found) = find_node_by_id_mut(child, id) {
                return Some(found);
            }
        }
    }
    None
}

fn find_file_pane_id(node: &Value, path: &str) -> Option<String> {
    if node.get("type").and_then(Value::as_str) == Some("block")
        && node
            .get("content")
            .and_then(|c| c.get("file"))
            .and_then(|f| f.get("path"))
            .and_then(Value::as_str)
            == Some(path)
    {
        return node.get("id").and_then(Value::as_str).map(str::to_owned);
    }
    if let Some(children) = node.get("children").and_then(Value::as_array) {
        for child in children {
            if let Some(found) = find_file_pane_id(child, path) {
                return Some(found);
            }
        }
    }
    None
}

fn split_pane_in_tree(
    node: &mut Value,
    target_pane_id: &str,
    new_block: Value,
    direction: SplitDirection,
    group_id: &str,
) -> bool {
    let desired_type = direction.axis().as_doc_type();
    if node.get("id").and_then(Value::as_str) == Some(target_pane_id) {
        let mut existing = node.clone();
        let parent_size = existing.as_object_mut().and_then(|obj| obj.remove("size"));
        let children = if direction.inserts_before() {
            vec![new_block, existing]
        } else {
            vec![existing, new_block]
        };
        let mut split = make_split_node(group_id, desired_type, children);
        if let (Some(sz), Some(obj)) = (parent_size, split.as_object_mut()) {
            obj.insert(String::from("size"), sz);
        }
        *node = split;
        return true;
    }

    let is_same_axis = node.get("type").and_then(Value::as_str) == Some(desired_type);
    if let Some(children) = node.get_mut("children").and_then(Value::as_array_mut) {
        if is_same_axis
            && let Some(pos) = children
                .iter()
                .position(|c| c.get("id").and_then(Value::as_str) == Some(target_pane_id))
        {
            let insert_at = if direction.inserts_before() {
                pos
            } else {
                pos + 1
            };
            children.insert(insert_at, new_block);
            return true;
        }
        for child in children.iter_mut() {
            if split_pane_in_tree(
                child,
                target_pane_id,
                new_block.clone(),
                direction,
                group_id,
            ) {
                return true;
            }
        }
    }
    false
}

fn remove_node_from_tree(node: &mut Value, target_id: &str) -> Option<Value> {
    let children = node.get_mut("children")?.as_array_mut()?;
    if let Some(pos) = children
        .iter()
        .position(|c| c.get("id").and_then(Value::as_str) == Some(target_id))
    {
        let removed = children.remove(pos);
        if children.len() == 1
            && let Some(mut only) = children.pop()
        {
            if let Some(parent_size) = node.as_object_mut().and_then(|o| o.remove("size"))
                && let Some(o) = only.as_object_mut()
            {
                o.insert(String::from("size"), parent_size);
            }
            *node = only;
        }
        return Some(removed);
    }
    for child in children.iter_mut() {
        if let Some(removed) = remove_node_from_tree(child, target_id) {
            return Some(removed);
        }
    }
    None
}

fn swap_panes(root: &mut Value, a_id: &str, b_id: &str) -> bool {
    let Some(a_clone) = find_node_by_id(root, a_id).cloned() else {
        return false;
    };
    let Some(b_clone) = find_node_by_id(root, b_id).cloned() else {
        return false;
    };
    let mut a_no_size = a_clone;
    let mut b_no_size = b_clone;
    let a_size = a_no_size.as_object_mut().and_then(|o| o.remove("size"));
    let b_size = b_no_size.as_object_mut().and_then(|o| o.remove("size"));
    if let (Some(sz), Some(o)) = (a_size, b_no_size.as_object_mut()) {
        o.insert(String::from("size"), sz);
    }
    if let (Some(sz), Some(o)) = (b_size, a_no_size.as_object_mut()) {
        o.insert(String::from("size"), sz);
    }
    let sentinel = format!("__swap_tmp_{a_id}");
    if let Some(slot_a) = find_node_by_id_mut(root, a_id)
        && let Some(o) = slot_a.as_object_mut()
    {
        o.insert(String::from("id"), Value::String(sentinel.clone()));
    }
    if let Some(slot_b) = find_node_by_id_mut(root, b_id) {
        *slot_b = a_no_size;
    }
    if let Some(slot_a) = find_node_by_id_mut(root, &sentinel) {
        *slot_a = b_no_size;
    }
    true
}

fn close_pane_in_doc(
    doc: &mut Value,
    space_id: &str,
    tab_id: &str,
    pane_id: &str,
) -> (bool, Option<String>) {
    let Some(spaces) = doc.get_mut("spaces").and_then(Value::as_array_mut) else {
        return (false, None);
    };
    let Some(space_idx) = spaces
        .iter()
        .position(|s| s.get("id").and_then(Value::as_str) == Some(space_id))
    else {
        return (false, None);
    };
    let Some(tabs) = spaces
        .get_mut(space_idx)
        .and_then(|space| space.get_mut("tabs"))
        .and_then(Value::as_array_mut)
    else {
        return (false, None);
    };
    let Some(tab_idx) = tabs
        .iter()
        .position(|t| t.get("id").and_then(Value::as_str) == Some(tab_id))
    else {
        return (false, None);
    };
    let Some(root) = tabs.get_mut(tab_idx).and_then(|tab| tab.get_mut("root")) else {
        return (false, None);
    };
    if root.get("id").and_then(Value::as_str) == Some(pane_id) {
        // Closing the sole root pane closes the tab (and space if last tab).
        return close_tab_in_doc(doc, space_id, tab_id);
    }
    if remove_node_from_tree(root, pane_id).is_none() {
        return (false, None);
    }
    let next_focus = first_block_id(root);
    (true, next_focus)
}

fn close_tab_in_doc(doc: &mut Value, space_id: &str, tab_id: &str) -> (bool, Option<String>) {
    let Some(spaces) = doc.get_mut("spaces").and_then(Value::as_array_mut) else {
        return (false, None);
    };
    let Some(space_idx) = spaces
        .iter()
        .position(|s| s.get("id").and_then(Value::as_str) == Some(space_id))
    else {
        return (false, None);
    };
    let Some(tabs) = spaces
        .get_mut(space_idx)
        .and_then(|space| space.get_mut("tabs"))
        .and_then(Value::as_array_mut)
    else {
        return (false, None);
    };
    let Some(tab_idx) = tabs
        .iter()
        .position(|t| t.get("id").and_then(Value::as_str) == Some(tab_id))
    else {
        return (false, None);
    };
    tabs.remove(tab_idx);
    if tabs.is_empty() {
        spaces.remove(space_idx);
        let fallback_space = spaces.get(space_idx.min(spaces.len().saturating_sub(1)));
        let next_focus = fallback_space
            .and_then(|s| s.get("tabs"))
            .and_then(Value::as_array)
            .and_then(|ts| ts.first())
            .and_then(|t| t.get("root"))
            .and_then(first_block_id);
        return (true, next_focus);
    }
    let next_tab_idx = tab_idx.min(tabs.len() - 1);
    let next_focus = tabs
        .get(next_tab_idx)
        .and_then(|tab| tab.get("root"))
        .and_then(first_block_id);
    (true, next_focus)
}

fn restore_closed_in_doc(
    doc: &mut Value,
    entry: &ClosedEntry,
    closed_space: &Value,
    exited: &BTreeSet<String>,
) -> Option<String> {
    let space_id = closed_space.get("id")?.as_str()?;
    let closed_tab = closed_space.get("tabs")?.as_array()?.first()?;
    let tab_id = closed_tab.get("id")?.as_str()?;
    let closed_root = closed_tab.get("root")?;

    let target_pane_val = match entry.pane_id.as_deref() {
        Some(pid) => find_node_by_id(closed_root, pid)?.clone(),
        None => closed_root.clone(),
    };
    let mut terms = Vec::new();
    collect_terminals_in_value(&target_pane_val, &mut terms);
    if !terms.is_empty() && terms.iter().all(|t| exited.contains(t)) {
        return None;
    }

    let spaces = doc.get_mut("spaces")?.as_array_mut()?;
    if let Some(space) = spaces
        .iter_mut()
        .find(|s| s.get("id").and_then(Value::as_str) == Some(space_id))
    {
        let tabs = space.get_mut("tabs")?.as_array_mut()?;
        if let Some(pid) = entry.pane_id.as_deref()
            && let Some(tab) = tabs
                .iter_mut()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(tab_id))
            && let Some(root) = tab.get_mut("root")
        {
            if find_node_by_id(root, pid).is_some() {
                return Some(pid.to_owned());
            }
            if let Some(first_id) = first_block_id(root) {
                let ids = layout_ids(&entry.id);
                if split_pane_in_tree(
                    root,
                    &first_id,
                    target_pane_val.clone(),
                    SplitDirection::Right,
                    &ids.group_id,
                ) {
                    return Some(pid.to_owned());
                }
            }
        }
        // Tab was closed or original pane container gone -> insert tab back at clamped index.
        let insert_at = entry.tab_index.min(tabs.len());
        let mut restored_tab = closed_tab.clone();
        if entry.pane_id.is_some()
            && let Some(tobj) = restored_tab.as_object_mut()
        {
            tobj.insert(String::from("root"), target_pane_val);
        }
        let focus = restored_tab.get("root").and_then(first_block_id);
        tabs.insert(insert_at, restored_tab);
        return focus;
    }

    let insert_at = entry.space_index.min(spaces.len());
    let mut restored_space = closed_space.clone();
    if entry.pane_id.is_some()
        && let Some(tab) = restored_space
            .get_mut("tabs")
            .and_then(Value::as_array_mut)
            .and_then(|ts| ts.first_mut())
        && let Some(tobj) = tab.as_object_mut()
    {
        tobj.insert(String::from("root"), target_pane_val);
    }
    let focus = restored_space
        .get("tabs")
        .and_then(Value::as_array)
        .and_then(|ts| ts.first())
        .and_then(|t| t.get("root"))
        .and_then(first_block_id);
    spaces.insert(insert_at, restored_space);
    focus
}

fn first_block_id(node: &Value) -> Option<String> {
    if node.get("type").and_then(Value::as_str) == Some("block") {
        return node.get("id").and_then(Value::as_str).map(str::to_owned);
    }
    if let Some(children) = node.get("children").and_then(Value::as_array) {
        for child in children {
            if let Some(found) = first_block_id(child) {
                return Some(found);
            }
        }
    }
    None
}

fn collect_block_ids(node: &Value, out: &mut Vec<String>) {
    if node.get("type").and_then(Value::as_str) == Some("block") {
        if let Some(id) = node.get("id").and_then(Value::as_str) {
            out.push(id.to_owned());
        }
        return;
    }
    if let Some(children) = node.get("children").and_then(Value::as_array) {
        for child in children {
            collect_block_ids(child, out);
        }
    }
}

fn collect_terminals_in_value(node: &Value, out: &mut Vec<String>) {
    if node.get("type").and_then(Value::as_str) == Some("block") {
        if let Some(term) = node
            .get("content")
            .and_then(|c| c.get("terminal"))
            .and_then(Value::as_str)
        {
            out.push(term.to_owned());
        }
        return;
    }
    if let Some(children) = node.get("children").and_then(Value::as_array) {
        for child in children {
            collect_terminals_in_value(child, out);
        }
    }
}
