import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  ACCOUNT_AUTH_PATH,
  DESKTOP_CALLBACK_URL,
  DESKTOP_RETRY_URL,
  DESKTOP_SIGN_IN_COMPUTER_PARAM,
  DESKTOP_SIGN_IN_PATH,
  DESKTOP_TOKEN_PATH,
} from "@sigo/accounts/contract";
import type { AccountLinkStatus } from "@sigo/environment/contract";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const openedUrls: string[] = [];
let userDataDir = "";

vi.mock("electron", () => ({
  app: {
    getPath: () => userDataDir,
    setAsDefaultProtocolClient: () => true,
  },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (value: string) => Buffer.from(value),
    decryptString: (value: Buffer) => value.toString("utf8"),
  },
  shell: {
    openExternal: vi.fn((url: string) => {
      openedUrls.push(url);
      return Promise.resolve();
    }),
  },
}));

import { DesktopAccount, type DesktopEnvironmentPort } from "../src/account.ts";
import { SERVICE_ORIGIN_FILENAME } from "../src/service-origin.ts";

const SERVICE = new URL("https://api.sigo.test");
/** Official Relay runs on its own origin (ADR-0040); a self-hosted Service advertises its own origin. */
const SERVICE_RELAY = new URL("https://relay.sigo.test");
const SELF_HOST = new URL("https://self-host.example.com");

function createEnvironment(linkStatus: AccountLinkStatus): DesktopEnvironmentPort {
  return {
    id: async () => "01234567-89ab-4def-8123-456789abcdef",
    linkStatus: async () => linkStatus,
    link: async () => linkStatus,
  };
}

describe("DesktopAccount sign-in phases", () => {
  beforeEach(() => {
    openedUrls.length = 0;
    userDataDir = mkdtempSync(join(tmpdir(), "sigo-desktop-account-"));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL) => {
        const url = new URL(String(input));
        if (url.pathname === "/.well-known/sigo") {
          return Response.json({
            service: "sigo",
            version: 2,
            providers: ["github", "google"],
            jwks: `${SERVICE.origin}/api/auth/jwks`,
            web: "https://web.sigo.test",
            relay: SERVICE_RELAY.origin,
          });
        }
        return new Response(null, { status: 404 });
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    rmSync(userDataDir, { recursive: true, force: true });
  });

  test("provider-less signIn opens browser chooser, openBrowserAgain reuses exact URL, and cancelSignIn returns to signed_out", async () => {
    let changes = 0;
    const account = new DesktopAccount({
      service: SERVICE,
      environment: createEnvironment({ linked: null, login: null }),
      onChange: () => {
        changes += 1;
      },
    });

    const initial = await account.state();
    expect(initial).toMatchObject({
      kind: "signed_out",
      server: SERVICE.host,
      official: true,
    });

    await account.signIn();
    expect(openedUrls).toHaveLength(1);
    const firstUrl = new URL(openedUrls[0]!);
    expect(firstUrl.origin).toBe(SERVICE.origin);
    expect(firstUrl.pathname).toBe(DESKTOP_SIGN_IN_PATH);
    expect(firstUrl.searchParams.get("state")).toBeTruthy();
    expect(firstUrl.searchParams.get("code_challenge")).toBeTruthy();

    const waiting = await account.state();
    expect(waiting).toEqual({
      kind: "signing_in",
      server: SERVICE.host,
      official: true,
    });

    await account.openBrowserAgain();
    expect(openedUrls).toHaveLength(2);
    expect(openedUrls[1]).toBe(openedUrls[0]);

    account.cancelSignIn();
    await account.openBrowserAgain();
    expect(openedUrls).toHaveLength(2);
    expect(await account.state()).toMatchObject({
      kind: "signed_out",
      server: SERVICE.host,
      official: true,
    });
    expect(changes).toBeGreaterThanOrEqual(2);
  });

  test("error deep link moves signing_in to failed signed_out state", async () => {
    const account = new DesktopAccount({
      service: SERVICE,
      environment: createEnvironment({ linked: null, login: null }),
      onChange: () => undefined,
    });

    await account.signIn();
    await account.handleDeepLink(`${DESKTOP_CALLBACK_URL}#error=sign_in_failed`);
    expect(await account.state()).toMatchObject({
      kind: "signed_out",
      server: SERVICE.host,
      official: true,
      failed: "sign_in_failed",
    });
  });

  test("retry deep link restarts sign-in with fresh PKCE after failure and is ignored when idle", async () => {
    const account = new DesktopAccount({
      service: SERVICE,
      environment: createEnvironment({ linked: null, login: null }),
      onChange: () => undefined,
    });

    // Ignored when idle (no pending or failed sign-in).
    await account.handleDeepLink(DESKTOP_RETRY_URL);
    expect(openedUrls).toHaveLength(0);

    // After OAuth fails, retry deep link opens a fresh PKCE sign-in in the system browser.
    await account.signIn();
    expect(openedUrls).toHaveLength(1);
    const firstUrl = new URL(openedUrls[0]!);
    await account.handleDeepLink(`${DESKTOP_CALLBACK_URL}#error=access_denied`);
    expect(await account.state()).toMatchObject({ kind: "signed_out", failed: "sign_in_failed" });

    await account.handleDeepLink(DESKTOP_RETRY_URL);
    expect(openedUrls).toHaveLength(2);
    const retryUrl = new URL(openedUrls[1]!);
    expect(retryUrl.pathname).toBe(DESKTOP_SIGN_IN_PATH);
    expect(retryUrl.searchParams.get("state")).not.toBe(firstUrl.searchParams.get("state"));
    expect(retryUrl.searchParams.get("code_challenge")).not.toBe(
      firstUrl.searchParams.get("code_challenge"),
    );
    expect(await account.state()).toMatchObject({
      kind: "signing_in",
      server: SERVICE.host,
      official: true,
    });
  });

  test("signed_out state includes linked accountName from Host daemon when present", async () => {
    const withName = new DesktopAccount({
      service: SERVICE,
      environment: createEnvironment({
        linked: { service: SERVICE.origin, accountId: "acc-1", accountName: "zio-314" },
        login: null,
      }),
      onChange: () => undefined,
    });
    expect(await withName.state()).toMatchObject({
      kind: "signed_out",
      linked: { server: SERVICE.host, accountName: "zio-314" },
    });

    const withoutName = new DesktopAccount({
      service: SERVICE,
      environment: createEnvironment({
        linked: { service: SERVICE.origin, accountId: "acc-1" },
        login: null,
      }),
      onChange: () => undefined,
    });
    const state = await withoutName.state();
    expect(state).toMatchObject({
      kind: "signed_out",
      linked: { server: SERVICE.host },
    });
    expect(state.kind === "signed_out" ? state.linked?.accountName : "unexpected").toBeUndefined();
  });

  test("signIn attaches validated local Computer name and ignores invalid or unavailable names", async () => {
    const withName = new DesktopAccount({
      service: SERVICE,
      environment: {
        ...createEnvironment({ linked: null, login: null }),
        name: async () => "  MacBook Pro  ",
      },
      onChange: () => undefined,
    });
    await withName.signIn();
    const urlWithName = new URL(openedUrls.at(-1)!);
    expect(urlWithName.searchParams.get(DESKTOP_SIGN_IN_COMPUTER_PARAM)).toBe("MacBook Pro");

    const withInvalidName = new DesktopAccount({
      service: SERVICE,
      environment: {
        ...createEnvironment({ linked: null, login: null }),
        name: async () => "Bad\nName",
      },
      onChange: () => undefined,
    });
    await withInvalidName.signIn();
    expect(new URL(openedUrls.at(-1)!).searchParams.get(DESKTOP_SIGN_IN_COMPUTER_PARAM)).toBeNull();

    const withFailingName = new DesktopAccount({
      service: SERVICE,
      environment: {
        ...createEnvironment({ linked: null, login: null }),
        name: async () => {
          throw new Error("Host daemon unavailable");
        },
      },
      onChange: () => undefined,
    });
    await withFailingName.signIn();
    expect(new URL(openedUrls.at(-1)!).searchParams.get(DESKTOP_SIGN_IN_COMPUTER_PARAM)).toBeNull();
  });
});

describe("DesktopAccount self-hosted server switching (SIGO-405)", () => {
  beforeEach(() => {
    openedUrls.length = 0;
    userDataDir = mkdtempSync(join(tmpdir(), "sigo-desktop-self-host-"));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    rmSync(userDataDir, { recursive: true, force: true });
  });

  function stubMetadata(
    responses: Record<string, () => Promise<Response> | Response>,
    extra?: (url: URL, init?: RequestInit) => Promise<Response> | Response | undefined,
  ) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        const custom = extra?.(url, init);
        if (custom) return custom;
        if (url.pathname === "/.well-known/sigo") {
          const handler = responses[url.origin];
          if (handler) return handler();
        }
        return new Response(null, { status: 404 });
      }),
    );
  }

  function validMetadata(origin: URL, providers: string[] = ["github"]) {
    return () =>
      Response.json({
        service: "sigo",
        version: 2,
        providers,
        jwks: `${origin.origin}/api/auth/jwks`,
        web: "https://web.sigo.test",
        relay: origin.origin === SERVICE.origin ? SERVICE_RELAY.origin : origin.origin,
      });
  }

  test("switches to valid self-hosted server, persists mode 0600, restores across restart, and switches back to official", async () => {
    stubMetadata({
      [SERVICE.origin]: validMetadata(SERVICE, ["github", "google"]),
      [SELF_HOST.origin]: validMetadata(SELF_HOST, ["github"]),
    });

    const serviceChanges: (string | undefined)[] = [];
    const account = new DesktopAccount({
      service: SERVICE,
      environment: createEnvironment({ linked: null, login: null }),
      onChange: () => undefined,
      onServiceChange: () => serviceChanges.push(account.service?.origin),
    });

    // Trigger a prior sign-in failure to verify switching clears it.
    await account.signIn();
    await account.handleDeepLink(`${DESKTOP_CALLBACK_URL}#error=sign_in_failed`);
    expect(await account.state()).toMatchObject({ kind: "signed_out", failed: "sign_in_failed" });

    // Bare host without scheme is normalized by readServiceAddress.
    const switched = await account.setService("self-host.example.com/");
    expect(switched).toEqual({
      ok: true,
      server: SELF_HOST.host,
      official: false,
      changed: true,
    });
    expect(account.service?.origin).toBe(SELF_HOST.origin);
    expect(serviceChanges).toEqual([SELF_HOST.origin]);

    const file = join(userDataDir, SERVICE_ORIGIN_FILENAME);
    expect(existsSync(file)).toBe(true);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ service: SELF_HOST.origin });

    const stateAfterSwitch = await account.state();
    expect(stateAfterSwitch).toEqual({
      kind: "signed_out",
      server: SELF_HOST.host,
      official: false,
      providers: ["github"],
    });

    // Subsequent sign-in targets the self-hosted service.
    await account.signIn();
    expect(new URL(openedUrls.at(-1)!).origin).toBe(SELF_HOST.origin);
    account.cancelSignIn();

    // New DesktopAccount instance restores the persisted self-hosted choice.
    const restarted = new DesktopAccount({
      service: SERVICE,
      environment: createEnvironment({ linked: null, login: null }),
      onChange: () => undefined,
    });
    expect(restarted.service?.origin).toBe(SELF_HOST.origin);
    expect(await restarted.state()).toMatchObject({
      kind: "signed_out",
      server: SELF_HOST.host,
      official: false,
    });

    // Switching back to official removes userData/service-origin.json and restores officialService.
    const back = await restarted.setService(null);
    expect(back).toEqual({
      ok: true,
      server: SERVICE.host,
      official: true,
      changed: true,
    });
    expect(existsSync(file)).toBe(false);
    expect(restarted.service?.origin).toBe(SERVICE.origin);
    expect(await restarted.state()).toMatchObject({
      kind: "signed_out",
      server: SERVICE.host,
      official: true,
    });

    // Repeating Use official while already on official succeeds with changed=false.
    expect(await restarted.setService(null)).toEqual({
      ok: true,
      server: SERVICE.host,
      official: true,
      changed: false,
    });

    // Entering the official server's URL directly also clears any override.
    await restarted.setService(SELF_HOST.origin);
    expect(existsSync(file)).toBe(true);
    expect(await restarted.setService(SERVICE.origin)).toEqual({
      ok: true,
      server: SERVICE.host,
      official: true,
      changed: true,
    });
    expect(existsSync(file)).toBe(false);
  });

  test("rejects invalid addresses and bad /.well-known/sigo probes without mutating active service", async () => {
    const unreachable = new URL("https://down.example.com");
    const notSigo = new URL("https://plain.example.com");
    const mismatch = new URL("https://wrong-origin.example.com");
    const newer = new URL("https://future.example.com");
    const noProviders = new URL("https://empty.example.com");
    const appleOnly = new URL("https://apple-only.example.com");

    stubMetadata({
      [SERVICE.origin]: validMetadata(SERVICE),
      [unreachable.origin]: () => Promise.reject(new TypeError("network error")),
      [notSigo.origin]: () => new Response("<html>hello</html>", { status: 200 }),
      [mismatch.origin]: () =>
        Response.json({
          service: "sigo",
          version: 2,
          providers: ["github"],
          jwks: "https://other.example.com/api/auth/jwks",
          web: "https://web.sigo.test",
          relay: "https://other.example.com",
        }),
      [newer.origin]: () =>
        Response.json({
          service: "sigo",
          version: 99,
          providers: ["github"],
          jwks: `${newer.origin}/api/auth/jwks`,
          web: "https://web.sigo.test",
          relay: newer.origin,
        }),
      [noProviders.origin]: validMetadata(noProviders, []),
      [appleOnly.origin]: validMetadata(appleOnly, ["apple"]),
    });

    const account = new DesktopAccount({
      service: SERVICE,
      environment: createEnvironment({ linked: null, login: null }),
      onChange: () => undefined,
    });

    expect(await account.setService("http://plain.example.com")).toEqual({
      ok: false,
      reason: "invalid_address",
    });
    expect(await account.setService("https://plain.example.com/subpath")).toEqual({
      ok: false,
      reason: "invalid_address",
    });
    expect(await account.setService("")).toEqual({
      ok: false,
      reason: "invalid_address",
    });
    expect(await account.setService(123)).toEqual({
      ok: false,
      reason: "invalid_address",
    });
    expect(await account.setService(unreachable.origin)).toEqual({
      ok: false,
      reason: "unreachable",
    });
    expect(await account.setService(notSigo.origin)).toEqual({
      ok: false,
      reason: "not_sigo",
    });
    expect(await account.setService(mismatch.origin)).toEqual({
      ok: false,
      reason: "origin_mismatch",
      declared: "https://other.example.com",
    });
    expect(await account.setService(newer.origin)).toEqual({
      ok: false,
      reason: "unsupported_version",
    });
    expect(await account.setService(noProviders.origin)).toEqual({
      ok: false,
      reason: "no_providers",
    });
    expect(await account.setService(appleOnly.origin)).toEqual({
      ok: false,
      reason: "no_providers",
    });

    expect(account.service?.origin).toBe(SERVICE.origin);
    expect(existsSync(join(userDataDir, SERVICE_ORIGIN_FILENAME))).toBe(false);
  });

  test("refuses switching while signing in or signed in, and signed_in state reflects official flag", async () => {
    let releaseProbe: (() => void) | undefined;
    stubMetadata(
      {
        [SERVICE.origin]: validMetadata(SERVICE),
        [SELF_HOST.origin]: async () => {
          if (releaseProbe) {
            await new Promise<void>((resolve) => {
              releaseProbe = resolve;
            });
          }
          return validMetadata(SELF_HOST)();
        },
      },
      (url) => {
        if (url.pathname === ACCOUNT_AUTH_PATH + DESKTOP_TOKEN_PATH) {
          return Response.json({
            token: "tok-123",
            user: { id: "u-1", name: "Ada", email: "ada@example.com" },
          });
        }
        return undefined;
      },
    );

    const account = new DesktopAccount({
      service: SERVICE,
      environment: createEnvironment({
        linked: { service: SELF_HOST.origin, accountId: "u-1" },
        login: {
          state: "linked",
          service: SELF_HOST.origin,
          userCode: null,
          verificationUri: null,
          expiresAt: null,
        },
      }),
      onChange: () => undefined,
    });

    // While signing_in: refused.
    await account.signIn();
    expect(await account.setService(SELF_HOST.origin)).toEqual({
      ok: false,
      reason: "signed_in",
    });
    account.cancelSignIn();

    // Sign-in starting mid-probe also refuses applying the probe result.
    let resolveInFlight!: () => void;
    const probeStarted = new Promise<void>((resolve) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL) => {
          const url = new URL(String(input));
          if (url.origin === SELF_HOST.origin && url.pathname === "/.well-known/sigo") {
            resolve();
            await new Promise<void>((done) => {
              resolveInFlight = done;
            });
            return validMetadata(SELF_HOST)();
          }
          return validMetadata(SERVICE)();
        }),
      );
    });
    const switchPromise = account.setService(SELF_HOST.origin);
    await probeStarted;
    await account.signIn();
    resolveInFlight();
    expect(await switchPromise).toEqual({ ok: false, reason: "signed_in" });
    expect(account.service?.origin).toBe(SERVICE.origin);
    account.cancelSignIn();

    // Switch cleanly, sign in to self-hosted server, verify official=false on signed_in and refusal while signed in.
    stubMetadata(
      {
        [SERVICE.origin]: validMetadata(SERVICE),
        [SELF_HOST.origin]: validMetadata(SELF_HOST),
      },
      (url) => {
        if (url.pathname === ACCOUNT_AUTH_PATH + DESKTOP_TOKEN_PATH) {
          return Response.json({
            token: "tok-123",
            user: { id: "u-1", name: "Ada", email: "ada@example.com" },
          });
        }
        return undefined;
      },
    );
    expect(await account.setService(SELF_HOST.origin)).toMatchObject({ ok: true, official: false });
    await account.signIn();
    const stateParam = new URL(openedUrls.at(-1)!).searchParams.get("state")!;
    const handoffToken = Buffer.from(
      JSON.stringify({ identifier: "1234567890abcdef1234", state: stateParam }),
    ).toString("base64url");
    await account.handleDeepLink(
      `${DESKTOP_CALLBACK_URL}#token=${encodeURIComponent(handoffToken)}&provider=github`,
    );
    expect(await account.state()).toMatchObject({
      kind: "signed_in",
      server: SELF_HOST.host,
      official: false,
    });
    expect(await account.setService(null)).toEqual({ ok: false, reason: "signed_in" });
    expect(await account.setService(SERVICE.origin)).toEqual({ ok: false, reason: "signed_in" });
  });

  test("relay origin comes from the active Service's discovery, is read once, and follows a Service switch (ADR-0040)", async () => {
    let discoveryReads = 0;
    stubMetadata({
      [SERVICE.origin]: () => {
        discoveryReads += 1;
        return validMetadata(SERVICE)();
      },
      [SELF_HOST.origin]: validMetadata(SELF_HOST),
    });
    const account = new DesktopAccount({
      service: SERVICE,
      environment: createEnvironment({ linked: null, login: null }),
      onChange: () => undefined,
    });

    expect((await account.relayOrigin())?.origin).toBe(SERVICE_RELAY.origin);
    expect((await account.relayOrigin())?.origin).toBe(SERVICE_RELAY.origin);
    expect(discoveryReads).toBe(1);

    expect(await account.setService(SELF_HOST.origin)).toMatchObject({ ok: true });
    expect((await account.relayOrigin())?.origin).toBe(SELF_HOST.origin);
  });

  test("relay origin is unavailable while discovery fails and recovers on the next read", async () => {
    let healthy = false;
    stubMetadata({
      [SERVICE.origin]: () =>
        healthy ? validMetadata(SERVICE)() : new Response(null, { status: 503 }),
    });
    const account = new DesktopAccount({
      service: SERVICE,
      environment: createEnvironment({ linked: null, login: null }),
      onChange: () => undefined,
    });

    await expect(account.relayOrigin()).rejects.toThrow("Service discovery unavailable");
    healthy = true;
    expect((await account.relayOrigin())?.origin).toBe(SERVICE_RELAY.origin);
  });

  test("agent mode marks its signed-in state as a personal access token session, without exposing the token", async () => {
    const token = ["sigo", "pat", "x".repeat(36)].join("_");
    const agent = new DesktopAccount({
      service: SERVICE,
      environment: createEnvironment({ linked: null, login: null }),
      onChange: () => undefined,
      agent: { token, account: { id: "account-1", name: "Ada", email: "ada@example.test" } },
    });
    const state = await agent.state();
    expect(state).toMatchObject({ kind: "signed_in", credential: "personal_access_token" });
    expect(JSON.stringify(state)).not.toContain(token);
  });

  test("handles unconfigured official service cleanly", async () => {
    stubMetadata({
      [SELF_HOST.origin]: validMetadata(SELF_HOST),
    });

    const account = new DesktopAccount({
      service: undefined,
      environment: createEnvironment({ linked: null, login: null }),
      onChange: () => undefined,
    });
    expect(await account.state()).toEqual({ kind: "unavailable" });
    expect(await account.setService(null)).toEqual({ ok: false, reason: "no_official" });
    expect(await account.setService(SELF_HOST.origin)).toEqual({
      ok: true,
      server: SELF_HOST.host,
      official: false,
      changed: true,
    });
    expect(await account.state()).toMatchObject({
      kind: "signed_out",
      server: SELF_HOST.host,
      official: false,
    });
  });
});

describe("DesktopAccount environment_taken and computer removal (SIGO-553)", () => {
  const SELF = "01234567-89ab-4def-8123-456789abcdef";
  const GENERATION = "11111111-2222-4333-8444-555555555555";
  const token = ["sigo", "pat", "y".repeat(36)].join("_");
  const deletes: { path: string; ifMatch: string | null }[] = [];

  function login(reason: "other_account" | "key_changed" | undefined, state = "environment_taken") {
    return {
      state,
      service: SERVICE.origin,
      userCode: null,
      verificationUri: null,
      expiresAt: null,
      ...(reason && { reason }),
    } as NonNullable<AccountLinkStatus["login"]>;
  }

  beforeEach(() => {
    deletes.length = 0;
    userDataDir = mkdtempSync(join(tmpdir(), "sigo-desktop-account-"));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL, init: RequestInit = {}) => {
        const url = new URL(String(input));
        if (url.pathname === "/v1/account/environments")
          return Response.json({
            quota: 3,
            environments: [
              {
                id: SELF,
                name: "old-mac",
                publicKey: "a".repeat(87),
                linkedAt: "2026-11-01T00:00:00.000Z",
                online: false,
                latencyMs: null,
                lastSeenAt: null,
                generation: GENERATION,
              },
            ],
          });
        if (url.pathname === `/v1/account/environments/${SELF}` && init.method === "DELETE") {
          deletes.push({ path: url.pathname, ifMatch: new Headers(init.headers).get("If-Match") });
          return new Response(null, { status: 204 });
        }
        return new Response(null, { status: 404 });
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    rmSync(userDataDir, { recursive: true, force: true });
  });

  function signedIn(environment: DesktopEnvironmentPort) {
    return new DesktopAccount({
      service: SERVICE,
      environment,
      onChange: () => undefined,
      agent: { token, account: { id: "account-1", name: "Ada", email: "ada@example.test" } },
    });
  }

  test("another account's link is named from this computer's local account link", async () => {
    const status: AccountLinkStatus = {
      linked: { service: SERVICE.origin, accountId: "account-2", accountName: "Grace" },
      login: login("other_account"),
    };
    const account = signedIn(createEnvironment(status));
    await account.linkAgent();
    expect(await account.state()).toMatchObject({
      kind: "signed_in",
      link: "environment_taken",
      linkedTo: "Grace",
    });
  });

  test("a key change marks the stale record removable, and removing it links this computer again", async () => {
    const results: AccountLinkStatus[] = [
      { linked: null, login: login("key_changed") },
      {
        linked: { service: SERVICE.origin, accountId: "account-1", accountName: "Ada" },
        login: login(undefined, "linked"),
      },
    ];
    let links = 0;
    const account = signedIn({
      id: async () => SELF,
      linkStatus: async () => results[Math.min(links, 1)]!,
      link: async () => results[Math.min(links++, 1)]!,
    });
    await account.linkAgent();
    expect(await account.state()).toMatchObject({ link: "key_changed" });
    // The old record carries this computer's ID but not its key, so it is not "This computer".
    expect((await account.environments())?.environments[0]).toMatchObject({
      id: SELF,
      self: false,
    });

    expect(await account.removeEnvironment(SELF, GENERATION)).toBe("removed");
    expect(deletes).toEqual([
      { path: `/v1/account/environments/${SELF}`, ifMatch: `"${GENERATION}"` },
    ]);
    expect(links).toBe(2);
    expect(await account.state()).toMatchObject({ link: "linked" });
  });
});
