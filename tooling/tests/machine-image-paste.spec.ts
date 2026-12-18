import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { expect, test, type ElectronApplication, type Page } from "@playwright/test";

import { TERMINAL_IMAGE_MACHINE_PUT_TIMEOUT_MS } from "#test-fixtures/terminals-contract";

import { DEFAULT_GITHUB_USER, fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { multiChunkPng, pastedPath, pasteImage } from "./clipboard-image-fixture.ts";
import {
  holdCorePut,
  machineProbeName,
  withClipboardMachine,
  type ClipboardMachinePair,
} from "./clipboard-machine-fixture.ts";
import { cleanUp, evidenceDir } from "./core-fixture.ts";
import { launchDesktop, signInDesktop } from "./desktop-fixture.ts";
import { nativeKey } from "./desktop-keyboard.ts";
import { startLinkedEnvironment } from "./linked-environment.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

const hc = process.env.SIGO_TEST_HC;
const image = multiChunkPng();
const files = (dir: string) => (existsSync(dir) ? readdirSync(dir) : []);

async function focusInput(
  page: Page,
  name: string,
  probe: () => Promise<{ keys: string }>,
  app?: ElectronApplication,
) {
  await page.getByRole("link", { name, exact: true }).click();
  const output = page.getByRole("region", { name: "Terminal screen" }).first();
  if (app) {
    await output.focus();
    await nativeKey(app, "Enter");
  } else await output.press("Enter");
  const input = page.getByRole("textbox", { name: "Terminal input" });
  await expect(input).toBeFocused();
  // Focus Enter takes control and writes CR to the target PTY; wait for it before capturing baseline keys.
  await expect.poll(async () => (await probe()).keys).toContain("0d");
  return input;
}

async function expectImage(
  probe: () => Promise<{ keys: string }>,
  before: string,
  targetFiles: string,
) {
  await expect.poll(async () => (await probe()).keys.length).toBeGreaterThan(before.length);
  const { keys } = await probe();
  const path = pastedPath(before, keys);
  expect(dirname(path)).toBe(targetFiles);
  expect(readFileSync(path)).toEqual(image);
  return keys;
}

test("Web 经 hc machine 交付图片，目标目录写失败后可以重试", async ({ page }) => {
  test.skip(!hc, "需要两套隔离真实 core");
  test.setTimeout(55_000);
  await withClipboardMachine(hc!, async ({ root, source, destination, targetFiles, hostFiles }) => {
    const local = await startLocalEnvironment({ root, coreSocket: source.socketPath });
    try {
      await page.addInitScript({
        path: createRequire(import.meta.url).resolve("axe-core/axe.min.js"),
      });
      await local.signIn(page);
      await page.goto(local.href);
      const input = await focusInput(page, machineProbeName, destination.probe);
      const before = await destination.probe();
      const host = await source.probe();
      mkdirSync(dirname(targetFiles), { recursive: true });
      writeFileSync(targetFiles, "目标目录不可用");
      await pasteImage(input, image);
      const error = page
        .getByRole("alert")
        .filter({ hasText: "Could not finish uploading the image" });
      await expect(error).toBeVisible();
      expect(await destination.probe()).toMatchObject({ keys: before.keys });
      await error.screenshot({
        path: join(evidenceDir("SIGO-269"), "machine-directory-error.png"),
      });
      expect(
        await error.evaluate(async (element) => {
          const axe = Reflect.get(window, "axe") as typeof import("axe-core");
          return (await axe.run(element, { runOnly: ["wcag2a", "wcag2aa"] })).violations;
        }),
      ).toEqual([]);
      rmSync(targetFiles);
      await pasteImage(input, image);
      const keys = await expectImage(destination.probe, before.keys, targetFiles);
      await expect(error).toHaveCount(0);
      await input.press("x");
      await expect.poll(destination.probe).toMatchObject({ keys: keys + "78" });
      expect(await source.probe()).toMatchObject({ keys: host.keys });
      expect(files(hostFiles)).toEqual([]);
      writeFileSync(
        join(evidenceDir("SIGO-269"), "machine-web.json"),
        JSON.stringify(
          {
            before,
            host,
            keys,
            hostFiles,
            targetFiles,
            bytes: image.length,
            hostSocket: source.socketPath,
            targetSocket: destination.socketPath,
          },
          null,
          2,
        ),
      );
    } finally {
      await local.dispose();
    }
  });
});

for (const scenario of ["完成", "超时"] as const) {
  test(`本机 HTTP 等待超过 10 秒的机器目标传输：${scenario}`, async ({ page }) => {
    test.skip(!hc, "需要两套隔离真实 core");
    test.setTimeout(55_000);
    await withClipboardMachine(hc!, async ({ root, source, destination, targetFiles }) => {
      const socket = join(root, "put.sock");
      const proxy = await holdCorePut(socket, source.socketPath);
      let local: LocalEnvironment | undefined;
      try {
        local = await startLocalEnvironment({ root, coreSocket: socket });
        await local.signIn(page);
        await page.goto(local.href);
        const input = await focusInput(page, machineProbeName, destination.probe);
        const before = await destination.probe();
        await pasteImage(input, image);
        await expect.poll(proxy.release, { message: "已扣住机器目标的 terminal.put" }).toBeTruthy();
        const release = proxy.release();
        if (!release) throw new Error("未拦截到图片文件 RPC");
        await delay(11_000);
        expect(await destination.probe()).toMatchObject({ keys: before.keys });
        const unknown = page.getByText(
          "Could not confirm whether the image path was delivered. Check the terminal first.",
        );
        await expect(unknown).toHaveCount(0);
        if (scenario === "完成") {
          // The image goes to Host daemon over the data channel (SIGO-288); completing once the path is written to the PTY.
          release();
          const keys = await expectImage(destination.probe, before.keys, targetFiles);
          await input.press("x");
          await expect.poll(destination.probe).toMatchObject({ keys: keys + "78" });
        } else {
          await expect(
            page.getByText(
              "Could not finish uploading the image. Its path was not written to the terminal.",
            ),
          ).toBeVisible({
            timeout: TERMINAL_IMAGE_MACHINE_PUT_TIMEOUT_MS,
          });
          expect(files(targetFiles)).toEqual([]);
          await input.press("x");
          await expect.poll(destination.probe).toMatchObject({ keys: before.keys + "78" });
        }
        await expect(unknown).toHaveCount(0);
      } finally {
        await cleanUp(
          () => local?.dispose(),
          () => proxy.stop(),
        );
      }
    });
  });
}

test("目标 core 返回不可粘贴的路径时，Web 保留文件并提示错误", async ({ page }) => {
  test.skip(!hc, "需要两套隔离真实 core");
  await withClipboardMachine(
    hc!,
    async ({ root, source, destination, targetFiles, hostFiles }) => {
      const local = await startLocalEnvironment({ root, coreSocket: source.socketPath });
      try {
        await local.signIn(page);
        await page.goto(local.href);
        const input = await focusInput(page, machineProbeName, destination.probe);
        const before = await destination.probe();
        const host = await source.probe();
        await pasteImage(input, image);
        const error = page
          .getByRole("alert")
          .filter({ hasText: "the path returned by the remote machine cannot be pasted" });
        await expect(error).toBeVisible();
        const [file] = files(targetFiles);
        expect(file).toBe("sigo-clipboard.png");
        expect(readFileSync(join(targetFiles, file!))).toEqual(image);
        await input.press("x");
        await expect.poll(destination.probe).toMatchObject({ keys: before.keys + "78" });
        expect(await source.probe()).toMatchObject({ keys: host.keys });
        expect(files(hostFiles)).toEqual([]);
        await error.screenshot({ path: join(evidenceDir("SIGO-269"), "machine-path-error.png") });
      } finally {
        await local.dispose();
      }
    },
    "core 终端\n换行",
  );
});

async function stubDesktopClipboard(app: ElectronApplication) {
  await app.evaluate(
    ({ clipboard, ClipboardItem }, bytes) => {
      let reads = 0;
      Object.defineProperty(clipboard, "readText", { value: async () => "普通文本" });
      Object.defineProperty(clipboard, "read", {
        value: async () => {
          if (++reads % 2 === 0) return [new ClipboardItem({ "text/plain": "普通文本" })];
          return [
            new ClipboardItem({
              "image/png": new Blob([new Uint8Array(bytes)], { type: "image/png" }),
              "text/plain": "图片优先",
            }),
          ];
        },
      });
    },
    [...image],
  );
}

async function verifyDesktopPaste(
  app: ElectronApplication,
  page: Page,
  { source, destination, targetFiles, hostFiles }: Omit<ClipboardMachinePair, "root">,
) {
  await focusInput(page, machineProbeName, destination.probe, app);
  const before = await destination.probe();
  const host = await source.probe();
  await nativeKey(app, "V", ["control"]);
  const first = await expectImage(destination.probe, before.keys, targetFiles);
  await nativeKey(app, "V", ["control"]);
  const text =
    process.platform === "win32" ? Buffer.from("\x1b[200~普通文本\x1b[201~").toString("hex") : "16";
  await expect.poll(destination.probe).toMatchObject({ keys: first + text });
  await app.evaluate(({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById("paste")?.click());
  const second = await expectImage(destination.probe, first + text, targetFiles);
  await app.evaluate(({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById("paste")?.click());
  const explicitText = Buffer.from("\x1b[200~普通文本\x1b[201~").toString("hex");
  await expect.poll(destination.probe).toMatchObject({ keys: second + explicitText });
  await nativeKey(app, "X");
  await expect.poll(destination.probe).toMatchObject({ keys: second + explicitText + "78" });
  expect(await source.probe()).toMatchObject({ keys: host.keys });
  expect(files(hostFiles)).toEqual([]);
  return {
    before,
    host,
    first,
    second,
    explicitText,
    targetFiles,
    bytes: image.length,
    hostSocket: source.socketPath,
    targetSocket: destination.socketPath,
  };
}

test("桌面 Ctrl+V 与显式粘贴经机器目标写入真实 PTY @desktop", async () => {
  test.skip(!hc || process.env.SIGO_TEST_DESKTOP !== "1", "需要 Electron 和两套隔离真实 core");
  test.setTimeout(55_000);
  await withClipboardMachine(hc!, async ({ root, source, destination, targetFiles, hostFiles }) => {
    const app = await launchDesktop(root, undefined, { env: { HC_SOCKET: source.socketPath } });
    try {
      const page = await app.firstWindow();
      await stubDesktopClipboard(app);
      const result = await verifyDesktopPaste(app, page, {
        source,
        destination,
        targetFiles,
        hostFiles,
      });
      writeFileSync(
        join(evidenceDir("SIGO-269"), "machine-desktop.json"),
        JSON.stringify(result, null, 2),
      );
    } finally {
      await app.close();
    }
  });
});

test("桌面 Ctrl+V 与显式粘贴经中继交付到另一环境 @desktop", async ({ browser }) => {
  test.skip(!hc || process.env.SIGO_TEST_DESKTOP !== "1", "需要 Electron 和两套隔离真实 core");
  test.setTimeout(80_000);
  await withClipboardMachine(hc!, async ({ root, source, destination, targetFiles, hostFiles }) => {
    const github = fakeGitHub();
    const linked = await startLinkedEnvironment({
      browser,
      root: join(root, "linked"),
      coreSocket: destination.socketPath,
      github,
      accountEmail: DEFAULT_GITHUB_USER.email,
    });
    try {
      const app = await launchDesktop(join(root, "electron"), linked.site.service.origin, {
        env: { HC_SOCKET: source.socketPath },
      });
      try {
        const page = await app.firstWindow();
        await stubDesktopClipboard(app);
        await signInDesktop(app, page, linked.site.service, github);
        await expect(
          page.getByRole("region", { name: "Account" }).getByRole("button", { name: "Sign out" }),
        ).toBeVisible();
        await page.goto(new URL(`/computers/${linked.target.environmentId}`, page.url()).href);
        await page.getByRole("link", { name: machineProbeName, exact: true }).waitFor();
        await linked.confirmDevices(page);
        const result = await verifyDesktopPaste(app, page, {
          source,
          destination,
          targetFiles,
          hostFiles,
        });
        writeFileSync(
          join(evidenceDir("SIGO-269"), "remote-environment-desktop.json"),
          JSON.stringify(result, null, 2),
        );
      } finally {
        await app.close();
      }
    } finally {
      await linked.dispose();
    }
  });
});
