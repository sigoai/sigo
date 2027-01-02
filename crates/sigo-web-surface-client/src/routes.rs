//! What the Web surface does with a page, read from its shared address (ADR-0136).

use sigo_types::page_address::{Page, PageAddress, build_page_address, parse_page_address};

/// The page at `route` when the Web surface can show it. A computer, its Spaces and its terminals
/// are native. A route of an older version names no page.
pub(crate) fn surface_page(route: &str) -> Option<PageAddress> {
    let address = parse_page_address(route).ok()?;
    match address.page {
        Page::Computer { .. } | Page::Space { .. } | Page::Terminal { .. } => None,
        _ => Some(address),
    }
}

/// The one spelling of a page, so that two routes of it are equal.
pub(crate) fn route_of(address: &PageAddress) -> String {
    build_page_address(address, None)
}

/// The Settings page that a route opens instead of a page of the Web surface.
pub fn settings_section_for_route(route: &str) -> Option<String> {
    let address = surface_page(route)?;
    matches!(address.page, Page::Home)
        .then(|| settings_section(&address).map(str::to_owned))
        .flatten()
}

/// The Settings page that an address names, whatever page it lies over.
pub(crate) fn settings_section(address: &PageAddress) -> Option<&str> {
    // Settings knows which page holds an old section now, so those names pass through.
    address.settings.as_deref().filter(|section| {
        matches!(
            *section,
            "general"
                | "appearance"
                | "keyboard"
                | "models"
                | "connectors"
                | "account"
                | "plan"
                | "devices"
                | "add-phone"
                | "tokens"
                | "shortcuts"
                | "terminal"
                | "computer"
                | "updates"
                | "notifications"
        )
    })
}

/// The Bot that a page belongs to.
pub(crate) fn bot_of(page: &Page) -> Option<&str> {
    match page {
        Page::Bot { bot_id, .. } | Page::LocalTask { bot_id, .. } => Some(bot_id),
        _ => None,
    }
}

/// Whether the page draws a dialog over the whole window.
pub(crate) fn is_dialog(page: &Page) -> bool {
    matches!(
        page,
        Page::NewBot { .. } | Page::LocalTask { .. } | Page::Connector { .. }
    )
}

pub(crate) fn title_for(page: &Page) -> &'static str {
    match page {
        Page::Explainers
        | Page::Explainer { .. }
        | Page::SharedExplainers { .. }
        | Page::SharedExplainer { .. } => "Explainers",
        Page::Projects { .. } | Page::Project { .. } => "Projects",
        Page::Documents { .. } | Page::Document { .. } => "Documents",
        Page::Workspaces | Page::Workspace { .. } | Page::Tasks { .. } | Page::Task { .. } => {
            "Workspaces"
        }
        _ => "Web",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page(route: &str) -> Page {
        surface_page(route).unwrap().page
    }

    #[test]
    fn each_page_has_its_title() {
        for (route, title) in [
            ("/edgex/projects", "Projects"),
            ("/edgex/documents/plan-0123456789ab", "Documents"),
            ("/edgex/tasks/EDG-1", "Workspaces"),
            ("/workspaces", "Workspaces"),
            ("/explainers/exp-1", "Explainers"),
            ("/edgex/explainers", "Explainers"),
            ("/", "Web"),
            // The name of a View is not the page.
            ("/edgex/tasks?view=explainers", "Workspaces"),
        ] {
            assert_eq!(title_for(&page(route)), title, "{route}");
        }
    }

    #[test]
    fn only_the_root_opens_settings_instead_of_a_page() {
        for section in [
            "appearance",
            "keyboard",
            "account",
            "plan",
            "devices",
            "add-phone",
            "models",
            "connectors",
            "tokens",
            "notifications",
        ] {
            assert_eq!(
                settings_section_for_route(&format!("/?settings={section}")).as_deref(),
                Some(section)
            );
        }
        for route in [
            "/edgex/tasks?workspaceSettings=general",
            "/?settings=unknown",
            "/computers/e-1/bots/b-1?settings=models",
        ] {
            assert_eq!(settings_section_for_route(route), None, "{route}");
        }
    }

    #[test]
    fn new_bot_a_local_task_and_a_connector_are_dialogs() {
        for route in [
            "/computers/e-1/bots/new",
            "/computers/e-1/bots/b-1/tasks/t-1",
            "/computers/e-1/connectors/conn.1",
        ] {
            assert!(is_dialog(&page(route)), "{route}");
        }
        for route in [
            "/computers/e-1/bots/b-1?connectors=show",
            "/computers/e-1/bots/b-1?conversation=new",
            "/edgex/tasks/EDG-1",
        ] {
            assert!(!is_dialog(&page(route)), "{route}");
        }
    }

    #[test]
    fn native_places_and_routes_of_older_versions_are_no_page_here() {
        for route in [
            "",
            "/computers/e-1",
            "/computers/e-1/spaces/core/sp-1",
            "/computers/e-1/terminals/core/t-1",
            "/?bot=b-1&env=e-1",
            "/?bot=b-1&env=e-1&task=t-1",
            "/?connector=conn-1&env=e-1",
            "/?workspaces=ws-1",
            "/?explainers=list",
        ] {
            assert_eq!(surface_page(route), None, "{route}");
        }
    }
}
