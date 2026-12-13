import {
  ACCOUNT_AUTH_PATH,
  accountSessionSchema,
  DEVICE_CLIENT_ID,
  DEVICE_GRANT_TYPE,
  deviceCodeSchema,
  deviceTokenErrorSchema,
  deviceTokenSchema,
  parsePersonalAccessToken,
  personalAccessTokenSessionSchema,
  personalAccessTokenSessionStatus,
  type PersonalAccessTokenSession,
  type DeviceCode,
} from "@sigo/accounts/contract";
import {
  ACCOUNT_ENVIRONMENTS_PATH,
  accountEnvironmentPath,
  environmentLinkErrorSchema,
  environmentLinkMessage,
  environmentLinkedSchema,
  readRelayOrigin,
  type EnvironmentTakenReason,
} from "@sigo/relay/contract";

import {
  loadAccountLink,
  markAccountLinkUnlinked,
  readAccountLinkStatus,
  saveAccountLink,
  withAccountLinkMutation,
} from "./account-link.ts";
import { loadEnvironmentId } from "./environment-identity.ts";
import { readEnvironmentChannelKeys } from "./relay-channel-keys.ts";
import { loadRelayIdentity } from "./relay-identity.ts";

// `sigo computer link --device-code`: exchange a device code (RFC 8628) for a one-time Account session, register an EnvironmentLink using the
// Environment identity key, then sign out. `sigo computer link --token` registers with a Personal access token instead and never
// signs out. The Environment stores no Account credentials locally, only which Service and Account it is linked to.

export interface LinkedAccount {
  id: string;
  name: string;
  email: string;
}

export type LoginOutcome =
  | { kind: "linked"; account: LinkedAccount }
  | { kind: "denied" }
  | { kind: "expired" }
  | { kind: "quota_reached"; account: LinkedAccount; quota: number }
  | { kind: "environment_taken"; account: LinkedAccount; reason?: EnvironmentTakenReason };

interface DeviceConfirmation {
  stateDirectory: string;
  /** Called once when the short code is received so the caller can display it to the user. */
  onCode: (code: DeviceCode) => void;
  signal?: AbortSignal;
}

export interface LoginOptions extends DeviceConfirmation {
  service: URL;
  /** Display name shown in "My computers", typically the hostname. */
  name: string;
}

/** Service returned an unrecognized response (version mismatch or service error). */
export class LoginServiceError extends Error {
  override name = "LoginServiceError";
}

const TIMEOUT_MS = 10_000;

interface ServiceRequest {
  /** Defaults to JSON POST when body is present, otherwise GET. */
  method?: "DELETE";
  ifMatch?: string;
  body?: string;
  bearer?: string;
  signal?: AbortSignal | undefined;
}

function request(
  service: URL,
  path: string,
  { method, body, bearer, signal, ifMatch }: ServiceRequest = {},
) {
  const headers: Record<string, string> = {};
  if (bearer) headers["Authorization"] = `Bearer ${bearer}`;
  if (ifMatch) headers["If-Match"] = ifMatch;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  return fetch(new URL(path, service), {
    method: method ?? (body === undefined ? "GET" : "POST"),
    redirect: "error",
    headers,
    ...(body !== undefined && { body }),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    // Let the caller's schema validation handle non-JSON responses.
    return undefined;
  }
}

function wait(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

async function requestCode(service: URL, signal?: AbortSignal) {
  const response = await request(service, ACCOUNT_AUTH_PATH + "/device/code", {
    body: JSON.stringify({ client_id: DEVICE_CLIENT_ID }),
    signal,
  });
  const code = deviceCodeSchema.safeParse(await readJson(response));
  if (!response.ok || !code.success) throw new LoginServiceError("Device code unavailable.");
  return code.data;
}

/**
 * Parse `Retry-After` / `X-Retry-After` from a rate-limited (429) response in milliseconds.
 * better-auth only returns `X-Retry-After` in seconds; standard `Retry-After` may also be an HTTP date. Returns undefined if unparseable.
 */
function retryAfterMs(headers: Headers): number | undefined {
  const value = (headers.get("Retry-After") ?? headers.get("X-Retry-After"))?.trim();
  if (value === undefined) return undefined;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

/**
 * Poll per RFC 8628 Section 3.5: wait on pending, add 5s on slow_down.
 * Service rate limits (429) are also handled like slow_down: wait at least Retry-After if present, otherwise add 5s; stop polling once expired.
 */
async function pollToken(
  service: URL,
  code: DeviceCode,
  signal?: AbortSignal,
): Promise<{ kind: "token"; token: string } | { kind: "denied" } | { kind: "expired" }> {
  let interval = code.interval * 1000;
  /** Minimum wait requested on service rate limit, applied only to the next poll. */
  let retryAfter = 0;
  const expiresAt = Date.now() + code.expires_in * 1000;
  for (;;) {
    const delay = Math.max(interval, retryAfter);
    retryAfter = 0;
    if (Date.now() + delay >= expiresAt) return { kind: "expired" };
    await wait(delay, signal);
    const response = await request(service, ACCOUNT_AUTH_PATH + "/device/token", {
      body: JSON.stringify({
        grant_type: DEVICE_GRANT_TYPE,
        device_code: code.device_code,
        client_id: DEVICE_CLIENT_ID,
      }),
      signal,
    });
    const body = await readJson(response);
    if (response.ok) {
      const token = deviceTokenSchema.safeParse(body);
      if (!token.success) throw new LoginServiceError("Unexpected device token.");
      return { kind: "token", token: token.data.access_token };
    }
    if (response.status === 429) {
      const requested = retryAfterMs(response.headers);
      if (requested === undefined) interval += 5000;
      else retryAfter = requested;
      continue;
    }
    const error = deviceTokenErrorSchema.safeParse(body);
    switch (error.success ? error.data.error : undefined) {
      case "authorization_pending":
        continue;
      case "slow_down":
        interval += 5000;
        continue;
      case "access_denied":
        return { kind: "denied" };
      case "expired_token":
        return { kind: "expired" };
      default:
        throw new LoginServiceError("Device login failed.");
    }
  }
}

async function readLinkedAccount(
  service: URL,
  bearer: string,
  signal?: AbortSignal,
): Promise<LinkedAccount> {
  const response = await request(service, ACCOUNT_AUTH_PATH + "/get-session", { bearer, signal });
  const session = accountSessionSchema.safeParse(await readJson(response));
  if (!response.ok || !session.success || !session.data)
    throw new LoginServiceError("Account session unavailable.");
  const { id, name, email } = session.data.user;
  return { id, name, email };
}

function encodeBase64Url(bytes: ArrayBuffer) {
  return Buffer.from(bytes).toString("base64url");
}

export type LinkOutcome = Extract<
  LoginOutcome,
  { kind: "linked" } | { kind: "quota_reached" } | { kind: "environment_taken" }
>;

export interface LinkOptions {
  service: URL;
  /** Account Bearer session token; used only for this registration and never persisted. */
  bearer: string;
  stateDirectory: string;
  /** Display name shown in "My computers", typically the hostname. */
  name: string;
  signal?: AbortSignal;
}

/**
 * Register an EnvironmentLink for the signed-in Account using the Environment identity key, then record the linked
 * Service and Account locally. Shared by `sigo login` and Desktop login; safe to call again for the same Account to rename.
 */
export async function linkEnvironmentToAccount(options: LinkOptions): Promise<LinkOutcome> {
  const account = await readLinkedAccount(options.service, options.bearer, options.signal);
  return registerEnvironmentLink(options, account);
}

/** Sign the link proof with the Environment identity key and register it for an Account already read from get-session. */
async function registerEnvironmentLink(
  options: LinkOptions,
  account: LinkedAccount,
): Promise<LinkOutcome> {
  const { service, bearer, signal } = options;
  const environmentId = loadEnvironmentId(options.stateDirectory);
  const identity = await loadRelayIdentity(options.stateDirectory);
  const proof = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    identity.signingKey,
    new TextEncoder().encode(environmentLinkMessage(service.origin, account.id, environmentId)),
  );
  return withAccountLinkMutation<LinkOutcome>(options.stateDirectory, signal, async () => {
    const current = loadAccountLink(options.stateDirectory);
    if (
      current &&
      !current.unlinkedAt &&
      (current.service !== service.origin || current.accountId !== account.id)
    ) {
      return { kind: "environment_taken", reason: "other_account", account };
    }
    const { current: channelKey } = await readEnvironmentChannelKeys({
      directory: options.stateDirectory,
      environmentId,
      identity,
    });
    const response = await request(service, ACCOUNT_ENVIRONMENTS_PATH, {
      bearer,
      body: JSON.stringify({
        environmentId,
        publicKey: identity.publicKey,
        name: options.name,
        proof: encodeBase64Url(proof),
        channelKeyCertificate: channelKey.certificate,
      }),
      signal,
    });
    const body = await readJson(response);
    if (response.ok && environmentLinkedSchema.safeParse(body).success) {
      const accountName = account.name.trim() || account.email;
      saveAccountLink(options.stateDirectory, {
        service: service.origin,
        accountId: account.id,
        ...(accountName && { accountName }),
      });
      return { kind: "linked", account };
    }
    const error = environmentLinkErrorSchema.safeParse(body);
    if (error.success && error.data.error === "quota_reached")
      return { kind: "quota_reached", account, quota: error.data.quota };
    if (error.success && error.data.error === "environment_taken")
      return {
        kind: "environment_taken",
        account,
        ...(error.data.reason && { reason: error.data.reason }),
      };
    throw new LoginServiceError("Environment link failed.");
  });
}

async function signOut(service: URL, bearer: string) {
  try {
    await request(service, ACCOUNT_AUTH_PATH + "/sign-out", {
      bearer,
      body: "{}",
    });
  } catch {
    // The temporary session expires even if the final sign-out request fails.
  }
}

async function withDeviceSession<T>(
  service: URL,
  { onCode, signal }: DeviceConfirmation,
  run: (bearer: string) => Promise<T>,
): Promise<T | { kind: "denied" } | { kind: "expired" }> {
  const code = await requestCode(service, signal);
  onCode(code);
  const polled = await pollToken(service, code, signal);
  if (polled.kind !== "token") return polled;
  const { token } = polled;
  try {
    return await run(token);
  } finally {
    await signOut(service, token);
  }
}

/** Request a short code, register the EnvironmentLink, and sign out of the temporary session. */
export function loginEnvironment(options: LoginOptions): Promise<LoginOutcome> {
  return withDeviceSession(options.service, options, (bearer) =>
    linkEnvironmentToAccount({ ...options, bearer }),
  );
}

export type TokenLoginOutcome =
  | (LinkOutcome & {
      /** Expiry of the Personal access token in ms, or null for No expiry; lets the caller warn before it lapses. */
      tokenExpiresAt: number | null;
    })
  /** Rejected locally before any request: wrong shape, or a mistyped character caught by the checksum. */
  | { kind: "invalid_token"; reason: "malformed" | "checksum" }
  /** The Service answered 401: the token is expired, revoked, unknown, or issued by another Service. */
  | { kind: "token_rejected" }
  /** The Service answered 429 (ADR-0050 invalid-token rate limit): the token may be fine, retry in a minute. */
  | { kind: "rate_limited" };

/**
 * `get-session` with a Personal access token, classified by the shared contract rule: 401 -> token_rejected,
 * 429 -> rate_limited, any other failure or an unexpected body -> LoginServiceError.
 */
async function readTokenSession(
  service: URL,
  token: string,
  signal: AbortSignal | undefined,
): Promise<
  | { kind: "token_rejected" }
  | { kind: "rate_limited" }
  | { kind: "session"; session: PersonalAccessTokenSession }
> {
  const response = await request(service, ACCOUNT_AUTH_PATH + "/get-session", {
    bearer: token,
    signal,
  });
  const status = personalAccessTokenSessionStatus(response.status);
  if (status === "token_rejected" || status === "rate_limited") {
    await response.body?.cancel();
    return { kind: status };
  }
  const session = personalAccessTokenSessionSchema.safeParse(await readJson(response));
  if (status !== "ok" || !session.success)
    throw new LoginServiceError(
      `This Service did not accept personal access tokens (HTTP ${response.status}).`,
    );
  return { kind: "session", session: session.data };
}

export interface TokenLoginOptions {
  service: URL;
  /** Personal access token (ADR-0050); used only for this registration, never persisted and never signed out. */
  token: string;
  stateDirectory: string;
  /** Display name shown in "My computers", typically the hostname. */
  name: string;
  signal?: AbortSignal;
}

/**
 * `sigo computer link --token` / `SIGO_TOKEN`: link this Environment with a Personal access token instead of a Device code.
 * Validates format and checksum locally first (no request for a malformed token), reads the Account and token expiry
 * from get-session, then registers the EnvironmentLink. There is no sign-out: a token is not a session, and the token
 * keeps working for the caller's other automation.
 */
export async function loginEnvironmentWithToken(
  options: TokenLoginOptions,
): Promise<TokenLoginOutcome> {
  const { service, token, signal } = options;
  const parsed = parsePersonalAccessToken(token);
  if (!parsed.ok) return { kind: "invalid_token", reason: parsed.error };
  const read = await readTokenSession(service, token, signal);
  if (read.kind !== "session") return read;
  const { id, name, email } = read.session.user;
  const outcome = await registerEnvironmentLink({ ...options, bearer: token }, { id, name, email });
  return { ...outcome, tokenExpiresAt: read.session.personalAccessToken.expiresAt };
}

export type UnlinkOutcome =
  | { kind: "unlinked" }
  | { kind: "wrong_account" }
  | { kind: "link_changed" }
  | { kind: "denied" }
  | { kind: "expired" };

/** Unlink this Environment with a fresh session for its linked Account. */
export async function unlinkEnvironmentFromAccount(
  options: DeviceConfirmation,
): Promise<UnlinkOutcome> {
  const { stateDirectory, signal } = options;
  const link = loadAccountLink(stateDirectory);
  if (!link || link.unlinkedAt) return { kind: "unlinked" };
  const service = readRelayOrigin(link.service);
  if (!service) throw new LoginServiceError("Invalid linked Service address.");
  const environmentId = loadEnvironmentId(stateDirectory);
  const status = await readAccountLinkStatus(link, environmentId, signal);
  if (!status) throw new LoginServiceError("Could not confirm this computer's account link.");
  if (!status.linked) {
    return withAccountLinkMutation<UnlinkOutcome>(stateDirectory, signal, () => {
      const current = loadAccountLink(stateDirectory);
      if (
        current?.service !== link.service ||
        current.accountId !== link.accountId ||
        current.linkedAt.getTime() !== link.linkedAt.getTime()
      )
        return { kind: "link_changed" };
      markAccountLinkUnlinked(stateDirectory, current, new Date());
      return { kind: "unlinked" };
    });
  }
  const etag = status.etag;
  if (!etag) throw new LoginServiceError("This Service does not support unlinking this computer.");
  return withDeviceSession(service, options, async (bearer) => {
    const account = await readLinkedAccount(service, bearer, signal);
    if (account.id !== link.accountId) return { kind: "wrong_account" } as const;
    return withAccountLinkMutation<UnlinkOutcome>(stateDirectory, signal, async () => {
      const current = loadAccountLink(stateDirectory);
      if (current?.service !== link.service || current.accountId !== link.accountId)
        return { kind: "link_changed" };
      // A same-generation registration can refresh linkedAt. The original ETag still guards DELETE.
      const response = await request(service, accountEnvironmentPath(environmentId), {
        method: "DELETE",
        ifMatch: etag,
        bearer,
        signal,
      });
      if (response.status === 412) return { kind: "link_changed" };
      if (response.status !== 204) throw new LoginServiceError("Could not unlink this computer.");
      markAccountLinkUnlinked(stateDirectory, current, new Date());
      return { kind: "unlinked" };
    });
  });
}

export type TokenUnlinkOutcome =
  | { kind: "unlinked" }
  /** No local link, or the link is already recorded as removed: nothing to unlink. */
  | { kind: "not_linked" }
  /** The Service no longer has this link (unlinked elsewhere, or the computer was removed). */
  | { kind: "gone" }
  /** The token belongs to another Account than the one this Environment is linked to. */
  | { kind: "wrong_account" }
  | { kind: "link_changed" }
  /** Rejected locally before any request: wrong shape, or a mistyped character caught by the checksum. */
  | { kind: "invalid_token"; reason: "malformed" | "checksum" }
  /** The Service answered 401: the token is expired, revoked, unknown, or issued by another Service. */
  | { kind: "token_rejected" }
  /** The Service answered 429 (ADR-0050 invalid-token rate limit or the environments limit): try again later. */
  | { kind: "rate_limited" };

export interface TokenUnlinkOptions {
  /** Personal access token (ADR-0050) for the linked Account; used only for this request, never persisted. */
  token: string;
  stateDirectory: string;
  signal?: AbortSignal;
}

/**
 * Unlink this Environment from its linked Account with a Personal access token (no Device code, no sign-out).
 * Used by `worktree-manager.sh remove` so agent worktrees release their slot in the account's Environment quota.
 * Network and unexpected Service failures throw; expected outcomes are returned.
 */
export async function unlinkEnvironmentWithToken(
  options: TokenUnlinkOptions,
): Promise<TokenUnlinkOutcome> {
  const { stateDirectory, token, signal } = options;
  const link = loadAccountLink(stateDirectory);
  if (!link || link.unlinkedAt) return { kind: "not_linked" };
  const parsed = parsePersonalAccessToken(token);
  if (!parsed.ok) return { kind: "invalid_token", reason: parsed.error };
  const service = readRelayOrigin(link.service);
  if (!service) throw new LoginServiceError("Invalid linked Service address.");
  const environmentId = loadEnvironmentId(stateDirectory);

  const status = await readAccountLinkStatus(link, environmentId, signal);
  if (!status)
    throw new LoginServiceError(
      "Could not confirm the account link (Service unreachable or unexpected response).",
    );
  /** Record the remote removal locally, unless another login replaced the link meanwhile. */
  const markUnlinked = () => {
    const current = loadAccountLink(stateDirectory);
    if (current?.service === link.service && current.accountId === link.accountId)
      markAccountLinkUnlinked(stateDirectory, current, new Date());
  };
  if (!status.linked) {
    await withAccountLinkMutation(stateDirectory, signal, markUnlinked);
    return { kind: "gone" };
  }
  const etag = status.etag;
  if (!etag) throw new LoginServiceError("This Service does not support unlinking this computer.");

  const read = await readTokenSession(service, token, signal);
  if (read.kind !== "session") return read;
  if (read.session.user.id !== link.accountId) return { kind: "wrong_account" };

  return withAccountLinkMutation<TokenUnlinkOutcome>(stateDirectory, signal, async () => {
    const response = await request(service, accountEnvironmentPath(environmentId), {
      method: "DELETE",
      ifMatch: etag,
      bearer: token,
      signal,
    });
    switch (response.status) {
      case 204:
        markUnlinked();
        return { kind: "unlinked" };
      case 404:
        markUnlinked();
        return { kind: "gone" };
      case 401:
        return { kind: "token_rejected" };
      case 412:
        return { kind: "link_changed" };
      case 429:
        return { kind: "rate_limited" };
      default:
        throw new LoginServiceError(`Unlink failed with HTTP ${response.status}.`);
    }
  });
}
