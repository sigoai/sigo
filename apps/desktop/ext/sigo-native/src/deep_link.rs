//! Native window and layout effects for validated Workbench deep links.

use crate::computers::ComputersManager;
use crate::layout::LayoutController;
use crate::state::ShellError;
use crate::web_surface::WebSurfaceController;
use sigo_shell_client::deep_link::{Navigation, connector_sign_in_answer};
pub use sigo_shell_client::deep_link::{
    WorkbenchDeepLink, WorkbenchDeepLinkOutcome, parse_workbench_deep_link,
};

/// Applies a parsed `sigo://` workbench deep link to the native Desktop shell.
pub async fn handle_workbench_deep_link(
    raw: &str,
    layout: &LayoutController,
    computers: &ComputersManager,
    web_surface: &WebSurfaceController,
) -> Result<WorkbenchDeepLinkOutcome, ShellError> {
    if let Some(answer) = connector_sign_in_answer(raw) {
        web_surface.connector_sign_in_returned(answer);
        // It names no target: the answer holds a one-time code, and outcomes are logged.
        return Ok(WorkbenchDeepLinkOutcome {
            handled: true,
            target: None,
        });
    }
    let Some(target) = parse_workbench_deep_link(raw) else {
        return Ok(WorkbenchDeepLinkOutcome {
            handled: false,
            target: None,
        });
    };

    // Bring the native workbench forward whenever a workbench deep link arrives.
    let _ = web_surface.hide();

    let local_env_id = computers
        .snapshot()
        .computers
        .into_iter()
        .find(|entry| entry.is_self)
        .map(|entry| entry.environment_id.into_inner());

    match target.navigation(local_env_id.as_ref()) {
        Navigation::Reveal => {}
        Navigation::Local(intent) => {
            let _ = layout.dispatch_intent_async(intent).await;
        }
        Navigation::Remote(request) => {
            let _ = computers.open_terminal(request).await;
        }
    }

    Ok(WorkbenchDeepLinkOutcome {
        handled: true,
        target: Some(target),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn production_deep_link_dispatch_routes_workbench_and_ignores_unknown_urls() {
        let runtime = crate::runtime::ShellRuntime::new().expect("runtime");
        let store = crate::state::ShellStore::new();
        let workbench = crate::workbench::WorkbenchManager::new(store.clone());
        let layout = LayoutController::new(workbench.clone());
        let account = crate::account::AccountController::from_env_with_override(
            &runtime,
            store.clone(),
            None,
        )
        .expect("account");
        let computers = ComputersManager::new(&runtime, account.clone(), workbench);
        let shortcuts = crate::shortcuts::ShortcutsController::from_env(&runtime);
        let web_surface = WebSurfaceController::from_env(
            store.clone(),
            layout.clone(),
            account,
            computers.clone(),
            &shortcuts,
            crate::updater::UpdaterStore::disabled(store, &runtime),
        );

        let _ = web_surface.open_tab(
            Some(sigo_types::id::TabId::from_static("tab-1")),
            "/workspaces",
            None,
        );
        assert_eq!(
            web_surface.snapshot().presentation,
            crate::web_surface::WebSurfacePresentation::Page
        );

        let open_outcome = runtime
            .handle()
            .block_on(handle_workbench_deep_link(
                "sigo://open",
                &layout,
                &computers,
                &web_surface,
            ))
            .expect("dispatch sigo://open");
        assert!(open_outcome.handled);
        assert_eq!(open_outcome.target, Some(WorkbenchDeepLink::Open));
        assert_eq!(
            web_surface.snapshot().presentation,
            crate::web_surface::WebSurfacePresentation::Workbench
        );

        // Signing in leaves the page in front that asked for it.
        let _ = web_surface.open_tab(
            Some(sigo_types::id::TabId::from_static("tab-1")),
            "/workspaces",
            None,
        );
        let returned = runtime
            .handle()
            .block_on(handle_workbench_deep_link(
                "sh.sigo.desktop://oauth/callback#code=one-time&state=s",
                &layout,
                &computers,
                &web_surface,
            ))
            .expect("dispatch a connector sign-in");
        assert!(returned.handled);
        assert_eq!(returned.target, None);
        assert_eq!(
            web_surface.snapshot().presentation,
            crate::web_surface::WebSurfacePresentation::Page
        );

        let unknown_outcome = runtime
            .handle()
            .block_on(handle_workbench_deep_link(
                "sh.sigo.desktop:/auth/callback#token=retired-fixture",
                &layout,
                &computers,
                &web_surface,
            ))
            .expect("ignore retired sign-in callback");
        assert!(!unknown_outcome.handled);
        assert_eq!(unknown_outcome.target, None);

        runtime.request_shutdown();
    }
}
