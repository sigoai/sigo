use crate::{
    LayoutController, LayoutShellIntent, LayoutShellSnapshot, ShellError, WebSurfaceController,
};
use sigo_types::id::{SpaceId, TabId, TerminalId};

pub(crate) async fn dispatch_desktop_layout_intent(
    layout: &LayoutController,
    web_surface: &WebSurfaceController,
    intent: LayoutShellIntent,
) -> Result<LayoutShellSnapshot, ShellError> {
    use LayoutShellIntent::{
        ClosePane, CloseTab, CreateAgentTab, CreateSpace, CreateTab, EnterWorktree,
        EnterWorktreeBranch, FocusTerminal, OpenPeek, SelectSpace, SelectTab,
    };

    enum Target {
        /// Something new, which its intent also puts in front.
        Created,
        Space(SpaceId),
        Tab(TabId),
        Terminal(TerminalId),
        Peek(TerminalId),
    }

    if matches!(
        &intent,
        ClosePane { pane_id: None, .. } | CloseTab { tab_id: None, .. }
    ) && web_surface.close_foreground().await
    {
        return Ok(layout.snapshot());
    }
    let navigation = match &intent {
        CreateSpace { .. }
        | CreateTab { .. }
        | CreateAgentTab { .. }
        | EnterWorktree { .. }
        | EnterWorktreeBranch { .. } => Some(Target::Created),
        SelectSpace { space_id, .. } => Some(Target::Space(space_id.clone())),
        SelectTab { tab_id, .. } => Some(Target::Tab(tab_id.clone())),
        FocusTerminal { terminal_id, .. } => Some(Target::Terminal(terminal_id.clone())),
        OpenPeek { terminal_id, .. } => Some(Target::Peek(terminal_id.clone())),
        _ => None,
    }
    .map(|target| (web_surface.begin_workbench_navigation(), target));
    let updated = layout.dispatch_intent_async(intent).await?;
    if let Some((epoch, target)) = navigation {
        let selected = match target {
            Target::Created => true,
            Target::Space(id) => updated.active_space_id.as_ref() == Some(&id),
            Target::Tab(id) => updated.active_tab_id.as_ref() == Some(&id),
            Target::Terminal(id) => updated
                .panes
                .iter()
                .any(|pane| pane.focused && pane.terminal_id.as_ref() == Some(&id)),
            Target::Peek(id) => updated.peek.open && updated.peek.terminal_id.as_ref() == Some(&id),
        };
        if updated.connected && selected {
            web_surface.complete_workbench_navigation(epoch);
        }
    }
    Ok(updated)
}
