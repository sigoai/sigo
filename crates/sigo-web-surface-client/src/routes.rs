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
    let section = url.query_pairs().find(|(key, _)| key == "settings")?.1;
    match section.as_ref() {
        // Settings knows which page holds an old section now, so those names pass through.
        "general" | "appearance" | "keyboard" | "models" | "account" | "plan" | "devices"
        | "add-phone" | "tokens" | "shortcuts" | "terminal" | "computer" | "updates"
        | "notifications" => Some(section.into_owned()),
        _ => None,
    }
}

pub(crate) fn bot_of_route(route: &str) -> Option<String> {
    let url = url::Url::parse(&format!("https://desktop.local{route}")).ok()?;
    let (_, bot) = url.query_pairs().find(|(key, _)| key == "bot")?;
    Some(bot.into_owned())
}

/// Whether the page draws a dialog over the whole window: New Bot, or the card of a Local Task.
pub(crate) fn is_dialog_route(route: &str) -> bool {
    bot_of_route(route).is_some_and(|bot| bot == "new" || route.contains("&task="))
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
}
