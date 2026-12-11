import { createHash, randomBytes } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { AccountApi, AccountSessionExpired, RelayOrigins } from "@sigo/accounts/client";
import {
  ACCOUNT_AUTH_PATH,
  accountProviderSchema,
  DESKTOP_PROTOCOL,
  DESKTOP_RETRY_URL,
  DESKTOP_SIGN_IN_COMPUTER_PARAM,
  DESKTOP_SIGN_IN_PATH,
  DESKTOP_TOKEN_PATH,
  desktopComputerNameSchema,
  desktopTokenSchema,
  readDesktopHandoff,
  type AccountProvider,
  type AddDeviceLogin,
  type DesktopAccountState,
  type DesktopServiceResult,
  type DesktopSignInFailure,
  type EnvironmentRemovalResult,
} from "@sigo/accounts/contract";
import type { AccountLinkStatus } from "@sigo/environment/contract";
import { readServiceAddress, type AccountEnvironments, type DeviceKey } from "@sigo/relay/contract";
import { app, safeStorage, shell } from "electron";
import { z } from "zod";

import { isAccountProxyPath, isPublicAccountProxyPath } from "./account-proxy.ts";
import {
  clearServiceOverride,
  readServiceOverride,
  SERVICE_ORIGIN_FILENAME,
  writeServiceOverride,
} from "./service-origin.ts";

// Desktop account: main process holds the Account session (Bearer), and the renderer reads display state only over IPC.
// Sign-in uses @better-auth/electron's server protocol: system browser sign-in -> deep link returns auth code -> main process exchanges it with the PKCE verifier.
// Once exchanged, the session is immediately passed to Host daemon via the Local owner API to register EnvironmentLink (same implementation as the local page and `sigo login`),
// and Host daemon connects to Relay using the new link on its own. Main process never reads or writes the environment state directory (ADR-0014).

export type { DesktopAccountState, DesktopServiceResult, DesktopSignInFailure };

const storedSessionSchema = z.object({
  service: z.string(),
  token: z.string().min(1),
  account: z.object({ id: z.string(), name: z.string(), email: z.string() }),
  provider: accountProviderSchema.optional(),
});
type StoredSession = z.infer<typeof storedSessionSchema>;

type LinkResult = {
  outcome: "linked" | "quota_reached" | "environment_taken" | "key_changed" | "failed";
  quota?: number;
  /** Locally linked Account name when another Account holds this Computer. */
  linkedTo?: string;
};

/** The Account currently linked to this Computer (reported by Host daemon), or null if unlinked. */
type EnvironmentLinked = AccountLinkStatus["linked"];

/** Narrow the account-linking result to desktop Account state: still pending or any other termination counts as failed. */
function linkResult(status: AccountLinkStatus): LinkResult {
  const login = status.login;
  switch (login?.state) {
    case "linked":
      return { outcome: login.state };
    case "environment_taken": {
      if (login.reason === "key_changed") return { outcome: "key_changed" };
      const linked = status.linked;
      const linkedTo = linked?.service === login.service ? linked.accountName : undefined;
      return { outcome: login.state, ...(linkedTo && { linkedTo }) };
    }
    case "quota_reached":
      return { outcome: login.state, ...(login.quota !== undefined && { quota: login.quota }) };
    default:
      return { outcome: "failed" };
  }
}

/** Max wait for reading link status: keeps tray and settings responsive during Host daemon restarts by falling back to the last read value. */
const LINK_STATUS_TIMEOUT_MS = 3_000;

/** "My computers": computers and quota under the Account, with `self` marking this Computer. */
export type DesktopEnvironments = Omit<AccountEnvironments, "environments"> & {
  environments: (AccountEnvironments["environments"][number] & { self: boolean })[];
};

const REQUEST_TIMEOUT_MS = 10_000;

/** Account API without a session: discovery reads only. */
function anonymousApi(service: URL) {
  return new AccountApi(service, { bearer: () => undefined, redirect: "error" });
}

/** Design spec: desktop offers only GitHub and Google; Sign in with Apple is only offered on iOS (and Web). */
function onDesktop(provider: AccountProvider) {
  return provider !== "apple";
}

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return {
    verifier,
    challenge: createHash("sha256").update(verifier).digest("base64url"),
    state: randomBytes(16).toString("base64url"),
  };
}

/** This Computer's Environment: environment ID and account linking go through Host daemon (Local owner API). */
export interface DesktopEnvironmentPort {
  /** Environment ID used to mark this Computer in "My computers". */
  id(): Promise<string>;
  /** Local Computer display name (honoring SIGO_COMPUTER_NAME); display-only on the browser sign-in page. */
  name?(): Promise<string> | string;
  /** Currently linked Account and the result of the latest link attempt. */
  linkStatus(signal: AbortSignal): Promise<AccountLinkStatus>;
  /** Link this Computer to the Account using an Account session; once linked, Host daemon reconnects to Relay on its own. */
  link(service: URL, bearer: string): Promise<AccountLinkStatus>;
}

export interface DesktopAccountOptions {
  /** Official/default Account Service origin; when unset, desktop runs locally until a self-hosted service is chosen. */
  service: URL | undefined;
  environment: DesktopEnvironmentPort;
  /** Invoked on state changes to notify windows to refresh. */
  onChange(endedOrigin?: string): void;
  /** Invoked when the active Account Service origin changes (so main process can reset CSP assets and reload). */
  onServiceChange?: () => void;
  /**
   * Agent mode (SIGO-538, unpackaged only): an Account session verified from a personal access token. It lives in memory
   * for this run only: never written to the encrypted session file, the Service override is ignored, and sign-out
   * forgets it locally without calling the Service (a token cannot sign out; it is revoked in Settings).
   */
  agent?: { token: string; account: StoredSession["account"] };
}

export class DesktopAccount {
  readonly #options: DesktopAccountOptions;
  readonly #officialService: URL | undefined;
  readonly #sessionFile: string;
  readonly #serviceFile: string;
  #service: URL | undefined;
  #session: StoredSession | undefined;
  #link: LinkResult | undefined;
  /** Latest account link read from Host daemon; retained when unreadable. */
  #linked: EnvironmentLinked | undefined;
  #pending:
    | { provider?: AccountProvider; state: string; verifier: string; url: string }
    | undefined;
  #failed: DesktopSignInFailure | undefined;
  #providers: AccountProvider[] | undefined;
  #protocolRegistered = false;
  readonly #agent: boolean;
  /** Relay origin per Service from `/.well-known/sigo` (ADR-0040), kept for this run; failed reads are retried on the next call. */
  readonly #relayOrigins = new RelayOrigins((service) => anonymousApi(service).readRelay());

  constructor(options: DesktopAccountOptions) {
    this.#options = options;
    this.#officialService = options.service;
    const userData = app.getPath("userData");
    this.#sessionFile = join(userData, "account-session.bin");
    this.#serviceFile = join(userData, SERVICE_ORIGIN_FILENAME);
    this.#agent = options.agent !== undefined;
    if (options.agent && options.service) {
      this.#service = options.service;
      this.#session = { service: options.service.origin, ...options.agent };
      return;
    }
    this.#service = readServiceOverride(this.#serviceFile) ?? this.#officialService;
    this.#session = this.#readSession();
  }

  /** Agent mode: link this Computer with the in-memory session and report the outcome (same path as browser sign-in). */
  async linkAgent(): Promise<LinkResult> {
    const service = this.#service;
    const session = this.#session;
    if (!this.#agent || !service || !session) return { outcome: "failed" };
    await this.#linkEnvironment(service, session);
    this.#options.onChange();
    return this.#link ?? { outcome: "failed" };
  }

  /** Whether this machine holds an Account session (the launch-at-login default follows this). */
  get signedIn(): boolean {
    return this.#session !== undefined;
  }

  #isOfficial(): boolean {
    return this.#service !== undefined && this.#officialService?.origin === this.#service.origin;
  }

  /** Current state; queries available sign-in providers from Service on first read, falling back to GitHub and Google on failure. */
  async state(): Promise<DesktopAccountState> {
    const service = this.#service;
    if (!service) return { kind: "unavailable" };
    const official = this.#isOfficial();
    if (this.#pending)
      return {
        kind: "signing_in",
        server: service.host,
        official,
        ...(this.#pending.provider && { provider: this.#pending.provider }),
      };
    if (this.#session) {
      const link = this.#link ?? (await this.#storedLink());
      return {
        kind: "signed_in",
        account: { name: this.#session.account.name, email: this.#session.account.email },
        ...(this.#session.provider && { provider: this.#session.provider }),
        server: service.host,
        official,
        link: link.outcome,
        ...(link.quota !== undefined && { quota: link.quota }),
        ...(link.linkedTo && { linkedTo: link.linkedTo }),
        ...(this.#agent && { credential: "personal_access_token" as const }),
      };
    }
    this.#providers ??= await this.#readProviders(service);
    const linked = await this.#linkedWithoutSession(service);
    return {
      kind: "signed_out",
      server: service.host,
      official,
      providers: this.#providers,
      ...(this.#failed && { failed: this.#failed }),
      ...(linked && { linked }),
    };
  }

  /**
   * Switch to a self-hosted Account Service (string address) or back to the official default (`null`).
   * Validates `/.well-known/sigo` in the main process with Zod before persisting to `userData/service-origin.json`.
   * Refused while signed in or while browser sign-in is in progress (sign out first).
   */
  async setService(input: unknown): Promise<DesktopServiceResult> {
    if (this.#agent || this.#session || this.#pending) return { ok: false, reason: "signed_in" };
    if (input === null) {
      if (!this.#officialService) return { ok: false, reason: "no_official" };
      const changed = this.#service?.origin !== this.#officialService.origin;
      clearServiceOverride(this.#serviceFile);
      if (changed) {
        this.#service = this.#officialService;
        this.#providers = undefined;
        this.#failed = undefined;
        this.#options.onServiceChange?.();
        this.#options.onChange();
      }
      return { ok: true, server: this.#officialService.host, official: true, changed };
    }
    if (typeof input !== "string") return { ok: false, reason: "invalid_address" };
    const target = readServiceAddress(input);
    if (!target) return { ok: false, reason: "invalid_address" };
    const probe = await anonymousApi(target)
      .probe()
      .catch((): { ok: false; reason: "unreachable" } => ({
        ok: false,
        reason: "unreachable",
      }));
    if (this.#session || this.#pending) return { ok: false, reason: "signed_in" };
    if (!probe.ok) return probe;
    this.#relayOrigins.remember(target, new URL(probe.metadata.relay));
    const providers = probe.metadata.providers.filter(onDesktop);
    if (providers.length === 0) return { ok: false, reason: "no_providers" };
    const official = this.#officialService?.origin === target.origin;
    const changed = this.#service?.origin !== target.origin;
    if (official) clearServiceOverride(this.#serviceFile);
    else writeServiceOverride(this.#serviceFile, target);
    this.#service = target;
    this.#providers = providers;
    this.#failed = undefined;
    if (changed) {
      this.#options.onServiceChange?.();
      this.#options.onChange();
    }
    return { ok: true, server: target.host, official, changed };
  }

  /** Open the system browser to begin sign-in; result returns via deep link to handleDeepLink. Omit provider to choose on the browser login page (decision 0080). */
  async signIn(provider?: unknown): Promise<void> {
    const service = this.#service;
    if (!service) return;
    let chosen: AccountProvider | undefined;
    if (provider !== undefined) {
      const parsed = accountProviderSchema.safeParse(provider);
      if (!parsed.success) return;
      chosen = parsed.data;
    }
    const login = pkce();
    this.#registerProtocol();
    const url = new URL(
      chosen ? `${DESKTOP_SIGN_IN_PATH}/${chosen}` : DESKTOP_SIGN_IN_PATH,
      service,
    );
    url.searchParams.set("state", login.state);
    url.searchParams.set("code_challenge", login.challenge);
    const rawName = await Promise.resolve()
      .then(() => this.#options.environment.name?.())
      .catch(() => undefined);
    const computerName = desktopComputerNameSchema.safeParse(rawName);
    if (computerName.success) {
      url.searchParams.set(DESKTOP_SIGN_IN_COMPUTER_PARAM, computerName.data);
    }
    this.#pending = {
      ...(chosen && { provider: chosen }),
      state: login.state,
      verifier: login.verifier,
      url: url.href,
    };
    this.#failed = undefined;
    this.#options.onChange();
    await shell.openExternal(url.href, { activate: true });
  }

  /** Reopen the system browser with the same pending sign-in URL so an existing browser tab stays valid. */
  async openBrowserAgain(): Promise<void> {
    if (!this.#pending) return;
    await shell.openExternal(this.#pending.url, { activate: true });
  }

  /** Abandon an in-progress sign-in (e.g. user closed the browser). */
  cancelSignIn(): void {
    if (!this.#pending) return;
    this.#pending = undefined;
    this.#options.onChange();
  }

  /** Handle `sh.sigo.desktop:/auth/callback#...` and `sh.sigo.desktop:/auth/retry`; ignore if unrelated to an active or recently failed sign-in. */
  async handleDeepLink(link: string): Promise<void> {
    if (link === DESKTOP_RETRY_URL) {
      if (!this.#session && (this.#failed !== undefined || this.#pending !== undefined)) {
        await this.signIn();
      }
      return;
    }
    const handoff = readDesktopHandoff(link);
    const pending = this.#pending;
    const service = this.#service;
    if (!handoff || !pending || !service) return;
    if (handoff.kind === "code" && handoff.state !== pending.state) return;
    this.#pending = undefined;
    try {
      if (handoff.kind === "error") {
        this.#failed = "sign_in_failed";
        return;
      }
      const session = await this.#exchange(service, handoff.code, {
        ...pending,
        ...(handoff.provider && { provider: handoff.provider }),
      });
      if (!session) {
        this.#failed = "sign_in_failed";
        return;
      }
      this.#session = session;
      this.#writeSession(session);
      await this.#linkEnvironment(service, session);
    } catch (error: unknown) {
      console.error(error);
      this.#failed = "service_unreachable";
    } finally {
      this.#options.onChange();
    }
  }

  /**
   * "My computers": read computers and quota under the Account using the Account session. Returns undefined if signed out;
   * clears the local session and returns to signed_out when expired (401); throws on other failures.
   */
  async environments(): Promise<DesktopEnvironments | undefined> {
    const body = await this.#withSession((api) => api.readEnvironments());
    if (!body) return;
    // Unable to identify self while Host daemon is restarting: still list all computers, just without marking "This computer" this time.
    // After a key change, the record with this Computer's ID holds the old key: it is a stale computer, not this one.
    const self =
      this.#link?.outcome === "key_changed"
        ? undefined
        : await this.#options.environment.id().catch(() => undefined);
    return {
      quota: body.quota,
      environments: body.environments.map((environment) =>
        Object.assign(environment, { self: environment.id === self }),
      ),
    };
  }

  /**
   * "My computers": remove an offline computer from the Account, guarded by its listed link generation. Undefined when
   * signed out. Once a slot or a stale record of this Computer is released, an unlinked Computer tries to link again.
   */
  async removeEnvironment(
    environmentId: string,
    generation: string,
  ): Promise<EnvironmentRemovalResult | undefined> {
    const service = this.#service;
    const session = this.#session;
    const result = await this.#withSession((api) =>
      api.removeEnvironment(environmentId, generation),
    );
    if (result !== "removed" || !service || !session || this.#session !== session) return result;
    if (this.#link?.outcome === "quota_reached" || this.#link?.outcome === "key_changed") {
      await this.#linkEnvironment(service, session);
      this.#options.onChange();
    }
    return result;
  }

  /** Account Service origin; when unset, desktop is local-only. */
  get service(): URL | undefined {
    return this.#service;
  }

  /**
   * Relay origin advertised by the active Service's discovery document (ADR-0040): the renderer's Relay WebSockets and
   * the page CSP use it, never the Service origin. Undefined when local-only; throws ServiceDiscoveryUnavailable when
   * discovery cannot be read.
   */
  async relayOrigin(signal?: AbortSignal): Promise<URL | undefined> {
    const service = this.#service;
    if (!service) return;
    return this.#relayOrigins.get(service, signal);
  }

  /** Account JWT presented to Relay when the renderer opens another Computer under the Account; undefined if signed out or expired. */
  async relayCredential(signal: AbortSignal): Promise<string | undefined> {
    if (!this.#service) return;
    return this.#withSession((api) => api.readAccountToken(signal));
  }

  /**
   * Proxy an account-authenticated request (Cloud/Snapshot/Webhook/Workspace routes and Personal access token management, see account-proxy.ts) from the renderer
   * without ever exposing the Account bearer token outside the main process (ADR-0014).
   */
  async cloudRequest(input: {
    readonly method: "GET" | "POST" | "PUT" | "DELETE";
    readonly path: string;
    readonly body?: string | undefined;
  }): Promise<{ readonly status: number; readonly body: string } | undefined> {
    const service = this.#service;
    const session = this.#session;
    if (!service) return undefined;
    if (!isAccountProxyPath(input.path)) {
      throw new Error("Unsupported cloud API path.");
    }
    if (!session && !isPublicAccountProxyPath(input.path)) return undefined;
    const url = new URL(input.path, service);
    if (url.origin !== service.origin) {
      throw new Error("Cloud API path must stay on the configured service origin.");
    }
    const headers: Record<string, string> = {};
    if (session) headers["Authorization"] = `Bearer ${session.token}`;
    if (input.body !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetch(url, {
      method: input.method,
      headers,
      redirect: "error",
      ...(input.body !== undefined && { body: input.body }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (response.status === 401 && this.#session === session) {
      this.#forgetSession();
    }
    return { status: response.status, body: await response.text() };
  }

  /**
   * Request a one-time BootstrapGrant for the renderer's device public key on another Computer (SIGO-167; device key lives in the renderer).
   * Clears the local session on expiry and lets errors propagate (AccountSessionExpired / GrantRefused) so the connect flow handles "Computer not in Account".
   */
  async issueGrant(environmentId: string, key: DeviceKey, signal: AbortSignal): Promise<string> {
    const session = this.#session;
    const api = this.#api();
    if (!api) throw new AccountSessionExpired("Not signed in.");
    try {
      return await api.requestBootstrapGrant(environmentId, key, signal);
    } catch (error) {
      if (error instanceof AccountSessionExpired && this.#session === session)
        this.#forgetSession();
      throw error;
    }
  }

  /** Account info embedded in the "Add phone" QR code when signed in and this Computer is linked to the Account. */
  async addDeviceAccount(): Promise<
    { service: URL; name: string; provider: AccountProvider | undefined } | undefined
  > {
    const service = this.#service;
    const session = this.#session;
    if (!service || !session) return;
    if ((this.#link ?? (await this.#storedLink())).outcome !== "linked") return;
    return {
      service,
      name: session.account.name.trim() || session.account.email,
      provider: session.provider,
    };
  }

  /**
   * "Add phone": ask Service to issue a one-time sign-in handoff token (5 min) using the Account session. Returns undefined if signed out;
   * clears the local session and returns to signed_out when expired.
   */
  issueAddDeviceLogin(): Promise<AddDeviceLogin | undefined> {
    return this.#withSession((api) => api.issueAddDeviceLogin());
  }

  /** Revoke an unused sign-in handoff token when closing or refreshing the QR code (best-effort; tokens also expire naturally after 5 min). */
  async cancelAddDeviceLogin(token: string): Promise<void> {
    const api = this.#api();
    if (!api) return;
    try {
      await api.cancelAddDeviceLogin(token);
    } catch (error: unknown) {
      console.error(error);
    }
  }

  /**
   * Sign out: revoke session on Service (best-effort; clears locally even offline) and delete the locally stored session.
   * This Computer stays linked to the Account (just like a server linked via `sigo login`; EnvironmentLink does not depend on the sign-in session), so mobile can still open it.
   */
  async signOut(): Promise<void> {
    const session = this.#session;
    const api = this.#api();
    if (!api) return;
    if (this.#agent) {
      this.#forgetSession();
      return;
    }
    try {
      await api.signOut();
    } catch (error: unknown) {
      // Service unreachable: session expires naturally after 7 days; still sign out locally.
      console.error(error);
    }
    if (this.#session === session) this.#forgetSession();
  }

  /** Build an AccountApi client using the locally stored Account session; undefined when signed out. */
  #api(): AccountApi | undefined {
    const service = this.#service;
    const token = this.#session?.token;
    if (!service || !token) return;
    return new AccountApi(service, { bearer: () => token, redirect: "error" });
  }

  /** Execute a session-authenticated request: returns undefined if signed out; clears local session when expired and throws on other failures. */
  async #withSession<T>(run: (api: AccountApi) => Promise<T>): Promise<T | undefined> {
    const session = this.#session;
    const api = this.#api();
    if (!api) return;
    try {
      return await run(api);
    } catch (error) {
      if (!(error instanceof AccountSessionExpired)) throw error;
      if (this.#session === session) this.#forgetSession();
      return;
    }
  }

  #forgetSession() {
    const endedOrigin = this.#session && this.#service?.origin;
    this.#session = undefined;
    this.#link = undefined;
    if (!this.#agent) rmSync(this.#sessionFile, { force: true });
    this.#options.onChange(endedOrigin);
  }

  async #exchange(
    service: URL,
    code: string,
    pending: { provider?: AccountProvider; state: string; verifier: string },
  ): Promise<StoredSession | undefined> {
    const response = await fetch(new URL(ACCOUNT_AUTH_PATH + DESKTOP_TOKEN_PATH, service), {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: code, state: pending.state, code_verifier: pending.verifier }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const body = desktopTokenSchema.safeParse(await response.json().catch(() => undefined));
    if (!response.ok || !body.success) return;
    return {
      service: service.origin,
      token: body.data.token,
      account: body.data.user,
      ...(pending.provider && { provider: pending.provider }),
    };
  }

  async #linkEnvironment(service: URL, session: StoredSession) {
    try {
      const status = await this.#options.environment.link(service, session.token);
      this.#linked = status.linked;
      this.#link = linkResult(status);
    } catch (error: unknown) {
      console.error(error);
      this.#link = { outcome: "failed" };
    }
  }

  /** Account link reported by Host daemon; reuses the last read value if unreadable (during restart). */
  async #readLinked(): Promise<EnvironmentLinked> {
    try {
      const status = await this.#options.environment.linkStatus(
        AbortSignal.timeout(LINK_STATUS_TIMEOUT_MS),
      );
      this.#linked = status.linked;
    } catch {
      // Host daemon is not serving: retry next time and keep the last read value for now.
    }
    return this.#linked ?? null;
  }

  /** Environment is linked to an Account on the current Service and not unlinked; independent of whether desktop has a session. */
  async #linkedWithoutSession(
    service: URL,
  ): Promise<{ server: string; accountName?: string } | undefined> {
    const linked = await this.#readLinked();
    if (!linked || linked.service !== service.origin) return undefined;
    return {
      server: service.host,
      ...(linked.accountName && { accountName: linked.accountName }),
    };
  }

  /** No current registration result after restart: fall back to the link recorded on the Environment. */
  async #storedLink(): Promise<LinkResult> {
    const link = await this.#readLinked();
    return {
      outcome:
        link &&
        link.service === this.#session?.service &&
        link.accountId === this.#session.account.id
          ? "linked"
          : "failed",
    };
  }

  async #readProviders(service: URL): Promise<AccountProvider[]> {
    // Offline or Service unavailable (probe does not throw, returns unreachable): still show default providers so clicking shows the error in browser.
    const probe = await anonymousApi(service)
      .probe()
      .catch((error: unknown) => {
        console.error(error);
        return undefined;
      });
    if (probe?.ok) this.#relayOrigins.remember(service, new URL(probe.metadata.relay));
    const providers = probe?.ok ? probe.metadata.providers.filter(onDesktop) : [];
    return providers.length > 0 ? providers : accountProviderSchema.options.filter(onDesktop);
  }

  /** Register this app as the deep-link handler only on first sign-in, leaving system settings untouched for users who never sign in. */
  #registerProtocol() {
    if (this.#protocolRegistered) return;
    this.#protocolRegistered = true;
    const registered =
      process.defaultApp && process.argv[1]
        ? app.setAsDefaultProtocolClient(DESKTOP_PROTOCOL, process.execPath, [
            resolve(process.argv[1]),
          ])
        : app.setAsDefaultProtocolClient(DESKTOP_PROTOCOL);
    if (!registered) console.error(`Could not register ${DESKTOP_PROTOCOL}: links.`);
  }

  /** Encrypt session with the OS keychain and persist to disk; keep in memory only when OS encryption is unavailable. */
  #readSession(): StoredSession | undefined {
    const service = this.#service;
    if (!service || !safeStorage.isEncryptionAvailable()) return;
    try {
      const decrypted = safeStorage.decryptString(readFileSync(this.#sessionFile));
      const parsed = storedSessionSchema.safeParse(JSON.parse(decrypted));
      return parsed.success && parsed.data.service === service.origin ? parsed.data : undefined;
    } catch {
      // Not saved yet, file corrupted, or keychain changed: treat as signed out.
      return;
    }
  }

  #writeSession(session: StoredSession) {
    if (this.#agent || !safeStorage.isEncryptionAvailable()) return;
    try {
      writeFileSync(this.#sessionFile, safeStorage.encryptString(JSON.stringify(session)), {
        mode: 0o600,
      });
    } catch (error: unknown) {
      console.error(error);
      rmSync(this.#sessionFile, { force: true });
    }
  }
}
