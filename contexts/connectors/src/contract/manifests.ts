import type {
  ConnectServicesSettingDetails,
  ConnectorManifest,
  ConnectorToolManifest,
  FirstPartyConnectorId,
} from "./types.ts";

/** First-party Connector manifests for GitHub, Linear, Sentry, and Slack. */
export const FIRST_PARTY_CONNECTOR_MANIFESTS: readonly ConnectorManifest[] = [
  {
    id: "github",
    name: "GitHub",
    shortCode: "G",
    summary: "Issues, pull requests, CI checks, and review comments",
    kind: "first_party",
    supportsOAuth: true,
    supportsToken: true,
    defaultApiBaseUrl: "https://api.github.com",
    oauthAuthorizeUrl: "https://github.com/login/oauth/authorize",
    oauthTokenUrl: "https://github.com/login/oauth/access_token",
    defaultScopes: ["repo", "read:user"],
    tools: [
      {
        name: "github_list_issues",
        title: "List GitHub issues",
        description: "List issues in a GitHub repository filtered by state or label.",
        effect: "read",
        providerAction: "list_issues",
        inputSchema: {
          type: "object",
          properties: {
            owner: { type: "string" },
            repo: { type: "string" },
            state: { type: "string", enum: ["open", "closed", "all"] },
            labels: { type: "string" },
          },
          required: ["owner", "repo"],
        },
      },
      {
        name: "github_get_pr",
        title: "Get pull request",
        description: "Fetch metadata, head branch, and mergeability of a pull request.",
        effect: "read",
        providerAction: "get_pr",
        inputSchema: {
          type: "object",
          properties: {
            owner: { type: "string" },
            repo: { type: "string" },
            pullNumber: { type: "number" },
          },
          required: ["owner", "repo", "pullNumber"],
        },
      },
      {
        name: "github_list_pr_checks",
        title: "List CI check runs",
        description: "Read CI check-run statuses for a commit SHA or branch ref.",
        effect: "read",
        providerAction: "list_pr_checks",
        inputSchema: {
          type: "object",
          properties: {
            owner: { type: "string" },
            repo: { type: "string" },
            ref: { type: "string" },
          },
          required: ["owner", "repo", "ref"],
        },
      },
      {
        name: "github_update_own_draft",
        title: "Update own draft issue or labels",
        description: "Update labels or draft body on a Bot-owned issue or pull request.",
        effect: "own_write",
        providerAction: "update_own_draft",
        inputSchema: {
          type: "object",
          properties: {
            owner: { type: "string" },
            repo: { type: "string" },
            issueNumber: { type: "number" },
            title: { type: "string" },
            body: { type: "string" },
            labels: { type: "array", items: { type: "string" } },
          },
          required: ["owner", "repo", "issueNumber"],
        },
      },
      {
        name: "github_create_pr",
        title: "Open pull request",
        description: "Open a pull request that notifies repository maintainers and reviewers.",
        effect: "external_send",
        providerAction: "create_pr",
        inputSchema: {
          type: "object",
          properties: {
            owner: { type: "string" },
            repo: { type: "string" },
            title: { type: "string" },
            head: { type: "string" },
            base: { type: "string" },
            body: { type: "string" },
            draft: { type: "boolean" },
          },
          required: ["owner", "repo", "title", "head", "base"],
        },
      },
      {
        name: "github_comment_issue",
        title: "Post GitHub comment",
        description: "Post a public comment on a GitHub issue or pull request.",
        effect: "external_send",
        providerAction: "comment_issue",
        inputSchema: {
          type: "object",
          properties: {
            owner: { type: "string" },
            repo: { type: "string" },
            issueNumber: { type: "number" },
            body: { type: "string" },
          },
          required: ["owner", "repo", "issueNumber", "body"],
        },
      },
      {
        name: "github_merge_pr",
        title: "Merge pull request",
        description: "Merge a pull request into its target branch.",
        effect: "external_send",
        providerAction: "merge_pr",
        inputSchema: {
          type: "object",
          properties: {
            owner: { type: "string" },
            repo: { type: "string" },
            pullNumber: { type: "number" },
            mergeMethod: { type: "string", enum: ["merge", "squash", "rebase"] },
          },
          required: ["owner", "repo", "pullNumber"],
        },
      },
    ],
  },
  {
    id: "linear",
    name: "Linear",
    shortCode: "L",
    summary: "Assigned issues, triage states, and team updates",
    kind: "first_party",
    supportsOAuth: true,
    supportsToken: true,
    defaultApiBaseUrl: "https://api.linear.app",
    oauthAuthorizeUrl: "https://linear.app/oauth/authorize",
    oauthTokenUrl: "https://api.linear.app/oauth/token",
    defaultScopes: ["read", "write"],
    tools: [
      {
        name: "linear_list_issues",
        title: "List Linear issues",
        description: "List Linear issues filtered by team, label, or assignee.",
        effect: "read",
        providerAction: "list_issues",
        inputSchema: {
          type: "object",
          properties: {
            teamKey: { type: "string" },
            label: { type: "string" },
            first: { type: "number" },
          },
        },
      },
      {
        name: "linear_get_issue",
        title: "Get Linear issue",
        description: "Fetch full description and state for a single Linear issue.",
        effect: "read",
        providerAction: "get_issue",
        inputSchema: {
          type: "object",
          properties: { issueId: { type: "string" } },
          required: ["issueId"],
        },
      },
      {
        name: "linear_update_issue_state",
        title: "Update Linear issue state",
        description: "Move an assigned Linear issue to a workflow state.",
        effect: "own_write",
        providerAction: "update_issue_state",
        inputSchema: {
          type: "object",
          properties: {
            issueId: { type: "string" },
            stateId: { type: "string" },
          },
          required: ["issueId", "stateId"],
        },
      },
      {
        name: "linear_comment_issue",
        title: "Comment on Linear issue",
        description: "Post a comment on a Linear issue that notifies subscribers.",
        effect: "external_send",
        providerAction: "comment_issue",
        inputSchema: {
          type: "object",
          properties: {
            issueId: { type: "string" },
            body: { type: "string" },
          },
          required: ["issueId", "body"],
        },
      },
    ],
  },
  {
    id: "sentry",
    name: "Sentry",
    shortCode: "S",
    summary: "Production error alerts, stack traces, and triage status",
    kind: "first_party",
    supportsOAuth: true,
    supportsToken: true,
    defaultApiBaseUrl: "https://sentry.io",
    oauthAuthorizeUrl: "https://sentry.io/oauth/authorize/",
    oauthTokenUrl: "https://sentry.io/oauth/token/",
    defaultScopes: ["event:read", "project:read", "org:read", "project:write"],
    tools: [
      {
        name: "sentry_list_issues",
        title: "List Sentry issues",
        description: "List unresolved Sentry issues for an organization and project.",
        effect: "read",
        providerAction: "list_issues",
        inputSchema: {
          type: "object",
          properties: {
            organizationSlug: { type: "string" },
            projectSlug: { type: "string" },
            query: { type: "string" },
          },
          required: ["organizationSlug", "projectSlug"],
        },
      },
      {
        name: "sentry_get_issue",
        title: "Get Sentry issue",
        description: "Fetch issue details and latest event summary from Sentry.",
        effect: "read",
        providerAction: "get_issue",
        inputSchema: {
          type: "object",
          properties: { issueId: { type: "string" } },
          required: ["issueId"],
        },
      },
      {
        name: "sentry_update_issue_status",
        title: "Update Sentry issue status",
        description: "Update triage status (unresolved, resolved, ignored) on a Sentry issue.",
        effect: "own_write",
        providerAction: "update_issue_status",
        inputSchema: {
          type: "object",
          properties: {
            issueId: { type: "string" },
            status: { type: "string", enum: ["unresolved", "resolved", "ignored"] },
          },
          required: ["issueId", "status"],
        },
      },
      {
        name: "sentry_comment_issue",
        title: "Comment on Sentry issue",
        description: "Post a team-visible note on a Sentry issue.",
        effect: "external_send",
        providerAction: "comment_issue",
        inputSchema: {
          type: "object",
          properties: {
            issueId: { type: "string" },
            text: { type: "string" },
          },
          required: ["issueId", "text"],
        },
      },
    ],
  },
  {
    id: "slack",
    name: "Slack",
    shortCode: "K",
    summary: "Channel context and team notifications",
    kind: "first_party",
    supportsOAuth: true,
    supportsToken: true,
    defaultApiBaseUrl: "https://slack.com/api",
    oauthAuthorizeUrl: "https://slack.com/oauth/v2/authorize",
    oauthTokenUrl: "https://slack.com/api/oauth.v2.access",
    defaultScopes: ["channels:read", "channels:history", "chat:write"],
    tools: [
      {
        name: "slack_list_channels",
        title: "List Slack channels",
        description: "List public channels visible to the connected Slack account.",
        effect: "read",
        providerAction: "list_channels",
        inputSchema: {
          type: "object",
          properties: { limit: { type: "number" } },
        },
      },
      {
        name: "slack_read_channel_history",
        title: "Read Slack channel history",
        description: "Read recent messages from a Slack channel.",
        effect: "read",
        providerAction: "read_channel_history",
        inputSchema: {
          type: "object",
          properties: {
            channel: { type: "string" },
            limit: { type: "number" },
          },
          required: ["channel"],
        },
      },
      {
        name: "slack_post_message",
        title: "Send Slack message",
        description: "Send a message to a Slack channel or thread notifying teammates.",
        effect: "external_send",
        providerAction: "post_message",
        inputSchema: {
          type: "object",
          properties: {
            channel: { type: "string" },
            text: { type: "string" },
            threadTs: { type: "string" },
          },
          required: ["channel", "text"],
        },
      },
    ],
  },
];

/** Look up a first-party Connector manifest by identifier. */
export function getConnectorManifest(id: string): ConnectorManifest | undefined {
  return FIRST_PARTY_CONNECTOR_MANIFESTS.find((manifest) => manifest.id === id);
}

/** Look up a first-party connector tool definition across all built-in manifests. */
export function findFirstPartyConnectorTool(
  toolName: string,
): { readonly manifest: ConnectorManifest; readonly tool: ConnectorToolManifest } | undefined {
  for (const manifest of FIRST_PARTY_CONNECTOR_MANIFESTS) {
    const tool = manifest.tools.find((item) => item.name === toolName);
    if (tool) return { manifest, tool };
  }
  return undefined;
}

/** Select the recommended first-party connectors to prompt during first-run onboarding for a Bot preset. */
export function recommendedConnectorsForPreset(preset: string): readonly FirstPartyConnectorId[] {
  switch (preset) {
    case "issue-to-pr":
      return ["github", "linear"];
    case "sentry-hotfix":
      return ["sentry", "github"];
    case "pr-acceptance":
      return ["github"];
    default:
      return ["github", "linear", "sentry", "slack"];
  }
}

/**
 * Build the `SettingDecisionPayload` shape (matching `@sigo/bots/contract` `settingKind: "connect"`)
 * for first-run onboarding or conversational `"connect services"` prompts (reusable by Stage 5 Routines).
 */
export function buildConnectServicesSettingPayload(input: {
  readonly preset?: string | undefined;
  readonly connectorIds?: readonly FirstPartyConnectorId[] | undefined;
  readonly requestedBy?: "onboarding" | "conversation" | undefined;
}): {
  readonly title: string;
  readonly prompt: string;
  readonly settingKind: "connect";
  readonly primaryLabel: string;
  readonly secondaryLabel: string;
  readonly details: ConnectServicesSettingDetails;
} {
  const connectorIds =
    input.connectorIds && input.connectorIds.length > 0
      ? input.connectorIds
      : recommendedConnectorsForPreset(input.preset ?? "blank");

  const prompt =
    input.preset === "sentry-hotfix"
      ? "Connect Sentry and GitHub so I can triage alerts and open verified hotfix PRs. Credentials stay encrypted on this computer."
      : input.preset === "issue-to-pr"
        ? "Issues -> PRs need to know where to pick up work. Connect a service now; add more in chat anytime."
        : input.preset === "pr-acceptance"
          ? "Connect GitHub so I can inspect pull requests, CI checks, and post delivery evidence after your approval."
          : "Connect the external services you want this Bot to access. Credentials stay encrypted on this computer.";

  return {
    title: "Connect services",
    prompt,
    settingKind: "connect",
    primaryLabel: "Done",
    secondaryLabel: "Later",
    details: {
      connectorIds,
      ...(input.preset !== undefined && { preset: input.preset }),
      ...(input.requestedBy !== undefined && { requestedBy: input.requestedBy }),
    },
  };
}
