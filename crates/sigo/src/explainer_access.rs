use std::io::{self, IsTerminal};
use std::time::Duration;

use serde_json::{Value, json};
use sigo_daemon::client::{LocalClientError, LocalDaemonClient};
use sigo_protocol::conversations::v1::{
    NativeExplainerAction, NativeExplainerServiceExecuteRequest,
};
use url::Url;
use uuid::Uuid;

use crate::account::{build_runtime, resolve_account};
use crate::codes::{ErrorCode, ExitCode};
use crate::local_state::cli_state_dir;
use crate::output::{CliError, OutputWriter};
use crate::workspace::resolve_service_web_origin;

const TIMEOUT: Duration = Duration::from_secs(45);

pub(crate) fn run(
    action: NativeExplainerAction,
    reference: Option<String>,
    version: Option<u32>,
    workspace_id: Option<String>,
    confirmed: bool,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let result = build_runtime().and_then(|runtime| {
        runtime.block_on(async {
            let state_dir = cli_state_dir();
            let account = resolve_account(&state_dir, false).await?;
            let web = if action == NativeExplainerAction::Public
                || reference
                    .as_ref()
                    .is_some_and(|value| Uuid::parse_str(value).is_err())
            {
                resolve_service_web_origin(&account.service)
                    .await
                    .and_then(|origin| Url::parse(&origin).ok())
            } else {
                None
            };
            let id = reference
                .as_deref()
                .map(|reference| explainer_id(reference, web.as_ref(), account.service.as_str()))
                .transpose()?;
            let client = LocalDaemonClient::connect(&state_dir, TIMEOUT)
                .await
                .map_err(cli_error)?;
            let mut request = NativeExplainerServiceExecuteRequest {
                action: action as i32,
                id,
                version,
                workspace_id,
                confirmed,
                account_id: account.account.id,
                service_origin: account.service.as_str().to_owned(),
            };
            let operation = async {
                let mut result = call(&client, &request).await?;
                if result["confirmationRequired"] == true {
                    if !io::stdin().is_terminal() || output.is_json() {
                        return Err(CliError::new(
                            ErrorCode::Usage,
                            "Deleting this Explainer requires confirmation.",
                            "Run sigo explainer delete with --yes.",
                        ));
                    }
                    output.progress("Delete this Explainer? [y/N]");
                    let mut confirmation = String::new();
                    if io::stdin().read_line(&mut confirmation).is_err()
                        || !matches!(
                            confirmation.trim().to_ascii_lowercase().as_str(),
                            "y" | "yes"
                        )
                    {
                        return Ok(());
                    }
                    request.confirmed = true;
                    request.version = result["version"]
                        .as_u64()
                        .and_then(|n| u32::try_from(n).ok());
                    result = call(&client, &request).await?;
                }
                write_result(action, &result, web, &request.service_origin, output)
            }
            .await;
            client.close();
            operation
        })
    });
    match result {
        Ok(()) => ExitCode::Success,
        Err(error) => output.failure(&error),
    }
}

async fn call(
    client: &LocalDaemonClient,
    request: &NativeExplainerServiceExecuteRequest,
) -> Result<Value, CliError> {
    let response = client
        .native_explainer(request, TIMEOUT)
        .await
        .map_err(cli_error)?;
    serde_json::from_slice(&response.result_json).map_err(|_| {
        CliError::new(
            ErrorCode::Failed,
            "Invalid Explainer response.",
            "Check the Computer service and try again.",
        )
    })
}

fn explainer_id(reference: &str, web: Option<&Url>, service: &str) -> Result<String, CliError> {
    if let Ok(id) = Uuid::parse_str(reference) {
        return Ok(id.to_string());
    }
    if let Ok(url) = Url::parse(reference)
        && web.is_some_and(|web| web.origin() == url.origin())
        && url.username().is_empty()
        && url.password().is_none()
        && url.path() == "/"
    {
        let origin_matches = url
            .query_pairs()
            .filter(|(name, _)| name == "service")
            .all(|(_, value)| value == service);
        let mut explainers = url.query_pairs().filter(|(name, _)| name == "explainers");
        if origin_matches
            && let Some((_, id)) = explainers.next()
            && explainers.next().is_none()
            && let Ok(id) = Uuid::parse_str(&id)
        {
            return Ok(id.to_string());
        }
    }
    Err(CliError::new(
        ErrorCode::Usage,
        "Use an Explainer ID or a private Explainer link for this Service.",
        "sigo explainer view --help",
    ))
}

fn write_result(
    action: NativeExplainerAction,
    value: &Value,
    web: Option<Url>,
    service: &str,
    output: &mut OutputWriter<'_>,
) -> Result<(), CliError> {
    let (kind, message) = match action {
        NativeExplainerAction::List => ("explainer_list", list_text(value)),
        NativeExplainerAction::View => ("explainer_view", view_text(value)),
        NativeExplainerAction::Share => {
            ("explainer_share", "Shared with the Workspace.".to_owned())
        }
        NativeExplainerAction::Delete => ("explainer_delete", "Explainer deleted.".to_owned()),
        NativeExplainerAction::Public => {
            let mut url = web.ok_or_else(|| {
                CliError::new(
                    ErrorCode::Failed,
                    "No Account Web origin is configured for this Service.",
                    "Open Explainers in Sigo and review the public link.",
                )
            })?;
            url.set_path("/");
            url.query_pairs_mut()
                .clear()
                .append_pair("explainers", value["id"].as_str().unwrap_or_default())
                .append_pair("service", service);
            output.result(&json!({ "type": "explainer_public_review", "url": url.as_str(), "explainer": value }), url.as_str());
            return Ok(());
        }
        _ => return Ok(()),
    };
    output.result(&json!({ "type": kind, "result": value }), &message);
    Ok(())
}

fn list_text(value: &Value) -> String {
    let Some(items) = value["items"].as_array() else {
        return String::new();
    };
    items
        .iter()
        .map(|item| {
            format!(
                "{}  v{}  {}",
                item["id"].as_str().unwrap_or_default(),
                item["version"].as_u64().unwrap_or_default(),
                inert(item["title"].as_str().unwrap_or_default()),
            )
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn view_text(value: &Value) -> String {
    let html = inert(value["html"].as_str().unwrap_or_default());
    let provenance = &value["provenance"];
    if provenance["authorship"] != "ai" {
        return html;
    }
    let commit = provenance["commit"].as_str().unwrap_or("unavailable");
    let changed = provenance["changedFiles"]
        .as_u64()
        .map_or_else(|| "unavailable".to_owned(), |count| count.to_string());
    format!(
        "This Explainer was written by AI.\nSource commit: {commit}\nChanged source files: {changed}\nCheck the current code before relying on this Explainer.\n\n{html}"
    )
}

fn inert(text: &str) -> String {
    text.chars()
        .filter(|character| !character.is_control() || matches!(character, '\n' | '\t'))
        .collect()
}

fn cli_error(error: LocalClientError) -> CliError {
    if let LocalClientError::Domain {
        code,
        message,
        request_id,
    } = error
    {
        return CliError::operation_approval_error(&code, request_id).unwrap_or_else(|| {
            CliError::new(
                ErrorCode::Failed,
                message,
                "Check the Explainer and try again.",
            )
        });
    }
    CliError::new(
        ErrorCode::Failed,
        "Could not reach the Computer service.",
        "sigo status",
    )
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use url::Url;

    use super::{explainer_id, view_text};

    #[test]
    fn agent_view_text_starts_with_ai_provenance_and_code_check_guidance() {
        let commit = "a".repeat(40);
        let rendered = view_text(&json!({
            "html": "<h1>Plan</h1>\x1b[31m",
            "provenance": {
                "authorship": "ai",
                "commit": commit,
                "changedFiles": 3,
                "guidance": "Check the current code before relying on this Explainer."
            }
        }));
        assert_eq!(
            rendered,
            format!(
                "This Explainer was written by AI.\nSource commit: {commit}\nChanged source files: 3\nCheck the current code before relying on this Explainer.\n\n<h1>Plan</h1>[31m"
            )
        );
    }

    #[test]
    fn agent_view_text_reports_unavailable_provenance_and_human_view_returns_plain_html() {
        let agent = view_text(&json!({
            "html": "<p>Body</p>",
            "provenance": {
                "authorship": "ai",
                "commit": null,
                "changedFiles": null
            }
        }));
        assert!(agent.starts_with(
            "This Explainer was written by AI.\nSource commit: unavailable\nChanged source files: unavailable\nCheck the current code before relying on this Explainer.\n\n"
        ));
        let human = view_text(&json!({ "html": "<p>Body</p>" }));
        assert_eq!(human, "<p>Body</p>");
    }

    #[test]
    fn explainer_id_accepts_uuid_or_matching_private_service_link() {
        let id = "11111111-1111-4111-8111-111111111111";
        let web = Url::parse("https://app.sigo.sh").expect("web url");
        let service = "https://api.sigo.sh";
        assert_eq!(explainer_id(id, Some(&web), service).expect("uuid"), id);
        let link =
            format!("https://app.sigo.sh/?explainers={id}&service=https%3A%2F%2Fapi.sigo.sh");
        assert_eq!(
            explainer_id(&link, Some(&web), service).expect("private link"),
            id
        );
        let wrong_service =
            format!("https://app.sigo.sh/?explainers={id}&service=https%3A%2F%2Fevil.example");
        assert!(explainer_id(&wrong_service, Some(&web), service).is_err());
        let wrong_origin = format!("https://evil.example/?explainers={id}");
        assert!(explainer_id(&wrong_origin, Some(&web), service).is_err());
    }
}
