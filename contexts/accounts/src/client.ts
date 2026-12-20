import {
  ACCOUNT_ENVIRONMENTS_PATH,
  accountEnvironmentPath,
  accountEnvironmentsSchema,
  environmentLinkETag,
  bootstrapGrantPath,
  bootstrapGrantResponseSchema,
  verifyChannelKeyCertificate,
  type AccountEnvironments,
  type DeviceKey,
} from "@sigo/relay/contract";
import type { z } from "zod";

import {
  ACCOUNT_AUTH_PATH,
  ADD_DEVICE_LOGIN_PATH,
  addDeviceLoginAccountSchema,
  addDeviceLoginSchema,
  accountSessionSchema,
  accountTokenSchema,
  APPLE_REVOKE_FAILED_CODE,
  authErrorSchema,
  checkServiceMetadata,
  DESKTOP_AUTHORIZE_PATH,
  DESKTOP_TOKEN_PATH,
  desktopTokenSchema,
  desktopAuthorizeResponseSchema,
  DEVICE_USER_CODE_PARAM,
  deviceReviewSchema,
  ownedWorkspacesRequireActionErrorSchema,
  SERVICE_METADATA_PATH,
  STALE_SESSION_CODE,
  type AccountDeletionBlockingWorkspace,
  type AccountSession,
  type AddDeviceLogin,
  type AddDeviceLoginAccount,
  type DeviceReview,
  type EnvironmentRemovalResult,
  type ServiceCheck,
} from "./contract.ts";

// HTTP client for the Service's API origin: shared by Web, mobile, and desktop main process (React-free, fetch-only).
// Every HTTP call stays on the Service origin; only the Relay origin read from discovery is used for transport (ADR-0040).
// Always uses Bearer session tokens; requests requiring a session throw AccountSessionExpired when missing or on 401 so clients can return to sign-in.

/** Missing account session or session invalidated (expired, revoked, or account deleted): return to sign-in. */
export class AccountSessionExpired extends Error {
  override name = "AccountSessionExpired";
}

/** Account Service rejected a request with an HTTP status the caller can handle. */
export class AccountRequestError extends Error {
  override name = "AccountRequestError";
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** Account service refused to sign a grant for this environment: it is not in the account (or belongs to another account). */
export class GrantRefused extends Error {
  override name = "GrantRefused";
}

/** Session issued over a day ago: the service requires re-authentication before account deletion. */
export class StaleSessionError extends Error {
  override name = "StaleSessionError";
}

/** Service could not revoke Apple sign-in authorization right now: account was not deleted, retry later. */
export class AppleRevokeError extends Error {
  override name = "AppleRevokeError";
}

/**
 * Account still owns live multi-member Workspaces (ADR-0052): each Workspace must be transferred (and accepted) or deleted
 * before the Account can be deleted.
 */
export class OwnedWorkspacesRequireActionError extends Error {
  override name = "OwnedWorkspacesRequireActionError";
  readonly workspaces: readonly AccountDeletionBlockingWorkspace[];

  constructor(workspaces: readonly AccountDeletionBlockingWorkspace[]) {
    super("Transfer or delete multi-member Workspaces you own before deleting your account.");
    this.workspaces = workspaces;
  }
}

/**
 * Maps an account deletion failure response to a typed error: unresolved multi-member Workspaces, stale session requiring
 * re-auth, temporary Apple revocation failure, or a generic failure.
 * Mobile deletes accounts via the better-auth client and also uses this to interpret errors.
 */
export function accountDeletionError(status: number, body: unknown): Error {
  if (status === 409) {
    const blocked = ownedWorkspacesRequireActionErrorSchema.safeParse(body);
    if (blocked.success) return new OwnedWorkspacesRequireActionError(blocked.data.workspaces);
  }
  const error = authErrorSchema.safeParse(body);
  if (status === 400 && error.success && error.data.code === STALE_SESSION_CODE)
    return new StaleSessionError("Sign in again before deleting the account.");
  if (status === 503 && error.success && error.data.code === APPLE_REVOKE_FAILED_CODE)
    return new AppleRevokeError("Apple sign-in could not be revoked.");
  return new Error("Account deletion failed.");
}

/** Result of probing a service when opening or switching services: extends ServiceCheck with an unreachable state. */
export type ServiceProbe = ServiceCheck | { ok: false; reason: "unreachable" };

/** The Service's `/.well-known/sigo` could not be read or is no longer usable, so its Relay origin is unknown. */
export class ServiceDiscoveryUnavailable extends Error {
  override name = "ServiceDiscoveryUnavailable";
  readonly reason: Exclude<ServiceProbe, { ok: true }>["reason"];

  constructor(reason: Exclude<ServiceProbe, { ok: true }>["reason"]) {
    super(`Service discovery unavailable: ${reason}.`);
    this.reason = reason;
  }
}

export interface AccountApiOptions {
  /** Locally stored account session token, or undefined when signed out. */
  bearer(): string | undefined | Promise<string | undefined>;
  onSessionExpired?(bearer: string): void;
  /** Browser page origin: requires the service to allow it when probing (omitted on app and desktop, which do not use CORS). */
  webOrigin?: string;
  /** Browser and desktop refuse to follow redirects (RN fetch does not support this option, so mobile omits it). */
  redirect?: "error";
  timeoutMs?: number;
}

type RequestOptions = Omit<RequestInit, "signal" | "redirect" | "headers"> & {
  signal?: AbortSignal | undefined;
  /** Strong ETag precondition for conditional writes. */
  ifMatch?: string;
};

const DEFAULT_TIMEOUT_MS = 10_000;

/** Account API for a single service. */
export class AccountApi {
  readonly service: URL;
  readonly #options: AccountApiOptions;

  constructor(service: URL, options: AccountApiOptions) {
    this.service = service;
    this.#options = options;
  }

  /**
   * Reads `/.well-known/sigo` to check whether the service is usable. Network failures (including CORS, redirects, and timeouts) count as unreachable;
   * caller aborts still rethrow.
   */
  async probe(signal?: AbortSignal): Promise<ServiceProbe> {
    let response: Response;
    try {
      response = await this.#fetch(new URL(SERVICE_METADATA_PATH, this.service), { signal });
    } catch (error) {
      if (signal?.aborted) throw error;
      return { ok: false, reason: "unreachable" };
    }
    if (!response.ok) return { ok: false, reason: "not_sigo" };
    const body: unknown = await response.json().catch(() => undefined);
    return checkServiceMetadata(this.service, body, this.#options.webOrigin);
  }

  /**
   * Relay origin advertised by this Service's discovery document (ADR-0040): every WebSocket and Live Preview URL is
   * built from it, never from the Service origin. Throws ServiceDiscoveryUnavailable when discovery fails.
   */
  async readRelay(signal?: AbortSignal): Promise<URL> {
    const probe = await this.probe(signal);
    if (!probe.ok) throw new ServiceDiscoveryUnavailable(probe.reason);
    return new URL(probe.metadata.relay);
  }

  /** Web sign-in handoff: exchanges a one-time token for a Bearer session token; returns undefined if expired or already used. */
  async redeemWebHandoff(token: string, signal?: AbortSignal): Promise<string | undefined> {
    const response = await this.#fetch(this.#auth("/one-time-token/verify"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
      signal,
    });
    if (!response.ok) return undefined;
    return response.headers.get("set-auth-token") ?? undefined;
  }

  /** Current session's account, or null if there is no session or it has expired. */
  async readSession(signal?: AbortSignal): Promise<AccountSession> {
    const token = await this.#options.bearer();
    if (!token) return null;
    const response = await this.#fetch(this.#auth("/get-session"), {
      headers: authorized(token),
      signal,
    });
    if (response.status === 401) {
      this.#options.onSessionExpired?.(token);
      return null;
    }
    if (!response.ok)
      throw new AccountRequestError("Account service unavailable.", response.status);
    const session = accountSessionSchema.parse(await response.json());
    if (!session) this.#options.onSessionExpired?.(token);
    return session;
  }

  /** "My computers": account computer quota and linked environments (including online status and environment public key). */
  async readEnvironments(signal?: AbortSignal): Promise<AccountEnvironments> {
    const response = await this.#authorized(new URL(ACCOUNT_ENVIRONMENTS_PATH, this.service), {
      signal,
    });
    if (!response.ok) throw new AccountRequestError("Environments unavailable.", response.status);
    const directory = accountEnvironmentsSchema.parse(await response.json());
    const environments = await Promise.all(
      directory.environments.map(async ({ channelKeyCertificate, ...environment }) => {
        const verified = channelKeyCertificate
          ? await verifyChannelKeyCertificate(channelKeyCertificate, {
              environmentId: environment.id,
              identityPin: environment.publicKey,
            })
          : undefined;
        return verified
          ? { ...environment, channelKeyCertificate: verified.certificate }
          : environment;
      }),
    );
    return { ...directory, environments };
  }

  /**
   * "My computers": remove a computer from the Account, guarded by the link generation read from the list. `link_changed` means
   * the computer re-linked since the list was read (refresh and retry); `unlink_pending` means the Relay has not confirmed the
   * disconnect yet (retry later). Removing an already-removed computer succeeds.
   */
  async removeEnvironment(
    environmentId: string,
    generation: string,
    signal?: AbortSignal,
  ): Promise<EnvironmentRemovalResult> {
    const response = await this.#authorized(
      new URL(accountEnvironmentPath(environmentId), this.service),
      { method: "DELETE", ifMatch: environmentLinkETag(generation), signal },
    );
    if (response.status === 204) return "removed";
    if (response.status === 412) return "link_changed";
    if (response.status === 503) return "unlink_pending";
    throw new AccountRequestError("Could not remove the computer.", response.status);
  }

  /** Rename the linked Computer selected from `readEnvironments`. */
  async renameEnvironment(
    environmentId: string,
    generation: string,
    name: string,
    signal?: AbortSignal,
  ): Promise<"renamed" | "link_changed"> {
    const response = await this.#authorized(
      new URL(accountEnvironmentPath(environmentId), this.service),
      {
        method: "PATCH",
        body: JSON.stringify({ name }),
        ifMatch: environmentLinkETag(generation),
        signal,
      },
    );
    if (response.status === 204) return "renamed";
    if (response.status === 412) return "link_changed";
    throw new AccountRequestError("Could not rename the computer.", response.status);
  }

  /** Account JWT (15 minutes): Relay checks it to admit tunnels; proves account identity only and cannot serve as an AccessSession. */
  async readAccountToken(signal?: AbortSignal): Promise<string> {
    const response = await this.#authorized(this.#auth("/token"), { signal });
    if (!response.ok) throw new Error("Account token unavailable.");
    return accountTokenSchema.parse(await response.json()).token;
  }

  /** Requests a one-time BootstrapGrant for this device public key (60s, scoped strictly to this environment and device key). */
  async requestBootstrapGrant(
    environmentId: string,
    key: DeviceKey,
    signal?: AbortSignal,
  ): Promise<string> {
    const response = await this.#authorized(
      new URL(bootstrapGrantPath(environmentId), this.service),
      { method: "POST", body: JSON.stringify({ key }), signal },
    );
    if (response.status === 404) throw new GrantRefused("The service refused to sign a grant.");
    if (!response.ok) throw new Error("Grant unavailable.");
    return bootstrapGrantResponseSchema.parse(await response.json()).grant;
  }

  /** Current status of a `sigo login` short code; reading claims the code for the current account. Returns undefined if expired or invalid. */
  async readDeviceReview(
    userCode: string,
    signal?: AbortSignal,
  ): Promise<DeviceReview | undefined> {
    const url = this.#auth("/device");
    url.searchParams.set(DEVICE_USER_CODE_PARAM, userCode);
    const response = await this.#authorized(url, { signal });
    if (response.status === 400) return undefined;
    if (!response.ok) throw new AccountRequestError("Device code unavailable.", response.status);
    return deviceReviewSchema.parse(await response.json());
  }

  /** Approves or denies a short code. Does not auto-retry on unknown outcome; the user retries manually. */
  async decideDevice(userCode: string, decision: "approve" | "deny"): Promise<void> {
    const response = await this.#authorized(this.#auth(`/device/${decision}`), {
      method: "POST",
      body: JSON.stringify({ userCode }),
    });
    if (!response.ok) throw new AccountRequestError("Device decision failed.", response.status);
  }

  /** "Add phone": issues a one-time sign-in handoff token (5 minutes). */
  async issueAddDeviceLogin(signal?: AbortSignal): Promise<AddDeviceLogin> {
    const response = await this.#authorized(this.#auth(ADD_DEVICE_LOGIN_PATH + "/issue"), {
      method: "POST",
      body: "{}",
      signal,
    });
    const body = addDeviceLoginSchema.safeParse(await response.json().catch(() => undefined));
    if (!response.ok || !body.success) throw new Error("Add-device login unavailable.");
    return body.data;
  }

  /** Reads the issuing Account without redeeming the handoff or sending an active session. */
  async previewAddDeviceLogin(
    token: string,
    signal?: AbortSignal,
  ): Promise<AddDeviceLoginAccount | undefined> {
    const response = await this.#fetch(this.#auth(ADD_DEVICE_LOGIN_PATH + "/preview"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
      signal,
    });
    if (response.status === 400 || response.status === 401) return undefined;
    if (!response.ok)
      throw new AccountRequestError("Add-device login preview unavailable.", response.status);
    return addDeviceLoginAccountSchema.parse(await response.json());
  }

  /** Cancels an unused sign-in handoff token. */
  async cancelAddDeviceLogin(token: string, signal?: AbortSignal): Promise<void> {
    const response = await this.#authorized(this.#auth(ADD_DEVICE_LOGIN_PATH + "/cancel"), {
      method: "POST",
      body: JSON.stringify({ token }),
      signal,
    });
    if (!response.ok) throw new Error("Add-device login cancel failed.");
  }

  /** Redeems the one-time PKCE authorization code returned by the system browser. */
  async exchangeBrowserCode(
    code: string,
    state: string,
    verifier: string,
    signal?: AbortSignal,
  ): Promise<z.infer<typeof desktopTokenSchema> | undefined> {
    const response = await this.#fetch(this.#auth(DESKTOP_TOKEN_PATH), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: code, state, code_verifier: verifier }),
      signal,
    });
    const body = desktopTokenSchema.safeParse(await response.json().catch(() => undefined));
    if (response.ok && body.success) return body.data;
  }

  /** "Continue as": exchanges the active Web Bearer session for a fresh PKCE-bound one-time Desktop authorization code (decision 0104). */
  async authorizeDesktop(
    state: string,
    codeChallenge: string,
    signal?: AbortSignal,
  ): Promise<string> {
    const response = await this.#authorized(this.#auth(DESKTOP_AUTHORIZE_PATH), {
      method: "POST",
      body: JSON.stringify({ state, code_challenge: codeChallenge }),
      signal,
    });
    if (!response.ok)
      throw new AccountRequestError("Desktop authorization failed.", response.status);
    const body = desktopAuthorizeResponseSchema.safeParse(
      await response.json().catch(() => undefined),
    );
    if (!body.success) throw new Error("Invalid desktop authorization response.");
    return body.data.token;
  }

  /** Signs out the session on the service; missing or already-invalidated sessions also count as signed out. */
  async signOut(signal?: AbortSignal): Promise<void> {
    try {
      const response = await this.#authorized(this.#auth("/sign-out"), {
        method: "POST",
        body: "{}",
        signal,
      });
      if (!response.ok) throw new Error("Sign out failed.");
    } catch (error) {
      if (!(error instanceof AccountSessionExpired)) throw error;
    }
  }

  /**
   * Deletes the account: the service revokes Apple tokens, unlinks all environments under the account, and deletes sessions and identities.
   * Does not auto-retry on unknown outcome; the user retries manually.
   */
  async deleteAccount(): Promise<void> {
    const response = await this.#authorized(this.#auth("/delete-user"), {
      method: "POST",
      body: "{}",
    });
    if (!response.ok)
      throw accountDeletionError(response.status, await response.json().catch(() => undefined));
  }

  #auth(path: string) {
    return new URL(ACCOUNT_AUTH_PATH + path, this.service);
  }

  /** Authenticated request: throws AccountSessionExpired if there is no session or on 401. */
  async #authorized(url: URL, init: RequestOptions) {
    const token = await this.#options.bearer();
    if (!token) throw new AccountSessionExpired("Account session required.");
    const { ifMatch, ...rest } = init;
    const response = await this.#fetch(url, {
      ...rest,
      headers: {
        ...authorized(token, init.body !== undefined),
        ...(ifMatch && { "If-Match": ifMatch }),
      },
    });
    if (response.status === 401) {
      this.#options.onSessionExpired?.(token);
      throw new AccountSessionExpired("Account session expired.");
    }
    return response;
  }

  #fetch(url: URL, init: Omit<RequestOptions, "ifMatch"> & { headers?: Record<string, string> }) {
    const { signal, ...rest } = init;
    const timeout = AbortSignal.timeout(this.#options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    // Separate variable avoids excess-property mismatch with @cloudflare/workers-types' RequestInit lacking `credentials`.
    const requestInit = {
      ...rest,
      credentials: "omit" as const,
      ...(this.#options.redirect && { redirect: this.#options.redirect }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    };
    return fetch(url.href, requestInit);
  }
}

function authorized(bearer: string, json = false): Record<string, string> {
  return {
    Authorization: `Bearer ${bearer}`,
    ...(json && { "Content-Type": "application/json" }),
  };
}

/**
 * Relay origins discovered per Service, shared by every caller in one client. A successful read is kept for the client's
 * lifetime (the Relay origin is a deployment constant); failures are not kept, so the next caller reads discovery again.
 * Caller signals only cancel that caller's wait, not the shared read.
 */
export class RelayOrigins {
  readonly #read: (service: URL) => Promise<URL>;
  readonly #cache = new Map<string, Promise<URL>>();

  constructor(read: (service: URL) => Promise<URL>) {
    this.#read = read;
  }

  get(service: URL, signal?: AbortSignal): Promise<URL> {
    let relay = this.#cache.get(service.origin);
    if (!relay) {
      const reading = this.#read(service);
      relay = reading;
      this.#cache.set(service.origin, reading);
      reading.catch(() => {
        if (this.#cache.get(service.origin) === reading) this.#cache.delete(service.origin);
      });
    }
    return signal ? abortable(relay, signal) : relay;
  }

  /** Records the Relay origin from a discovery document already read (e.g. while switching Service). */
  remember(service: URL, relay: URL): void {
    this.#cache.set(service.origin, Promise.resolve(relay));
  }
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}
