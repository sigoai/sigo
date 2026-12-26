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
        description: "Repositories, issues, pull requests and CI",
        category: "development",
        mark: "github",
        server_url: Cow::Borrowed("https://api.githubcopilot.com/mcp/"),
        sign_in: &["device_code", "token"],
        own_write_tools: &["add_comment_to_pending_review", "create_branch", "sub_issue_write"],
        device_sign_in: Some(DeviceSignIn {
            client_id: "Iv23liaWb7D5YXBzadsQ",
            code_url: Cow::Borrowed("https://github.com/login/device/code"),
            token_url: Cow::Borrowed("https://github.com/login/oauth/access_token"),
        }),
        account: Some(AccountTool {
            tool: "get_me",
            id_field: "id",
            label_field: "login",
        }),
    },
    CatalogEntry {
        id: "linear",
        name: "Linear",
        description: "Issues, projects and team updates",
        category: "planning",
        mark: "linear",
        server_url: Cow::Borrowed("https://mcp.linear.app/mcp"),
        sign_in: &["oauth", "token"],
        own_write_tools: &[
            "save_comment",
            "save_document",
            "save_issue",
            "save_milestone",
            "save_project",
        ],
        device_sign_in: None,
        account: None,
    },
];
