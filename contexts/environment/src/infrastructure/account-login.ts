import {
  ACCOUNT_AUTH_PATH,
  accountSessionSchema,
  parsePersonalAccessToken,
  personalAccessTokenSessionSchema,
  personalAccessTokenSessionStatus,
  type PersonalAccessTokenSession,
} from "@sigo/accounts/contract";
import {
  ACCOUNT_ENVIRONMENTS_PATH,
  accountEnvironmentPath,
  environmentLinkErrorSchema,
  environmentLinkMessage,
  environmentLinkedSchema,
  readRelayOrigin,
  type EnvironmentTakenReason,
  type ReportedEnvironmentOrigin,
} from "@sigo/relay/contract";

import { withDeviceSession, type DeviceConfirmation } from "./account-device-code.ts";
import { LoginServiceError, readJson, request } from "./account-http.ts";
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

export interface LoginOptions extends DeviceConfirmation {
  service: URL;
  /** Display name shown in the computer list, typically the hostname. */
  name: string;
  origin: ReportedEnvironmentOrigin;
}

export { LoginServiceError } from "./account-http.ts";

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
  /** Display name shown in the computer list, typically the hostname. */
  name: string;
  origin: ReportedEnvironmentOrigin;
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
    new TextEncoder().encode(
      environmentLinkMessage(service.origin, account.id, environmentId, options.origin),
    ),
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
        origin: options.origin,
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
  /** Display name shown in the computer list, typically the hostname. */
  name: string;
  origin: ReportedEnvironmentOrigin;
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
  /** Service origin observed by the caller before choosing its token. */
  expectedServiceOrigin?: string;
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
  const { stateDirectory, token, expectedServiceOrigin, signal } = options;
  const link = loadAccountLink(stateDirectory);
  if (!link || link.unlinkedAt) return { kind: "not_linked" };
  if (expectedServiceOrigin !== undefined && link.service !== expectedServiceOrigin)
    return { kind: "link_changed" };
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
