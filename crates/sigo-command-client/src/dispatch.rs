//! Desktop command routing and the typed effects executed by the platform.

use crate::{
    Command, Controller, KeyOwner, MenuAvailability, MenuItemId, PaletteChange, QuickSwitchPhase,
    ShortcutError, diagnostic_press, event_to_canonical_keystroke, key_owner, menu_availability,
    normalize_keystroke, route_binding,
};
use crate::{ShortcutKeyEvent, ShortcutsSnapshot, ordered_spaces, step_selection};
use sigo_terminal_client::KeyMods;
use sigo_types::BoxFuture;
use sigo_types::id::{CoreId, EnvironmentId, PaletteItemId, PaneId, SpaceId, TabId, TerminalId};

/// Current navigation choices, sampled once per command at the Desktop boundary.
#[derive(Default)]
pub struct Layout {
    /// The Computer and core in front. The other IDs mean something only on it.
    pub target: Option<(EnvironmentId, CoreId)>,
    pub active: Option<SpaceId>,
    pub focused: Option<PaneId>,
    pub spaces: Vec<SpaceId>,
    pub tabs: Vec<TabId>,
    pub terminals: Vec<TerminalId>,
    pub can_split: bool,
    pub scratch_focused: bool,
}

fn palette_step(
    snap: &ShortcutsSnapshot,
    event: &ShortcutKeyEvent,
    layout: &Layout,
    visits: Vec<SpaceId>,
) -> Option<PaletteItemId> {
    let delta = if matches!(event.key.as_str(), "j" | "J" | "n" | "N") {
        1
    } else {
        -1
    };
    let selected = snap
        .palette_selected_id
        .as_ref()
        .map_or("", PaletteItemId::as_str);
    let candidates: Vec<PaletteItemId> = match snap.palette_scope_stack.last().map(String::as_str) {
        Some("spaces") => ordered_spaces(visits, &layout.spaces, layout.active.as_ref())
            .iter()
            .filter_map(|id| id.as_str().parse().ok())
            .collect(),
        Some(scope) if scope.starts_with("inside:") => layout
            .tabs
            .iter()
            .filter_map(|id| id.as_str().parse().ok())
            .collect(),
        _ => layout
            .spaces
            .iter()
            .map(SpaceId::as_str)
            .chain(layout.terminals.iter().map(TerminalId::as_str))
            .filter_map(|id| id.parse().ok())
            .collect(),
    };
    step_selection(&candidates, selected, delta)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Direction {
    Left,
    Right,
    Up,
    Down,
}

pub enum Action {
    NewSpace,
    NewTab,
    ClosePane,
    CloseTab,
    ReopenClosed,
    StepTab(isize),
    StepPane(isize),
    InsertFile,
    CopyTerminalId,
    SelectTab(TabId),
    SelectSpace(SpaceId),
    Split(Direction),
    ToggleZoom,
    ToggleScratchZoom,
    ToggleSidebar,
    ToggleScratch,
    Font(i8),
}

pub trait DispatchPort: Sync {
    fn layout(&self) -> Layout;
    fn dispatch(&self, action: Action) -> BoxFuture<'_, Result<Layout, ShortcutError>>;
    fn focus(&self, pane: &PaneId);
    fn send_key(&self, pane: &PaneId, event: &ShortcutKeyEvent) -> Option<bool>;
    fn page_zoom(&self, keystroke: &str) -> bool;
}

fn layout_action(action: &str, layout: &Layout) -> Option<Action> {
    Some(match action {
        "new-tab" => Action::NewTab,
        "close-pane" => Action::ClosePane,
        "close-tab" => Action::CloseTab,
        "reopen-closed" => Action::ReopenClosed,
        "previous-tab" => Action::StepTab(-1),
        "next-tab" => Action::StepTab(1),
        "previous-pane" => Action::StepPane(-1),
        "next-pane" => Action::StepPane(1),
        "insert-file" => Action::InsertFile,
        "copy-terminal-id" => Action::CopyTerminalId,
        "toggle-pane-zoom" if layout.scratch_focused => Action::ToggleScratchZoom,
        "toggle-pane-zoom" => Action::ToggleZoom,
        "toggle-sidebar" => Action::ToggleSidebar,
        "toggle-scratch" => Action::ToggleScratch,
        "font-increase" => Action::Font(1),
        "font-decrease" => Action::Font(-1),
        "font-reset" => Action::Font(0),
        "split-right" if layout.can_split => Action::Split(Direction::Right),
        "split-left" if layout.can_split => Action::Split(Direction::Left),
        "split-down" if layout.can_split => Action::Split(Direction::Down),
        "split-up" if layout.can_split => Action::Split(Direction::Up),
        "select-last-tab" => Action::SelectTab(layout.tabs.last()?.clone()),
        other => {
            let index = other
                .strip_prefix("select-tab-")?
                .parse::<usize>()
                .ok()?
                .checked_sub(1)?;
            Action::SelectTab(layout.tabs.get(index)?.clone())
        }
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CommandOutcome {
    Stale,
    Unavailable,
    Executed,
}

impl CommandOutcome {
    #[must_use]
    pub const fn executed(self) -> bool {
        matches!(self, Self::Executed)
    }

    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Stale => "stale",
            Self::Unavailable => "unavailable",
            Self::Executed => "executed",
        }
    }
}

pub struct MenuResult {
    pub item_id: MenuItemId,
    pub outcome: CommandOutcome,
    pub menu_generation: u64,
    pub target_space_id: Option<SpaceId>,
}

pub struct KeyOutcome {
    pub handled_by: &'static str,
    pub action: String,
    pub keystroke: String,
    pub consumed: bool,
    pub sent_to_pty: bool,
    pub snapshot: ShortcutsSnapshot,
}

impl KeyOutcome {
    fn consumed(
        handled_by: &'static str,
        action: impl Into<String>,
        keystroke: &str,
        snapshot: ShortcutsSnapshot,
    ) -> Self {
        Self {
            handled_by,
            action: action.into(),
            keystroke: keystroke.to_owned(),
            consumed: true,
            sent_to_pty: false,
            snapshot,
        }
    }

    fn pass_through(
        handled_by: &'static str,
        keystroke: &str,
        snapshot: ShortcutsSnapshot,
    ) -> Self {
        Self {
            handled_by,
            action: String::new(),
            keystroke: keystroke.to_owned(),
            consumed: false,
            sent_to_pty: false,
            snapshot,
        }
    }
}

impl Controller {
    pub async fn invoke_menu_item(
        &self,
        item: &MenuItemId,
        expected_generation: Option<u64>,
        expected_space: Option<&SpaceId>,
        port: &dyn DispatchPort,
    ) -> Result<MenuResult, ShortcutError> {
        let current = self.snapshot();
        let target = port
            .layout()
            .active
            .or_else(|| current.menu_target_space_id.clone());
        let availability = menu_availability(
            &current,
            item,
            expected_generation,
            expected_space,
            target.as_ref(),
        );
        let outcome = match availability {
            MenuAvailability::Stale => CommandOutcome::Stale,
            MenuAvailability::Unavailable => CommandOutcome::Unavailable,
            MenuAvailability::Enabled => self.execute(item.as_ref(), port).await?,
        };
        let updated = self
            .apply(Command::CommandResult {
                action: item.as_ref().to_owned(),
                outcome,
            })
            .await?;
        Ok(MenuResult {
            item_id: item.clone(),
            outcome,
            menu_generation: updated.menu_generation,
            target_space_id: target,
        })
    }

    async fn execute(
        &self,
        action: &str,
        port: &dyn DispatchPort,
    ) -> Result<CommandOutcome, ShortcutError> {
        let layout = port.layout();
        match action {
            "command-palette" | "search-commands" | "search-spaces" => {
                let scope = match action {
                    "search-commands" => "commands",
                    "search-spaces" => "spaces",
                    _ => "",
                };
                self.apply(Command::OpenPalette {
                    scope: scope.to_owned(),
                    restore: layout.focused,
                })
                .await?;
                if scope == "spaces" {
                    let ordered =
                        ordered_spaces(self.visit_order(), &layout.spaces, layout.active.as_ref());
                    let first = ordered.first().and_then(|id| id.as_str().parse().ok());
                    self.apply(Command::Palette(PaletteChange::Select(first)))
                        .await?;
                }
            }
            "settings" | "keyboard-settings" => {
                let section = if action == "settings" { "" } else { "keyboard" };
                self.apply(Command::Settings {
                    open: true,
                    section: section.to_owned(),
                })
                .await?;
            }
            "new-space" => {
                let mut next = port.dispatch(Action::NewSpace).await?;
                // One on another target is in front already.
                if next.target == layout.target
                    && let Some(created) = next.spaces.iter().find(|id| !layout.spaces.contains(id))
                    && next.active.as_ref() != Some(created)
                {
                    next = port.dispatch(Action::SelectSpace(created.clone())).await?;
                }
                if let Some(id) = next.active {
                    self.apply(Command::Visit(id)).await?;
                }
            }
            "new-terminal" => {
                if layout.active.is_none() {
                    return Ok(CommandOutcome::Unavailable);
                }
                self.apply(Command::SetNewTerminalDialog {
                    open: true,
                    target: layout.active,
                })
                .await?;
            }
            _ => {
                let Some(effect) = layout_action(action, &layout) else {
                    return Ok(CommandOutcome::Unavailable);
                };
                port.dispatch(effect).await?;
            }
        }
        Ok(CommandOutcome::Executed)
    }
    pub async fn dispatch_key_event(
        &self,
        event: &ShortcutKeyEvent,
        port: &dyn DispatchPort,
    ) -> Result<KeyOutcome, ShortcutError> {
        let key = event_to_canonical_keystroke(event);
        let current = self.snapshot();
        let mut owner = key_owner(&current, event, &key);
        if matches!(owner, KeyOwner::Palette) {
            if let Some(outcome) = self.palette_key(event, &key, &current, port).await? {
                return Ok(outcome);
            }
            if event.focus == "paletteSearch" {
                return Ok(KeyOutcome::pass_through("palette-input", &key, current));
            }
            owner = route_binding(&current, event, &key);
        }
        match owner {
            KeyOwner::Ime => {
                let updated = if matches!(
                    current.palette_quick_switch_phase,
                    QuickSwitchPhase::Held | QuickSwitchPhase::Switching
                ) {
                    self.apply(Command::Palette(PaletteChange::QuickSwitch(
                        QuickSwitchPhase::Open,
                    )))
                    .await?
                } else {
                    current
                };
                Ok(KeyOutcome::pass_through("ime", &key, updated))
            }
            KeyOwner::QuickSwitchRelease => self.release(current, port).await,
            KeyOwner::Editor => Ok(KeyOutcome::pass_through("editor", &key, current)),
            KeyOwner::Diagnostic => {
                let (owner, action, executable) =
                    diagnostic_press(&current, event, &key, port.page_zoom(&key));
                let updated = self
                    .apply(Command::DiagnosticPress {
                        chord: key.clone(),
                        owner,
                        action: action.clone(),
                        executable,
                    })
                    .await?;
                Ok(KeyOutcome::consumed("diagnostic", action, &key, updated))
            }
            KeyOwner::Binding(binding) => {
                if event.repeat && !binding.repeat {
                    return Ok(KeyOutcome::consumed(
                        "keymap-repeat-ignored",
                        binding.action,
                        &key,
                        current,
                    ));
                }
                let outcome = self.execute(&binding.action, port).await?;
                let updated = self
                    .apply(Command::CommandResult {
                        action: binding.action.clone(),
                        outcome,
                    })
                    .await?;
                Ok(KeyOutcome::consumed(
                    "keymap",
                    binding.action,
                    &key,
                    updated,
                ))
            }
            KeyOwner::Terminal => {
                let id = event.pane_id.clone().or_else(|| port.layout().focused);
                let Some(id) = id else {
                    return Ok(KeyOutcome::pass_through("none", &key, current));
                };
                let Some(sent) = port.send_key(&id, event) else {
                    return Ok(KeyOutcome::pass_through("none", &key, current));
                };
                Ok(KeyOutcome {
                    handled_by: "terminal",
                    action: String::new(),
                    keystroke: key,
                    consumed: sent,
                    sent_to_pty: sent,
                    snapshot: self.snapshot(),
                })
            }
            KeyOwner::Release | KeyOwner::None | KeyOwner::Palette => {
                Ok(KeyOutcome::pass_through("none", &key, current))
            }
        }
    }

    async fn select_space(
        &self,
        id: SpaceId,
        port: &dyn DispatchPort,
    ) -> Result<(), ShortcutError> {
        port.dispatch(Action::SelectSpace(id.clone())).await?;
        self.apply(Command::Visit(id)).await?;
        Ok(())
    }

    async fn release(
        &self,
        snap: ShortcutsSnapshot,
        port: &dyn DispatchPort,
    ) -> Result<KeyOutcome, ShortcutError> {
        let (action, command) = match snap.palette_quick_switch_phase {
            QuickSwitchPhase::Held => (
                "keep-open",
                Command::Palette(PaletteChange::QuickSwitch(QuickSwitchPhase::Open)),
            ),
            QuickSwitchPhase::Switching => {
                if let Some(id) = selected_space(&snap, &port.layout()) {
                    self.select_space(id, port).await?;
                }
                ("commit-space", Command::ClosePalette)
            }
            _ => return Ok(KeyOutcome::pass_through("none", "meta", snap)),
        };
        Ok(KeyOutcome::consumed(
            "palette-quick-switch",
            action,
            "meta",
            self.apply(command).await?,
        ))
    }

    async fn palette_key(
        &self,
        event: &ShortcutKeyEvent,
        key: &str,
        snap: &ShortcutsSnapshot,
        port: &dyn DispatchPort,
    ) -> Result<Option<KeyOutcome>, ShortcutError> {
        let handled = |handler, action, updated| {
            Ok(Some(KeyOutcome::consumed(handler, action, key, updated)))
        };
        if event.modifiers == KeyMods::CTRL
            && matches!(
                event.key.as_str(),
                "j" | "J" | "k" | "K" | "n" | "N" | "p" | "P"
            )
        {
            let next = palette_step(snap, event, &port.layout(), self.visit_order())
                .or_else(|| snap.palette_selected_id.clone());
            let action = if matches!(event.key.as_str(), "j" | "J" | "n" | "N") {
                "palette-next-item"
            } else {
                "palette-prev-item"
            };
            return handled(
                "palette-navigation",
                action,
                self.apply(Command::Palette(PaletteChange::Select(next)))
                    .await?,
            );
        }
        let search_spaces = snap
            .registered_bindings
            .iter()
            .find(|binding| binding.action == "search-spaces")
            .map_or_else(
                || String::from("cmd+p"),
                |binding| normalize_keystroke(&binding.keystroke),
            );
        if key == search_spaces
            && snap.palette_scope_stack.last().map(String::as_str) == Some("spaces")
        {
            if event.repeat {
                return handled("palette-quick-switch", "repeat-ignored", snap.clone());
            }
            let layout = port.layout();
            let ordered =
                ordered_spaces(self.visit_order(), &layout.spaces, layout.active.as_ref());
            let selected = snap
                .palette_selected_id
                .as_ref()
                .map_or("", PaletteItemId::as_str);
            let next =
                step_selection(&ordered, selected, 1).and_then(|id| id.as_str().parse().ok());
            return handled(
                "palette-quick-switch",
                "advance-space",
                self.apply(Command::Palette(PaletteChange::AdvanceSpace(next)))
                    .await?,
            );
        }
        if key == "cmd+k" && !event.repeat {
            return handled(
                "palette-actions",
                "toggle-actions",
                self.apply(Command::Palette(PaletteChange::ToggleActions))
                    .await?,
            );
        }
        if event.key == "Escape" && matches!(event.modifiers, KeyMods::NONE | KeyMods::SUPER) {
            let (handler, action, command) = escape(snap);
            let close = matches!(command, Command::ClosePalette);
            let updated = self.apply(command).await?;
            if close && let Some(pane) = &snap.palette_restore_pane_id {
                port.focus(pane);
            }
            return handled(handler, action, updated);
        }
        if event.modifiers != KeyMods::NONE {
            return Ok(None);
        }
        if event.key == "Tab" {
            let layout = port.layout();
            if let Some(id) = selected_space(snap, &layout).or(layout.active) {
                let first = layout
                    .tabs
                    .first()
                    .and_then(|tab| tab.as_str().parse().ok());
                let command = Command::Palette(PaletteChange::PushScope {
                    scope: format!("inside:{id}"),
                    first,
                });
                return handled("palette-grammar", "push-scope", self.apply(command).await?);
            }
        }
        if event.key == "Enter" {
            let layout = port.layout();
            if let Some(id) = selected_space(snap, &layout) {
                self.select_space(id, port).await?;
                return handled(
                    "palette-commit",
                    "select-space",
                    self.apply(Command::ClosePalette).await?,
                );
            }
            if let Some(id) = layout.tabs.into_iter().find(|tab| {
                snap.palette_selected_id
                    .as_ref()
                    .is_some_and(|id| id.as_str() == tab.as_str())
            }) {
                port.dispatch(Action::SelectTab(id)).await?;
                return handled(
                    "palette-commit",
                    "select-tab",
                    self.apply(Command::ClosePalette).await?,
                );
            }
        }
        Ok(None)
    }
}

fn selected_space(snap: &ShortcutsSnapshot, layout: &Layout) -> Option<SpaceId> {
    let selected = snap.palette_selected_id.as_ref()?;
    layout
        .spaces
        .iter()
        .find(|id| selected.as_str() == id.as_str())
        .cloned()
}

fn escape(snap: &ShortcutsSnapshot) -> (&'static str, &'static str, Command) {
    if snap.palette_quick_switch_phase == QuickSwitchPhase::Switching {
        return (
            "palette-quick-switch",
            "cancel-quick-switch",
            Command::ClosePalette,
        );
    }
    let (action, effect) = if snap.palette.actions_open {
        ("close-actions", PaletteChange::CloseActions)
    } else if !snap.palette_query.is_empty() {
        ("clear-query", PaletteChange::ClearQuery)
    } else if !snap.palette_scope_stack.is_empty() {
        ("pop-scope", PaletteChange::PopScope)
    } else {
        return ("palette-grammar", "close-palette", Command::ClosePalette);
    };
    ("palette-grammar", action, Command::Palette(effect))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tab_dispatch_never_underflows_or_selects_an_absent_tab() {
        let layout = Layout {
            tabs: vec![TabId::from_static("one"), TabId::from_static("two")],
            ..Layout::default()
        };
        assert!(layout_action("select-tab-0", &layout).is_none());
        assert!(layout_action("select-tab-3", &layout).is_none());
        assert!(
            matches!(layout_action("select-last-tab", &layout), Some(Action::SelectTab(id)) if id.as_str() == "two")
        );
    }

    #[test]
    fn palette_navigation_prefers_the_most_recent_inactive_space() {
        let active = SpaceId::from_static("active");
        let recent = SpaceId::from_static("recent");
        let layout = Layout {
            spaces: vec![active.clone(), recent.clone()],
            active: Some(active),
            ..Layout::default()
        };
        let event: ShortcutKeyEvent =
            serde_json::from_str(r#"{"key":"j","ctrl":true,"focus":"paletteSearch"}"#).unwrap();
        let mut snapshot = ShortcutsSnapshot::default();
        snapshot.palette_scope_stack.push("spaces".into());
        let step = palette_step(&snapshot, &event, &layout, Vec::new()).unwrap();
        assert_eq!(step.as_str(), recent.as_str());
    }
}
