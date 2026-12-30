use super::{LayoutController, LayoutShellSnapshot, PEEK_PANE_ID, PaneResizeVm};
use crate::binding_id::JsId;
use crate::bindings::layout::snapshot::{
    PaneChromeVm, PaneSplitVm, PeekHelperVm, PeekSnapshotVm, PeekTerminalVm, SpaceSummaryVm,
    StageDividerRectVm, StagePaneRectVm, TabSummaryVm, UndoToastVm,
};
use sigo_layout_client::{AgentState, LayoutSceneView, SplitDirection};
use sigo_terminal_client::ControlPhase;
use sigo_types::id::PaneId;
use std::collections::HashSet;
use std::sync::atomic::Ordering;

impl LayoutController {
    pub(super) fn peek_snapshot(&self, view: &LayoutSceneView) -> PeekSnapshotVm {
        match &view.peek {
            Some(p) => {
                let live_peek = self
                    .inner
                    .workbench
                    .terminal_pane(&PaneId::from_static(PEEK_PANE_ID))
                    .filter(|pane| !pane.awaits_first_mount())
                    .map(|tp| tp.view_model());
                let (cols, rows) = match live_peek {
                    Some(vm) => (vm.cols, vm.rows),
                    None => (p.initial_cols, p.initial_rows),
                };
                PeekSnapshotVm {
                    open: true,
                    pane_id: PaneId::from_static(PEEK_PANE_ID).into(),
                    terminal_id: p.terminal_id.clone().into(),
                    title: p.title.clone(),
                    parent_terminal_id: p.parent_terminal_id.clone().into(),
                    parent_title: p.parent_title.clone().unwrap_or_default(),
                    agent_state: p.status.into(),
                    control_mode: p.control_mode.into(),
                    fit_mode: p.fit_mode.into(),
                    board_state: p.board_state().into(),
                    terminal: if p.loading {
                        PeekTerminalVm::Loading
                    } else if p.exited {
                        PeekTerminalVm::Exited {
                            exit_code: p.exit_code,
                        }
                    } else {
                        PeekTerminalVm::Ready
                    },
                    cols,
                    rows,
                    menu_open: p.menu_open,
                    depth: u32::try_from(p.back_stack.len()).unwrap_or(u32::MAX),
                    helpers: p
                        .helper_terminals
                        .iter()
                        .map(|h| PeekHelperVm {
                            terminal_id: h.terminal_id.clone().into(),
                            title: h.title.clone(),
                            agent_state: h.status.into(),
                        })
                        .collect(),
                }
            }
            None => PeekSnapshotVm::default(),
        }
    }

    pub(super) fn build_snapshot(&self, view: &LayoutSceneView) -> LayoutShellSnapshot {
        let spaces: Vec<SpaceSummaryVm> = view
            .model
            .spaces
            .iter()
            .map(|s| SpaceSummaryVm {
                id: s.id.clone().into(),
                name: s
                    .name
                    .clone()
                    .filter(|n| !n.trim().is_empty())
                    .unwrap_or_else(|| s.id.to_string()),
                folder: s.folder.clone().unwrap_or_default(),
                tab_count: u32::try_from(s.tabs.len()).unwrap_or(u32::MAX),
                active: view.active_space_id.as_ref() == Some(&s.id),
            })
            .collect();

        let active_space = view
            .active_space_id
            .as_ref()
            .and_then(|id| view.model.space(id));

        let tabs: Vec<TabSummaryVm> = active_space
            .map(|space| {
                space
                    .tabs
                    .iter()
                    .map(|t| TabSummaryVm {
                        id: t.id.clone().into(),
                        name: t
                            .name
                            .clone()
                            .filter(|n| !n.trim().is_empty())
                            .unwrap_or_else(|| t.id.to_string()),
                        pane_count: u32::try_from(t.panes().len()).unwrap_or(u32::MAX),
                        available: t.is_available(),
                        active: view.active_tab_id.as_ref() == Some(&t.id),
                    })
                    .collect()
            })
            .unwrap_or_default();

        let active_tab = active_space.and_then(|space| {
            view.active_tab_id
                .as_ref()
                .and_then(|tid| space.tabs.iter().find(|t| &t.id == tid))
        });

        let agent_states = self
            .inner
            .agent_states
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let drag_viewer_lock = view
            .divider_drag
            .as_ref()
            .is_some_and(|d| !d.should_resize_pty());
        let visible_set: HashSet<&PaneId> = view.visible_pane_ids.iter().collect();

        let panes: Vec<PaneChromeVm> = active_tab
            .map(|tab| {
                let all_panes = tab.panes();
                let solo = all_panes.len() == 1;
                all_panes
                    .into_iter()
                    .map(|p| {
                        let tid = p.terminal_id();
                        let live_vm = self
                            .inner
                            .workbench
                            .terminal_pane(&p.id)
                            .map(|tp| tp.view_model());
                        let title = p
                            .title
                            .clone()
                            .filter(|t| !t.trim().is_empty())
                            .or_else(|| {
                                live_vm
                                    .as_ref()
                                    .map(|v| v.title.clone())
                                    .filter(|t| !t.trim().is_empty())
                            })
                            .unwrap_or_else(|| {
                                tid.map_or_else(|| p.id.to_string(), ToString::to_string)
                            });
                        let agent_state = tid
                            .and_then(|id| agent_states.get(id))
                            .copied()
                            .unwrap_or(AgentState::Idle)
                            .into();
                        let (cols, rows, control_state, exited) = match live_vm {
                            Some(vm) => (
                                vm.cols,
                                vm.rows,
                                vm.control_state.into(),
                                vm.unmounted_reason.is_some(),
                            ),
                            None => (80, 24, ControlPhase::Observing.into(), false),
                        };
                        PaneChromeVm {
                            pane_id: p.id.clone().into(),
                            terminal_id: tid.cloned().into(),
                            title,
                            agent_state,
                            control_state,
                            cols,
                            rows,
                            visible: visible_set.contains(&p.id),
                            focused: view.focused_pane_id.as_ref() == Some(&p.id),
                            exited,
                            split: PaneSplitVm {
                                zoomed: view.zoomed_pane_id.as_ref() == Some(&p.id),
                                solo,
                                fit_locked: drag_viewer_lock
                                    && control_state == ControlPhase::Observing.into(),
                            },
                        }
                    })
                    .collect()
            })
            .unwrap_or_default();

        let solved = self.solve_active_geometry(view);

        let stage_panes: Vec<StagePaneRectVm> = solved
            .panes
            .iter()
            .map(|pane| StagePaneRectVm::new(pane, solved.panes.len() == 1))
            .collect();

        let kept_panes = self.kept_tabs().panes(
            &view.model,
            view.active_space_id.as_ref(),
            view.active_tab_id.as_ref(),
            self.current_stage_size(),
        );
        let kept_panes = kept_panes
            .iter()
            .map(|pane| StagePaneRectVm::new(&pane.rect, pane.alone).hidden())
            .collect();

        let stage_dividers: Vec<StageDividerRectVm> = solved
            .dividers
            .iter()
            .map(|d| StageDividerRectVm {
                split_id: d.split_id.clone().into(),
                axis: d.axis.into(),
                divider_index: u32::try_from(d.divider_index).unwrap_or(u32::MAX),
                x: d.rect.x,
                y: d.rect.y,
                width: d.rect.width,
                height: d.rect.height,
                container_extent: d.container_extent,
            })
            .collect();

        let stage_gap = solved.gap;

        let peek = self.peek_snapshot(view);
        let undo_toast = match &view.undo_toast {
            Some(t) => UndoToastVm {
                visible: true,
                seq: t.seq,
                variant: t.variant.as_str().into(),
                text: t.text.clone(),
                detail: t.detail.clone().unwrap_or_default(),
                can_undo: t.can_undo,
            },
            None => UndoToastVm::default(),
        };

        let worktree_picker = self.worktree_picker().snapshot().into();

        let (pane_edit_notice_id, pane_edit_notice) = self
            .inner
            .pane_edit_notice
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        LayoutShellSnapshot {
            pane_edit_notice_id,
            pane_edit_notice,
            connected: true,
            environment_id: self.environment_of_layout().into(),
            core_id: view.core_id.clone().into(),
            version: view.version,
            window_title: view.window_title.clone(),
            theme: view.theme.into(),
            full_screen: view.chrome.full_screen,
            sidebar_toggle_x: view.chrome.sidebar_toggle_x,
            search_icon_x: view.chrome.search_icon_x,
            sidebar_toggle_aligned_with_search: view.chrome.sidebar_toggle_aligned_with_search,
            active_space_id: view.active_space_id.clone().into(),
            active_tab_id: view.active_tab_id.clone().into(),
            focused_pane_id: view.focused_pane_id.clone().into(),
            waiting_pane_ids: js_ids(&view.waiting_pane_ids),
            #[cfg(target_os = "macos")]
            pending_input_recovery_ids: self
                .pending_input()
                .recovery_ids()
                .into_iter()
                .map(Into::into)
                .collect(),
            #[cfg(not(target_os = "macos"))]
            pending_input_recovery_ids: Vec::new(),
            closing_pane_ids: js_ids(&view.closing_pane_ids),
            pane_edit_frame: view.pane_edit_frame,
            zoomed_pane_id: view.zoomed_pane_id.clone().into(),
            focus_directions: focus_direction_names(&view.focus_directions),
            spaces,
            tabs,
            panes,
            stage_panes,
            kept_panes,
            stage_dividers,
            stage_gap,
            pane_resize: PaneResizeVm::from_view(view),
            peek,
            undo_toast,
            close_question: self.close_question(),
            closing_terminal_ids: js_ids(&view.closing_terminal_ids),
            worktree_picker,
            closed_history_len: u32::try_from(view.closed_history_len).unwrap_or(u32::MAX),
            edit_write_count: view.edit_write_count,
            live_resize_present_count: self.inner.live_resize_presents.load(Ordering::Acquire),
            last_copied_terminal_id: self.copied_terminal().into(),
        }
    }

    pub(super) fn kept_tabs(&self) -> std::sync::MutexGuard<'_, sigo_layout_client::KeptTabs> {
        self.inner
            .kept_tabs
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub(super) fn publish_from_view(&self, view: &LayoutSceneView) -> LayoutShellSnapshot {
        {
            let mut kept = self.kept_tabs();
            kept.retain_in(&view.model);
            if let Some(tab_id) = &view.active_tab_id {
                kept.bring_to_front(tab_id);
            }
        }
        self.publish_view(view, self.build_snapshot(view))
    }

    pub(super) fn publish_view(
        &self,
        view: &LayoutSceneView,
        next: LayoutShellSnapshot,
    ) -> LayoutShellSnapshot {
        #[cfg(target_os = "macos")]
        crate::appkit::resize_keys::set_active(!next.pane_resize.pane_id.is_empty());
        let previous = self.inner.scene_tx.send_replace(Some(view.clone()));
        #[cfg(target_os = "macos")]
        if let Some(id) = keyboard_pane(view)
            && previous.as_ref().and_then(keyboard_pane).as_ref() != Some(&id)
        {
            crate::appkit::pane::queue_focus(crate::appkit::pane::FocusRequest::Layout(id));
        }
        #[cfg(not(target_os = "macos"))]
        drop(previous);
        let _ = self.inner.snapshot_tx.send_replace(next.clone());
        next
    }

    pub(super) fn publish_if_changed(&self, view: &LayoutSceneView) -> LayoutShellSnapshot {
        let current = self.snapshot();
        let candidate = self.build_snapshot(view);
        if candidate == current {
            return current;
        }
        self.publish_view(view, candidate)
    }
}

#[cfg(target_os = "macos")]
pub(super) fn keyboard_pane(view: &LayoutSceneView) -> Option<PaneId> {
    if view.peek.is_some() {
        return Some(PaneId::from_static(PEEK_PANE_ID));
    }
    view.focused_pane_id
        .as_ref()
        .filter(|id| view.visible_pane_ids.contains(id))
        .cloned()
}

fn js_ids<T: Clone>(ids: &[T]) -> Vec<JsId<T>> {
    ids.iter().cloned().map(Into::into).collect()
}

fn focus_direction_names(directions: &[SplitDirection]) -> Vec<String> {
    let name = |direction: &SplitDirection| match direction {
        SplitDirection::Left => "left",
        SplitDirection::Right => "right",
        SplitDirection::Up => "up",
        SplitDirection::Down => "down",
    };
    directions.iter().map(|one| name(one).to_owned()).collect()
}
