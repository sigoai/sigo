import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import type { TestService } from "../../apps/server/test/service.ts";
import { signInOnWeb } from "../../apps/server/test/web-sign-in.ts";
import {
  createdPersonalAccessTokenSchema,
  DESKTOP_SIGN_IN_REQUESTS_PATH,
  generatePersonalAccessToken,
  personalAccessTokenSessionSchema,
} from "../../contexts/accounts/src/contract.ts";
import { accountEnvironmentsSchema } from "../../contexts/relay/src/contract.ts";
import {
  routeGitHub,
  startAccountSite,
  startLocalSelfHost,
  startLocalService,
} from "./account-fixture.ts";
import {
  AutomationRpcError,
  ensureAutomationAppBinary,
  headlessEnvironment,
  launchNativeDesktop,
  NativeDesktopClient,
  type NativeDesktopSession,
} from "./desktop-native-fixture.ts";
import { waitForDesktopSignInBrowserUrl } from "./desktop-native-sign-in.ts";
import { startDesktopDaemon } from "./host-daemon-fixture.ts";

// Native NSH Desktop E2E verification for SIGO-1062 parity closure:
// - DP-040..043: `--agent` mode sign-in with SIGO_TOKEN, computer linking, single READY line,
//   zero secret leaks, non-persisted credentials, hidden PAT creation, and error exits.
// - DP-047: Self-hosted Service inline switch (invalid URLs & bad /.well-known/sigo alerts,
//   0600 service-origin.json persistence, live Account + Relay + WebSurface CSP/bridge update
//   without restart, OAuth sign-in, restart survival, and "Use the official server" restore).

const COMPUTER = "feat-sigo-1062-agent";

interface AgentRun {
  readonly child: ChildProcess;
  output(): string;
  readonly exit: Promise<number | null>;
}

const cleanups: (() => unknown)[] = [];

test.afterEach(async () => {
  const errors: unknown[] = [];
  for (const cleanup of cleanups.splice(0).toReversed()) {
    try {
      await cleanup();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length > 0) {
    throw new AggregateError(errors, "Native agent/self-host test cleanup failed.");
  }
});

async function spawnNativeAgent(
  dir: string,
  env: Record<string, string | undefined>,
): Promise<AgentRun> {
  const executable = ensureAutomationAppBinary();
  const socketPath = join(dir, "agent-automation.sock");
  const keychainFile = join(dir, "keychain.json");
  const mergedEnv = Object.fromEntries(
    Object.entries({
      HOME: dir,
      PATH: process.env.PATH ?? "",
      XDG_RUNTIME_DIR: dir,
      XDG_CONFIG_HOME: dir,
      XDG_STATE_HOME: dir,
      XDG_DATA_HOME: dir,
      XDG_CACHE_HOME: dir,
      SIGO_STATE_DIR: join(dir, "state"),
      SIGO_TEST_DATA_DIR: join(dir, "data"),
      SIGO_TEST_KEYCHAIN_FILE: keychainFile,
      SIGO_AUTOMATION_SOCKET: socketPath,
      SIGO_COMPUTER_NAME: COMPUTER,
      SIGO_DISABLE_AUTO_UPDATE: "1",
      ...headlessEnvironment(),
      ...env,
    }).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
  const daemon = await startDesktopDaemon(mergedEnv);
  cleanups.push(() => daemon.stop());
  const child = spawn(executable, ["--agent"], {
    cwd: dir,
    env: mergedEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  cleanups.push(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise((resolve) => child.once("exit", resolve));
      child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), 4_000);
      await exited;
      clearTimeout(timer);
    }
  });
  let output = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    output += chunk.toString("utf8");
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    output += chunk.toString("utf8");
  });
  return {
    child,
    output: () => output,
    exit: new Promise((resolve) => child.once("exit", (code) => resolve(code))),
  };
}

async function createAccountWithPat(expiresInDays: number | null = 30): Promise<{
  service: TestService;
  session: string;
  token: string;
  accountId: string;
}> {
  const github = fakeGitHub();
  const started = await startLocalService({ webOrigin: "http://127.0.0.1:1", github });
  cleanups.push(() => started.service.dispose());
  const session = await signInOnWeb(started.service, github);
  const response = await started.service.fetch("/api/auth/personal-access-token/create", {
    method: "POST",
    headers: { Authorization: `Bearer ${session}`, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "agent", expiresInDays }),
  });
  expect(response.status).toBe(200);
  const { token } = createdPersonalAccessTokenSchema.parse(await response.json());
  const signedIn = await started.service.fetch("/api/auth/get-session", {
    headers: { Authorization: `Bearer ${token}` },
  });
  const accountId = personalAccessTokenSessionSchema.parse(await signedIn.json()).user.id;
  return { service: started.service, session, token, accountId };
}

test.describe("native NSH desktop --agent mode and self-host switch @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087).",
  );

  test("DP-040: --agent signs in with SIGO_TOKEN, links computer, prints single READY line, skips persistence, hides PAT creation", async () => {
    test.setTimeout(90_000);
    const root = mkdtempSync("/tmp/sigo-nsh-agent-");
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));

    const account = await createAccountWithPat(7);
    const run = await spawnNativeAgent(root, {
      SIGO_TOKEN: account.token,
      SIGO_SERVICE_ORIGIN: account.service.origin.origin,
    });

    await expect.poll(run.output, { timeout: 45_000 }).toMatch(/^READY .*$/m);
    const readyLines = run
      .output()
      .split("\n")
      .filter((line) => line.startsWith("READY "));
    expect(readyLines).toHaveLength(1);
    const match = /^READY service=(\S+) account=(\S+) automation=(\S+)$/.exec(readyLines[0] ?? "");
    expect(match?.[1]).toBe(account.service.origin.origin);
    expect(match?.[2]).toBe(account.accountId);
    const automationSocket = match?.[3] ?? "";
    expect(automationSocket.length).toBeGreaterThan(0);

    // Email and token MUST NEVER leak to stdout/stderr; 7-day expiry WARN precedes READY.
    expect(run.output()).not.toContain("ada@example.test");
    expect(run.output()).not.toContain(account.token);
    expect(run.output()).toMatch(/^WARN SIGO_TOKEN expires in 7 days/m);

    // Session credentials MUST NOT be persisted to the isolated keychain file.
    const keychainFile = join(root, "keychain.json");
    if (existsSync(keychainFile)) {
      const contents = readFileSync(keychainFile, "utf8");
      expect(contents).not.toContain(account.token);
      expect(contents).not.toContain("desktop-session:");
    }

    // Automation seam is reachable, reports PAT credentialSource, hides PAT creation, and forbids PAT minting.
    const client = new NativeDesktopClient(automationSocket, "");
    const acctSnap = await client.accountSnapshot();
    expect(acctSnap.phase).toBe("signedIn");
    expect(acctSnap.accountId).toBe(account.accountId);
    expect(acctSnap.credentialSource).toBe("personalAccessToken");
    expect(acctSnap.canManagePersonalAccessTokens).toBe(false);
    await expect(
      client.accountSensitiveAction({ type: "createPersonalAccessToken", name: "nested" }),
    ).rejects.toBeInstanceOf(AutomationRpcError);

    // This computer is listed under the Account with SIGO_COMPUTER_NAME.
    const listed = await account.service.fetch("/v1/account/environments", {
      headers: { Authorization: `Bearer ${account.session}` },
    });
    const { environments } = accountEnvironmentsSchema.parse(await listed.json());
    expect(environments.map((env) => env.name)).toContain(COMPUTER);

    // Still exactly one READY line after settling.
    await new Promise((r) => setTimeout(r, 1_000));
    expect(
      run
        .output()
        .split("\n")
        .filter((line) => line.startsWith("READY ")),
    ).toHaveLength(1);

    await client.requestQuit().catch(() => undefined);
  });

  test("DP-041: --agent without SIGO_TOKEN exits non-zero with clear error and no READY", async () => {
    test.setTimeout(45_000);
    const root = mkdtempSync("/tmp/sigo-nsh-agent-miss-");
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));

    const run = await spawnNativeAgent(root, {
      SIGO_TOKEN: undefined,
      SIGO_SERVICE_ORIGIN: "http://127.0.0.1:1",
    });
    expect(await run.exit).not.toBe(0);
    expect(run.output()).toContain("--agent needs SIGO_TOKEN");
    expect(run.output()).not.toContain("READY ");
  });

  test("DP-042: --agent with Service-rejected SIGO_TOKEN exits non-zero without leaking token or printing READY", async () => {
    test.setTimeout(60_000);
    const root = mkdtempSync("/tmp/sigo-nsh-agent-rej-");
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));

    const account = await createAccountWithPat();
    const unknown = generatePersonalAccessToken();
    const run = await spawnNativeAgent(root, {
      SIGO_TOKEN: unknown,
      SIGO_SERVICE_ORIGIN: account.service.origin.origin,
    });
    expect(await run.exit).not.toBe(0);
    expect(run.output()).toContain("rejected SIGO_TOKEN");
    expect(run.output()).not.toContain(unknown);
    expect(run.output()).not.toContain("READY ");
  });

  test("DP-043: without --agent, SIGO_TOKEN is ignored and Desktop launches signed out", async () => {
    test.setTimeout(60_000);
    const root = mkdtempSync("/tmp/sigo-nsh-no-agent-");
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));

    const account = await createAccountWithPat();
    const app = await launchNativeDesktop(root, {
      serviceOrigin: account.service.origin.origin,
      env: { SIGO_TOKEN: account.token, SIGO_DISABLE_AUTO_UPDATE: "1" },
    });
    cleanups.push(() => app.close());

    const acct = await app.client.accountSnapshot();
    expect(acct.phase).toBe("signedOut");
    expect(acct.accountId).toBe("");
    expect(acct.credentialSource).toBe("");
    const tray = await app.client.traySnapshot();
    expect(tray.labels).toContain("Open Sigo");
  });

  async function verifySelfHostedSignIn(mode: "separate Web" | "Service only", page: Page) {
    const root = mkdtempSync("/tmp/sigo-nsh-selfhost-");
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const serviceFile = join(root, "data", "service-origin.json");

    const officialGitHub = fakeGitHub();
    const selfHostGitHub = fakeGitHub();
    const officialSite = await startAccountSite({ github: officialGitHub });
    cleanups.push(() => officialSite.dispose());
    const selfHosted = await startLocalSelfHost({
      ...(mode === "separate Web" && { webOrigin: officialSite.webOrigin }),
      github: selfHostGitHub,
    });
    cleanups.push(() => selfHosted.dispose());
    const misdeclared = await startLocalService({
      webOrigin: officialSite.webOrigin,
      declaredOrigin: "https://relay.example.com",
    });
    cleanups.push(() => misdeclared.service.dispose());
    const noProviders = await startLocalService({
      webOrigin: officialSite.webOrigin,
      bindings: {
        GITHUB_CLIENT_ID: "",
        GITHUB_CLIENT_SECRET: "",
        GOOGLE_CLIENT_ID: "",
        GOOGLE_CLIENT_SECRET: "",
      },
    });
    cleanups.push(() => noProviders.service.dispose());
    const closed = await startLocalService({ webOrigin: officialSite.webOrigin });
    const closedOrigin = closed.address.origin;
    await closed.service.dispose();

    let app: NativeDesktopSession | undefined;
    cleanups.push(async () => {
      if (app) {
        await app.close();
        app = undefined;
      }
    });

    app = await launchNativeDesktop(root, {
      serviceOrigin: officialSite.service.origin.origin,
      daemon: true,
      env: {
        SIGO_DISABLE_AUTO_UPDATE: "1",
      },
    });

    // Warm bundled sigo-app://web/ Web surface so we prove live CSP + bridge update without restart.
    await app.client.webviewOpenTab({ route: "/", title: "Account" });
    await expect
      .poll(async () => (await app!.client.webviewState()).host.kind, { timeout: 20_000 })
      .toBe("ready");

    const initialAcct = await app.client.accountSnapshot();
    expect(initialAcct.official).toBe(true);
    expect(initialAcct.serviceOrigin).toBe(officialSite.service.origin.origin);

    // Invalid addresses and failing /.well-known/sigo probes surface exact inline alert messages.
    const expectSwitchError = async (url: string, expectedMsg: string) => {
      await expect(app!.client.accountSwitchServiceOrigin(url)).rejects.toThrow(expectedMsg);
      const snap = await app!.client.accountSnapshot();
      expect(snap.serviceSwitchError).toBe(expectedMsg);
      expect(snap.official).toBe(true);
      expect(snap.serviceOrigin).toBe(officialSite.service.origin.origin);
    };

    await expectSwitchError(
      "http://relay.example.com",
      "Server address must start with https:// and have no path.",
    );
    await expectSwitchError(
      closedOrigin,
      "Could not reach this address. Check the URL and your network.",
    );
    await expectSwitchError(officialSite.webOrigin, "This address is not a Sigo service.");
    await expectSwitchError(
      misdeclared.address.origin,
      "This server declares its address as relay.example.com, which doesn't match the URL entered. Check its SIGO_SERVICE_ORIGIN.",
    );
    await expectSwitchError(
      noProviders.address.origin,
      "This server has no sign-in providers configured.",
    );
    expect(existsSync(serviceFile)).toBe(false);

    // Valid switch persists 0600 service-origin.json and live-updates Account + WebSurface CSP/bridge!
    const switched = await app.client.accountSwitchServiceOrigin(selfHosted.origin.origin);
    expect(switched.official).toBe(false);
    expect(switched.serviceOrigin).toBe(selfHosted.origin.origin);
    expect(switched.serverHost).toBe(selfHosted.origin.host);
    expect(switched.serviceSwitchError).toBe("");
    expect(existsSync(serviceFile)).toBe(true);
    expect(statSync(serviceFile).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(serviceFile, "utf8"))).toEqual({
      service: selfHosted.origin.origin,
    });

    await expect
      .poll(async () => (await app!.client.webviewState()).serviceOrigin, { timeout: 10_000 })
      .toBe(selfHosted.origin.origin);
    await expect
      .poll(() => app!.client.webviewEval("window.sigoDesktopBridge.serviceOrigin"), {
        timeout: 10_000,
      })
      .toBe(selfHosted.origin.origin);

    // Complete browser OAuth sign-in immediately against the switched self-hosted server without restart.
    await routeGitHub(page, selfHostGitHub);
    await app.client.clearExternalUrls();
    const signingIn = await app.client.accountSignIn();
    expect(signingIn.phase).toBe("signingIn");
    const browserUrl = await waitForDesktopSignInBrowserUrl(app.client);
    expect(new URL(browserUrl)).toMatchObject({
      origin: selfHosted.origin.origin,
      pathname: expect.stringMatching(
        `^${DESKTOP_SIGN_IN_REQUESTS_PATH}/[A-Za-z0-9_-]{43}/browser$`,
      ),
    });
    await page.goto(browserUrl);
    await page.getByText("Continue with GitHub", { exact: true }).click();
    await expect(page.getByRole("button", { name: "Continue as Ada Lovelace" })).toBeVisible();
    expect((await app.client.accountSnapshot()).phase).toBe("signingIn");
    await page.getByRole("button", { name: "Continue as Ada Lovelace" }).click();
    await expect(page.getByRole("heading", { name: "Connected to Sigo" })).toBeVisible();
    expect(await app.client.keychainList()).toHaveLength(1);
    expect(new URL(page.url()).hash).toBe("");

    await expect
      .poll(async () => (await app!.client.accountSnapshot()).phase, { timeout: 15_000 })
      .toBe("signedIn");
    const signedInAcct = await app.client.accountSnapshot();
    expect(signedInAcct.accountName).toBe("Ada Lovelace");
    expect(signedInAcct.serverHost).toBe(selfHosted.origin.host);
    expect(signedInAcct.official).toBe(false);

    if (mode === "separate Web") {
      const web = new URL("/", officialSite.webOrigin);
      web.searchParams.set("service", selfHosted.origin.origin);
      await page.goto(web.href);
      await expect(page.getByRole("complementary", { name: "Sidebar" })).toBeVisible();
    }

    // Restart Desktop passing official SIGO_SERVICE_ORIGIN: persisted self-hosted override survives!
    await app.close();
    app = undefined;
    app = await launchNativeDesktop(root, {
      serviceOrigin: officialSite.service.origin.origin,
      daemon: true,
      env: {
        SIGO_DISABLE_AUTO_UPDATE: "1",
        SIGO_COMPUTER_NAME: hostname(),
      },
    });
    const afterRestart = await app.client.accountSnapshot();
    expect(afterRestart.phase).toBe("signedIn");
    expect(afterRestart.accountName).toBe("Ada Lovelace");
    expect(afterRestart.serviceOrigin).toBe(selfHosted.origin.origin);
    expect(afterRestart.official).toBe(false);

    // Sign out, then restore "Use the official server": deletes service-origin.json and updates live.
    await app.client.accountSignOut();
    await expect
      .poll(async () => (await app!.client.accountSnapshot()).phase, { timeout: 10_000 })
      .toBe("signedOut");
    const restored = await app.client.accountUseOfficialServer();
    expect(restored.official).toBe(true);
    expect(restored.serviceOrigin).toBe(officialSite.service.origin.origin);
    expect(existsSync(serviceFile)).toBe(false);

    // Restart once more: stays on Official.
    await app.close();
    app = undefined;
    app = await launchNativeDesktop(root, {
      serviceOrigin: officialSite.service.origin.origin,
      env: { SIGO_DISABLE_AUTO_UPDATE: "1" },
    });
    const finalSnap = await app.client.accountSnapshot();
    expect(finalSnap.official).toBe(true);
    expect(finalSnap.serviceOrigin).toBe(officialSite.service.origin.origin);
  }

  test("DP-047: self-hosted Service switch rejects invalid origins, persists 0600 override, live-updates Account/Relay/WebSurface, signs in, survives restart, and restores Official", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await verifySelfHostedSignIn("separate Web", page);
  });

  test("DP-047: self-hosted Service switch and HTTPS sign-in with Service only", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await verifySelfHostedSignIn("Service only", page);
  });
});
