import {
  ACCOUNT_AUTH_PATH,
  AGENT_MODE_DEFAULT_SERVICE,
  parsePersonalAccessToken,
  personalAccessTokenExpiryWarning,
  personalAccessTokenSessionSchema,
  personalAccessTokenSessionStatus,
  type PersonalAccessTokenSession,
} from "@sigo/accounts/contract";
import { readRelayOrigin } from "@sigo/relay/contract";

// Agent mode (`pnpm dev:desktop --agent`, SIGO-538): a development-only sign-in for coding agents. An unpackaged
// Desktop launched with `--agent` signs in with the personal access token in SIGO_TOKEN (ADR-0048) instead of
// browser OAuth, links this Computer to the Account, and prints one READY line with the CDP endpoint.
// The token stays in main-process memory: it is never persisted, logged, printed, or handed to the renderer.
// Packaged builds ignore both `--agent` and SIGO_TOKEN; production sign-in stays OAuth-only.

export const AGENT_FLAG = "--agent";
const SIGN_IN_TIMEOUT_MS = 10_000;

export type AgentLaunch =
  | { ok: true; service: URL; token: string }
  | { ok: false; reason: "missing_token" | "malformed_token" | "invalid_service" };

/** Agent mode config, or undefined when agent mode is off (no `--agent`, or a packaged build). */
export function readAgentLaunch(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
  packaged: boolean,
): AgentLaunch | undefined {
  if (packaged || !argv.includes(AGENT_FLAG)) return undefined;
  const token = env["SIGO_TOKEN"]?.trim();
  if (!token) return { ok: false, reason: "missing_token" };
  if (!parsePersonalAccessToken(token).ok) return { ok: false, reason: "malformed_token" };
  const service = readRelayOrigin(env["SIGO_SERVICE_ORIGIN"] || AGENT_MODE_DEFAULT_SERVICE);
  if (!service) return { ok: false, reason: "invalid_service" };
  return { ok: true, service, token };
}

/** Human-readable error for a failed agent launch or sign-in (never includes the token). */
export function agentFailureMessage(
  reason: Extract<AgentLaunch, { ok: false }>["reason"] | AgentSignInFailure["reason"],
  service?: URL,
): string {
  switch (reason) {
    case "missing_token":
      return "ERROR --agent needs SIGO_TOKEN (a personal access token) in the environment or .env.local.";
    case "malformed_token":
      return "ERROR SIGO_TOKEN is not a personal access token (expected sigo_pat_ followed by 36 characters).";
    case "invalid_service":
      return "ERROR SIGO_SERVICE_ORIGIN must be a bare http(s) origin.";
    case "rejected":
      return `ERROR ${service?.origin ?? "the Service"} rejected SIGO_TOKEN (revoked, expired, or issued by another Service).`;
    case "rate_limited":
      return `ERROR ${service?.origin ?? "the Service"} is rate limiting sign-in attempts from this address; retry in a minute.`;
    case "service_error":
      return `ERROR ${service?.origin ?? "the Service"} could not verify SIGO_TOKEN right now; try again later.`;
    case "unreachable":
      return `ERROR Could not reach ${service?.origin ?? "the Service"} to sign in with SIGO_TOKEN.`;
  }
}

export type AgentAccount = PersonalAccessTokenSession["user"];

export type AgentSignInFailure = {
  ok: false;
  reason: "rejected" | "rate_limited" | "service_error" | "unreachable";
};

/** Verify the token with `get-session` and read the Account plus the token's own expiry (`null` = No expiry). */
export async function signInWithToken(
  service: URL,
  token: string,
): Promise<{ ok: true; account: AgentAccount; expiresAt: number | null } | AgentSignInFailure> {
  let response: Response;
  try {
    response = await fetch(new URL(`${ACCOUNT_AUTH_PATH}/get-session`, service), {
      headers: { Authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(SIGN_IN_TIMEOUT_MS),
    });
  } catch {
    // Network failure or timeout: reported as unreachable without echoing request details.
    return { ok: false, reason: "unreachable" };
  }
  // Shared rule (SIGO-535): 401 = unusable token, 429 = too many invalid tokens from this IP (the token may be fine).
  const status = personalAccessTokenSessionStatus(response.status);
  if (status !== "ok") {
    await response.body?.cancel();
    return { ok: false, reason: status === "token_rejected" ? "rejected" : status };
  }
  const body = personalAccessTokenSessionSchema.safeParse(
    await response.json().catch(() => undefined),
  );
  if (!body.success) return { ok: false, reason: "service_error" };
  return { ok: true, account: body.data.user, expiresAt: body.data.personalAccessToken.expiresAt };
}

/** WARN line when the token expires within 7 days; undefined otherwise. */
export function agentExpiryWarning(expiresAt: number | null, now: number): string | undefined {
  const warning = personalAccessTokenExpiryWarning(expiresAt, now);
  if (!warning || expiresAt === null) return undefined;
  const { days } = warning;
  return `WARN SIGO_TOKEN expires in ${days} ${days === 1 ? "day" : "days"} (${new Date(expiresAt).toISOString()}); create a new token in Settings.`;
}

/**
 * The single line agents wait for once the Account session is verified and this Computer is linked.
 * It names the Account by id only: stdout is captured by agent logs, so no email or other personal detail goes there.
 */
export function agentReadyLine(ready: {
  service: URL;
  account: AgentAccount;
  cdp: string;
}): string {
  return `READY service=${ready.service.origin} account=${ready.account.id} cdp=${ready.cdp}`;
}
