import { createHash, randomBytes } from "node:crypto";

import { z } from "zod";

import type { FirstPartyConnectorId } from "../contract.ts";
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

export function resolveFetch(options?: ConnectorFetchOptions): typeof fetch {
  return options?.fetchImpl ?? fetch;
}

export function stripTrailingSlash(url: string): string {
  return url.endsWith("/") ? url.slice(0, -1) : url;
}

export async function parseJsonResponse(response: Response): Promise<unknown> {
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

export { executeFirstPartyTool } from "./first-party-tools.ts";
export { callMcpTool, fetchMcpToolsList } from "./mcp-http.ts";
