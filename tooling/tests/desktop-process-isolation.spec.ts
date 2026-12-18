import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type ElectronApplication, type Page } from "@playwright/test";

import { readServingHolder } from "./desktop-daemon-client.ts";

import { cleanUp, evidenceDir, layoutRpc, startCore } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";

// SIGO-264: Desktop process isolation acceptance (real isolated core + Electron). Since ADR-0028, terminal screen and input use Host daemon's data channel
// (SIGO-295 removed the separate Terminal Host process), so the old "Host exits alone" case was removed with Host.
// Host daemon exits alone: shows the client_transport (host_daemon_unavailable) banner, never misreports local core lost,
// and never dims the main area; while offline, panes pause input and typed keys never leak into the probe; once Host daemon auto-restarts, the banner clears, panes remount and resume input,
// and the real probe receives only post-recovery bytes with the same PID.

const hc = process.env.SIGO_TEST_HC;
const noService = new URL("http://127.0.0.1:9");
const hex = (text: string) => Buffer.from(text).toString("hex");

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  return haystack.split(needle).length - 1;
}

/** PID of the Desktop-hosted Rust Host daemon serving this state directory. */
async function hostDaemonPids(root: string): Promise<number[]> {
  const holder = await readServingHolder(join(root, "state"));
  return holder?.host === "desktop" ? [holder.pid] : [];
}

async function seedSpace(socketPath: string, address = "t7") {
  const { version } = (await layoutRpc(socketPath, "doc.get")).result as { version: number };
  const value = {
    spaces: [
      {
        id: "sp-iso",
        name: "进程隔离验收",
        folder: "",
        tabs: [
          {
            id: "tb-iso",
            name: "主标签",
            root: { id: "p-iso", type: "block", content: { terminal: address } },
          },
        ],
      },
    ],
  };
  const reply = await layoutRpc(socketPath, "doc.set", { version, value });
  expect(reply.result).toEqual({ version: version + 1 });
}

async function opacity(page: Page, selector: string) {
  return page
    .locator(selector)
    .first()
    .evaluate((element) => getComputedStyle(element).opacity);
}

async function enterTerminalInput(page: Page) {
  const region = page.getByRole("region", { name: "Terminal screen" });
  await region.focus();
  await region.press("Enter");
}

test("isolated service exit: desktop shows one reconnecting status, pauses input, and restores panes after restart @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1" || !hc,
    "Requires a graphical session able to run Electron and an isolated core (SIGO_TEST_HC).",
  );
  test.setTimeout(120_000);
  const root = mkdtempSync("/tmp/sigo-iso-host-daemon-");
  const evidence = evidenceDir("SIGO-264");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let app: ElectronApplication | undefined;

  try {
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    core = await startCore(
      join(root, "core"),
      "iso-comp",
      join(root, "herdr-core", "default.sock"),
    );
    await seedSpace(core.socketPath);

    app = await launchDesktop(root, noService, {
      env: { SIGO_TEST_HOST_DAEMON_RESTART_MS: "6000" },
    });
    const page = await app.firstWindow({ timeout: 15_000 });
    await page.setViewportSize({ width: 1440, height: 900 });

    const pane = page.locator('[data-slot="pane-card"]');
    const output = pane.getByRole("list", { name: "Terminal output" });
    await expect(pane).toHaveCount(1, { timeout: 25_000 });
    await expect(output).toContainText("KEYS[", { timeout: 25_000 });
    expect(await opacity(page, ".workbench-tree")).toBe("1");

    // 1. Baseline: probe PID and initial keyboard input reach the real PTY.
    const initialProbe = await core.probe();
    await enterTerminalInput(page);
    await page.keyboard.type("P1");
    await expect
      .poll(async () => (await core!.probe()).keys, { timeout: 15_000 })
      .toContain(hex("P1"));
    await expect(output).toContainText(`KEYS[${hex("P1")}]`, { timeout: 15_000 });

    const [hostDaemonPidBefore] = await hostDaemonPids(root);
    expect(hostDaemonPidBefore).toBeDefined();

    // 2. Kill only the Sigo Host daemon subprocess (isolated core stays running).
    process.kill(hostDaemonPidBefore!, "SIGKILL");

    const transportBanner = page.locator(
      '[data-slot="workbench-connection-banner"][data-scope="client_transport"]',
    );
    await expect(transportBanner).toBeVisible({ timeout: 10_000 });
    await expect(transportBanner).toHaveText("Reconnecting…");
    await expect(page.getByText("Terminal connection closed.")).toHaveCount(0);
    await expect(page.getByText("Inbox disconnected", { exact: false })).toHaveCount(0);

    // A transport outage keeps the existing frames and uses the global reconnect notice.
    await expect(page.getByRole("region", { name: "Can't reach local core" })).toHaveCount(0);
    expect(await opacity(page, ".workbench-tree")).toBe("0.75");

    // 3. While Host daemon is offline: data channel is disconnected, so typed keys do not reach the probe; the bounded reconnect buffer holds them for recovery.
    const keysWhileDown = (await core.probe()).keys;
    await page.keyboard.type("D2");
    await page.waitForTimeout(500);
    expect((await core.probe()).keys).toBe(keysWhileDown);

    // Host daemon is still within its restart backoff window here; capture offline screenshot evidence.
    await expect(transportBanner).toBeVisible();
    await page.screenshot({ path: join(evidence, "desktop-host-daemon-down.png") });

    // 4. Host daemon auto-restarts: banner clears automatically, new Host daemon PID comes up, and panes remount with a fresh initial frame.
    await expect
      .poll(
        async () => {
          const pids = await hostDaemonPids(root);
          return pids.length === 1 && pids[0] !== hostDaemonPidBefore;
        },
        { timeout: 20_000 },
      )
      .toBe(true);
    await expect(transportBanner).toHaveCount(0, { timeout: 20_000 });
    await expect(page.getByRole("region", { name: "Can't reach local core" })).toHaveCount(0);

    core.update("l");
    await expect(output).toContainText(`KEYS[${hex("P1")}`, { timeout: 15_000 });

    // Type again after recovery and confirm the buffered offline keys flush exactly once in order before live input, with the same PTY PID throughout.
    await enterTerminalInput(page);
    await page.keyboard.type("R3");
    await expect
      .poll(async () => (await core!.probe()).keys, { timeout: 15_000 })
      .toContain(hex("R3"));
    const finalProbe = await core.probe();
    expect(finalProbe.pid).toBe(initialProbe.pid);
    expect(countOccurrences(finalProbe.keys, hex("D2"))).toBe(1);
    expect(countOccurrences(finalProbe.keys, hex("R3"))).toBe(1);
    expect(finalProbe.keys.indexOf(hex("D2"))).toBeLessThan(finalProbe.keys.indexOf(hex("R3")));
    await page.screenshot({ path: join(evidence, "desktop-host-daemon-recovered.png") });
  } finally {
    await cleanUp(
      () => app?.close(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
