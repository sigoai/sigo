import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type ElectronApplication, type Page } from "@playwright/test";

import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { routeGitHub, startAccountSite, type AccountSite } from "./account-fixture.ts";
import { installChannelGate, type ChannelGate } from "./channel-gate.ts";
import { cleanUp, readProbe } from "./core-fixture.ts";
import {
  isolatedCore,
  probeScript,
  blockedAgent,
  space,
  writeSpaces,
  makeRepository,
} from "./cross-computer-fixture.ts";
import { runHostDaemon, runDevices, runDevicesAsync, runLogin } from "./host-daemon-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

const hc = process.env.SIGO_TEST_HC;

test.describe("桌面汇总账号下的电脑", () => {
  let site: AccountSite | undefined;
  let root: string | undefined;
  let app: ElectronApplication | undefined;
  let hostDaemon: ReturnType<typeof runHostDaemon> | undefined;
  let browserLocal: LocalEnvironment | undefined;
  const cores: ReturnType<typeof isolatedCore>[] = [];
  test.afterEach(async () => {
    // Attempt every stop and preserve the state directory if any exit cannot be confirmed (SIGO-381).
    await cleanUp(
      () => app?.close(),
      () => browserLocal?.dispose(),
      () => hostDaemon?.stop(),
      () => site?.dispose(),
      ...cores.splice(0).map((core) => () => core.stop()),
    );
    if (root)
      rmSync(root, {
        recursive: true,
        force: true,
      });
    app = undefined;
    browserLocal = undefined;
    hostDaemon = undefined;
    site = undefined;
    root = undefined;
  });

  /**
   * Two computers linked to the same GitHub Account: local (desktop) core with an agent needing you in Space "alpha";
   * another computer with a separate state dir and core, repo beta in Space "beta" with an agent, running Host daemon after `sigo login` to the same Account.
   * When `approval` is set, that computer turns on "Require approval for new devices" first.
   */
  async function twoComputers(
    page: Page,
    options: {
      approval?: boolean;
      probes?: boolean;
      tabHistory?: boolean;
      shell?: boolean;
    } = {},
  ) {
    root = realpathSync(mkdtempSync("/tmp/sigo-cross-desktop-"));
    const evidence = process.env.SIGO_EVIDENCE_DIR ?? root;
    const localRoot = join(root, "local");
    mkdirSync(join(localRoot, "herdr-core"), {
      recursive: true,
      mode: 0o700,
    });
    const local = isolatedCore(
      join(localRoot, "core"),
      join(localRoot, "herdr-core", "default.sock"),
    );
    cores.push(local);
    local.start();
    const agent = (base: string, index: number) =>
      options.probes
        ? [
            "/bin/sh",
            "-c",
            "printf '\\033]7501;state=blocked:kind=question\\033\\\\'; exec python3 -u \"$@\"",
            "probe",
            probeScript,
            join(base, index % 2 === 0 ? "scene.sock" : "scene-side.sock"),
            "scene",
            String(index),
          ]
        : blockedAgent();
    const alphaAgent = local.run("alpha-agent", localRoot, ...agent(localRoot, 0));
    const side = options.probes
      ? local.run("alpha-side", localRoot, ...agent(localRoot, 1))
      : undefined;
    const alpha = space("sp-alpha", "alpha", alphaAgent, side);
    if (options.tabHistory && side) {
      alpha.tabs.push({
        ...space("alpha-second", "alpha", side).tabs[0]!,
        name: "第二标签",
      });
    }
    await writeSpaces(local.socket, [
      alpha,
      ...(options.tabHistory ? [space("sp-other", "other", alphaAgent)] : []),
    ]);
    const remoteRoot = join(root, "remote");
    const remoteCore = isolatedCore(
      join(remoteRoot, "core"),
      join(remoteRoot, "core", "core.sock"),
    );
    cores.push(remoteCore);
    const repo = makeRepository(remoteCore, join(remoteRoot, "core"), "beta");
    remoteCore.start();
    const betaAgent = remoteCore.run("beta-agent", repo, ...agent(remoteRoot, 4));
    await writeSpaces(remoteCore.socket, [
      space(
        "sp-beta",
        "beta",
        // `shell`: Space beta holds one plain shell instead of the agent (SIGO-353 types programs into it).
        options.shell ? remoteCore.run("beta-shell", repo, "env", "PS1=$ ", "/bin/sh") : betaAgent,
        options.probes ? remoteCore.run("beta-side", repo, ...agent(remoteRoot, 5)) : undefined,
      ),
    ]);
    const github = fakeGitHub();
    site = await startAccountSite({
      github,
    });
    const { service } = site;
    await routeGitHub(page, github);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: remoteRoot,
      SIGO_STATE_DIR: join(remoteRoot, "state"),
      SIGO_SERVICE_ORIGIN: service.origin.origin,
      HC_SOCKET: remoteCore.socket,
      SIGO_CORE_SOCKETS: "[]",
      SIGO_PORT: "0",
    };
    delete env.SIGO_RELAY_ORIGIN;
    const login = runLogin(env);
    await page.goto((await login.verification).href);
    await page
      .getByRole("button", {
        name: "Continue with GitHub",
      })
      .click();
    await page
      .getByRole("button", {
        name: "Confirm sign-in",
      })
      .click();
    const linked = await login.exit;
    expect(linked.code, linked.output).toBe(0);
    // Both computers run on the same test host with the same hostname: rename the remote one in the Account so group headers and filters distinguish them.
    await (
      await site.service.d1()
    )
      .prepare("UPDATE environment_links SET name = 'vps-tokyo'")
      .run();
    if (options.approval) expect(runDevices(env, "approval", "on").code).toBe(0);
    hostDaemon = runHostDaemon(env);
    await hostDaemon.origin;
    return {
      localRoot,
      local,
      remote: {
        core: remoteCore,
        root: remoteRoot,
        repo,
        env,
      },
      service,
      github,
      evidence,
    };
  }
  async function openBrowser(page: Page, localRoot: string, coreSocket: string, service: URL) {
    browserLocal = await startLocalEnvironment({
      root: localRoot,
      coreSocket,
      env: {
        SIGO_SERVICE_ORIGIN: service.origin,
      },
    });
    await browserLocal.signIn(page);
    const url = new URL(browserLocal.href);
    url.searchParams.set("service", service.origin);
    await page.goto(url.href);
    await page
      .getByRole("link", {
        name: /Account and devices/,
      })
      .click();
    await page
      .getByRole("button", {
        name: "Continue with GitHub",
      })
      .click();
    await expect(
      page.getByRole("heading", {
        name: "Account and devices",
      }),
    ).toBeVisible({
      timeout: 20_000,
    });
    await page.goto(url.href);
  }

  /**
   * Hold the remote computer's data channel (relay tunnel material) until the page actually opens it.
   * Once released, frames arrive over the real Relay from the isolated PTY.
   * A remote computer's workbench area mounts on first open (ADR-0028 persistent mount), so the first click always waits for the first screen.
   */
  async function holdRemoteLink(gate: ChannelGate) {
    await gate.link.hold();
    return {
      wait: () => expect.poll(gate.link.held).toBeGreaterThan(0),
      release: () => gate.link.release(),
    };
  }

  /** Status of one terminal in the remote computer mount policy (test-build hook `sigoRemoteMounts`). */
  function remoteMounts(page: Page, environmentId: string, address: string) {
    return page.evaluate(
      ({ environmentId, address }) => {
        const hooks = Reflect.get(window, "sigoRemoteMounts") as
          | Record<
              string,
              () => {
                mounted: string[];
                ready: string[];
              }
            >
          | undefined;
        const state = hooks?.[environmentId]?.();
        const has = (keys: string[] | undefined) =>
          !!keys?.some((key) => key.endsWith("\u0000" + address));
        return {
          mounted: has(state?.mounted),
          ready: has(state?.ready),
        };
      },
      {
        environmentId,
        address,
      },
    );
  }

  test("revocation releases a retained remote screen and blocks the old terminal link", async ({
    page,
  }) => {
    test.skip(!hc, "需要隔离 core");
    test.setTimeout(90_000);
    const { local, localRoot, remote, service } = await twoComputers(page, {
      probes: true,
    });
    await openBrowser(page, localRoot, local.socket, service.origin);
    const target = page.locator('[data-slot="inbox-row"]').filter({
      hasText: "beta-agent",
    });
    const source = page.locator('[data-slot="inbox-row"]').filter({
      hasText: "alpha-agent",
    });
    const title = page
      .getByRole("region", {
        name: "Tab bar",
      })
      .getByRole("tablist");
    await expect(target).toBeVisible({
      timeout: 30000,
    });
    const href = await target.getAttribute("href");
    const [, environmentId, , address] =
      /\/computers\/([^/]+)\/terminals\/([^/]+)\/([^/?]+)/.exec(href ?? "") ?? [];
    if (!href || !environmentId || !address) throw new Error("Missing remote terminal link.");
    const mounts = () => remoteMounts(page, environmentId, address);
    const remoteSocket = join(remote.root, "scene.sock");
    // Open once: remote takes control at this pane's size.
    await target.click();
    await expect(title).toHaveAttribute("aria-label", "beta tabs");
    await expect.poll(mounts).toEqual({
      mounted: true,
      ready: true,
    });
    await source.click();
    await expect(title).toHaveAttribute("aria-label", "alpha tabs");
    // After returning to local, it stays in recents with its data stream mounted (ADR-0028 mount policy), so clicking again presents in place.
    await page.waitForTimeout(1000);
    expect(await mounts()).toEqual({
      mounted: true,
      ready: true,
    });
    await target.click();
    await expect(title).toHaveAttribute("aria-label", "beta tabs");
    await expect(page.getByText("Opening…")).toHaveCount(0);
    await source.click();
    await expect(title).toHaveAttribute("aria-label", "alpha tabs");
    const taken = await readProbe(remoteSocket);
    const id = /^\s*([0-9a-f]{12})\s/m.exec(runDevices(remote.env).output)?.[1];
    if (!id) throw new Error("隔离目标没有登记测试浏览器");
    expect((await runDevicesAsync(remote.env, "revoke", id)).code).toBe(0);
    // Revocation immediately closes this computer's data channel, invalidating its background-mounted first screen.
    await expect
      .poll(mounts, {
        timeout: 20_000,
      })
      .toMatchObject({
        ready: false,
      });
    await expect(target).toHaveCount(0);
    await expect(title).toHaveAttribute("aria-label", "alpha tabs");
    await expect(
      page
        .getByRole("textbox", {
          name: "Terminal input",
        })
        .first(),
    ).toBeFocused();
    await page.keyboard.press("a");
    await expect.poll(async () => (await readProbe(join(localRoot, "scene.sock"))).keys).toBe("61");
    const oldLink = await page.context().newPage();
    try {
      await oldLink.goto(new URL(href, page.url()).href);
      await expect(oldLink.getByText("revoked on this computer")).toBeVisible({
        timeout: 20_000,
      });
      await expect(oldLink.locator(".terminal-viewport canvas")).toHaveCount(0);
    } finally {
      await oldLink.close();
    }
    // After revocation, the remote PTY received no input and was not resized by this browser. Resetting to default 200x120
    // on stream disconnect is core-side behavior (see take-in-channel.spec), not a client resize.
    const after = await readProbe(remoteSocket);
    expect(taken.keys).toBe("");
    expect(after.keys).toBe("");
    expect(after.pid).toBe(taken.pid);
    const before = taken.winchGrids ?? [];
    const since = after.winchGrids ?? [];
    expect(since.slice(0, before.length)).toEqual(before);
    expect(since.slice(before.length).filter((grid) => grid !== "200x120")).toEqual([]);
  });
  test("等远程第一屏时撤权，迟到的第一屏不再呈现", async ({ page }) => {
    test.skip(!hc, "需要隔离 core");
    test.setTimeout(60_000);
    const { local, localRoot, remote, service } = await twoComputers(page, {
      probes: true,
    });
    const channel = await installChannelGate(page);
    await openBrowser(page, localRoot, local.socket, service.origin);
    const target = page.locator('[data-slot="inbox-row"]').filter({
      hasText: "beta-agent",
    });
    await expect(target).toBeVisible({
      timeout: 30_000,
    });
    const gate = await holdRemoteLink(channel);
    await target.click();
    await gate.wait();
    const id = /^\s*([0-9a-f]{12})\s/m.exec(runDevices(remote.env).output)?.[1];
    if (!id) throw new Error("隔离目标没有登记测试浏览器");
    expect((await runDevicesAsync(remote.env, "revoke", id)).code).toBe(0);
    await gate.release();
    await expect(
      page.getByRole("alert").filter({
        hasText: "Retry",
      }),
    ).toBeVisible({
      timeout: 20_000,
    });
    await expect(
      page.getByRole("tablist", {
        name: "alpha tabs",
      }),
    ).toBeVisible();
    await expect(
      page
        .getByRole("textbox", {
          name: "Terminal input",
        })
        .first(),
    ).toBeFocused();
    expect((await readProbe(join(remote.root, "scene.sock"))).keys).toBe("");
  });
  for (const cancel of [false, true]) {
    test(
      cancel
        ? "等远程第一屏时点回原窗格取消，原窗格恢复真实输入"
        : "远程第一屏晚于下一次 Inbox 选择时，按键只进后选的终端",
      async ({ page }) => {
        test.skip(!hc, "需要隔离 core");
        test.setTimeout(90_000);
        const { local, localRoot, remote, service } = await twoComputers(page, {
          probes: true,
        });
        const channel = await installChannelGate(page);
        await openBrowser(page, localRoot, local.socket, service.origin);
        const row = (name: string) =>
          page.locator('[data-slot="inbox-row"]').filter({
            hasText: name,
          });
        const title = page
          .getByRole("region", {
            name: "Tab bar",
          })
          .getByRole("tablist");
        await expect(row("beta-agent")).toBeVisible({
          timeout: 30_000,
        });
        const front = page.locator('[data-scene-role="active"] .terminal-viewport canvas').first();
        const source = await front.elementHandle();
        const remoteKeys = async () => (await readProbe(join(remote.root, "scene.sock"))).keys;
        // Hold the remote "first screen complete" notice: take-control and resize have already gone to remote over the data channel while the main area waits.
        await channel.ready.hold();
        await row("beta-agent").click();
        await expect.poll(channel.ready.held).toBeGreaterThan(0);
        await expect(title).toHaveAttribute("aria-label", "alpha tabs");
        expect(
          await source.evaluate((canvas) => canvas.isConnected && canvas.clientWidth > 0),
        ).toBe(true);
        await page.keyboard.press("q");
        expect(await remoteKeys()).toBe("");
        expect((await readProbe(join(localRoot, "scene.sock"))).keys).toBe("");
        await row(cancel ? "alpha-agent" : "alpha-side").click();
        await channel.ready.release();
        await expect(title).toHaveAttribute("aria-label", "alpha tabs");
        await expect(page.locator("[data-scene-handoff]")).toHaveCount(0);
        const inputs = page.getByRole("textbox", {
          name: "Terminal input",
        });
        await expect(cancel ? inputs.first() : inputs.last()).toBeFocused();
        await page.keyboard.press("a");
        const targetProbe = join(localRoot, cancel ? "scene.sock" : "scene-side.sock");
        await expect.poll(async () => (await readProbe(targetProbe)).keys).toBe("61");
        expect(await remoteKeys()).toBe("");
      },
    );
  }
  test("等远程第一屏时中继断线，原场景保留焦点并丢弃等待期间的按键", async ({ page }) => {
    test.skip(!hc, "需要隔离 core");
    test.setTimeout(90_000);
    const { local, localRoot, remote, service } = await twoComputers(page, {
      probes: true,
    });
    const channel = await installChannelGate(page);
    await openBrowser(page, localRoot, local.socket, service.origin);
    const target = page.locator('[data-slot="inbox-row"]').filter({
      hasText: "beta-agent",
    });
    await expect(target).toBeVisible({
      timeout: 30000,
    });
    const source = page.locator('[data-scene-role="active"] textarea').first();
    await source.press("s");
    const keys = async (root: string) => (await readProbe(join(root, "scene.sock"))).keys;
    await expect.poll(() => keys(localRoot)).toBe("73");
    const url = page.url();
    const length = await page.evaluate(() => history.length);
    const gate = await holdRemoteLink(channel);
    await target.click();
    await gate.wait();
    await page.keyboard.press("q");
    expect(await keys(remote.root)).toBe("");
    await hostDaemon?.stop();
    await expect(
      page.getByRole("alert").filter({
        hasText: "Retry",
      }),
    ).toBeVisible({
      timeout: 20_000,
    });
    await gate.release();
    await expect(
      page.getByRole("tablist", {
        name: "alpha tabs",
      }),
    ).toBeVisible();
    await expect(source).toBeFocused();
    await expect(page).toHaveURL(url);
    expect(await page.evaluate(() => history.length)).toBe(length);
    await page.keyboard.press("a");
    await expect.poll(() => keys(localRoot)).toBe("7361");
    expect(await keys(remote.root)).toBe("");
    await page
      .getByRole("link", {
        name: "Settings",
        exact: true,
      })
      .click();
    await page
      .getByRole("button", {
        name: "Close settings",
      })
      .click();
    await expect(
      page.getByRole("alert").filter({
        hasText: "Retry",
      }),
    ).toBeVisible();
    await expect(page).toHaveURL(url);
  });
});
