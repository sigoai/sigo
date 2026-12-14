import { join } from "node:path";

import { expect, type Browser, type Locator, type Page } from "@playwright/test";

import { createTestAccount, type TestAccount } from "../../apps/server/test/accounts.ts";
import type { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { signInAs, startAccountSite, type AccountSite } from "./account-fixture.ts";
import { cleanUp } from "./core-fixture.ts";
import type { TestEnvironmentChannel } from "./environment-client.ts";
import {
  environmentRequest,
  proveGrant,
  type EnvironmentTarget,
  type TestDevice,
} from "./environment-client.ts";
import { runHostDaemon, runDevices, runDevicesAsync, runLogin } from "./host-daemon-fixture.ts";
import { signInLocalOwner } from "./local-environment.ts";
import { seedTerminalKeyboardCalibration } from "./terminal-keyboard-fixture.ts";

// Environment on the Account fixture: local API and Relay Workers + real Host daemon linked to the Account via `sigo login`.
// Both browsers and Node-side devices access the Environment exclusively through Relay's end-to-end encrypted tunnel,
// matching production; there is no local pairing entry point.

export interface LinkedEnvironmentOptions {
  browser: Browser;
  /** Test root directory: Host daemon state is placed in `<root>/state`, and service data in `<root>/service`. */
  root: string;
  /** Host daemon HC_SOCKET; protocol tests that do not involve Terminals can point to a nonexistent socket. */
  coreSocket: string;
  /** Additional core sockets (SIGO_CORE_SOCKETS). */
  coreSockets?: string[];
  /** Extra environment variables passed through to Host daemon (e.g. push gateway). */
  env?: NodeJS.ProcessEnv;
  /** Account display name. */
  accountName?: string;
  accountEmail?: string;
  github?: ReturnType<typeof fakeGitHub>;
  /** Reject candidate Relay registration while keeping the serving connection. */
  rejectStandbyRegistration?: boolean;
  account?: { site: AccountSite; owner: TestAccount };
}

export interface LinkedEnvironment {
  site: AccountSite;
  owner: TestAccount;
  /** Environment variables shared by Host daemon and CLI (including state directory and Service URL). */
  env: NodeJS.ProcessEnv;
  hostDaemon: ReturnType<typeof runHostDaemon>;
  target: EnvironmentTarget;
  /** Web URL to open this computer over Relay (`/computers/<environmentId>?service=...`). */
  remoteHref: string;
  /** Sign the page in as the Account owner (call before opening remoteHref). */
  signIn(page: Page): Promise<void>;
  /**
   * Sign the page in as the local owner on the same Host daemon's local workbench (ADR-0014), returning the local workbench URL
   * `<localListener>/computers/<environmentId>`. Used when both a local page and a Relay Trusted device are present.
   */
  signInLocal(page: Page): Promise<string>;
  /** Node-side device: ask Relay for a grant and redeem it inside the tunnel, returning an AccessSession. */
  trust(
    device: TestDevice,
    label?: { name: string; kind: string },
  ): Promise<TestEnvironmentChannel>;
  /**
   * Confirm all unconfirmed new devices on the Environment host (`sigo devices confirm`) and wait for the banner
   * to dismiss on the given pages, so Terminal-focused tests are not interrupted by the notice banner.
   */
  confirmDevices(...pages: Page[]): Promise<void>;
  /** Restart Host daemon (with the same state directory) and wait for it to reconnect to Relay. */
  restartHostDaemon(): Promise<void>;
  dispose(): Promise<void>;
}

/** How long one Retry click may wait for its button before the attempt gives up and re-checks the notice. */
const RETRY_CLICK_MS = 2_000;

/**
 * After a Host daemon restart, press a connection notice's Retry until the notice goes away. The workbench also
 * reconnects on its own backoff, so the notice can disappear between the visibility check and the click (SIGO-350).
 * An unbounded click would then wait for a button that never returns and consume the whole budget without
 * re-checking; bounding the click turns that into one failed attempt, after which the notice is found gone.
 * A workbench that never recovers still fails: the notice must reach zero within the budget.
 */
export async function retryUntilRecovered(
  notice: Locator,
  retry: Locator,
  verify?: () => Promise<void>,
): Promise<void> {
  await expect(async () => {
    if (await notice.isVisible()) await retry.click({ timeout: RETRY_CLICK_MS });
    await expect(notice).toHaveCount(0, { timeout: 10_000 });
    await verify?.();
  }).toPass({ timeout: 45_000 });
}

async function readEnvironments(site: AccountSite, owner: TestAccount) {
  const response = await site.service.fetch("/v1/account/environments", {
    headers: { Authorization: `Bearer ${owner.sessionToken}` },
  });
  const body = (await response.json()) as {
    environments: { id: string; publicKey: string; online: boolean }[];
  };
  return body.environments;
}

async function readAccountToken(site: AccountSite, owner: TestAccount) {
  const response = await site.service.fetch("/api/auth/token", {
    headers: { Authorization: `Bearer ${owner.sessionToken}` },
  });
  return ((await response.json()) as { token: string }).token;
}

export async function startLinkedEnvironment(
  options: LinkedEnvironmentOptions,
): Promise<LinkedEnvironment> {
  const { browser, root } = options;
  const site =
    options.account?.site ??
    (await startAccountSite({
      persistRoot: join(root, "service"),
      ...(options.github && { github: options.github }),
      ...(options.rejectStandbyRegistration && { rejectStandbyRegistration: true }),
    }));
  let stopHostDaemon: (() => Promise<void>) | undefined;
  try {
    const owner =
      options.account?.owner ??
      (await createTestAccount(await site.service.d1(), {
        name: options.accountName ?? "ada",
        ...(options.accountEmail && { email: options.accountEmail }),
      }));
    const existing = new Set((await readEnvironments(site, owner)).map(({ id }) => id));
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...options.env,
      HOME: root,
      SIGO_STATE_DIR: join(root, "state"),
      SIGO_SERVICE_ORIGIN: site.service.origin.origin,
      HC_SOCKET: options.coreSocket,
      SIGO_CORE_SOCKETS: JSON.stringify(options.coreSockets ?? []),
      SIGO_PORT: "0",
    };
    delete env.SIGO_RELAY_ORIGIN;

    const confirm = await browser.newPage();
    try {
      await signInAs(confirm, site.service, owner.sessionToken);
      const login = runLogin(env);
      await confirm.goto((await login.verification).href);
      await confirm.getByRole("button", { name: "Confirm sign-in" }).click();
      const linked = await login.exit;
      expect(linked.code, linked.output).toBe(0);
    } finally {
      await confirm.close();
    }

    let hostDaemon = runHostDaemon(env);
    stopHostDaemon = hostDaemon.stop;
    await hostDaemon.origin;
    let environment: { id: string; publicKey: string } | undefined;
    await expect(async () => {
      const added = (await readEnvironments(site, owner)).find(({ id }) => !existing.has(id));
      expect(added?.online).toBe(true);
      environment = added;
    }).toPass({ timeout: 20_000 });
    if (!environment) throw new Error("Missing environment.");
    const target: EnvironmentTarget = {
      relay: site.service.relayOrigin,
      webOrigin: site.service.webOrigin,
      environmentId: environment.id,
      pin: environment.publicKey,
      accountToken: await readAccountToken(site, owner),
      account: { service: site.service.origin, session: owner.sessionToken },
    };
    // Environment workbench URL for this computer: `/computers/<environmentId>?service=...` (ADR-0011).
    const remote = new URL(site.entry);
    remote.pathname = `/computers/${environment.id}`;

    return {
      site,
      owner,
      env,
      get hostDaemon() {
        return hostDaemon;
      },
      target,
      remoteHref: remote.href,
      async signIn(page) {
        await seedTerminalKeyboardCalibration(page, site.webOrigin);
        await signInAs(page, site.service, owner.sessionToken);
      },
      async signInLocal(page) {
        const origin = await hostDaemon.origin;
        await seedTerminalKeyboardCalibration(page, origin);
        await signInLocalOwner(page.context(), join(root, "state"), origin);
        return new URL(`/computers/${target.environmentId}`, origin).href;
      },
      async trust(device, label) {
        const response = await site.service.fetch(
          `/v1/account/environments/${target.environmentId}/grant`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${owner.sessionToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ key: device.key }),
          },
        );
        expect(response.status).toBe(200);
        const { grant } = (await response.json()) as { grant: string };
        const proof = await proveGrant(target, device);
        const reply = await environmentRequest(target, "/api/grant", {
          ...proof,
          grant,
          ...(label && { device: label }),
        });
        expect(reply.status).toBe(200);
        if (!reply.session) throw new Error("Missing access session.");
        return reply.session;
      },
      async confirmDevices(...pages) {
        // Sidebar appears only after the page is trusted via Account and reads the directory; wait for every page
        // to register as a device before listing so a later-registered page does not leave its "new device connected" notice on other pages.
        for (const page of pages)
          await expect(page.getByRole("complementary", { name: "Sidebar" })).toBeAttached({
            timeout: 15_000,
          });
        const listed = runDevices(env);
        expect(listed.code, listed.output).toBe(0);
        for (const [, id] of listed.output.matchAll(
          /^\s*([0-9a-f]{12})\s.*New device, unconfirmed$/gm,
        )) {
          if (!id) continue;
          const confirmed = await runDevicesAsync(env, "confirm", id);
          expect(confirmed.code, confirmed.output).toBe(0);
        }
        for (const page of pages)
          await expect(
            page.getByText("just connected to this computer through your account."),
          ).toHaveCount(0, {
            timeout: 15_000,
          });
      },
      async restartHostDaemon() {
        await hostDaemon.stop();
        hostDaemon = runHostDaemon(env);
        await hostDaemon.origin;
        // Relay's online state may still reflect the previous connection: wait until the Secure channel serves approval status.
        await expect(async () => {
          const reply = await environmentRequest(target, "/api/approval");
          expect(reply.status).toBe(200);
        }).toPass({ timeout: 20_000 });
      },
      async dispose() {
        await cleanUp(
          () => hostDaemon.stop(),
          () => (options.account ? undefined : site.dispose()),
        );
      },
    };
  } catch (error) {
    // Preserve the startup error while cleaning up any started Host daemon and Account site.
    await cleanUp(
      () => stopHostDaemon?.(),
      () => (options.account ? undefined : site.dispose()),
    ).catch(() => undefined);
    throw error;
  }
}
