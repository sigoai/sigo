use std::collections::HashSet;

use serde_json::{Value, json};
use sigo_types::id::ProjectId;
use url::Url;

use crate::deliveries::TaskDeliveryState;
use crate::project_validation::{has_control_or_format, is_strict_uuid, is_valid_account_id};
use crate::projects::ProjectOutcome;
use crate::task_list::inherit_projects;
use crate::types::TaskRow;

pub const ADD_EVIDENCE_MUTATION: &str = "projects.addEvidence";
pub const REMOVE_EVIDENCE_MUTATION: &str = "projects.removeEvidence";

/// Manual evidence is a closed union. Delivery rows only ever come from the Task projection.
pub fn valid_evidence(row: &Value, stored: bool) -> bool {
    let Some(fields) = row.as_object() else {
        return false;
    };
    let uuid = |key: &str| row[key].as_str().is_some_and(is_strict_uuid);
    if !uuid("id") || !uuid("projectId") || !uuid("outcomeId") {
        return false;
    }
    if stored
        && (!row["createdBy"].as_str().is_some_and(is_valid_account_id)
            || row["createdAt"].as_i64().is_none_or(|time| time < 0))
    {
        return false;
    }
    let size = if stored { 7 } else { 5 };
    let text = |key: &str| {
        row[key].as_str().is_some_and(|s| {
            !s.trim().is_empty() && s.encode_utf16().count() <= 1024 && !has_control_or_format(s)
        })
    };
    match row["kind"].as_str() {
        Some("document") => fields.len() == size && uuid("documentId"),
        Some("link") => {
            fields.len() == size
                && row["url"].as_str().is_some_and(|raw| {
                    raw.encode_utf16().count() <= 2048
                        && !has_control_or_format(raw)
                        && !raw.chars().any(char::is_whitespace)
                        && Url::parse(raw).is_ok_and(|url| {
                            matches!(url.scheme(), "http" | "https")
                                && url.username().is_empty()
                                && url.password().is_none()
                        })
                })
        }
        Some("check") => fields.len() == size + 1 && text("command") && text("summary"),
        _ => false,
    }
}

pub fn project_evidence(
    project_id: &ProjectId,
    outcomes: &[ProjectOutcome],
    mut evidence: Vec<Value>,
    mut tasks: Vec<TaskRow>,
) -> Vec<Value> {
    let active: HashSet<_> = outcomes.iter().map(|row| row.id.as_str()).collect();
    evidence.retain(|row| {
        row["projectId"] == project_id.as_str()
            && row["outcomeId"]
                .as_str()
                .is_some_and(|id| active.contains(id))
    });
    evidence.sort_by(|a, b| {
        a["createdAt"]
            .as_i64()
            .cmp(&b["createdAt"].as_i64())
            .then_with(|| a["id"].as_str().cmp(&b["id"].as_str()))
    });
    tasks.retain(|task| task.deleted_at.is_none());
    inherit_projects(&mut tasks);
    for task in tasks {
        if task.project_id.as_ref() == Some(project_id)
            && let Some(outcome) = task.outcome_id
            && active.contains(outcome.as_str())
            && let Some(delivery) = task.delivery
            && delivery.state == TaskDeliveryState::Accepted
        {
            evidence.push(json!({
                "kind": "delivery", "projectId": project_id, "outcomeId": outcome,
                "taskId": task.id, "revision": delivery.revision,
                "identifier": task.identifier, "title": task.title,
            }));
        }
    }
    evidence
}
