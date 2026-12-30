use std::path::Path;

use super::{
    CatalogData, CliError, ErrorCode, LIVE_HTTP_TIMEOUT, PickerOption, ServiceClient, Workspace,
    WorkspaceId, can_choose_reference, choose_reference, resolve_account, sanitize_display,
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

/// A paused membership is absent from the verified catalog. Ask the Service
/// for its reason only on a miss, preserving offline access to active entries.
pub(crate) async fn paused_access(state_dir: &Path, selector: &str) -> Option<CliError> {
    let account = resolve_account(state_dir, true).await.ok()?;
    let client = ServiceClient::with_timeout(account.service.clone(), LIVE_HTTP_TIMEOUT).ok()?;
    let paused = client
        .paused_workspaces(account.credential.bearer.expose_secret())
        .await
        .ok()?;
    let value = selector.trim().to_lowercase();
    if value.is_empty() {
        return None;
    }
    let mut matches = paused.iter().filter(|item| {
        item.id.as_str() == selector
            || item.key.to_lowercase() == value
            || item.name.to_lowercase() == value
    });
    let item = matches.next()?;
    if matches.next().is_some() {
        return None;
    }
    let reason = if item.removed {
        "You removed your Lark sign-in method."
    } else {
        "The Lark verification deadline passed."
    };
    Some(CliError::new(
        ErrorCode::Failed,
        format!(
            "Your access to {} is paused. {reason}",
            sanitize_display(&item.name)
        ),
        format!(
            "Open {}/v1/lark/verify?workspaceId={} and choose Continue with Lark to verify with {}.",
            account.service.as_str(),
            item.id,
            sanitize_display(&item.company)
        ),
    ))
}

pub async fn select_workspace(
    state_dir: &Path,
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
        if let Some(error) = paused_access(state_dir, sel).await {
            return Err(error);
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
