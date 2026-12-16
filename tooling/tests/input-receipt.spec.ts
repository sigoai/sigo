import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { LOCAL_CHANNEL_PATH } from "../../contexts/relay/src/contract.ts";
import { evidenceDir, layoutRpc, startCore } from "./core-fixture.ts";
import { startHoldProxy, type HoldProxy } from "./hold-proxy.ts";
import { localTakes, startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { openRecordsChannel, pageCookie, referenceFor } from "./records-channel.ts";

// SIGO-300: data-channel input receipt. When another viewer takes control while this page's downstream is held (so it does not
// know yet), Host daemon rejects typed characters due to a stale generation; upon receiving the receipt, this page takes control
// again per ADR-0016 and resends in order. Real isolated core: trust only the probe (probe.py) for delivered bytes.
// Downstream is held via a same-host proxy (the data channel runs in a worker, invisible to Playwright WebSocket routing).

test.setTimeout(180_000);

const hc = process.env.SIGO_TEST_HC;

test.use({
  launchOptions: {
    args: [
      "--enable-unsafe-webgpu",
      ...(process.platform === "darwin" ? ["--use-angle=metal"] : []),
      "--ignore-gpu-blocklist",
      "--enable-gpu",
    ],
  },
});

const hex = (text: string) => Buffer.from(text).toString("hex");

test("代次过期时打的字被拒收，重新接管后按序送达：探针不丢不乱、不重复", async ({ page }) => {
  test.skip(!hc, "需要 SIGO_TEST_HC：按键字节要真实 core");
  const root = mkdtempSync("/tmp/hb-receipt-");
  const evidence = evidenceDir("SIGO-300");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  let proxy: HoldProxy | undefined;
  try {
    core = await startCore(join(root, "core"), "rc-a");
    const reply = await layoutRpc(core.socketPath, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "sp",
            name: "回执",
            folder: "",
            tabs: [
              {
                id: "tab-a",
                name: "甲",
                root: { id: "pa", type: "block", content: { terminal: "t7" } },
              },
            ],
          },
        ],
      },
    });
    expect(reply.result).toEqual({ version: 1 });
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    await page.setViewportSize({ width: 1200, height: 800 });

    // Page loads through the proxy: while held, data-channel downstream (receipts and control records) buffers in the proxy
    // and is delivered to the page in order on release.
    proxy = await startHoldProxy(local.origin, LOCAL_CHANNEL_PATH);
    await local.signIn(page);
    await page.goto(local.href.replace(local.origin, proxy.origin));
    await expect(page.locator(".workbench-stage")).toBeVisible();
    await page.getByRole("region", { name: "Terminal screen" }).click();
    await page.keyboard.type("a");
    await expect.poll(async () => (await core!.probe()).keys).toBe(hex("a"));
    const takesBefore = (await localTakes(page)).length;

    const reference = await referenceFor(page, "t7");
    const cookie = await pageCookie(page);
    // Another viewer takes control; this page's downstream is held, so it thinks it still has control and sends "bcd" on the stale generation.
    proxy.hold();
    // Other viewer connects directly to Host daemon (bypassing proxy) on another data channel of the same Local owner session.
    const other = await openRecordsChannel(local.origin, cookie);
    other.send({
      kind: "mount",
      mountId: 1,
      visible: true,
      reference,
    });
    await other.control(1, 0);
    other.send({ kind: "take", mountId: 1, takeId: 1, cols: 75, rows: 23 });
    const taken = await other.control(1, 1);
    expect(taken).toMatchObject({ take: "taken", owner: "self" });
    await page.keyboard.type("bcd");
    // Bytes from the stale generation were not written (rejected by Host daemon, not merely delayed).
    await page.waitForTimeout(800);
    expect((await core.probe()).keys).toBe(hex("a"));

    // Release: page receives the control change and rejection receipt, takes control once more, and resends in original order.
    proxy.release();
    await expect.poll(async () => (await core!.probe()).keys).toBe(hex("abcd"));
    await page.keyboard.type("e");
    await expect.poll(async () => (await core!.probe()).keys).toBe(hex("abcde"));
    // No extra bytes after resending; took control only once for this rejection; no "Input was not sent" banner.
    await page.waitForTimeout(500);
    expect((await core.probe()).keys).toBe(hex("abcde"));
    expect((await localTakes(page)).length - takesBefore).toBe(1);
    await expect(page.getByText("Input was not sent.")).toHaveCount(0);
    await page.screenshot({ path: join(evidence, "input-receipt-web.png") });
    other.close();
  } finally {
    await proxy?.close();
    await local?.dispose();
    await core?.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
