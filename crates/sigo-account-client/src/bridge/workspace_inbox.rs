//! What waits in Workspaces, as the page reports it.

use sigo_protocol::desktop_bridge::v1::ReportWorkspaceInbox;
use sigo_service_client::{
    WorkspaceInbox, WorkspaceInboxItem, WorkspaceInboxMention, WorkspaceInboxPlace,
};

use super::decode_id;
use crate::error::BridgeDecodeError;

pub(super) fn from_proto(
    report: ReportWorkspaceInbox,
) -> Result<WorkspaceInbox, BridgeDecodeError> {
    let place = |id: &str, name| {
        Ok::<_, BridgeDecodeError>(WorkspaceInboxPlace {
            id: decode_id(id)?,
            name,
        })
    };
    let items = report.requests.into_iter().map(|request| {
        Ok(WorkspaceInboxItem {
            workspace: place(&request.workspace_id, request.workspace_name)?,
            id: decode_id(&request.id)?,
            created_at: request.since_ms,
        })
    });
    let mentions = report.mentions.into_iter().map(|mention| {
        if mention.task_key.trim().is_empty() {
            return Err(BridgeDecodeError::InvalidFrame(
                "ReportWorkspaceInbox has a mention without its Task.".into(),
            ));
        }
        Ok(WorkspaceInboxMention {
            workspace: place(&mention.workspace_id, mention.workspace_name)?,
            task_key: mention.task_key,
            task_title: mention.task_title,
            comment_id: decode_id(&mention.comment_id)?,
            since: mention.since_ms,
        })
    });
    Ok(WorkspaceInbox {
        items: items.collect::<Result<_, BridgeDecodeError>>()?,
        mentions: mentions.collect::<Result<_, BridgeDecodeError>>()?,
    })
}
