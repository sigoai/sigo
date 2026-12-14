import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { installChannelGate, type ChannelGate } from "./channel-gate.ts";
import { readProbe } from "./core-fixture.ts";
import { createDesktopComputersFixture, probeScript, spaceRow } from "./cross-computer-fixture.ts";
import { signInDesktop } from "./desktop-fixture.ts";
import { runDevices, runDevicesAsync } from "./host-daemon-fixture.ts";
import { captureWorkbench, classifyWorkbench } from "./space-switch-frames.ts";
import { referenceFrame } from "./space-switch-timing.ts";

const hc = process.env.SIGO_TEST_HC;
const fixture = createDesktopComputersFixture();

test.describe("桌面汇总账号下的电脑", () => {
  test.afterEach(() => fixture.cleanup());

  for (const entry of ["Web Inbox", "桌面 Inbox", "Web Spaces", "Web 命令面板"]) {
    const desktop = entry === "桌面 Inbox";
    test(`${entry} 第一次打开另一台电脑时保留旧画面，第一屏到了同帧切过去并交付首键${desktop ? " @desktop" : ""}`, async ({
      page,
    }, info) => {
      test.skip(
        !hc || (desktop && process.env.SIGO_TEST_DESKTOP !== "1"),
        "需要隔离 core；桌面需要 Electron",
      );
      test.setTimeout(120_000);
      const { local, localRoot, remote, service, github } = await fixture.twoComputers(page, {
        probes: true,
      });
      let window = page;
      let channel: ChannelGate;
      if (desktop) {
        const app = await fixture.launchApp(localRoot, service.origin);
        window = await app.firstWindow();
        channel = await installChannelGate(window);
        await signInDesktop(app, window, service, github);
        await window.goto(new URL("/", window.url()).href);
      } else {
        channel = await installChannelGate(page);
        await fixture.openBrowser(page, localRoot, local.socket, service.origin);
      }
      const target =
        entry === "Web Spaces"
          ? spaceRow(window.locator('[data-slot="sidebar-spaces"]'), "beta")
          : window.locator('[data-slot="inbox-row"]').filter({ hasText: "beta-agent" });
      await expect(target).toBeVisible({ timeout: 30_000 });
      const title = window.getByRole("region", { name: "Tab bar" }).getByRole("tablist");
      await expect(title).toHaveAttribute("aria-label", "alpha tabs");
      const area = await window.locator(".terminal-viewport:visible").first().boundingBox();
      const sideArea = await window
        .getByRole("region", { name: "Terminal screen" })
        .nth(1)
        .boundingBox();
      const heading = await title.boundingBox();
      if (!area || !sideArea || !heading) throw new Error("缺少源窗格和标题");
      const localSocket = join(localRoot, "scene.sock");
      const targetSocket = join(remote.root, "scene.sock");
      const listed = runDevices(remote.env);
      for (const [, id] of listed.output.matchAll(
        /^\s*([0-9a-f]{12})\s.*New device, unconfirmed$/gm,
      )) {
        if (id) expect((await runDevicesAsync(remote.env, "confirm", id)).code).toBe(0);
      }
      const initial = await readProbe(targetSocket);
      const before = await referenceFrame(window);
      const gate = await fixture.holdRemoteLink(channel);
      const paletteEntry = entry === "Web 命令面板";
      if (paletteEntry) {
        // Web has no keybinding for the command palette (the browser owns Cmd+K), so open it via the tab bar button.
        await window.getByRole("button", { name: "Jump to terminal or Space" }).click();
        const palette = window.getByRole("dialog", { name: "Command palette" });
        await palette.getByRole("combobox").fill("beta");
        // Move keyboard selection to the "beta" Space row (terminal and action rows also match "beta", and their order is outside this test's scope).
        const selected = palette.locator('[aria-selected="true"]');
        await expect(palette.locator(`[data-value$='"sp-beta"]']`)).toHaveCount(1);
        for (let step = 0; step < 20; step += 1) {
          if (/^\["space",.*"sp-beta"\]$/.test((await selected.getAttribute("data-value")) ?? ""))
            break;
          await window.keyboard.press("ArrowDown");
        }
        await expect(selected).toHaveAttribute("data-value", /^\["space",.*"sp-beta"\]$/);
      }
      const triggerEvent = paletteEntry ? "keydown" : "click";
      await window.evaluate((triggerEvent) => {
        document.addEventListener(
          triggerEvent,
          () => {
            document.documentElement.dataset.inboxClick = String(
              performance.timeOrigin + performance.now(),
            );
            requestAnimationFrame(() => {
              document.documentElement.dataset.inboxFeedback = document.body.innerText.includes(
                "Opening",
              )
                ? String(performance.timeOrigin + performance.now())
                : "缺失";
            });
          },
          { capture: true, once: true },
        );
      }, triggerEvent);
      const oldInput = window.getByRole("textbox", { name: "Terminal input" }).first();
      if (!paletteEntry)
        await oldInput.evaluate((el) => {
          el.dispatchEvent(new CompositionEvent("compositionstart", { data: "" }));
          el.dispatchEvent(new CompositionEvent("compositionupdate", { data: "旧" }));
          document.addEventListener(
            "click",
            () => {
              const data = new DataTransfer();
              data.setData("text/plain", "old");
              el.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, clipboardData: data }));
              el.dispatchEvent(
                new CompositionEvent("compositionend", { bubbles: true, data: "旧" }),
              );
            },
            { once: true },
          );
        });
      const beforeAction = paletteEntry ? undefined : await captureWorkbench(window);
      if (paletteEntry) await window.keyboard.press("Enter");
      else await target.click();
      await expect(window.getByText(/Opening/).first()).toBeVisible();
      await expect(title).toHaveAttribute("aria-label", "alpha tabs");
      await gate.wait();
      const stop = beforeAction ?? (await captureWorkbench(window));
      expect((await readProbe(targetSocket)).grid).toEqual(initial.grid);
      await window.keyboard.press("x");
      expect((await readProbe(localSocket)).keys).toBe("");
      expect((await readProbe(targetSocket)).keys).toBe("");
      await gate.release();
      await expect(title).toHaveAttribute("aria-label", "beta tabs", { timeout: 20_000 });
      await expect(window.getByRole("textbox", { name: "Terminal input" }).first()).toBeFocused();
      await window.keyboard.press("y");
      await expect.poll(async () => (await readProbe(targetSocket)).keys).toBe("79");
      const firstKey = (await readProbe(targetSocket)).firstKeyAt;
      expect(firstKey).toBeDefined();
      expect((await readProbe(localSocket)).keys).toBe("");
      expect((await readProbe(targetSocket)).grid).not.toEqual(initial.grid);
      const final = await referenceFrame(window);
      const frames = await stop();
      const classify = classifyWorkbench(
        before,
        final,
        {
          标题: heading,
          副窗格色标: {
            ...sideArea,
            width: Math.min(180, sideArea.width),
            height: Math.min(110, sideArea.height),
          },
          色标: { ...area, width: Math.min(180, area.width), height: Math.min(110, area.height) },
        },
        [],
      );
      const samples = frames.map(({ png, time }, i) => {
        writeFileSync(info.outputPath(`frame-${i}.png`), png);
        return { at: time * 1000, regions: classify(png) };
      });
      const times = await window.locator("html").evaluate((el) => ({
        click: Number(el.dataset.inboxClick),
        feedback: Number(el.dataset.inboxFeedback),
      }));
      const ready = samples.find((frame) => frame.regions["色标"] === "目标");
      writeFileSync(
        info.outputPath("timings.json"),
        JSON.stringify(
          {
            ...times,
            ready: ready?.at,
            firstKey,
            samples,
            initial,
            final: await readProbe(targetSocket),
          },
          null,
          2,
        ),
      );
      expect(Number.isFinite(times.feedback)).toBe(true);
      expect(ready).toBeDefined();
      for (const sample of samples) {
        expect(Object.values(sample.regions)).not.toContain("缺失");
        expect(sample.regions["色标"]).toBe(sample.regions["标题"]);
        expect(sample.regions["副窗格色标"]).toBe(sample.regions["标题"]);
      }
      await window.locator('[data-slot="inbox-row"]').filter({ hasText: "alpha-agent" }).click();
      await expect(title).toHaveAttribute("aria-label", "alpha tabs");
      await expect(window.getByRole("textbox", { name: "Terminal input" }).first()).toBeFocused();
      await window.keyboard.press("z");
      await expect.poll(async () => (await readProbe(localSocket)).keys).toBe("7a");
    });
  }

  test("Space 返回实际发布的第二个标签，跨电脑历史复用保留槽并恢复同一真实 PTY", async ({
    page,
  }) => {
    test.skip(!hc, "需要隔离 core");
    test.setTimeout(90_000);
    const { local, localRoot, service } = await fixture.twoComputers(page, {
      probes: true,
      tabHistory: true,
    });
    await fixture.openBrowser(page, localRoot, local.socket, service.origin);
    const active = page.locator('[data-scene-role="active"]');
    const rows = page.locator('[data-slot="sidebar-spaces"]');
    const settled = async (tab: string) => {
      await expect(active.getByRole("tab", { name: tab })).toHaveAttribute("aria-selected", "true");
      await expect(page.locator("[data-scene-handoff], [data-scene-sizing]")).toHaveCount(0);
    };
    await active.getByRole("tab", { name: "第二标签" }).click();
    await settled("第二标签");
    await spaceRow(rows, "other").click();
    await settled("Main");
    await spaceRow(rows, "alpha").click();
    await settled("第二标签");
    // ADR-0028: URL updates after the screen paints.
    await expect.poll(() => page.evaluate(() => history.state.tabId)).toBe("tb-alpha-second");
    const slot = await active.elementHandle();
    if (!slot) throw new Error("缺少来源电脑的槽");
    // ADR-0049: only the shown Tab has DOM, so the terminal's identity is the runtime's mounted session, not a viewport element.
    const runtimeTerminal = () =>
      page.evaluate(() => {
        const runtime = Reflect.get(window, "sigoTerminalRuntime") as
          | {
              mounted(): string[];
              tabGrid(tab: string): { cols: number; rows: number } | undefined;
            }
          | undefined;
        return { mounted: runtime?.mounted() ?? [], grid: runtime?.tabGrid("tb-alpha-second") };
      });
    await expect.poll(async () => (await runtimeTerminal()).grid).toBeDefined();
    const source = await runtimeTerminal();
    await spaceRow(rows, "beta").click();
    await expect(active.getByRole("tablist", { name: "beta tabs" })).toBeVisible();
    await settled("Main");
    await expect(page).toHaveURL(/space=sp-beta/);
    // Source computer's slot stays mounted in the background (ADR-0028) without unmounting.
    expect(
      await slot.evaluate(
        (el) => el.isConnected && el.getAttribute("data-scene-role") === "hidden",
      ),
    ).toBe(true);
    // The source terminal stays mounted by the runtime while its computer is in the background.
    expect((await runtimeTerminal()).grid).toEqual(source.grid);
    expect((await runtimeTerminal()).mounted).toEqual(expect.arrayContaining(source.mounted));
    const before = await page.evaluate(() => history.length);
    await page.goBack();
    await settled("第二标签");
    await expect(active.locator(".terminal-viewport")).toBeVisible();
    expect(await runtimeTerminal()).toMatchObject({ grid: source.grid });
    expect((await runtimeTerminal()).mounted).toEqual(expect.arrayContaining(source.mounted));
    await expect
      .poll(() => page.evaluate(() => [history.length, history.state.tabId]))
      .toEqual([before, "tb-alpha-second"]);
    await page.keyboard.press("u");
    await expect
      .poll(async () => (await readProbe(join(localRoot, "scene-side.sock"))).keys)
      .toBe("75");
    expect((await readProbe(join(localRoot, "scene.sock"))).keys).toBe("");
  });

  test("the source Peek cannot reacquire input while the destination waits for its first screen", async ({
    page,
  }) => {
    test.skip(!hc, "Requires two isolated real cores");
    test.setTimeout(90_000);
    const { local, localRoot, service } = await fixture.twoComputers(page, { probes: true });
    const probeSocket = join(localRoot, "peek.sock");
    local.run(
      "alpha-peek",
      localRoot,
      "/bin/sh",
      "-c",
      "printf '\\033]7501;state=working\\033\\\\'; exec python3 -u \"$@\"",
      "probe",
      probeScript,
      probeSocket,
    );
    const channel = await installChannelGate(page);
    await fixture.openBrowser(page, localRoot, local.socket, service.origin);
    const row = (name: string) => page.getByRole("link", { name: new RegExp(name) });
    await expect.poll(() => existsSync(probeSocket)).toBe(true);
    await page.getByRole("button", { name: "Jump to terminal or Space" }).click();
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await palette.getByPlaceholder("Search or run a command").fill("alpha-peek");
    await palette.getByRole("option", { name: /^alpha-peek/ }).click();
    const peek = page.getByRole("dialog", { name: "alpha-peek peek" });
    const region = peek.getByRole("region", { name: "Terminal screen" });
    await expect(peek.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
    const box = await region.boundingBox();
    if (!box) throw new Error("Missing source Peek screen");
    const before = await readProbe(probeSocket);
    const gate = await fixture.holdRemoteLink(channel);
    try {
      await row("beta-agent").click();
      await gate.wait();
      await expect(page.getByText("Opening…").first()).toBeVisible();
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await page.keyboard.press("x");
    } finally {
      await gate.release();
    }
    await expect(page.getByRole("tablist", { name: "beta tabs" })).toBeVisible();
    expect(await readProbe(probeSocket)).toEqual(before);
  });

  test("leaving a pending legacy terminal history entry cancels its scene before publication", async ({
    page,
  }) => {
    test.skip(!hc, "Requires two isolated real cores");
    test.setTimeout(90_000);
    const { local, localRoot, service } = await fixture.twoComputers(page, { probes: true });
    const channel = await installChannelGate(page);
    await fixture.openBrowser(page, localRoot, local.socket, service.origin);
    const href = await page.getByRole("link", { name: /beta-agent/ }).getAttribute("href");
    if (!href) throw new Error("Missing share link");
    const source = page.url();
    const bookmark = new URL(href, source);
    bookmark.searchParams.set("service", service.origin.origin);
    // A legacy entry created elsewhere in the same document can be revisited with native Forward.
    await page.evaluate((url) => {
      const state = history.state;
      history.pushState({ __TSR_index: state.__TSR_index + 1 }, "", url);
      history.back();
    }, bookmark.href);
    await expect(page).toHaveURL(source);
    const gate = await fixture.holdRemoteLink(channel);
    try {
      await page.goForward();
      await gate.wait();
      const opening = page.locator("div[role=status]").filter({ hasText: /^Opening…$/ });
      await expect(opening).toBeVisible();
      await page.goBack();
      await expect(page).toHaveURL(source);
      await expect(opening).toHaveCount(0);
      const sourceInput = page
        .getByRole("region", { name: "alpha-agent terminal" })
        .getByRole("textbox");
      await sourceInput.press("a");
      await expect
        .poll(async () => (await readProbe(join(localRoot, "scene.sock"))).keys)
        .toBe("61");
    } finally {
      await gate.release();
    }
    await expect(page.getByRole("tablist", { name: "alpha tabs" })).toBeVisible();
    const input = page.getByRole("region", { name: "alpha-agent terminal" }).getByRole("textbox");
    await input.press("b");
    await expect
      .poll(async () => (await readProbe(join(localRoot, "scene.sock"))).keys)
      .toBe("6162");
    await expect(page).toHaveURL(source);
  });
});
