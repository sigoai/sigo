import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import {
  terminalDirectorySchema,
  type ControlRecord,
} from "../../contexts/terminals/src/contract.ts";
import { layoutRpc, startCore } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import {
  createDevice,
  environmentRequest,
  proveDevice,
  randomToken,
  type EnvironmentTarget,
  type TestDevice,
} from "./environment-client.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { openDeviceRecords } from "./records-channel.ts";

// G7 (SIGO-115): Viewer presence. Environment (Host daemon) aggregates "terminal address -> who is observing"
// from visible mounts on the data channel and delivers it with control records, where each mount sees observers
// other than itself. Local workbench (Local owner, shared identity with desktop windows) appears to devices as
// "This computer" (ADR-0014). Devices open data channels in Node via the E2EE tunnel (same pattern as control-holder.spec),
// and the UI asserts `<device> is observing` in the tab bar.

test.setTimeout(120_000);

/** Find the core containing probe t7 from the environment's terminal directory (real core ID is not its name). */
async function probeCore(target: EnvironmentTarget, device: TestDevice, session: string) {
  let coreId: string | undefined;
  await expect(async () => {
    const proof = await proveDevice(target, device, "directory", session);
    const reply = await environmentRequest(target, "/api/terminals", proof, session);
    expect(reply.status).toBe(200);
    const { cores } = terminalDirectorySchema.parse(reply.body);
    coreId = cores.find(({ terminals }) =>
      terminals.some(({ address }) => address === "t7"),
    )?.coreId;
    expect(coreId).toBeDefined();
  }).toPass({ timeout: 20_000 });
  return coreId!;
}

/** Open a data channel through Relay, mount t7, and record the latest control record in the background. */
async function observe(
  target: EnvironmentTarget,
  device: TestDevice,
  session: string,
  coreId: string,
) {
  const reference = { environmentId: target.environmentId, coreId, address: "t7" };
  const { status, channel } = await openDeviceRecords(target, device, session);
  expect(status).toBe(200);
  const records = channel!;
  records.send({ kind: "mount", mountId: 1, visible: true, reference });
  const state = {
    get control() {
      return records.records.findLast(
        (record): record is ControlRecord => record.kind === "control" && record.mountId === 1,
      );
    },
  };
  await expect.poll(() => state.control).toBeDefined();
  return { state, close: () => records.close() };
}

test("受信设备在控制记录里看到别的受信设备在看，关掉后消失；未受信设备打不开数据通道", async ({
  browser,
}) => {
  const root = mkdtempSync("/tmp/sigo-presence-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let linked: LinkedEnvironment | undefined;
  try {
    core = await startCore(join(root, "core"), "presence-probe");
    linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socketPath });
    const { target } = linked;
    const [phone, laptop, tablet, stranger] = await Promise.all([
      createDevice(),
      createDevice(),
      createDevice(),
      createDevice(),
    ]);
    const phoneSession = await linked.trust(phone, { name: "Ada 的 iPhone", kind: "phone" });
    const laptopSession = await linked.trust(laptop, { name: "MacBook Pro", kind: "computer" });
    const tabletSession = await linked.trust(tablet, { name: "iPad", kind: "phone" });
    const coreId = await probeCore(target, phone, phoneSession);

    const a = await observe(target, phone, phoneSession, coreId);
    expect(a.state.control?.viewers).toEqual([]);
    const b = await observe(target, laptop, laptopSession, coreId);
    // Same device opens a second stream (two panes viewing the same terminal): others still see only one entry for it.
    const b2 = await observe(target, laptop, laptopSession, coreId);
    try {
      await expect
        .poll(() => a.state.control?.viewers)
        .toEqual([{ kind: "device", name: "MacBook Pro" }]);
      expect(b.state.control?.viewers).toEqual([{ kind: "device", name: "Ada 的 iPhone" }]);
      expect(b2.state.control?.viewers).toEqual([{ kind: "device", name: "Ada 的 iPhone" }]);

      // Untrusted device has no session: cannot even obtain an observe challenge, and self-signed proof cannot open the data channel.
      const challenged = await environmentRequest(target, "/api/challenge", { purpose: "observe" });
      expect(challenged.status).toBe(401);
      const refused = await openDeviceRecords(
        target,
        stranger,
        null,
        await stranger.prove("observe", randomToken()),
      );
      expect(refused.status).not.toBe(200);
      expect(refused.channel).toBeUndefined();
      // Borrowing a trusted device's session and signing with its own key: proof mismatch is also rejected.
      const borrowed = await openDeviceRecords(
        target,
        stranger,
        phoneSession,
        await proveDevice(target, stranger, "observe", phoneSession),
      );
      expect(borrowed.status).not.toBe(200);
      expect(borrowed.channel).toBeUndefined();
      // Rejected requests do not enter the presence projection. Ordering barrier: open another trusted stream (iPad) after the rejected ones;
      // control events arrive in order on the phone stream, so by the time the phone sees iPad, any mutation from rejected requests would already have been delivered.
      const c = await observe(target, tablet, tabletSession, coreId);
      const names = () =>
        a.state.control?.viewers
          ?.map((viewer) => ("name" in viewer ? viewer.name : viewer.kind))
          .toSorted();
      await expect.poll(names).toEqual(["MacBook Pro", "iPad"]);
      expect(a.state.control?.viewers).toHaveLength(2);
      c.close();
      await expect.poll(names).toEqual(["MacBook Pro"]);

      // Laptop closes both streams: it disappears from the projection received by the phone.
      b.close();
      b2.close();
      await expect.poll(() => a.state.control?.viewers).toEqual([]);
    } finally {
      a.close();
      b.close();
      b2.close();
    }
  } finally {
    await linked?.dispose();
    try {
      await core?.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("本机工作台：手机打开 Space 里的终端后标签栏写「Ada 的 iPhone 正在查看」，手机看到「这台电脑」在看，关掉或离开后消失", async ({
  page,
  browser,
}) => {
  test.skip(!process.env.SIGO_TEST_HC, "需要隔离的真实 hc（写布局文档）。");
  const root = mkdtempSync("/tmp/sigo-presence-web-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let linked: LinkedEnvironment | undefined;
  try {
    core = await startCore(join(root, "core"), "presence-web");
    // One Space, one Tab, left and right panes both showing t7: tab bar merges observers from both panes into one entry.
    const { version } = (await layoutRpc(core.socketPath, "doc.get")).result as { version: number };
    const pane = (id: string) => ({ id, type: "block", content: { terminal: "t7" } });
    await layoutRpc(core.socketPath, "doc.set", {
      version,
      value: {
        spaces: [
          {
            id: "sp-presence",
            name: "presence",
            folder: "",
            tabs: [
              {
                id: "tb-presence",
                name: "Main",
                root: { type: "row", id: "tb-presence", children: [pane("p-a"), pane("p-b")] },
              },
            ],
          },
        ],
      },
    });
    linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socketPath });
    const phone = await createDevice();
    const session = await linked.trust(phone, { name: "Ada 的 iPhone", kind: "phone" });
    await page.setViewportSize({ width: 1440, height: 900 });
    // Local workbench: local page on the same Host daemon with Local owner identity.
    const workbench = await linked.signInLocal(page);
    await page.goto(workbench);
    await expect(page.locator('[data-slot="pane-card"]')).toHaveCount(2, { timeout: 20_000 });
    await expect(page.locator('[data-slot="pane-grid"]').first()).toBeVisible({ timeout: 20_000 });
    const tabs = page.getByRole("region", { name: "Tab bar" });
    const chip = tabs.locator('[data-slot="viewer-presence"]');
    await expect(chip).toHaveCount(0);
    // Decision 0063: no permanent bottom status bar; observer presence sits on demand at the right end of the tab bar.
    await expect(page.getByRole("contentinfo", { name: "Status bar" })).toHaveCount(0);

    const a = await observe(
      linked.target,
      phone,
      session,
      await probeCore(linked.target, phone, session),
    );
    try {
      await expect(chip).toHaveText("Ada 的 iPhone is observing", { timeout: 15_000 });
      // Phone side sees "This computer" observing (the Local owner's mount).
      await expect
        .poll(() => a.state.control?.viewers, { timeout: 15_000 })
        .toEqual([{ kind: "computer" }]);
      await page.screenshot({
        path: join(process.env.SIGO_EVIDENCE_DIR ?? root, "web-viewer-presence.png"),
      });
      a.close();
      await expect(chip).toHaveCount(0, { timeout: 15_000 });
    } finally {
      a.close();
    }

    // When the page unmounts (leaves this Space), the observer releases immediately and "This computer" disappears from the phone's presence list.
    const b = await observe(
      linked.target,
      phone,
      session,
      await probeCore(linked.target, phone, session),
    );
    try {
      await expect
        .poll(() => b.state.control?.viewers, { timeout: 15_000 })
        .toEqual([{ kind: "computer" }]);
      await page.goto(new URL("/no-such-page", workbench).href);
      await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
      // Control record viewers are empty when no other observer remains.
      await expect.poll(() => b.state.control?.viewers ?? [], { timeout: 15_000 }).toEqual([]);
    } finally {
      b.close();
    }
  } finally {
    await linked?.dispose();
    try {
      await core?.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

// Presence assertions duplicating the local workbench test were merged above; Desktop only keeps releasing the observer after leaving the terminal page (Desktop-specific path).
test("桌面：渲染进程离开终端页后释放挂载，手机看到的在场名单不再有「这台电脑」 @desktop", async ({
  browser,
}) => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "需要可运行 Electron 的图形会话。");
  const root = mkdtempSync("/tmp/sigo-presence-desk-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let linked: LinkedEnvironment | undefined;
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    // Desktop scans local cores via XDG_RUNTIME_DIR: place core under `<root>/herdr-core/`.
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    core = await startCore(
      join(root, "core"),
      "desk-presence",
      join(root, "herdr-core", "default.sock"),
    );
    linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socketPath });
    const phone = await createDevice();
    const session = await linked.trust(phone, { name: "Ada 的 iPhone", kind: "phone" });

    // Swap to the Desktop-managed Host daemon (same state directory and account link) and wait for it to reconnect to Relay.
    await linked.hostDaemon.stop();
    app = await launchDesktop(root, linked.site.service.origin);
    const target = linked.target;
    await expect(async () => {
      const reply = await environmentRequest(target, "/api/challenge", { purpose: "connect" });
      expect(reply.status).toBe(200);
    }).toPass({ timeout: 30_000 });

    const window = await app.firstWindow({ timeout: 10_000 });
    await window
      .getByRole("complementary", { name: "Sidebar" })
      .getByRole("link", { name: "desk-presence", exact: true })
      .press("Enter");
    await expect(window.locator('[data-slot="pane-grid"]')).toBeVisible({ timeout: 20_000 });
    // SIGO-118 B1: When the renderer process leaves the terminal page, Desktop's observer releases immediately and "This computer" disappears from the phone's presence list.
    const b = await observe(target, phone, session, await probeCore(target, phone, session));
    try {
      await expect
        .poll(() => b.state.control?.viewers, { timeout: 15_000 })
        .toEqual([{ kind: "computer" }]);
      await window.goto(new URL("/", window.url()).href);
      await expect(window).toHaveURL(/\/computers\/[0-9a-f-]{36}$/, { timeout: 20_000 });
      // Control record viewers are empty when no other observer remains.
      await expect.poll(() => b.state.control?.viewers ?? [], { timeout: 15_000 }).toEqual([]);
    } finally {
      b.close();
    }
  } finally {
    await app?.close();
    await linked?.dispose();
    try {
      await core?.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});
