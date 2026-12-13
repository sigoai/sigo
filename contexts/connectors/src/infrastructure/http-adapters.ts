import { createHash, randomBytes } from "node:crypto";

import { z } from "zod";

import type { FirstPartyConnectorId } from "../contract.ts";
import type { McpLiveTool } from "../domain/mcp-manifest.ts";
import type { StoredConnectionSecret } from "./store.ts";

export interface PkcePair {
  readonly codeVerifier: string;
  readonly codeChallenge: string;
}

export interface ExternalAccountIdentity {
  readonly externalAccountId: string;
  readonly externalAccountLabel: string;
  readonly scopes?: readonly string[] | undefined;
}

export interface ProviderToolExecutionResult {
  readonly text: string;
  readonly data: unknown;
}

export interface ConnectorFetchOptions {
  readonly fetchImpl?: typeof fetch | undefined;
}

const oauthTokenResponseSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  token_type: z.string().min(1).optional(),
  scope: z.string().optional(),
  expires_in: z.number().optional(),
});

const githubUserSchema = z.object({
  id: z.union([z.number(), z.string()]),
  login: z.string().min(1),
  name: z.string().nullable().optional(),
});

const linearViewerResponseSchema = z.object({
  data: z
    .object({
      viewer: z
        .object({
          id: z.string().min(1),
          name: z.string().optional(),
          email: z.string().optional(),
        })
        .optional(),
    })
    .optional(),
});

const sentryAuthResponseSchema = z.object({
  user: z
    .object({
      id: z.union([z.number(), z.string()]),
      email: z.string().optional(),
      username: z.string().optional(),
      name: z.string().optional(),
    })
    .optional(),
});

const slackAuthTestSchema = z.object({
  ok: z.boolean(),
  user_id: z.string().optional(),
  user: z.string().optional(),
  team: z.string().optional(),
  team_id: z.string().optional(),
  error: z.string().optional(),
});

const mcpToolWireSchema = z.object({
  name: z.string().min(1).max(160),
  description: z.string().max(4000).optional(),
  inputSchema: z.record(z.string(), z.unknown()).optional(),
  annotations: z
    .object({
      readOnlyHint: z.boolean().optional(),
      destructiveHint: z.boolean().optional(),
    })
    .optional(),
});

const mcpInitializeResponseSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]).optional(),
  result: z
    .object({
      serverInfo: z
        .object({
          name: z.string().min(1).max(120).optional(),
          version: z.string().optional(),
        })
        .optional(),
    })
    .optional(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
});

const mcpToolsListResponseSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]).optional(),
  result: z
    .object({
      tools: z.array(mcpToolWireSchema),
    })
    .optional(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
});

const mcpToolsCallResponseSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]).optional(),
  result: z
    .object({
      content: z
        .array(
          z.object({
            type: z.string(),
            text: z.string().optional(),
          }),
        )
        .optional(),
      isError: z.boolean().optional(),
    })
    .optional(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
});

/** Error thrown when an upstream provider rejects credentials (HTTP 401/403) so the Connection enters `reauth_required`. */
export class ConnectorAuthError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ConnectorAuthError";
    this.status = status;
  }
}

/** Generate a PKCE S256 verifier + challenge pair. */
export function generatePkcePair(): PkcePair {
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
  return { codeVerifier, codeChallenge };
}

/** Validate that a remote connector / MCP URL uses https or loopback http (for local dev/tests). */
export function assertAllowedConnectorUrl(rawUrl: string): URL {
  const url = new URL(rawUrl);
  if (url.username || url.password) {
    throw new Error("Connector URLs must not embed credentials.");
  }
  if (url.protocol === "https:") return url;
  if (
    url.protocol === "http:" &&
    (url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "::1")
  ) {
    return url;
  }
  throw new Error("Remote connector URLs must use HTTPS (or loopback HTTP for local testing).");
}

function resolveFetch(options?: ConnectorFetchOptions): typeof fetch {
  return options?.fetchImpl ?? fetch;
}

function stripTrailingSlash(url: string): string {
  return url.endsWith("/") ? url.slice(0, -1) : url;
}

async function parseJsonResponse(response: Response): Promise<unknown> {
  if (response.status === 401 || response.status === 403) {
    throw new ConnectorAuthError(
      response.status,
      `Upstream service rejected credentials (HTTP ${response.status}).`,
    );
  }
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`Upstream HTTP ${response.status}: ${body.slice(0, 240)}`);
  }
  return response.json();
}

/** Exchange an OAuth authorization code + PKCE `code_verifier` directly from Host daemon (never via Relay). */
export async function exchangeOAuthCode(
  input: {
    readonly tokenUrl: string;
    readonly code: string;
    readonly codeVerifier: string;
    readonly redirectUri: string;
    readonly clientId: string;
  },
  options?: ConnectorFetchOptions,
): Promise<{
  readonly secret: StoredConnectionSecret;
  readonly scopes?: readonly string[] | undefined;
}> {
  assertAllowedConnectorUrl(input.tokenUrl);
  const fetchFn = resolveFetch(options);
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code: input.code,
    code_verifier: input.codeVerifier,
    redirect_uri: input.redirectUri,
    client_id: input.clientId,
  });

  const response = await fetchFn(input.tokenUrl, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: body.toString(),
  });
  const json = await parseJsonResponse(response);
  const parsed = oauthTokenResponseSchema.safeParse(json);
  if (!parsed.success) {
    throw new Error("OAuth token endpoint returned an invalid token payload.");
  }

  const scopes = parsed.data.scope
    ? parsed.data.scope
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
    : undefined;

  return {
    secret: {
      accessToken: parsed.data.access_token,
      ...(parsed.data.refresh_token !== undefined && { refreshToken: parsed.data.refresh_token }),
      ...(parsed.data.token_type !== undefined && { tokenType: parsed.data.token_type }),
      ...(parsed.data.expires_in !== undefined && {
        expiresAt: Date.now() + Math.round(parsed.data.expires_in * 1000),
      }),
    },
    ...(scopes !== undefined && { scopes }),
  };
}

/** Probe the external account identity for a first-party connector using its access token. */
export async function probeExternalAccount(
  input: {
    readonly connectorId: FirstPartyConnectorId;
    readonly apiBaseUrl: string;
    readonly accessToken: string;
  },
  options?: ConnectorFetchOptions,
): Promise<ExternalAccountIdentity> {
  assertAllowedConnectorUrl(input.apiBaseUrl);
  const fetchFn = resolveFetch(options);
  const base = stripTrailingSlash(input.apiBaseUrl);

  if (input.connectorId === "github") {
    const res = await fetchFn(`${base}/user`, {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${input.accessToken}`,
        "User-Agent": "sigo-connectors",
      },
    });
    const parsed = githubUserSchema.parse(await parseJsonResponse(res));
    return {
      externalAccountId: `github:${String(parsed.id)}`,
      externalAccountLabel: `@${parsed.login}`,
    };
  }

  if (input.connectorId === "linear") {
    const res = await fetchFn(`${base}/graphql`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${input.accessToken}`,
      },
      body: JSON.stringify({ query: "{ viewer { id name email } }" }),
    });
    const parsed = linearViewerResponseSchema.parse(await parseJsonResponse(res));
    const viewer = parsed.data?.viewer;
    if (!viewer) {
      throw new ConnectorAuthError(401, "Linear token did not return a viewer identity.");
    }
    return {
      externalAccountId: `linear:${viewer.id}`,
      externalAccountLabel: viewer.email ?? viewer.name ?? viewer.id,
    };
  }

  if (input.connectorId === "sentry") {
    const res = await fetchFn(`${base}/api/0/`, {
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${input.accessToken}`,
      },
    });
    const parsed = sentryAuthResponseSchema.parse(await parseJsonResponse(res));
    if (!parsed.user) {
      throw new ConnectorAuthError(401, "Sentry token did not return an authenticated user.");
    }
    return {
      externalAccountId: `sentry:${String(parsed.user.id)}`,
      externalAccountLabel:
        parsed.user.email ?? parsed.user.username ?? parsed.user.name ?? String(parsed.user.id),
    };
  }

  // Slack (`auth.test`)
  const res = await fetchFn(`${base}/auth.test`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${input.accessToken}`,
    },
  });
  const parsed = slackAuthTestSchema.parse(await parseJsonResponse(res));
  if (!parsed.ok) {
    throw new ConnectorAuthError(401, `Slack auth failed: ${parsed.error ?? "invalid_auth"}`);
  }
  const teamPart = parsed.team ?? "Slack";
  const userPart = parsed.user ? `@${parsed.user}` : (parsed.user_id ?? "bot");
  return {
    externalAccountId: `slack:${parsed.team_id ?? "team"}:${parsed.user_id ?? "user"}`,
    externalAccountLabel: `${teamPart} (${userPart})`,
  };
}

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

function mcpHeaders(bearerToken?: string): Record<string, string> {
  return {
    Accept: "application/json",
    "Content-Type": "application/json",
    ...(bearerToken !== undefined && { Authorization: `Bearer ${bearerToken}` }),
  };
}

/** Query a remote MCP JSON-RPC 2.0 HTTP server (`initialize` + `tools/list`). */
export async function fetchMcpToolsList(
  input: {
    readonly serverUrl: string;
    readonly bearerToken?: string | undefined;
  },
  options?: ConnectorFetchOptions,
): Promise<{ readonly serverName: string; readonly tools: readonly McpLiveTool[] }> {
  const url = assertAllowedConnectorUrl(input.serverUrl);
  const fetchFn = resolveFetch(options);
  const headers = mcpHeaders(input.bearerToken);

  let serverName = url.hostname;
  try {
    const initRes = await fetchFn(url.toString(), {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "sigo-connectors", version: "1.0.0" },
        },
      }),
    });
    if (initRes.ok) {
      const initParsed = mcpInitializeResponseSchema.safeParse(await initRes.json());
      if (initParsed.success && initParsed.data.result?.serverInfo?.name) {
        serverName = initParsed.data.result.serverInfo.name;
      }
    }
  } catch {
    // Some lightweight MCP endpoints only implement tools/list directly; continue to tools/list.
  }

  const listRes = await fetchFn(url.toString(), {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
      params: {},
    }),
  });
  const listParsed = mcpToolsListResponseSchema.parse(await parseJsonResponse(listRes));
  if (listParsed.error) {
    throw new Error(`MCP tools/list failed: ${listParsed.error.message}`);
  }

  const tools: McpLiveTool[] = [];
  for (const tool of listParsed.result?.tools ?? []) {
    const entry: McpLiveTool = {
      name: tool.name,
      description: tool.description ?? "",
      inputSchema: tool.inputSchema ?? { type: "object", properties: {} },
      ...(tool.annotations?.readOnlyHint !== undefined && {
        readOnlyHint: tool.annotations.readOnlyHint,
      }),
      ...(tool.annotations?.destructiveHint !== undefined && {
        destructiveHint: tool.annotations.destructiveHint,
      }),
    };
    tools.push(entry);
  }

  return { serverName, tools };
}

/** Invoke a single tool on an owner-added remote MCP server (`tools/call`). */
export async function callMcpTool(
  input: {
    readonly serverUrl: string;
    readonly bearerToken?: string | undefined;
    readonly toolName: string;
    readonly args: Record<string, unknown>;
  },
  options?: ConnectorFetchOptions,
): Promise<ProviderToolExecutionResult> {
  const url = assertAllowedConnectorUrl(input.serverUrl);
  const fetchFn = resolveFetch(options);
  const res = await fetchFn(url.toString(), {
    method: "POST",
    headers: mcpHeaders(input.bearerToken),
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: input.toolName,
        arguments: input.args,
      },
    }),
  });
  const parsed = mcpToolsCallResponseSchema.parse(await parseJsonResponse(res));
  if (parsed.error) {
    throw new Error(`MCP tools/call failed: ${parsed.error.message}`);
  }
  const contentItems = parsed.result?.content ?? [];
  const text = contentItems
    .map((item) => item.text ?? "")
    .filter((t) => t.length > 0)
    .join("\n");
  return {
    text: text || JSON.stringify(parsed.result ?? {}),
    data: parsed.result ?? {},
  };
}
