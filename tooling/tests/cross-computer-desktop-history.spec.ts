import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type ElectronApplication, type Page } from "@playwright/test";

import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { routeGitHub, startAccountSite, type AccountSite } from "./account-fixture.ts";
import { installChannelGate, type ChannelGate } from "./channel-gate.ts";
import { captureScreen, cleanUp, evidenceDir, readProbe } from "./core-fixture.ts";
import {
  isolatedCore,
  probeScript,
  blockedAgent,
  space,
  writeSpaces,
  makeRepository,
  spaceRow,
} from "./cross-computer-fixture.ts";
import { runHostDaemon, runDevices, runDevicesAsync, runLogin } from "./host-daemon-fixture.ts";
import { kitten, kittyProbe, magentaArea, magentaPng } from "./kitty-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { captureWorkbench, classifyWorkbench } from "./space-switch-frames.ts";
import { referenceFrame } from "./space-switch-timing.ts";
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

  test("Cross-computer terminal open preserves first paint, history, retry and remote Peek", async ({
    page,
  }, info) => {
    test.skip(!hc, "需要隔离 core");
    test.setTimeout(150_000);
    const { local, localRoot, remote, service } = await twoComputers(page, {
      probes: true,
    });
    const channel = await installChannelGate(page);
    await openBrowser(page, localRoot, local.socket, service.origin);
    const title = page
      .getByRole("region", {
        name: "Tab bar",
      })
      .getByRole("tablist");
    const input = page
      .getByRole("region", {
        name: "alpha-agent terminal",
      })
      .locator("textarea");
    const row = page.locator('[data-slot="inbox-row"]').filter({
      hasText: "beta-agent",
    });
    await expect(row).toBeVisible({
      timeout: 30_000,
    });
    const localHref = page.url();
    const initialLength = await page.evaluate(() => history.length);
    await page
      .getByRole("button", {
        name: "Filter by computer",
      })
      .click();
    await page
      .getByRole("menuitemradio", {
        name: "vps-tokyo",
      })
      .click();
    const first = page.locator('[data-slot="inbox-row"]').first();
    const href = await first.getAttribute("href");
    if (!href) throw new Error("Inbox 行没有可分享的终端地址");
    const shareHref = new URL(href, localHref);
    shareHref.searchParams.set("service", service.origin.origin);
    const remotePath = shareHref.pathname.split("/terminals/")[0];
    const targetName = (await first.innerText()).includes("beta-side") ? "beta-side" : "beta-agent";
    const remoteInput = page
      .getByRole("region", {
        name: `${targetName} terminal`,
      })
      .locator("textarea");
    const socket = join(remote.root, targetName === "beta-side" ? "scene-side.sock" : "scene.sock");
    const localSocket = join(localRoot, "scene.sock");
    // Sample every compositor frame of the Cmd+J switch (SIGO-344): each frame is wholly the old Space or wholly the remote page with its first screen.
    const heading = await title.boundingBox();
    const area = await page.locator(".terminal-viewport:visible").first().boundingBox();
    if (!heading || !area) throw new Error("Missing source pane and title");
    const before = await referenceFrame(page);
    const gate = await holdRemoteLink(channel);
    await input.focus();
    const stop = await captureWorkbench(page);
    if (await page.evaluate(() => /Mac/.test(navigator.userAgent)))
      await page.keyboard.press("Meta+j");
    else await first.click();
    await gate.wait();
    await expect(title).toHaveAttribute("aria-label", "alpha tabs");
    await expect(page.getByText("Opening…").first()).toBeVisible();
    expect(page.url()).toBe(localHref);
    await page.keyboard.press("x");
    expect((await readProbe(localSocket)).keys).toBe("");
    expect((await readProbe(socket)).keys).toBe("");
    await gate.release();
    await expect(page).toHaveURL(
      (url) => url.pathname === remotePath && url.searchParams.get("space") === "sp-beta",
    );
    await expect(remoteInput).toBeFocused();
    const remoteHref = page.url();
    const final = await referenceFrame(page);
    const frames = await stop();
    const classify = classifyWorkbench(
      before,
      final,
      {
        标题: heading,
        色标: {
          ...area,
          width: Math.min(180, area.width),
          height: Math.min(110, area.height),
        },
      },
      [],
    );
    const samples = frames.map(({ png, time }, i) => {
      writeFileSync(info.outputPath(`jump-frame-${i}.png`), png);
      return {
        at: time * 1000,
        regions: classify(png),
      };
    });
    writeFileSync(info.outputPath("jump-frames.json"), JSON.stringify(samples, null, 2));
    expect(samples.some((sample) => sample.regions["色标"] === "目标")).toBe(true);
    for (const sample of samples) {
      expect(Object.values(sample.regions)).not.toContain("缺失");
      expect(sample.regions["色标"]).toBe(sample.regions["标题"]);
    }
    await page.keyboard.press("r");
    await expect.poll(async () => (await readProbe(socket)).keys).toBe("72");
    const count = initialLength + 1;
    expect(await page.evaluate(() => history.length)).toBe(count);
    await page.goBack();
    await expect(title).toHaveAttribute("aria-label", "alpha tabs");
    await expect(input).toBeFocused();

    // Once viewed, the remote terminal stays mounted in recents (ADR-0028): moving forward presents in place without waiting for the first screen, and keystrokes go straight to the remote PTY.
    await expect(page.locator("[data-scene-handoff]")).toHaveCount(0);
    await page.goForward();
    await expect(page).toHaveURL(remoteHref);
    await expect(page.getByText("Opening…")).toHaveCount(0);
    await expect(remoteInput).toBeFocused();
    await remoteInput.press("e");
    await expect.poll(async () => (await readProbe(socket)).keys).toBe("7265");
    await page.goBack();
    await expect(page).toHaveURL(localHref);
    await expect(title).toHaveAttribute("aria-label", "alpha tabs");
    await expect(input).toBeFocused();
    await input.press("a");
    await expect.poll(async () => (await readProbe(localSocket)).keys).toBe("61");
    expect((await readProbe(socket)).keys).toBe("7265");
    const remoteStatus = page
      .locator('[data-slot="computer-spaces"]')
      .filter({
        hasText: "beta",
      })
      .locator('[data-slot="status-dot"]')
      .first();
    await hostDaemon?.stop();
    // The retained remote scene can still open until the browser sees the disconnect.
    await expect(remoteStatus).toHaveAttribute("title", "Offline", {
      timeout: 45_000,
    });
    await page.goForward();
    const failure = page.getByRole("alert").filter({
      hasText: "Retry",
    });
    await expect(failure).toBeVisible({
      timeout: 20_000,
    });
    await expect(page).toHaveURL(localHref);
    await expect(title).toHaveAttribute("aria-label", "alpha tabs");
    await expect(input).toBeFocused();
    expect(await page.evaluate(() => history.length)).toBe(count);
    hostDaemon = runHostDaemon(remote.env);
    await hostDaemon.origin;
    await expect(remoteStatus).toHaveAttribute("title", "Online", {
      timeout: 45_000,
    });
    await failure
      .getByRole("button", {
        name: "Retry",
      })
      .click();
    await expect(page).toHaveURL(remoteHref, {
      timeout: 20_000,
    });
    await expect(remoteInput).toBeFocused();
    expect(await page.evaluate(() => history.length)).toBe(count);
    const direct = await page.context().newPage();
    try {
      // Open the remote terminal URL directly: only "Opening..." appears before the data channel opens, with no terminal input available.
      const directGate = await installChannelGate(direct, ["link"]);
      await direct.goto(shareHref.href);
      await expect
        .poll(directGate.link.held, {
          timeout: 20_000,
        })
        .toBeGreaterThan(0);
      await expect(direct.getByText("Opening…").first()).toBeVisible();
      await expect(direct.locator(".terminal-viewport textarea:enabled:visible")).toHaveCount(0);
      await directGate.link.release();
      await expect(direct).toHaveURL(remoteHref);
      const ready = direct
        .getByRole("region", {
          name: `${targetName} terminal`,
        })
        .locator("textarea");
      await expect(ready).toBeFocused({
        timeout: 20_000,
      });
      await ready.press("d");
      await expect.poll(async () => (await readProbe(socket)).keys).toBe("726564");
      expect((await readProbe(localSocket)).keys).toBe("61");
      const peekSocket = join(remote.root, "route-peek.sock");
      const address = remote.core.run(
        "remote-peek-probe",
        remote.repo,
        "python3",
        "-u",
        probeScript,
        peekSocket,
      );
      await expect.poll(() => existsSync(peekSocket)).toBe(true);
      const initialProbe = await readProbe(peekSocket);
      const peekHref = new URL(shareHref);
      peekHref.pathname = peekHref.pathname.replace(/[^/]+$/, address);
      await direct.goto(peekHref.href);
      await expect
        .poll(directGate.link.held, {
          timeout: 20_000,
        })
        .toBeGreaterThan(0);
      await directGate.link.release();
      const peek = direct.getByRole("dialog", {
        name: "remote-peek-probe peek",
      });
      await expect(peek.getByText("Observing · type to take control")).toBeVisible({
        timeout: 20_000,
      });
      await expect(direct).toHaveURL(
        (url) =>
          url.pathname === remotePath && url.searchParams.get("service") === service.origin.origin,
      );
      await expect(peek.locator("textarea")).toBeFocused();
      expect((await readProbe(peekSocket)).grid).toEqual(initialProbe.grid);
      expect((await readProbe(peekSocket)).keys).toBe("");
      await direct.keyboard.press("p");
      await expect.poll(async () => (await readProbe(peekSocket)).keys).toBe("70");
      expect((await readProbe(localSocket)).keys).toBe("61");
    } finally {
      await direct.close();
    }
    // Open the same unpinned remote terminal from the local workbench. Dismissing it restores
    // focus inside the destination Computer, where the source terminal is no longer visible.
    await page.goBack();
    await expect(page).toHaveURL(localHref);
    await page
      .getByRole("button", {
        name: "Jump to terminal or Space",
      })
      .click();
    const palette = page.getByRole("dialog", {
      name: "Command palette",
    });
    await palette.getByPlaceholder("Search or run a command").fill("remote-peek-probe");
    await palette
      .getByRole("option", {
        name: /^remote-peek-probe/,
      })
      .click();
    const peek = page.getByRole("dialog", {
      name: "remote-peek-probe peek",
    });
    await expect(peek.locator("textarea")).toBeFocused();
    await expect(page).toHaveURL(remoteHref);
    await page.keyboard.press("Escape");
    await expect(peek).toHaveCount(0);
    await expect(
      page.locator(
        '[data-scene-role="active"] .terminal-viewport :focus, [data-scene-role="active"] .terminal-viewport:focus',
      ),
    ).toHaveCount(1);
  });
  for (const entry of ["Inbox", "Spaces"]) {
    test(`跨电脑目标的晚到第一屏不能覆盖后选的 Inbox（从 ${entry} 发起）；断线可重试，撤权撤下已呈现的窗格`, async ({
      page,
    }) => {
      test.skip(!hc, "需要隔离 core");
      test.setTimeout(120_000);
      const { local, localRoot, remote, service } = await twoComputers(page, {
        probes: true,
      });
      const channel = await installChannelGate(page);
      await openBrowser(page, localRoot, local.socket, service.origin);
      const row = (title: string) =>
        page.locator('[data-slot="inbox-row"]').filter({
          hasText: title,
        });
      const breadcrumb = page
        .getByRole("region", {
          name: "Tab bar",
        })
        .getByRole("tablist");
      await expect(row("beta-agent")).toBeVisible({
        timeout: 30_000,
      });
      const input = page
        .getByRole("textbox", {
          name: "Terminal input",
        })
        .first();
      await expect(breadcrumb).toHaveAttribute("aria-label", "alpha tabs");
      const spaces = page.locator('[data-slot="sidebar-spaces"]');
      await expect(row("alpha-agent")).toHaveAttribute("aria-current", "true");
      const remoteEntry = entry === "Inbox" ? row("beta-agent") : spaceRow(spaces, "beta");
      const gate = await holdRemoteLink(channel);
      await remoteEntry.click();
      await gate.wait();
      await expect(
        page.getByRole("status").filter({
          hasText: /^Opening…$/,
        }),
      ).toBeVisible();
      await expect(spaceRow(spaces, "alpha")).toHaveAttribute("aria-pressed", "true");
      await expect(row("alpha-agent")).toHaveAttribute("aria-current", "true");
      await expect(row("beta-agent")).not.toHaveAttribute("aria-current");
      await row("alpha-agent").click();
      await gate.release();
      await expect(breadcrumb).toHaveAttribute("aria-label", "alpha tabs");
      await expect(input).toBeFocused();
      await input.press("a");
      await expect
        .poll(async () => (await readProbe(join(localRoot, "scene.sock"))).keys)
        .toBe("61");
      expect((await readProbe(join(remote.root, "scene.sock"))).keys).toBe("");
      await hostDaemon?.stop();
      await row("beta-agent").click();
      const failure = page.getByRole("alert").filter({
        hasText: "Retry",
      });
      await expect(failure).toBeVisible({
        timeout: 20_000,
      });
      await expect(breadcrumb).toHaveAttribute("aria-label", "alpha tabs");
      await expect(row("alpha-agent")).toHaveAttribute("aria-current", "true");
      await expect(input).toBeFocused();
      const remoteDot = page
        .locator('[data-slot="computer-spaces"]')
        .filter({
          hasText: "beta",
        })
        .locator('[data-slot="status-dot"]')
        .first();
      await expect(remoteDot).toHaveAttribute("title", "Offline", {
        timeout: 45_000,
      });
      hostDaemon = runHostDaemon(remote.env);
      await hostDaemon.origin;
      await expect(remoteDot).toHaveAttribute("title", "Online", {
        timeout: 45_000,
      });
      const selectionFrames = await page.evaluateHandle(() => {
        const frames = new Set<string>();
        let frame: number;
        function sample() {
          const space = document.querySelector('[data-slot="space-row"][aria-pressed="true"]');
          const agent = document.querySelector(
            '[data-slot="inbox-row"][aria-current] [data-slot="inbox-title"]',
          );
          frames.add(`${space?.getAttribute("data-space-id")}/${agent?.textContent}`);
          frame = requestAnimationFrame(sample);
        }
        sample();
        return () => {
          cancelAnimationFrame(frame);
          return [...frames];
        };
      });
      await failure
        .getByRole("button", {
          name: "Retry",
        })
        .click();
      await expect(breadcrumb).toHaveAttribute("aria-label", "beta tabs", {
        timeout: 20_000,
      });
      await expect(spaceRow(spaces, "beta")).toHaveAttribute("aria-pressed", "true");
      await expect(row("beta-agent")).toHaveAttribute("aria-current", "true");
      await expect(row("alpha-agent")).not.toHaveAttribute("aria-current");
      await page.evaluate(() => new Promise<number>(requestAnimationFrame));
      expect(await selectionFrames.evaluate((finish) => finish())).toEqual([
        "sp-alpha/alpha-agent",
        "sp-beta/beta-agent",
      ]);
      await selectionFrames.dispose();
      const id = /^\s*([0-9a-f]{12})\s/m.exec(runDevices(remote.env).output)?.[1];
      if (!id) throw new Error("隔离目标没有登记测试浏览器");
      expect((await runDevicesAsync(remote.env, "revoke", id)).code).toBe(0);
      await expect(
        page.getByRole("region", {
          name: "Terminal screen",
        }),
      ).toHaveCount(0, {
        timeout: 20_000,
      });
      await expect(page.locator("[data-scene-handoff]")).toHaveCount(0);
    });
  }
  test("另一台电脑经中继：持有的终端 kitty 查询恰好应答一次、窗口像素来自格子 FACTS，kitten icat 画出图片 (SIGO-353)", async ({
    page,
  }) => {
    test.skip(!hc, "需要隔离 core");
    test.setTimeout(120_000);
    const { local, localRoot, remote, service } = await twoComputers(page, {
      shell: true,
    });
    const screen = await captureScreen(page);
    await openBrowser(page, localRoot, local.socket, service.origin);
    for (const [, id] of runDevices(remote.env).output.matchAll(
      /^\s*([0-9a-f]{12})\s.*New device, unconfirmed$/gm,
    ))
      if (id) expect((await runDevicesAsync(remote.env, "confirm", id)).code).toBe(0);
    const beta = spaceRow(page.locator('[data-slot="sidebar-spaces"]'), "beta");
    await expect(beta).toBeVisible({
      timeout: 30_000,
    });
    await beta.click();
    const title = page
      .getByRole("region", {
        name: "Tab bar",
      })
      .getByRole("tablist");
    await expect(title).toHaveAttribute("aria-label", "beta tabs", {
      timeout: 20_000,
    });
    // The beta shell's own pane (the stage keeps other computers' panes mounted off screen).
    const shell = page.locator('[data-slot="pane-card"]').filter({
      hasText: "beta-shell",
    });
    const text = () => screen(shell.locator(".terminal-viewport canvas:visible"));
    await expect
      .poll(text, {
        timeout: 20_000,
      })
      .toContain("$");
    const type = async (command: string) => {
      await shell
        .getByRole("region", {
          name: "Terminal screen",
        })
        .click();
      await page.keyboard.type(command);
      await page.keyboard.press("Enter");
    };

    // The first key takes control of the remote shell over Relay; the probe's kitty query is answered once by this browser's VT,
    // and the remote core answers CSI 14 t from the cell pixels this browser reported.
    await type(`python3 -u ${kittyProbe} 1.5; stty size`);
    await expect
      .poll(text, {
        timeout: 20_000,
      })
      .toMatch(/kitty-answers=\d+ window=\S+\s*\n\s*\d+ \d+/);
    const probed = /kitty-answers=(\d+) window=(\d+)x(\d+)\s*\n\s*(\d+) (\d+)/.exec(await text());
    const [, answers, width, height, rows, cols] = probed ?? [];
    expect(answers, await text()).toBe("1");
    expect(Number(width)).toBeGreaterThan(0);
    expect(Number(height)).toBeGreaterThan(0);
    test.skip(!kitten, "kitty 的 kitten 不在：只验证了查询应答与像素尺寸");
    const image = join(remote.root, "magenta.png");
    writeFileSync(image, magentaPng(96));
    const size = `--use-window-size ${cols},${rows},${width},${height}`;
    await type(`${kitten} icat ${size} --detect-support; echo detect=$?`);
    await expect
      .poll(text, {
        timeout: 20_000,
      })
      .toMatch(/detect=\d/);
    expect(await text()).toContain("detect=0");
    await type(`clear; ${kitten} icat ${size} --align left ${image}; echo AFTER`);
    await expect
      .poll(text, {
        timeout: 20_000,
      })
      .toContain("AFTER");
    await expect
      .poll(() => magentaArea(page), {
        timeout: 20_000,
      })
      .toBeDefined();
    await page.screenshot({
      path: join(evidenceDir("SIGO-353"), "kitten-icat-relay.png"),
    });
  });
});
