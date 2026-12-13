import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { installChannelGate } from "./channel-gate.ts";
import { captureScreen, evidenceDir, readProbe } from "./core-fixture.ts";
import { createDesktopComputersFixture, probeScript, spaceRow } from "./cross-computer-fixture.ts";
import { runDevices, runDevicesAsync } from "./host-daemon-fixture.ts";
import { kitten, kittyProbe, magentaArea, magentaPng } from "./kitty-fixture.ts";
import { captureWorkbench, classifyWorkbench } from "./space-switch-frames.ts";
import { referenceFrame } from "./space-switch-timing.ts";

const hc = process.env.SIGO_TEST_HC;
const fixture = createDesktopComputersFixture();

test.describe("桌面汇总账号下的电脑", () => {
  test.afterEach(() => fixture.cleanup());

  test("Cross-computer terminal open preserves first paint, history, retry and remote Peek", async ({
    page,
  }, info) => {
    test.skip(!hc, "需要隔离 core");
    test.setTimeout(150_000);
    const { local, localRoot, remote, service } = await fixture.twoComputers(page, {
      probes: true,
    });
    const channel = await installChannelGate(page);
    await fixture.openBrowser(page, localRoot, local.socket, service.origin);
    const title = page.getByRole("region", { name: "Tab bar" }).getByRole("tablist");
    const input = page.getByRole("region", { name: "alpha-agent terminal" }).locator("textarea");
    const row = page.locator('[data-slot="inbox-row"]').filter({ hasText: "beta-agent" });
    await expect(row).toBeVisible({ timeout: 30_000 });
    const localHref = page.url();
    const initialLength = await page.evaluate(() => history.length);
    await page.getByRole("button", { name: "Filter by computer" }).click();
    await page.getByRole("menuitemradio", { name: "vps-tokyo" }).click();
    const first = page.locator('[data-slot="inbox-row"]').first();
    const href = await first.getAttribute("href");
    if (!href) throw new Error("Inbox 行没有可分享的终端地址");
    const shareHref = new URL(href, localHref);
    shareHref.searchParams.set("service", service.origin.origin);
    const remotePath = shareHref.pathname.split("/terminals/")[0];
    const targetName = (await first.innerText()).includes("beta-side") ? "beta-side" : "beta-agent";
    const remoteInput = page
      .getByRole("region", { name: `${targetName} terminal` })
      .locator("textarea");
    const socket = join(remote.root, targetName === "beta-side" ? "scene-side.sock" : "scene.sock");
    const localSocket = join(localRoot, "scene.sock");
    // Sample every compositor frame of the Cmd+J switch (SIGO-344): each frame is wholly the old Space or wholly the remote page with its first screen.
    const heading = await title.boundingBox();
    const area = await page.locator(".terminal-viewport:visible").first().boundingBox();
    if (!heading || !area) throw new Error("Missing source pane and title");
    const before = await referenceFrame(page);
    const gate = await fixture.holdRemoteLink(channel);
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
        色标: { ...area, width: Math.min(180, area.width), height: Math.min(110, area.height) },
      },
      [],
    );
    const samples = frames.map(({ png, time }, i) => {
      writeFileSync(info.outputPath(`jump-frame-${i}.png`), png);
      return { at: time * 1000, regions: classify(png) };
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
      .filter({ hasText: "beta" })
      .locator('[data-slot="status-dot"]')
      .first();
    await fixture.stopHostDaemon();
    // The retained remote scene can still open until the browser sees the disconnect.
    await expect(remoteStatus).toHaveAttribute("title", "Offline", { timeout: 45_000 });
    await page.goForward();
    const failure = page.getByRole("alert").filter({ hasText: "Retry" });
    await expect(failure).toBeVisible({ timeout: 20_000 });
    await expect(page).toHaveURL(localHref);
    await expect(title).toHaveAttribute("aria-label", "alpha tabs");
    await expect(input).toBeFocused();
    expect(await page.evaluate(() => history.length)).toBe(count);
    await fixture.restartHostDaemon(remote.env);
    await expect(remoteStatus).toHaveAttribute("title", "Online", { timeout: 45_000 });
    await failure.getByRole("button", { name: "Retry" }).click();
    await expect(page).toHaveURL(remoteHref, { timeout: 20_000 });
    await expect(remoteInput).toBeFocused();
    expect(await page.evaluate(() => history.length)).toBe(count);
    const direct = await page.context().newPage();
    try {
      // Open the remote terminal URL directly: only "Opening..." appears before the data channel opens, with no terminal input available.
      const directGate = await installChannelGate(direct, ["link"]);
      await direct.goto(shareHref.href);
      await expect.poll(directGate.link.held, { timeout: 20_000 }).toBeGreaterThan(0);
      await expect(direct.getByText("Opening…").first()).toBeVisible();
      await expect(direct.locator(".terminal-viewport textarea:enabled:visible")).toHaveCount(0);
      await directGate.link.release();
      await expect(direct).toHaveURL(remoteHref);
      const ready = direct
        .getByRole("region", { name: `${targetName} terminal` })
        .locator("textarea");
      await expect(ready).toBeFocused({ timeout: 20_000 });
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
      await expect.poll(directGate.link.held, { timeout: 20_000 }).toBeGreaterThan(0);
      await directGate.link.release();
      const peek = direct.getByRole("dialog", { name: "remote-peek-probe peek" });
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
    await page.getByRole("button", { name: "Jump to terminal or Space" }).click();
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await palette.getByPlaceholder("Search or run a command").fill("remote-peek-probe");
    await palette.getByRole("option", { name: /^remote-peek-probe/ }).click();
    const peek = page.getByRole("dialog", { name: "remote-peek-probe peek" });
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
      const { local, localRoot, remote, service } = await fixture.twoComputers(page, {
        probes: true,
      });
      const channel = await installChannelGate(page);
      await fixture.openBrowser(page, localRoot, local.socket, service.origin);
      const row = (title: string) =>
        page.locator('[data-slot="inbox-row"]').filter({ hasText: title });
      const breadcrumb = page.getByRole("region", { name: "Tab bar" }).getByRole("tablist");
      await expect(row("beta-agent")).toBeVisible({ timeout: 30_000 });
      const input = page.getByRole("textbox", { name: "Terminal input" }).first();
      await expect(breadcrumb).toHaveAttribute("aria-label", "alpha tabs");
      const spaces = page.locator('[data-slot="sidebar-spaces"]');
      await expect(row("alpha-agent")).toHaveAttribute("aria-current", "true");
      const remoteEntry = entry === "Inbox" ? row("beta-agent") : spaceRow(spaces, "beta");
      const gate = await fixture.holdRemoteLink(channel);
      await remoteEntry.click();
      await gate.wait();
      await expect(page.getByRole("status").filter({ hasText: /^Opening…$/ })).toBeVisible();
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
      await fixture.stopHostDaemon();
      await row("beta-agent").click();
      const failure = page.getByRole("alert").filter({ hasText: "Retry" });
      await expect(failure).toBeVisible({ timeout: 20_000 });
      await expect(breadcrumb).toHaveAttribute("aria-label", "alpha tabs");
      await expect(row("alpha-agent")).toHaveAttribute("aria-current", "true");
      await expect(input).toBeFocused();
      const remoteDot = page
        .locator('[data-slot="computer-spaces"]')
        .filter({ hasText: "beta" })
        .locator('[data-slot="status-dot"]')
        .first();
      await expect(remoteDot).toHaveAttribute("title", "Offline", { timeout: 45_000 });
      await fixture.restartHostDaemon(remote.env);
      await expect(remoteDot).toHaveAttribute("title", "Online", { timeout: 45_000 });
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
      await failure.getByRole("button", { name: "Retry" }).click();
      await expect(breadcrumb).toHaveAttribute("aria-label", "beta tabs", { timeout: 20_000 });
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
      await expect(page.getByRole("region", { name: "Terminal screen" })).toHaveCount(0, {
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
    const { local, localRoot, remote, service } = await fixture.twoComputers(page, { shell: true });
    const screen = await captureScreen(page);
    await fixture.openBrowser(page, localRoot, local.socket, service.origin);
    for (const [, id] of runDevices(remote.env).output.matchAll(
      /^\s*([0-9a-f]{12})\s.*New device, unconfirmed$/gm,
    ))
      if (id) expect((await runDevicesAsync(remote.env, "confirm", id)).code).toBe(0);
    const beta = spaceRow(page.locator('[data-slot="sidebar-spaces"]'), "beta");
    await expect(beta).toBeVisible({ timeout: 30_000 });
    await beta.click();
    const title = page.getByRole("region", { name: "Tab bar" }).getByRole("tablist");
    await expect(title).toHaveAttribute("aria-label", "beta tabs", { timeout: 20_000 });
    // The beta shell's own pane (the stage keeps other computers' panes mounted off screen).
    const shell = page.locator('[data-slot="pane-card"]').filter({ hasText: "beta-shell" });
    const text = () => screen(shell.locator(".terminal-viewport canvas:visible"));
    await expect.poll(text, { timeout: 20_000 }).toContain("$");
    const type = async (command: string) => {
      await shell.getByRole("region", { name: "Terminal screen" }).click();
      await page.keyboard.type(command);
      await page.keyboard.press("Enter");
    };

    // The first key takes control of the remote shell over Relay; the probe's kitty query is answered once by this browser's VT,
    // and the remote core answers CSI 14 t from the cell pixels this browser reported.
    await type(`python3 -u ${kittyProbe} 1.5; stty size`);
    await expect
      .poll(text, { timeout: 20_000 })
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
    await expect.poll(text, { timeout: 20_000 }).toMatch(/detect=\d/);
    expect(await text()).toContain("detect=0");
    await type(`clear; ${kitten} icat ${size} --align left ${image}; echo AFTER`);
    await expect.poll(text, { timeout: 20_000 }).toContain("AFTER");
    await expect.poll(() => magentaArea(page), { timeout: 20_000 }).toBeDefined();
    await page.screenshot({ path: join(evidenceDir("SIGO-353"), "kitten-icat-relay.png") });
  });

  test("revocation releases a retained remote screen and blocks the old terminal link", async ({
    page,
  }) => {
    test.skip(!hc, "需要隔离 core");
    test.setTimeout(90_000);
    const { local, localRoot, remote, service } = await fixture.twoComputers(page, {
      probes: true,
    });
    await fixture.openBrowser(page, localRoot, local.socket, service.origin);
    const target = page.locator('[data-slot="inbox-row"]').filter({ hasText: "beta-agent" });
    const source = page.locator('[data-slot="inbox-row"]').filter({ hasText: "alpha-agent" });
    const title = page.getByRole("region", { name: "Tab bar" }).getByRole("tablist");
    await expect(target).toBeVisible({ timeout: 30000 });
    const href = await target.getAttribute("href");
    const [, environmentId, , address] =
      /\/computers\/([^/]+)\/terminals\/([^/]+)\/([^/?]+)/.exec(href ?? "") ?? [];
    if (!href || !environmentId || !address) throw new Error("Missing remote terminal link.");
    const mounts = () => fixture.remoteMounts(page, environmentId, address);
    const remoteSocket = join(remote.root, "scene.sock");
    // Open once: remote takes control at this pane's size.
    await target.click();
    await expect(title).toHaveAttribute("aria-label", "beta tabs");
    await expect.poll(mounts).toEqual({ mounted: true, ready: true });
    await source.click();
    await expect(title).toHaveAttribute("aria-label", "alpha tabs");
    // After returning to local, it stays in recents with its data stream mounted (ADR-0028 mount policy), so clicking again presents in place.
    await page.waitForTimeout(1000);
    expect(await mounts()).toEqual({ mounted: true, ready: true });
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
    await expect.poll(mounts, { timeout: 20_000 }).toMatchObject({ ready: false });
    await expect(target).toHaveCount(0);
    await expect(title).toHaveAttribute("aria-label", "alpha tabs");
    await expect(page.getByRole("textbox", { name: "Terminal input" }).first()).toBeFocused();
    await page.keyboard.press("a");
    await expect.poll(async () => (await readProbe(join(localRoot, "scene.sock"))).keys).toBe("61");

    const oldLink = await page.context().newPage();
    try {
      await oldLink.goto(new URL(href, page.url()).href);
      await expect(oldLink.getByText("revoked on this computer")).toBeVisible({ timeout: 20_000 });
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
    const { local, localRoot, remote, service } = await fixture.twoComputers(page, {
      probes: true,
    });
    const channel = await installChannelGate(page);
    await fixture.openBrowser(page, localRoot, local.socket, service.origin);
    const target = page.locator('[data-slot="inbox-row"]').filter({ hasText: "beta-agent" });
    await expect(target).toBeVisible({ timeout: 30_000 });
    const gate = await fixture.holdRemoteLink(channel);
    await target.click();
    await gate.wait();
    const id = /^\s*([0-9a-f]{12})\s/m.exec(runDevices(remote.env).output)?.[1];
    if (!id) throw new Error("隔离目标没有登记测试浏览器");
    expect((await runDevicesAsync(remote.env, "revoke", id)).code).toBe(0);
    await gate.release();
    await expect(page.getByRole("alert").filter({ hasText: "Retry" })).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByRole("tablist", { name: "alpha tabs" })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Terminal input" }).first()).toBeFocused();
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
        const { local, localRoot, remote, service } = await fixture.twoComputers(page, {
          probes: true,
        });
        const channel = await installChannelGate(page);
        await fixture.openBrowser(page, localRoot, local.socket, service.origin);
        const row = (name: string) =>
          page.locator('[data-slot="inbox-row"]').filter({ hasText: name });
        const title = page.getByRole("region", { name: "Tab bar" }).getByRole("tablist");
        await expect(row("beta-agent")).toBeVisible({ timeout: 30_000 });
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
        const inputs = page.getByRole("textbox", { name: "Terminal input" });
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
    const { local, localRoot, remote, service } = await fixture.twoComputers(page, {
      probes: true,
    });
    const channel = await installChannelGate(page);
    await fixture.openBrowser(page, localRoot, local.socket, service.origin);
    const target = page.locator('[data-slot="inbox-row"]').filter({ hasText: "beta-agent" });
    await expect(target).toBeVisible({ timeout: 30000 });
    const source = page.locator('[data-scene-role="active"] textarea').first();
    await source.press("s");
    const keys = async (root: string) => (await readProbe(join(root, "scene.sock"))).keys;
    await expect.poll(() => keys(localRoot)).toBe("73");
    const url = page.url();
    const length = await page.evaluate(() => history.length);
    const gate = await fixture.holdRemoteLink(channel);
    await target.click();
    await gate.wait();
    await page.keyboard.press("q");
    expect(await keys(remote.root)).toBe("");
    await fixture.stopHostDaemon();
    await expect(page.getByRole("alert").filter({ hasText: "Retry" })).toBeVisible({
      timeout: 20_000,
    });
    await gate.release();
    await expect(page.getByRole("tablist", { name: "alpha tabs" })).toBeVisible();
    await expect(source).toBeFocused();
    await expect(page).toHaveURL(url);
    expect(await page.evaluate(() => history.length)).toBe(length);
    await page.keyboard.press("a");
    await expect.poll(() => keys(localRoot)).toBe("7361");
    expect(await keys(remote.root)).toBe("");
    await page.getByRole("link", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: "Close settings" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Retry" })).toBeVisible();
    await expect(page).toHaveURL(url);
  });
});
