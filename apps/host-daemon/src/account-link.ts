import type { AccountLinkStatus } from "@sigo/environment/contract";
import {
  linkEnvironmentToAccount,
  loadAccountLink,
  loginEnvironment,
  type LinkOutcome,
  type LoginOutcome,
} from "@sigo/environment/server";

// Local owner "Link to account": Host daemon uses the same implementation as `sigo login` and lets
// the caller reconnect Relay with the new link once linked. Two entry points:
// - Local page (SIGO-163): device code -> Account session -> register EnvironmentLink with environment identity -> sign out temporary session;
// - Desktop main process: passes an Account session from desktop PKCE sign-in and registers directly (session belongs to desktop and is not signed out).
// Only one round runs at a time; a new round supersedes the previous one.

type Login = NonNullable<AccountLinkStatus["login"]>;

export interface AccountLinkerOptions {
  stateDirectory: string;
  /** Name shown in "My computers", matching `sigo login` (hostname). */
  name: string;
  /** Aborts an in-progress round when Host daemon stops. */
  signal: AbortSignal;
  /** Linked: reconnect Relay. */
  onLinked(): void;
}

/** Maximum wait time for Account service during a single registration. */
const LINK_TIMEOUT_MS = 10_000;

function finished(login: Pick<Login, "service">, outcome: LoginOutcome | "failed"): Login {
  return {
    state: outcome === "failed" ? outcome : outcome.kind,
    service: login.service,
    userCode: null,
    verificationUri: null,
    expiresAt: null,
    ...(outcome !== "failed" && outcome.kind === "quota_reached" && { quota: outcome.quota }),
    ...(outcome !== "failed" &&
      outcome.kind === "environment_taken" &&
      outcome.reason && { reason: outcome.reason }),
  };
}

export class AccountLinker {
  readonly #options: AccountLinkerOptions;
  #login: Login | null = null;
  #round: AbortController | undefined;

  constructor(options: AccountLinkerOptions) {
    this.#options = options;
  }

  status(): AccountLinkStatus {
    const link = loadAccountLink(this.#options.stateDirectory);
    return {
      linked:
        link && !link.unlinkedAt
          ? {
              service: link.service,
              accountId: link.accountId,
              ...(link.accountName && { accountName: link.accountName }),
            }
          : null,
      login: this.#login,
    };
  }

  /**
   * Register using the caller's existing Account session (desktop main process):
   * supersedes any in-progress round and returns status once registration finishes.
   * The session is used only once, never persisted or signed out.
   */
  async link(service: URL, bearer: string): Promise<AccountLinkStatus> {
    const begun = this.#begin();
    const { round } = begun;
    const signal = AbortSignal.any([begun.signal, AbortSignal.timeout(LINK_TIMEOUT_MS)]);
    const login = { service: service.origin };
    this.#login = {
      ...login,
      state: "pending",
      userCode: null,
      verificationUri: null,
      expiresAt: null,
    };
    let outcome: LinkOutcome | "failed";
    try {
      outcome = await linkEnvironmentToAccount({
        service,
        bearer,
        stateDirectory: this.#options.stateDirectory,
        name: this.#options.name,
        signal,
      });
    } catch (error: unknown) {
      // Service unreachable, invalid session, or unrecognized response: report as failed so the caller can retry.
      if (!begun.signal.aborted) console.error(error);
      outcome = "failed";
    }
    if (this.#round === round) this.#login = finished(login, outcome);
    if (outcome !== "failed" && outcome.kind === "linked") this.#options.onLinked();
    return this.status();
  }

  /** Start a new round: abort the active round and return an AbortSignal (also aborts when Host daemon stops). */
  #begin(): { round: AbortController; signal: AbortSignal } {
    this.#round?.abort();
    const round = new AbortController();
    this.#round = round;
    return { round, signal: AbortSignal.any([this.#options.signal, round.signal]) };
  }

  /** Start a round: return current status once the user code is received (or the round ends), then wait for confirmation in the background. */
  async start(service: URL): Promise<AccountLinkStatus> {
    const { round, signal } = this.#begin();
    let login: Login = {
      state: "pending",
      service: service.origin,
      userCode: null,
      verificationUri: null,
      expiresAt: null,
    };
    const update = (next: Login) => {
      login = next;
      if (this.#round === round) this.#login = next;
    };
    update(login);
    let resolve: (() => void) | undefined;
    const coded = new Promise<void>((settle) => {
      resolve = settle;
    });
    const done = loginEnvironment({
      service,
      stateDirectory: this.#options.stateDirectory,
      name: this.#options.name,
      signal,
      onCode(code) {
        update({
          ...login,
          userCode: code.user_code,
          verificationUri: code.verification_uri_complete,
          expiresAt: Date.now() + code.expires_in * 1000,
        });
        resolve?.();
      },
    }).then(
      (outcome) => {
        if (signal.aborted) return;
        update(finished(login, outcome));
        if (outcome.kind === "linked") this.#options.onLinked();
      },
      (error: unknown) => {
        if (signal.aborted) return;
        // Service unreachable or unrecognized response: show failed on the page so the user can retry.
        console.error(error);
        update(finished(login, "failed"));
      },
    );
    await Promise.race([coded, done]);
    return this.status();
  }
}
