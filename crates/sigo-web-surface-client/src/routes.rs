pub fn normalize_web_route(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "/".into();
    }
    if trimmed.starts_with('/') || trimmed.starts_with('?') {
        if trimmed.starts_with('?') {
            format!("/{trimmed}")
        } else {
            trimmed.to_owned()
        }
    } else {
        format!("/{trimmed}")
    }
}

pub fn settings_section_for_route(route: &str) -> Option<String> {
    let url = url::Url::parse(&format!("https://desktop.local{route}")).ok()?;
    if url.path() != "/" {
        return None;
    }
    if url.query_pairs().any(|(key, value)| {
        !value.is_empty() && matches!(key.as_ref(), "bot" | "explainers" | "workspaces")
    }) {
        return None;
    }
    settings_section_of(route)
}

/// The Settings page that a route names, whatever else is in it.
pub(crate) fn settings_section_of(route: &str) -> Option<String> {
    let section = query_of_route(route, "settings")?;
    match section.as_str() {
        // Settings knows which page holds an old section now, so those names pass through.
        "general" | "appearance" | "keyboard" | "models" | "connectors" | "account" | "plan"
        | "devices" | "add-phone" | "tokens" | "shortcuts" | "terminal" | "computer"
        | "updates" | "notifications" => Some(section),
        _ => None,
    }
}

/// The first `name` in the query of a route.
pub(crate) fn query_of_route(route: &str, name: &str) -> Option<String> {
    let url = url::Url::parse(&format!("https://desktop.local{route}")).ok()?;
    let (_, value) = url.query_pairs().find(|(key, _)| key == name)?;
    Some(value.into_owned())
}

pub(crate) fn bot_of_route(route: &str) -> Option<String> {
    query_of_route(route, "bot")
}

/// Whether the page draws a dialog over the whole window: New Bot, the card of a Local Task, and
/// signing in to a connector again or reviewing it (`/?connector=<id>&env=<environmentId>`, opened
/// by Settings), a request of a Workspace (`/?request=<id>`), and New Workspace.
pub(crate) fn is_dialog_route(route: &str) -> bool {
    bot_of_route(route).is_some_and(|bot| bot == "new" || route.contains("&task="))
        || ["connector", "request"]
            .iter()
            .any(|name| query_of_route(route, name).is_some())
        || query_of_route(route, "workspaces").as_deref() == Some("new")
}

pub(crate) fn title_for_route(route: &str) -> String {
    if route.contains("explainers=") {
        "Explainers".into()
    } else if route.contains("tab=projects") {
        "Projects".into()
    } else if route.contains("tab=documents") {
        "Documents".into()
    } else if route.contains("workspaces=") {
        "Workspaces".into()
    } else {
        "Web".into()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn normalizes_routes_and_derives_titles() {
        assert_eq!(normalize_web_route(""), "/");
        assert_eq!(normalize_web_route("?workspaces=ws-1"), "/?workspaces=ws-1");
        assert_eq!(
            normalize_web_route("/?explainers=exp-1"),
            "/?explainers=exp-1"
        );
        assert_eq!(
            title_for_route("/?workspaces=ws-1&tab=projects"),
            "Projects"
        );
        assert_eq!(title_for_route("/?explainers=exp-1"), "Explainers");
        assert_eq!(title_for_route("/?settings=appearance"), "Web");
    }

    #[test]
    fn legacy_settings_routes_select_native_sections() {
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
                settings_section_for_route(&format!("/?settings={section}")),
                Some(section.to_owned())
            );
        }
        assert_eq!(
            settings_section_for_route("/?workspaceSettings=models"),
            None
        );
        assert_eq!(settings_section_for_route("/?settings=unknown"), None);
        assert_eq!(
            settings_section_for_route("/?settings=models&bot=b-1&env=e-1"),
            None
        );
    }

    #[test]
    fn a_connector_route_is_a_dialog() {
        assert!(is_dialog_route("/?env=e-1&connector=conn-1"));
        assert!(!is_dialog_route("/?bot=b-1&connectors=show"));
    }

    #[test]
    fn a_request_of_a_workspace_and_a_card_are_dialogs() {
        assert!(is_dialog_route("/?request=r-1"));
        assert!(is_dialog_route("/?bot=b-1&env=e-1&task=k-1"));
        // Its owner supervises that Task.
        assert!(is_dialog_route("/?bot=&env=e-1&task=k-1"));
        assert!(!is_dialog_route(
            "/?bot=b-1&env=e-1&decision=task%3Ak-1%3Ar1"
        ));
        assert!(!is_dialog_route("/?workspaces=w-1&task=PAY-1"));
        assert!(is_dialog_route("/?workspaces=new"));
    }
}
