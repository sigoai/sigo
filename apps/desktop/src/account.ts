import { join, resolve } from "node:path";

import { AccountApi, AccountSessionExpired, RelayOrigins } from "@sigo/accounts/client";
import {
  accountProviderSchema,
  DESKTOP_PROTOCOL,
  DESKTOP_RETRY_URL,
  DESKTOP_SIGN_IN_COMPUTER_PARAM,
  DESKTOP_SIGN_IN_PATH,
  desktopComputerNameSchema,
  readDesktopHandoff,
  type AccountProvider,
  type AddDeviceLogin,
  type EnvironmentRemovalResult,
} from "@sigo/accounts/contract";
import { readServiceAddress, type DeviceKey } from "@sigo/relay/contract";
import { app, shell } from "electron";

import { DesktopAccountCloud, type AccountCloudHost } from "./desktop-account-cloud.ts";
import { AccountSessionStore, pkce, type StoredSession } from "./desktop-account-session.ts";
import {
  anonymousApi,
  linkResult,
  onDesktop,
  exchangeBrowserCode,
  readProviders,
  type DesktopAccountOptions,
  type DesktopAccountState,
  type DesktopEnvironments,
  type DesktopServiceResult,
  type DesktopSignInFailure,
  type EnvironmentLinked,
  type LinkResult,
  LINK_STATUS_TIMEOUT_MS,
} from "./desktop-account-types.ts";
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
export type {
  DesktopAccountOptions,
  DesktopEnvironments,
  DesktopEnvironmentPort,
} from "./desktop-account-types.ts";

export class DesktopAccount {
  readonly #options: DesktopAccountOptions;
  readonly #officialService: URL | undefined;
  readonly #serviceFile: string;
  readonly #store: AccountSessionStore;
  readonly #cloud: DesktopAccountCloud;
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
    this.#store = new AccountSessionStore(join(userData, "account-session.bin"));
    this.#serviceFile = join(userData, SERVICE_ORIGIN_FILENAME);
    this.#agent = options.agent !== undefined;
    if (options.agent && options.service) {
      this.#service = options.service;
      this.#session = { service: options.service.origin, ...options.agent };
      this.#cloud = new DesktopAccountCloud(this.#cloudHost());
      return;
    }
    this.#service = readServiceOverride(this.#serviceFile) ?? this.#officialService;
    this.#session = this.#service && this.#store.read(this.#service);
    this.#cloud = new DesktopAccountCloud(this.#cloudHost());
  }

  #cloudHost(): AccountCloudHost {
    return {
      service: () => this.#service,
      session: () => this.#session,
      api: () => this.#api(),
      withSession: (run) => this.#withSession(run),
      forgetSession: (session) => {
        if (this.#session === session) this.#forgetSession();
      },
      link: () => this.#link,
      storedLink: () => this.#storedLink(),
      linkEnvironment: (service, session) => this.#linkEnvironment(service, session),
      environmentId: () => this.#options.environment.id(),
      notifyChange: () => this.#options.onChange(),
    };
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

  /** Current state; queries available sign-in providers from Service on first read, falling back to GitHub and Google on failure. */
  async state(): Promise<DesktopAccountState> {
    const service = this.#service;
    if (!service) return { kind: "unavailable" };
    const official =
      this.#service !== undefined && this.#officialService?.origin === this.#service.origin;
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
    this.#providers ??= await readProviders(this.#relayOrigins, service);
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
      const session = await exchangeBrowserCode(service, handoff.code, {
        ...pending,
        ...(handoff.provider && { provider: handoff.provider }),
      });
      if (!session) {
        this.#failed = "sign_in_failed";
        return;
      }
      this.#session = session;
      if (!this.#agent) this.#store.write(session);
      await this.#linkEnvironment(service, session);
    } catch (error: unknown) {
      console.error(error);
      this.#failed = "service_unreachable";
    } finally {
      this.#options.onChange();
    }
  }

  /** "My computers": read computers and quota under the Account using the Account session. Returns undefined if signed out. */
  environments(): Promise<DesktopEnvironments | undefined> {
    return this.#cloud.environments();
  }

  /** "My computers": remove an offline computer from the Account, guarded by its listed link generation. */
  removeEnvironment(
    environmentId: string,
    generation: string,
  ): Promise<EnvironmentRemovalResult | undefined> {
    return this.#cloud.removeEnvironment(environmentId, generation);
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

  /** Proxy an account-authenticated request from the renderer without exposing the Account bearer token (ADR-0014). */
  cloudRequest(input: {
    readonly method: "GET" | "POST" | "PUT" | "DELETE";
    readonly path: string;
    readonly body?: string | undefined;
  }): Promise<{ readonly status: number; readonly body: string } | undefined> {
    return this.#cloud.cloudRequest(input);
  }

  /** Request a one-time BootstrapGrant for the renderer's device public key on another Computer (SIGO-167). */
  issueGrant(environmentId: string, key: DeviceKey, signal: AbortSignal): Promise<string> {
    return this.#cloud.issueGrant(environmentId, key, signal);
  }

  /** Account info embedded in the "Add phone" QR code when signed in and this Computer is linked to the Account. */
  addDeviceAccount(): Promise<
    { service: URL; name: string; provider: AccountProvider | undefined } | undefined
  > {
    return this.#cloud.addDeviceAccount();
  }

  /** "Add phone": ask Service to issue a one-time sign-in handoff token (5 min) using the Account session. */
  issueAddDeviceLogin(): Promise<AddDeviceLogin | undefined> {
    return this.#cloud.issueAddDeviceLogin();
  }

  /** Revoke an unused sign-in handoff token when closing or refreshing the QR code. */
  cancelAddDeviceLogin(token: string): Promise<void> {
    return this.#cloud.cancelAddDeviceLogin(token);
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
    if (!this.#agent) this.#store.clear();
    this.#options.onChange(endedOrigin);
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
}
