// @generated from contexts/connectors/catalog.json by tooling/check/connector-catalog.mjs.
// Do not edit by hand; run `pnpm connectors:generate`.

use std::borrow::Cow;

use super::{AccountTool, CatalogEntry, DeviceSignIn};

/// Every connector that ships with this release (ADR-0107).
#[rustfmt::skip]
pub(super) const CATALOG: &[CatalogEntry] = &[
    CatalogEntry {
        id: "github",
        name: "GitHub",
        description: "Read code and issues, open pull requests",
        category: "development",
        mark: "github",
        server_url: Cow::Borrowed("https://api.githubcopilot.com/mcp/"),
        sign_in: &["device_code", "token"],
        own_write_tools: &[
            "add_comment_to_pending_review",
            "add_issue_comment",
            "add_reply_to_pull_request_comment",
            "create_branch",
            "issue_write",
            "sub_issue_write",
            "update_issue_comment",
        ],
        device_sign_in: Some(DeviceSignIn {
            client_id: "Iv23liaWb7D5YXBzadsQ",
            code_url: Cow::Borrowed("https://github.com/login/device/code"),
            token_url: Cow::Borrowed("https://github.com/login/oauth/access_token"),
            installations_url: Cow::Borrowed("https://api.github.com/user/installations"),
        }),
        access_url: Some(Cow::Borrowed("https://github.com/apps/sigoai/installations/new")),
        account: Some(AccountTool {
            tool: "get_me",
            id_field: "id",
            label_field: "login",
        }),
        manage_url: Some("https://github.com/settings/apps/authorizations"),
    },
    CatalogEntry {
        id: "linear",
        name: "Linear",
        description: "Find, write and update issues",
        category: "planning",
        mark: "linear",
        server_url: Cow::Borrowed("https://mcp.linear.app/mcp"),
        sign_in: &["oauth", "token"],
        own_write_tools: &[
            "CreateDocument",
            "CreateIssue",
            "CreateProject",
            "CreateProjectMilestone",
            "EditComment",
            "PostComment",
            "UpdateDocument",
            "UpdateIssue",
            "UpdateProject",
            "UpdateProjectMilestone",
        ],
        device_sign_in: None,
        access_url: None,
        account: Some(AccountTool {
            tool: "GetCurrentUser",
            id_field: "user.id",
            label_field: "user.name",
        }),
        manage_url: Some("https://linear.app/settings/account/security"),
    },
];
