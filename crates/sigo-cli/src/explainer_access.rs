use sigo_types::id::{ExplainerId, WorkspaceId};
use std::io::{self, IsTerminal};
use std::time::Duration;

use crate::daemon_rpc::CliDaemonClient;
use serde_json::{Value, json};
use sigo_daemon_client::LocalClientError;
use sigo_protocol::conversations::v1::{
    NativeExplainerAction, NativeExplainerServiceExecuteRequest,
};
use sigo_types::page_address::{Page, parse_page_address};
use url::{Position, Url};
use uuid::Uuid;

use crate::account::resolve_account;
use crate::codes::{ErrorCode, ExitCode};
use crate::failure::{FailureContext, local_client_failure};
use crate::local_state::cli_state_dir;
use crate::output::{CliError, OutputWriter};
use crate::workspace::{resolve_service_web_origin, web_page_url};

const TIMEOUT: Duration = Duration::from_secs(45);

pub(crate) async fn run(
    action: NativeExplainerAction,
    reference: Option<&str>,
    version: Option<u32>,
    workspace: Option<String>,
    confirmed: bool,
    output: &mut OutputWriter<'_>,
) -> ExitCode {
    let result = async {
        let state_dir = cli_state_dir();
        let account = resolve_account(&state_dir, false).await?;
        let web = if action == NativeExplainerAction::Public
            || reference
                .as_ref()
                .is_some_and(|value| Uuid::parse_str(value).is_err())
        {
            resolve_service_web_origin(&account.service).await
        } else {
            None
        };
        let id = reference
            .map(|reference| explainer_id(reference, web.as_deref(), account.service.as_str()))
            .transpose()?;
        let client = CliDaemonClient::connect(&state_dir, TIMEOUT)
            .await
            .map_err(cli_error)?;
        let workspace_id = workspace
            .map(|id| id.parse::<WorkspaceId>())
            .transpose()
            .map_err(|_| {
                CliError::new(
                    ErrorCode::Usage,
                    "Use a Workspace ID.",
                    "sigo explainer share --help",
                )
            })?;
        let mut request = NativeExplainerServiceExecuteRequest {
            action: action as i32,
            id: id.map(ExplainerId::into_inner),
            version,
            workspace_id: workspace_id.map(WorkspaceId::into_inner),
            confirmed,
            account_id: account.account.id.to_string(),
            service_origin: account.service.as_str().to_owned(),
        };
        let operation = async {
            let mut result = call(&client, &request).await?;
            if result.get("confirmationRequired") == Some(&Value::Bool(true)) {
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
                request.version = result
                    .get("version")
                    .and_then(Value::as_u64)
                    .and_then(|n| u32::try_from(n).ok());
                result = call(&client, &request).await?;
            }
            write_result(action, &result, web, &request.service_origin, output)
        }
        .await;
        client.close();
        operation
    }
    .await;
    match result {
        Ok(()) => ExitCode::Success,
        Err(error) => output.failure(&error),
    }
}

async fn call(
    client: &CliDaemonClient,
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

fn explainer_id(
    reference: &str,
    web: Option<&str>,
    service: &str,
) -> Result<ExplainerId, CliError> {
    let invalid = || {
        CliError::new(
            ErrorCode::Usage,
            "Use an Explainer ID or a private Explainer link for this Service.",
            "sigo explainer view --help",
        )
    };
    if let Ok(id) = Uuid::parse_str(reference) {
        return id.to_string().parse().map_err(|_| invalid());
    }
    if let Ok(url) = Url::parse(reference)
        && web.is_some_and(|web| web == url.origin().ascii_serialization())
        && url.username().is_empty()
        && url.password().is_none()
        && let Ok(link) = parse_page_address(&url[Position::BeforePath..Position::AfterQuery])
        && link.service.is_none_or(|named| named == service)
        && let Page::Explainer { explainer_id } = link.page
        && let Ok(id) = Uuid::parse_str(&explainer_id)
    {
        return id.to_string().parse().map_err(|_| invalid());
    }
    Err(invalid())
}

fn write_result(
    action: NativeExplainerAction,
    value: &Value,
    web: Option<String>,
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
            let web = web.ok_or_else(|| {
                CliError::new(
                    ErrorCode::Failed,
                    "No Account Web origin is configured for this Service.",
                    "Open Explainers in Sigo and review the public link.",
                )
            })?;
            let explainer_id = value["id"]
                .as_str()
                .and_then(|id| id.parse().ok())
                .ok_or_else(|| {
                    CliError::new(
                        ErrorCode::Failed,
                        "Invalid Explainer response.",
                        "Check the Computer service and try again.",
                    )
                })?;
            let url = web_page_url(&web, service, Page::Explainer { explainer_id });
            output.result(
                &json!({ "type": "explainer_public_review", "url": url, "explainer": value }),
                &url,
            );
            return Ok(());
        }
        NativeExplainerAction::Unspecified => return Ok(()),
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
    CliError::from_domain(local_client_failure(error), FailureContext::Explainer)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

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
        let web = "https://sigo.sh";
        let service = "https://api.sigo.sh";
        assert_eq!(
            explainer_id(id, Some(web), service).expect("uuid").as_str(),
            id
        );
        for link in [
            format!("https://sigo.sh/explainers/{id}"),
            format!("https://sigo.sh/explainers/{id}#notes"),
            format!("https://sigo.sh/explainers/{id}?service=https%3A%2F%2Fapi.sigo.sh"),
        ] {
            assert_eq!(
                explainer_id(&link, Some(web), service)
                    .expect("private link")
                    .as_str(),
                id
            );
        }
        for link in [
            format!("https://sigo.sh/explainers/{id}?service=https%3A%2F%2Fevil.example"),
            format!("https://evil.example/explainers/{id}"),
            format!("https://sigo.sh/edgex/explainers/{id}"),
            "https://sigo.sh/explainers".to_owned(),
        ] {
            assert!(explainer_id(&link, Some(web), service).is_err(), "{link}");
        }
    }
}
