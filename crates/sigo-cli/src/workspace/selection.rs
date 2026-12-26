use super::{
    CatalogData, CliError, ErrorCode, PickerOption, Workspace, WorkspaceId, can_choose_reference,
    choose_reference, sanitize_display,
};

pub fn preferred_workspace_selector<'a>(
    catalog: &'a CatalogData,
    flag: Option<&'a str>,
    env_workspace: Option<&'a str>,
) -> Option<&'a str> {
    flag.or(env_workspace)
        .or(catalog.default_id.as_ref().map(WorkspaceId::as_str))
}

fn choose_by_name<'a>(entries: &'a [Workspace], selector: &str) -> Vec<&'a Workspace> {
    let value = selector.trim().to_lowercase();
    if value.is_empty() {
        return Vec::new();
    }
    if let Some(found) = entries.iter().find(|e| e.id.as_str() == selector) {
        return vec![found];
    }
    let exact: Vec<&Workspace> = entries
        .iter()
        .filter(|e| e.key.trim().to_lowercase() == value || e.name.trim().to_lowercase() == value)
        .collect();
    if !exact.is_empty() {
        return exact;
    }
    entries
        .iter()
        .filter(|e| {
            [e.id.as_str(), e.key.as_str(), e.name.as_str()]
                .iter()
                .any(|c| c.trim().to_lowercase().starts_with(&value))
        })
        .collect()
}

pub fn select_workspace(
    workspaces: &[Workspace],
    selector: Option<&str>,
    is_json: bool,
) -> Result<Workspace, CliError> {
    if let Some(sel) = selector {
        let matches = choose_by_name(workspaces, sel);
        if let [only] = matches.as_slice() {
            return Ok((*only).clone());
        }
        if matches.len() > 1 {
            let joined = matches
                .iter()
                .map(|m| format!("{} ({})", m.key, m.id))
                .collect::<Vec<_>>()
                .join(", ");
            return Err(CliError::new(
                ErrorCode::Usage,
                format!("Workspace reference is ambiguous. Matches: {joined}."),
                "sigo workspace list",
            ));
        }
        return Err(CliError::new(
            ErrorCode::Usage,
            "No Workspace matches that reference.",
            "sigo workspace list",
        ));
    }
    if !workspaces.is_empty() && can_choose_reference(is_json) {
        let options: Vec<_> = workspaces
            .iter()
            .map(|entry| PickerOption {
                value: entry.id.clone(),
                label: format!("{}  {}", entry.key, sanitize_display(&entry.name)),
                hint: None,
            })
            .collect();
        let chosen = choose_reference("Workspace", &options, "sigo workspace list")?;
        if let Some(found) = workspaces.iter().find(|w| w.id == chosen) {
            return Ok(found.clone());
        }
    }
    Err(CliError::new(
        ErrorCode::Usage,
        "Select a Workspace key with --workspace or save a default Workspace.",
        "sigo workspace use <key>",
    ))
}
