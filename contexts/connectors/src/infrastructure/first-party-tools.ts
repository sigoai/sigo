import type { FirstPartyConnectorId } from "../contract.ts";
import {
  assertAllowedConnectorUrl,
  parseJsonResponse,
  resolveFetch,
  stripTrailingSlash,
  type ConnectorFetchOptions,
  type ProviderToolExecutionResult,
} from "./http-adapters.ts";

function readStringArg(args: Record<string, unknown>, key: string): string {
  const val = args[key];
  if (typeof val !== "string" || val.trim().length === 0) {
    throw new Error(`Missing required string argument "${key}".`);
  }
  return val.trim();
}

function readOptionalStringArg(args: Record<string, unknown>, key: string): string | undefined {
  const val = args[key];
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : undefined;
}

function readNumberArg(args: Record<string, unknown>, key: string): number {
  const val = args[key];
  if (typeof val !== "number" || !Number.isFinite(val)) {
    throw new Error(`Missing required numeric argument "${key}".`);
  }
  return val;
}

/** Execute a first-party connector tool against the configured API base URL. */
export async function executeFirstPartyTool(
  input: {
    readonly connectorId: FirstPartyConnectorId;
    readonly toolName: string;
    readonly apiBaseUrl: string;
    readonly accessToken: string;
    readonly args: Record<string, unknown>;
  },
  options?: ConnectorFetchOptions,
): Promise<ProviderToolExecutionResult> {
  assertAllowedConnectorUrl(input.apiBaseUrl);
  const fetchFn = resolveFetch(options);
  const base = stripTrailingSlash(input.apiBaseUrl);

  if (input.connectorId === "github") {
    const headers = {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${input.accessToken}`,
      "Content-Type": "application/json",
      "User-Agent": "sigo-connectors",
    };
    const owner = encodeURIComponent(readStringArg(input.args, "owner"));
    const repo = encodeURIComponent(readStringArg(input.args, "repo"));

    if (input.toolName === "github_list_issues") {
      const qs = new URLSearchParams();
      const state = readOptionalStringArg(input.args, "state");
      const labels = readOptionalStringArg(input.args, "labels");
      if (state) qs.set("state", state);
      if (labels) qs.set("labels", labels);
      const query = qs.toString() ? `?${qs.toString()}` : "";
      const data = await parseJsonResponse(
        await fetchFn(`${base}/repos/${owner}/${repo}/issues${query}`, { headers }),
      );
      return { text: JSON.stringify(data), data };
    }
    if (input.toolName === "github_get_pr") {
      const pullNumber = readNumberArg(input.args, "pullNumber");
      const data = await parseJsonResponse(
        await fetchFn(`${base}/repos/${owner}/${repo}/pulls/${pullNumber}`, { headers }),
      );
      return { text: JSON.stringify(data), data };
    }
    if (input.toolName === "github_list_pr_checks") {
      const ref = encodeURIComponent(readStringArg(input.args, "ref"));
      const data = await parseJsonResponse(
        await fetchFn(`${base}/repos/${owner}/${repo}/commits/${ref}/check-runs`, { headers }),
      );
      return { text: JSON.stringify(data), data };
    }
    if (input.toolName === "github_update_own_draft") {
      const issueNumber = readNumberArg(input.args, "issueNumber");
      const patchBody: Record<string, unknown> = {};
      if (typeof input.args["title"] === "string") patchBody["title"] = input.args["title"];
      if (typeof input.args["body"] === "string") patchBody["body"] = input.args["body"];
      if (Array.isArray(input.args["labels"])) patchBody["labels"] = input.args["labels"];
      const data = await parseJsonResponse(
        await fetchFn(`${base}/repos/${owner}/${repo}/issues/${issueNumber}`, {
          method: "PATCH",
          headers,
          body: JSON.stringify(patchBody),
        }),
      );
      return { text: JSON.stringify(data), data };
    }
    if (input.toolName === "github_create_pr") {
      const data = await parseJsonResponse(
        await fetchFn(`${base}/repos/${owner}/${repo}/pulls`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            title: readStringArg(input.args, "title"),
            head: readStringArg(input.args, "head"),
            base: readStringArg(input.args, "base"),
            body: readOptionalStringArg(input.args, "body") ?? "",
            ...(typeof input.args["draft"] === "boolean" && { draft: input.args["draft"] }),
          }),
        }),
      );
      return { text: JSON.stringify(data), data };
    }
    if (input.toolName === "github_comment_issue") {
      const issueNumber = readNumberArg(input.args, "issueNumber");
      const data = await parseJsonResponse(
        await fetchFn(`${base}/repos/${owner}/${repo}/issues/${issueNumber}/comments`, {
          method: "POST",
          headers,
          body: JSON.stringify({ body: readStringArg(input.args, "body") }),
        }),
      );
      return { text: JSON.stringify(data), data };
    }
    if (input.toolName === "github_merge_pr") {
      const pullNumber = readNumberArg(input.args, "pullNumber");
      const mergeMethod = readOptionalStringArg(input.args, "mergeMethod") ?? "squash";
      const data = await parseJsonResponse(
        await fetchFn(`${base}/repos/${owner}/${repo}/pulls/${pullNumber}/merge`, {
          method: "PUT",
          headers,
          body: JSON.stringify({ merge_method: mergeMethod }),
        }),
      );
      return { text: JSON.stringify(data), data };
    }
  }

  if (input.connectorId === "linear") {
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${input.accessToken}`,
    };
    const sendGraphql = async (query: string, variables: Record<string, unknown>) => {
      const data = await parseJsonResponse(
        await fetchFn(`${base}/graphql`, {
          method: "POST",
          headers,
          body: JSON.stringify({ query, variables }),
        }),
      );
      return { text: JSON.stringify(data), data };
    };

    if (input.toolName === "linear_list_issues") {
      return sendGraphql(
        "query ListIssues($first: Int, $teamKey: String, $label: String) { issues(first: $first) { nodes { id identifier title state { name } } } }",
        {
          first: typeof input.args["first"] === "number" ? input.args["first"] : 20,
          teamKey: readOptionalStringArg(input.args, "teamKey") ?? null,
          label: readOptionalStringArg(input.args, "label") ?? null,
        },
      );
    }
    if (input.toolName === "linear_get_issue") {
      return sendGraphql(
        "query GetIssue($id: String!) { issue(id: $id) { id identifier title description state { name } } }",
        { id: readStringArg(input.args, "issueId") },
      );
    }
    if (input.toolName === "linear_update_issue_state") {
      return sendGraphql(
        "mutation UpdateIssue($id: String!, $stateId: String!) { issueUpdate(id: $id, input: { stateId: $stateId }) { success issue { id state { id name } } } }",
        {
          id: readStringArg(input.args, "issueId"),
          stateId: readStringArg(input.args, "stateId"),
        },
      );
    }
    if (input.toolName === "linear_comment_issue") {
      return sendGraphql(
        "mutation CreateComment($issueId: String!, $body: String!) { commentCreate(input: { issueId: $issueId, body: $body }) { success comment { id body } } }",
        {
          issueId: readStringArg(input.args, "issueId"),
          body: readStringArg(input.args, "body"),
        },
      );
    }
  }

  if (input.connectorId === "sentry") {
    const headers = {
      Accept: "application/json",
      Authorization: `Bearer ${input.accessToken}`,
      "Content-Type": "application/json",
    };
    if (input.toolName === "sentry_list_issues") {
      const org = encodeURIComponent(readStringArg(input.args, "organizationSlug"));
      const project = encodeURIComponent(readStringArg(input.args, "projectSlug"));
      const query = readOptionalStringArg(input.args, "query");
      const qs = query ? `?query=${encodeURIComponent(query)}` : "";
      const data = await parseJsonResponse(
        await fetchFn(`${base}/api/0/projects/${org}/${project}/issues/${qs}`, { headers }),
      );
      return { text: JSON.stringify(data), data };
    }
    if (input.toolName === "sentry_get_issue") {
      const issueId = encodeURIComponent(readStringArg(input.args, "issueId"));
      const data = await parseJsonResponse(
        await fetchFn(`${base}/api/0/issues/${issueId}/`, { headers }),
      );
      return { text: JSON.stringify(data), data };
    }
    if (input.toolName === "sentry_update_issue_status") {
      const issueId = encodeURIComponent(readStringArg(input.args, "issueId"));
      const status = readStringArg(input.args, "status");
      const data = await parseJsonResponse(
        await fetchFn(`${base}/api/0/issues/${issueId}/`, {
          method: "PUT",
          headers,
          body: JSON.stringify({ status }),
        }),
      );
      return { text: JSON.stringify(data), data };
    }
    if (input.toolName === "sentry_comment_issue") {
      const issueId = encodeURIComponent(readStringArg(input.args, "issueId"));
      const text = readStringArg(input.args, "text");
      const data = await parseJsonResponse(
        await fetchFn(`${base}/api/0/issues/${issueId}/comments/`, {
          method: "POST",
          headers,
          body: JSON.stringify({ text }),
        }),
      );
      return { text: JSON.stringify(data), data };
    }
  }

  if (input.connectorId === "slack") {
    const headers = {
      Authorization: `Bearer ${input.accessToken}`,
      "Content-Type": "application/json; charset=utf-8",
    };
    if (input.toolName === "slack_list_channels") {
      const limit = typeof input.args["limit"] === "number" ? input.args["limit"] : 50;
      const data = await parseJsonResponse(
        await fetchFn(`${base}/conversations.list?limit=${limit}`, { headers }),
      );
      return { text: JSON.stringify(data), data };
    }
    if (input.toolName === "slack_read_channel_history") {
      const channel = encodeURIComponent(readStringArg(input.args, "channel"));
      const limit = typeof input.args["limit"] === "number" ? input.args["limit"] : 20;
      const data = await parseJsonResponse(
        await fetchFn(`${base}/conversations.history?channel=${channel}&limit=${limit}`, {
          headers,
        }),
      );
      return { text: JSON.stringify(data), data };
    }
    if (input.toolName === "slack_post_message") {
      const threadTs = readOptionalStringArg(input.args, "threadTs");
      const data = await parseJsonResponse(
        await fetchFn(`${base}/chat.postMessage`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            channel: readStringArg(input.args, "channel"),
            text: readStringArg(input.args, "text"),
            ...(threadTs !== undefined && { thread_ts: threadTs }),
          }),
        }),
      );
      return { text: JSON.stringify(data), data };
    }
  }

  throw new Error(`Unsupported connector tool "${input.toolName}" for "${input.connectorId}".`);
}
