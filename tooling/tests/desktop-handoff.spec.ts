import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import {
  applyInboxEvent,
  HANDOFF_DWELL_MS,
  HANDOFF_TTL_MS,
  inboxEventSchema,
  terminalDirectorySchema,
  type TerminalInbox,
} from "../../contexts/terminals/src/contract.ts";
import { startCore } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import {
  createDevice,
  environmentRequest,
  environmentStream,
  openTestChannel,
  proveDevice,
} from "./environment-client.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { openDeviceRecords } from "./records-channel.ts";

// Handoff (SIGO-79): Desktop's managed Host daemon receives workbench focus and computer away state, and includes handoff entries in the relayed Inbox stream.
// Screen lock is injected via powerMonitor lock-screen / unlock-screen events (without locking the real screen). On the phone side, a Node trusted device
// subscribes to the Inbox stream and opens the view stream through the same tunnel and APIs as the mobile app.

test.setTimeout(150_000);

test("desktop handoff: brief glance emits nothing; focusing over 30s then locking surfaces the same terminal; unlocking or opening on phone clears it @desktop", async ({
  browser,
}) => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1",
    "Requires a graphical session able to run Electron.",
  );
  const root = mkdtempSync("/tmp/sigo-handoff-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let linked: LinkedEnvironment | undefined;
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  try {
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    core = await startCore(
      join(root, "core"),
      "handoff-probe",
      join(root, "herdr-core", "default.sock"),
    );
    linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socketPath });
    const phone = await createDevice();
    const first = await linked.trust(phone, { name: "Ada 的 iPhone", kind: "phone" });

    // Switch to desktop's managed Host daemon (same state directory, already linked to account): only it receives workbench focus.
    await linked.hostDaemon.stop();
    await first.closed;
    app = await launchDesktop(root, linked.site.service.origin);
    const desktop = app;
    const target = linked.target;
    await expect(async () => {
      const reply = await environmentRequest(target, "/api/approval");
      expect(reply.status).toBe(200);
    }).toPass({ timeout: 30_000 });

    const { session, status } = await openTestChannel(target, phone);
    expect(status.status).toBe("trusted");
    let coreId = "";
    await expect(async () => {
      const proof = await proveDevice(target, phone, "directory", session);
      const reply = await environmentRequest(target, "/api/terminals", proof, session);
      expect(reply.status).toBe(200);
      const { cores } = terminalDirectorySchema.parse(reply.body);
      coreId =
        cores.find(({ terminals }) => terminals.some(({ terminalId: address }) => address === "t7"))
          ?.coreId ?? "";
      expect(coreId).not.toBe("");
    }).toPass({ timeout: 20_000 });
    const reference = { environmentId: target.environmentId, coreId, terminalId: "t7" };

    // Phone's Inbox stream: updates local Inbox in the background from events.
    const inboxProof = await proveDevice(target, phone, "inbox", session);
    const stream = await environmentStream(target, "/api/inbox/stream", inboxProof, session);
    expect(stream.status).toBe(200);
    const phoneInbox: { inbox?: TerminalInbox } = {};
    void (async () => {
      try {
        for await (const line of stream.lines)
          phoneInbox.inbox = applyInboxEvent(phoneInbox.inbox, inboxEventSchema.parse(line));
      } catch {
        // Stream ends with an error when closing the tunnel at test end; assertions only check received events.
      }
    })();
    await expect.poll(() => phoneInbox.inbox).toBeDefined();
    const handoff = () => phoneInbox.inbox?.handoff;
    const power = (event: "lock-screen" | "unlock-screen") =>
      desktop.evaluate(({ powerMonitor }, name) => powerMonitor.emit(name), event);

    const window = await app.firstWindow({ timeout: 10_000 });
    const openProbe = () =>
      window
        .getByRole("complementary", { name: "Sidebar" })
        .getByRole("link", { name: "handoff-probe", exact: true })
        .press("Enter");
    try {
      // Brief glance: open terminal for a few seconds and lock screen -> no handoff.
      await openProbe();
      await expect(window.getByRole("dialog", { name: "handoff-probe peek" })).toBeVisible();
      await power("lock-screen");
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      expect(handoff()).toBeUndefined();
      await power("unlock-screen");

      // Dismiss the Peek, reopen it, and dwell over 30s before locking.
      await window.getByRole("button", { name: "Close peek" }).press("Enter");
      await expect(window.getByRole("dialog", { name: "handoff-probe peek" })).toBeHidden();
      await openProbe();
      const focusedAt = Date.now();
      await expect(window.getByRole("dialog", { name: "handoff-probe peek" })).toBeVisible();
      await new Promise((resolve) => setTimeout(resolve, HANDOFF_DWELL_MS + 1_500));
      await power("lock-screen");
      const lockedAt = Date.now();
      await expect.poll(handoff, { timeout: 10_000 }).toBeDefined();
      expect(handoff()).toMatchObject({ reference, title: "handoff-probe" });
      const { leftAt, expiresAt } = handoff()!;
      expect(leftAt).toBeGreaterThanOrEqual(focusedAt + HANDOFF_DWELL_MS);
      expect(leftAt).toBeLessThanOrEqual(lockedAt);
      expect(expiresAt - leftAt).toBe(HANDOFF_TTL_MS);

      // Return to computer (unlock) -> handoff clears.
      await power("unlock-screen");
      await expect.poll(handoff, { timeout: 10_000 }).toBeUndefined();

      // Focus unchanged and still dwelt long enough: locking again resurfaces handoff; opening that terminal on phone clears it.
      await power("lock-screen");
      await expect.poll(handoff, { timeout: 10_000 }).toMatchObject({ reference });
      const { status, channel: viewer } = await openDeviceRecords(target, phone, session);
      try {
        expect(status).toBe(200);
        viewer!.send({ kind: "mount", mountId: 1, visible: true, reference: handoff()!.reference });
        await expect.poll(handoff, { timeout: 10_000 }).toBeUndefined();
      } finally {
        viewer?.close();
      }
      await power("unlock-screen");
    } finally {
      stream.close();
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
