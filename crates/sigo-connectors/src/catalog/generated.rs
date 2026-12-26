// @generated from contexts/connectors/catalog.json by tooling/check/connector-catalog.mjs.
// Do not edit by hand; run `pnpm connectors:generate`.

use std::borrow::Cow;

use super::{AccountTool, CatalogEntry};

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
        sign_in: &["token"],
        own_write_tools: &[],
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
        account: None,
        manage_url: Some("https://linear.app/settings/account/security"),
    },
];
