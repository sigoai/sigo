import { AccountApi, AccountSessionExpired } from "@sigo/accounts/client";
import { DESKTOP_WORKBENCH_ORIGIN } from "@sigo/accounts/contract";
import type {
  AddDeviceLogin,
  AccountProvider,
  EnvironmentRemovalResult,
} from "@sigo/accounts/contract";
import type { DeviceKey } from "@sigo/relay/contract";

import {
  isAccountProxyPath,
  isExplainerProxyPath,
  isExplainerPublicLinkProxyPath,
  isExplainerFollowUpProxyPath,
  isPublicAccountProxyPath,
} from "./account-proxy.ts";
import type { StoredSession } from "./desktop-account-session.ts";
import type { DesktopEnvironments, LinkResult } from "./desktop-account-types.ts";

const REQUEST_TIMEOUT_MS = 10_000;

export interface AccountCloudHost {
  service(): URL | undefined;
  session(): StoredSession | undefined;
  api(): AccountApi | undefined;
  withSession<T>(run: (api: AccountApi) => Promise<T>): Promise<T | undefined>;
  forgetSession(session: StoredSession | undefined): void;
  link(): LinkResult | undefined;
  storedLink(): Promise<LinkResult>;
  linkEnvironment(service: URL, session: StoredSession): Promise<void>;
  environmentId(): Promise<string | undefined>;
  notifyChange(): void;
}

/** Account-scoped cloud operations that reuse the Desktop session without exposing its bearer token. */
export class DesktopAccountCloud {
  readonly #host: AccountCloudHost;

  constructor(host: AccountCloudHost) {
    this.#host = host;
  }

  /**
   * "My computers": read computers and quota under the Account using the Account session. Returns undefined if signed out;
   * clears the local session and returns to signed_out when expired (401); throws on other failures.
   */
  async environments(): Promise<DesktopEnvironments | undefined> {
    const body = await this.#host.withSession((api) => api.readEnvironments());
    if (!body) return;
    // Unable to identify self while Host daemon is restarting: still list all computers, just without marking "This computer" this time.
    // After a key change, the record with this Computer's ID holds the old key: it is a stale computer, not this one.
    const self =
      this.#host.link()?.outcome === "key_changed"
        ? undefined
        : await this.#host.environmentId().catch(() => undefined);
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
    const service = this.#host.service();
    const session = this.#host.session();
    const result = await this.#host.withSession((api) =>
      api.removeEnvironment(environmentId, generation),
    );
    if (result !== "removed" || !service || !session || this.#host.session() !== session)
      return result;
    const link = this.#host.link();
    if (link?.outcome === "quota_reached" || link?.outcome === "key_changed") {
      await this.#host.linkEnvironment(service, session);
      this.#host.notifyChange();
    }
    return result;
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
    const service = this.#host.service();
    const session = this.#host.session();
    if (!service) return undefined;
    const publicLink = isExplainerPublicLinkProxyPath(input.path, input.method);
    if (
      !publicLink &&
      !isAccountProxyPath(input.path) &&
      !isExplainerProxyPath(input.path, input.method) &&
      !isExplainerFollowUpProxyPath(input.method, input.path)
    ) {
      throw new Error("Unsupported cloud API path.");
    }
    if (!session && !isPublicAccountProxyPath(input.path)) return undefined;
    const url = new URL(input.path, service);
    if (url.origin !== service.origin) {
      throw new Error("Cloud API path must stay on the configured service origin.");
    }
    const headers: Record<string, string> = {};
    if (publicLink) headers["Origin"] = DESKTOP_WORKBENCH_ORIGIN;
    if (session) headers["Authorization"] = `Bearer ${session.token}`;
    if (input.body !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetch(url, {
      method: input.method,
      headers,
      redirect: "error",
      ...(input.body !== undefined && { body: input.body }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (response.status === 401 && this.#host.session() === session) {
      this.#host.forgetSession(session);
    }
    return { status: response.status, body: await response.text() };
  }

  /**
   * Request a one-time BootstrapGrant for the renderer's device public key on another Computer (SIGO-167; device key lives in the renderer).
   * Clears the local session on expiry and lets errors propagate (AccountSessionExpired / GrantRefused) so the connect flow handles "Computer not in Account".
   */
  async issueGrant(environmentId: string, key: DeviceKey, signal: AbortSignal): Promise<string> {
    const session = this.#host.session();
    const api = this.#host.api();
    if (!api) throw new AccountSessionExpired("Not signed in.");
    try {
      return await api.requestBootstrapGrant(environmentId, key, signal);
    } catch (error) {
      if (error instanceof AccountSessionExpired && this.#host.session() === session)
        this.#host.forgetSession(session);
      throw error;
    }
  }

  /** Account info embedded in the "Add phone" QR code when signed in and this Computer is linked to the Account. */
  async addDeviceAccount(): Promise<
    { service: URL; name: string; provider: AccountProvider | undefined } | undefined
  > {
    const service = this.#host.service();
    const session = this.#host.session();
    if (!service || !session) return;
    if ((this.#host.link() ?? (await this.#host.storedLink())).outcome !== "linked") return;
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
    return this.#host.withSession((api) => api.issueAddDeviceLogin());
  }

  /** Revoke an unused sign-in handoff token when closing or refreshing the QR code (best-effort; tokens also expire naturally after 5 min). */
  async cancelAddDeviceLogin(token: string): Promise<void> {
    const api = this.#host.api();
    if (!api) return;
    try {
      await api.cancelAddDeviceLogin(token);
    } catch (error: unknown) {
      console.error(error);
    }
  }
}
