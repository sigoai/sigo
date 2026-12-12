import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { multiChunkPng, pastedPath, pasteImage } from "./clipboard-image-fixture.ts";
import { pauseCoreChunk } from "./clipboard-machine-fixture.ts";
import { cleanUp, coreRpc, evidenceDir, startCore } from "./core-fixture.ts";
import { runDevices, runDevicesAsync } from "./host-daemon-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";

// ADR-0027 image paste over Relay (SIGO-300 / SIGO-293): a Trusted device browser opens a remote computer, splits the image into sequenced image records,
// sends them over the same data channel through the Relay E2E encrypted tunnel to Host daemon, where core writes the file to disk and writes the path as one bracketed paste into the PTY.
// Real isolated core + local Worker (Account + Relay) + real Host daemon linked to the Account via `sigo login`.
//   SIGO_TEST_HC="$(command -v hc)" pnpm exec playwright test \
//     --config tooling/tests/playwright.config.ts tooling/tests/relay-image-paste.spec.ts --project web

test.skip(!process.env.SIGO_TEST_HC, "需要受信浏览器和隔离真实 core");

const image = multiChunkPng(21000);
const terminal = "relay-clipboard";

async function enter(page: Page, linked: LinkedEnvironment) {
  await linked.signIn(page);
  await page.goto(linked.remoteHref);
  await page.getByRole("link", { name: terminal, exact: true }).click();
  await linked.confirmDevices(page);
  const output = page.getByRole("region", { name: "Terminal screen" }).first();
  const input = page.getByRole("textbox", { name: "Terminal input" });
  await expect(output).toBeVisible({ timeout: 15_000 });
  await output.press("Enter");
  await expect(input).toBeFocused();
  return input;
}

for (const scenario of ["成功", "撤权"] as const) {
  test(`受信浏览器经中继粘贴图片：${scenario} @image-paste-web`, async ({ page, browser }) => {
    test.setTimeout(60_000);
    const root = mkdtempSync("/tmp/sigo-relay-image-");
    const coreRoot = join(root, "core 终端");
    const filesDir = join(coreRoot, "herdr-core", "core 终端", "files", "t7");
    const files = () => (existsSync(filesDir) ? readdirSync(filesDir) : []);
    let core: Awaited<ReturnType<typeof startCore>> | undefined;
    let linked: LinkedEnvironment | undefined;
    let proxy: Awaited<ReturnType<typeof pauseCoreChunk>> | undefined;
    let held = false;
    try {
      const started = await startCore(coreRoot, terminal, undefined, { mode: "bracketed-paste" });
      core = started;
      // Revoke: hold core's first chunk write so the upload stalls mid-flight (core has already created the staging file), then revoke this device on the computer.
      if (scenario === "撤权")
        proxy = await pauseCoreChunk(join(root, "forward.sock"), core.socketPath, () => {
          held = true;
        });
      linked = await startLinkedEnvironment({
        browser,
        root,
        coreSocket: proxy?.socket ?? core.socketPath,
      });
      const input = await enter(page, linked);
      // Wait for one keypress to be delivered first: mount and take control over the Relay have both settled before pasting.
      await input.press("z");
      await expect.poll(async () => (await started.probe()).keys).toMatch(/7a$/u);
      const before = await core.probe();
      let expectedKeys = before.keys;
      let landedPath: string | undefined;

      await pasteImage(input, image);
      if (scenario === "成功") {
        await expect
          .poll(async () => (await started.probe()).keys.length)
          .toBeGreaterThan(before.keys.length);
        expectedKeys = (await core.probe()).keys;
        // Path is written only once: the added bytes are exactly one bracketed paste, and the parsed file matches the original image.
        landedPath = pastedPath(before.keys, expectedKeys);
        expect(readFileSync(landedPath)).toEqual(image);
        await input.press("y");
        expectedKeys += "79";
        await expect(
          page.getByText(
            "Could not confirm whether the image path was delivered. Check the terminal first.",
          ),
        ).toHaveCount(0);
        await expect
          .poll(started.probe)
          .toMatchObject({ pid: before.pid, grid: before.grid, keys: expectedKeys });
        expect(
          (await coreRpc(core.socketPath, "terminal.kill", { terminal: "t7" })).error,
        ).toBeUndefined();
        expect(
          (await coreRpc(core.socketPath, "terminal.rm", { terminal: "t7" })).error,
        ).toBeUndefined();
        await expect.poll(files).toEqual([]);
      } else {
        await expect.poll(() => held).toBe(true);
        await expect.poll(files).toEqual([expect.stringMatching(/^\.hc-put-/u)]);
        const listed = runDevices(linked.env);
        expect(listed.code).toBe(0);
        const [device] = [...listed.output.matchAll(/^\s*([0-9a-f]{12})\s/gm)];
        if (!device?.[1]) throw new Error("缺少已确认设备");
        const revoked = await runDevicesAsync(linked.env, "revoke", device[1]);
        expect(revoked.code, revoked.output).toBe(0);
        await expect(page.getByText("revoked on this computer")).toBeVisible();
        // Revoke triggers cleanup: the staging file is discarded, nothing is written to disk, and the PTY never receives the path.
        await expect.poll(files).toEqual([]);
        await expect.poll(started.probe).toMatchObject({ pid: before.pid, keys: expectedKeys });
      }
      writeFileSync(
        join(evidenceDir("SIGO-282"), `relay-image-${scenario}.json`),
        JSON.stringify(
          {
            before,
            expectedKeys,
            landedBytes: landedPath ? image.length : undefined,
            files: files(),
            web: linked.remoteHref,
            relay: linked.target.relay.origin,
          },
          null,
          2,
        ),
      );
    } finally {
      await cleanUp(
        () => linked?.dispose(),
        () => proxy?.stop(),
        () => core?.stop(),
        () => rmSync(root, { recursive: true, force: true }),
      );
    }
  });
}
