//! First-party Connector manifests (`github`, `linear`, `sentry`, `slack`) matching
//! `contexts/connectors/src/contract/first-party-manifests.ts`.
use sigo_types::id::ConnectorId;

pub(crate) struct ConnectorManifest {
    pub id: ConnectorId,
    pub name: String,
    pub short_code: String,
    pub summary: String,
    pub kind: String,
    pub supports_oauth: bool,
    pub supports_token: bool,
    pub default_api_base_url: String,
    pub oauth_authorize_url: String,
    pub oauth_token_url: String,
    pub default_scopes: Vec<String>,
    pub tools: Vec<ConnectorToolManifest>,
}

#[derive(Clone)]
pub(crate) struct ConnectorToolManifest {
    pub name: String,
    pub title: String,
    pub description: String,
    pub effect: String,
    pub provider_action: String,
    pub input_schema_json: String,
}

/// Built-in first-party connector catalog returned by `ConnectorsService/ListConnectors`.
pub(crate) fn first_party_manifests() -> Vec<ConnectorManifest> {
    vec![
        github_manifest(),
        linear_manifest(),
        sentry_manifest(),
        slack_manifest(),
    ]
}

/// Looks up a built-in first-party connector manifest by id.
pub(crate) fn get_connector_manifest(id: &ConnectorId) -> Option<ConnectorManifest> {
    match id.as_str() {
        "github" => Some(github_manifest()),
        "linear" => Some(linear_manifest()),
        "sentry" => Some(sentry_manifest()),
        "slack" => Some(slack_manifest()),
        _ => None,
    }
}

/// Looks up a first-party connector tool across all built-in manifests.
pub(crate) fn find_first_party_tool(
    tool_name: &str,
) -> Option<(ConnectorManifest, ConnectorToolManifest)> {
    for manifest in first_party_manifests() {
        if let Some(tool) = manifest.tools.iter().find(|t| t.name == tool_name).cloned() {
            return Some((manifest, tool));
        }
    }
    None
}

fn tool(
    name: &str,
    title: &str,
    description: &str,
    effect: &str,
    provider_action: &str,
    input_schema_json: &str,
) -> ConnectorToolManifest {
    ConnectorToolManifest {
        name: name.to_owned(),
        title: title.to_owned(),
        description: description.to_owned(),
        effect: effect.to_owned(),
        provider_action: provider_action.to_owned(),
        input_schema_json: input_schema_json.to_owned(),
    }
}

fn github_manifest() -> ConnectorManifest {
    ConnectorManifest {
        id: ConnectorId::from_static("github"),
        name: "GitHub".to_owned(),
        short_code: "G".to_owned(),
        summary: "Issues, pull requests, CI checks, and review comments".to_owned(),
        kind: "first_party".to_owned(),
        supports_oauth: true,
        supports_token: true,
        default_api_base_url: "https://api.github.com".to_owned(),
        oauth_authorize_url: "https://github.com/login/oauth/authorize".to_owned(),
        oauth_token_url: "https://github.com/login/oauth/access_token".to_owned(),
        default_scopes: vec!["repo".to_owned(), "read:user".to_owned()],
        tools: vec![
            tool(
                "github_list_issues",
                "List GitHub issues",
                "List issues in a GitHub repository filtered by state or label.",
                "read",
                "list_issues",
                r#"{"type":"object","properties":{"owner":{"type":"string"},"repo":{"type":"string"},"state":{"type":"string","enum":["open","closed","all"]},"labels":{"type":"string"}},"required":["owner","repo"]}"#,
            ),
            tool(
                "github_get_pr",
                "Get pull request",
                "Fetch metadata, head branch, and mergeability of a pull request.",
                "read",
                "get_pr",
                r#"{"type":"object","properties":{"owner":{"type":"string"},"repo":{"type":"string"},"pullNumber":{"type":"number"}},"required":["owner","repo","pullNumber"]}"#,
            ),
            tool(
                "github_list_pr_checks",
                "List CI check runs",
                "Read CI check-run statuses for a commit SHA or branch ref.",
                "read",
                "list_pr_checks",
                r#"{"type":"object","properties":{"owner":{"type":"string"},"repo":{"type":"string"},"ref":{"type":"string"}},"required":["owner","repo","ref"]}"#,
            ),
            tool(
                "github_update_own_draft",
                "Update own draft issue or labels",
                "Update labels or draft body on a Bot-owned issue or pull request.",
                "own_write",
                "update_own_draft",
                r#"{"type":"object","properties":{"owner":{"type":"string"},"repo":{"type":"string"},"issueNumber":{"type":"number"},"title":{"type":"string"},"body":{"type":"string"},"labels":{"type":"array","items":{"type":"string"}}},"required":["owner","repo","issueNumber"]}"#,
            ),
            tool(
                "github_create_pr",
                "Open pull request",
                "Open a pull request that notifies repository maintainers and reviewers.",
                "external_send",
                "create_pr",
                r#"{"type":"object","properties":{"owner":{"type":"string"},"repo":{"type":"string"},"title":{"type":"string"},"head":{"type":"string"},"base":{"type":"string"},"body":{"type":"string"},"draft":{"type":"boolean"}},"required":["owner","repo","title","head","base"]}"#,
            ),
            tool(
                "github_comment_issue",
                "Post GitHub comment",
                "Post a public comment on a GitHub issue or pull request.",
                "external_send",
                "comment_issue",
                r#"{"type":"object","properties":{"owner":{"type":"string"},"repo":{"type":"string"},"issueNumber":{"type":"number"},"body":{"type":"string"}},"required":["owner","repo","issueNumber","body"]}"#,
            ),
            tool(
                "github_merge_pr",
                "Merge pull request",
                "Merge a pull request into its target branch.",
                "external_send",
                "merge_pr",
                r#"{"type":"object","properties":{"owner":{"type":"string"},"repo":{"type":"string"},"pullNumber":{"type":"number"},"mergeMethod":{"type":"string","enum":["merge","squash","rebase"]}},"required":["owner","repo","pullNumber"]}"#,
            ),
        ],
    }
}

fn linear_manifest() -> ConnectorManifest {
    ConnectorManifest {
        id: ConnectorId::from_static("linear"),
        name: "Linear".to_owned(),
        short_code: "L".to_owned(),
        summary: "Assigned issues, triage states, and team updates".to_owned(),
        kind: "first_party".to_owned(),
        supports_oauth: true,
        supports_token: true,
        default_api_base_url: "https://api.linear.app".to_owned(),
        oauth_authorize_url: "https://linear.app/oauth/authorize".to_owned(),
        oauth_token_url: "https://api.linear.app/oauth/token".to_owned(),
        default_scopes: vec!["read".to_owned(), "write".to_owned()],
        tools: vec![
            tool(
                "linear_list_issues",
                "List Linear issues",
                "List Linear issues filtered by team, label, or assignee.",
                "read",
                "list_issues",
                r#"{"type":"object","properties":{"teamKey":{"type":"string"},"label":{"type":"string"},"first":{"type":"number"}}}"#,
            ),
            tool(
                "linear_get_issue",
                "Get Linear issue",
                "Fetch full description and state for a single Linear issue.",
                "read",
                "get_issue",
                r#"{"type":"object","properties":{"issueId":{"type":"string"}},"required":["issueId"]}"#,
            ),
            tool(
                "linear_update_issue_state",
                "Update Linear issue state",
                "Move an assigned Linear issue to a workflow state.",
                "own_write",
                "update_issue_state",
                r#"{"type":"object","properties":{"issueId":{"type":"string"},"stateId":{"type":"string"}},"required":["issueId","stateId"]}"#,
            ),
            tool(
                "linear_comment_issue",
                "Comment on Linear issue",
                "Post a comment on a Linear issue that notifies subscribers.",
                "external_send",
                "comment_issue",
                r#"{"type":"object","properties":{"issueId":{"type":"string"},"body":{"type":"string"}},"required":["issueId","body"]}"#,
            ),
        ],
    }
}

fn sentry_manifest() -> ConnectorManifest {
    ConnectorManifest {
        id: ConnectorId::from_static("sentry"),
        name: "Sentry".to_owned(),
        short_code: "S".to_owned(),
        summary: "Production error alerts, stack traces, and triage status".to_owned(),
        kind: "first_party".to_owned(),
        supports_oauth: true,
        supports_token: true,
        default_api_base_url: "https://sentry.io".to_owned(),
        oauth_authorize_url: "https://sentry.io/oauth/authorize/".to_owned(),
        oauth_token_url: "https://sentry.io/oauth/token/".to_owned(),
        default_scopes: vec![
            "event:read".to_owned(),
            "project:read".to_owned(),
            "org:read".to_owned(),
            "project:write".to_owned(),
        ],
        tools: vec![
            tool(
                "sentry_list_issues",
                "List Sentry issues",
                "List unresolved Sentry issues for an organization and project.",
                "read",
                "list_issues",
                r#"{"type":"object","properties":{"organizationSlug":{"type":"string"},"projectSlug":{"type":"string"},"query":{"type":"string"}},"required":["organizationSlug","projectSlug"]}"#,
            ),
            tool(
                "sentry_get_issue",
                "Get Sentry issue",
                "Fetch issue details and latest event summary from Sentry.",
                "read",
                "get_issue",
                r#"{"type":"object","properties":{"issueId":{"type":"string"}},"required":["issueId"]}"#,
            ),
            tool(
                "sentry_update_issue_status",
                "Update Sentry issue status",
                "Update triage status (unresolved, resolved, ignored) on a Sentry issue.",
                "own_write",
                "update_issue_status",
                r#"{"type":"object","properties":{"issueId":{"type":"string"},"status":{"type":"string","enum":["unresolved","resolved","ignored"]}},"required":["issueId","status"]}"#,
            ),
            tool(
                "sentry_comment_issue",
                "Comment on Sentry issue",
                "Post a team-visible note on a Sentry issue.",
                "external_send",
                "comment_issue",
                r#"{"type":"object","properties":{"issueId":{"type":"string"},"text":{"type":"string"}},"required":["issueId","text"]}"#,
            ),
        ],
    }
}

fn slack_manifest() -> ConnectorManifest {
    ConnectorManifest {
        id: ConnectorId::from_static("slack"),
        name: "Slack".to_owned(),
        short_code: "K".to_owned(),
        summary: "Channel context and team notifications".to_owned(),
        kind: "first_party".to_owned(),
        supports_oauth: true,
        supports_token: true,
        default_api_base_url: "https://slack.com/api".to_owned(),
        oauth_authorize_url: "https://slack.com/oauth/v2/authorize".to_owned(),
        oauth_token_url: "https://slack.com/api/oauth.v2.access".to_owned(),
        default_scopes: vec![
            "channels:read".to_owned(),
            "channels:history".to_owned(),
            "chat:write".to_owned(),
        ],
        tools: vec![
            tool(
                "slack_list_channels",
                "List Slack channels",
                "List public channels visible to the connected Slack account.",
                "read",
                "list_channels",
                r#"{"type":"object","properties":{"limit":{"type":"number"}}}"#,
            ),
            tool(
                "slack_read_channel_history",
                "Read Slack channel history",
                "Read recent messages from a Slack channel.",
                "read",
                "read_channel_history",
                r#"{"type":"object","properties":{"channel":{"type":"string"},"limit":{"type":"number"}},"required":["channel"]}"#,
            ),
            tool(
                "slack_post_message",
                "Send Slack message",
                "Send a message to a Slack channel or thread notifying teammates.",
                "external_send",
                "post_message",
                r#"{"type":"object","properties":{"channel":{"type":"string"},"text":{"type":"string"},"threadTs":{"type":"string"}},"required":["channel","text"]}"#,
            ),
        ],
    }
}
