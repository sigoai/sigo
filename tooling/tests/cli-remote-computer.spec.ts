import { expect, test } from "@playwright/test";
import { z } from "zod";

import { createEnvironment, link } from "../../apps/server/test/environments.ts";
import { coreRpc, seedSinglePaneSpace } from "./core-fixture.ts";
import { withComputers } from "./remote-computer-fixture.ts";

const devices = z.object({
  pending: z.array(z.object({ deviceId: z.string(), code: z.string() })),
  devices: z.array(z.object({ id: z.string() })),
});

test("compiled CLI distinguishes legacy, offline and unverified Computer versions", async () => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated herdr-core.");
  await withComputers(
    async ({ account, from, id, run, registerLegacy, service }) => {
      const legacy = await registerLegacy();
      const incompatible = run(from, "computer", "connect", legacy.environmentId);
      expect(incompatible.stdout).toContain("Update this computer");
      expect(incompatible.stdout).toContain("Run sigo update on that Computer");

      const offline = createEnvironment();
      expect((await link(service, account, offline, "Offline computer")).status).toBe(200);
      await expect
        .poll(() => run(from, "computer", "connect", offline.id).stdout)
        .toContain("computer_offline");

      const db = await service.d1();
      await db
        .prepare(
          "UPDATE environment_links SET channel_key_certificate = NULL WHERE environment_id = ?",
        )
        .bind(id)
        .run();
      const unknown = run(from, "computer", "connect", id);
      expect(unknown.stdout).toContain(
        "Could not verify the selected Computer's channel identity or version.",
      );
      expect(unknown.stdout).toContain("Wait for the Computer to finish connecting");
    },
    { restoreRetiredHost: true, bindings: { SIGO_ENVIRONMENT_QUOTA: "4" } },
  );
});

test("compiled Computers share one approval over Relay and revocation fences the next request", async () => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated herdr-core.");
  test.setTimeout(120_000);
  await withComputers(async ({ from, to, id, run, restartSource, stopSource, stopDestination }) => {
    const pending = run(from, "computer", "connect", id);
    expect(pending.code, pending.output).toBe(6);
    const first = devices.parse(JSON.parse(run(to, "device", "list").stdout));
    expect(first.pending).toHaveLength(1);
    const request = first.pending[0]!;
    expect(pending.stdout).toContain(request.code);
    expect(run(from, "computer", "connect", id).code).toBe(6);
    expect(devices.parse(JSON.parse(run(to, "device", "list").stdout)).pending).toEqual(
      first.pending,
    );
    expect(run(to, "device", "approve", request.deviceId, "--yes").code).toBe(0);

    const connected = run(from, "computer", "connect", id);
    expect(connected.code, connected.output).toBe(0);
    expect(JSON.parse(connected.stdout)).toMatchObject({ type: "computer_connect", id });
    await restartSource();
    const remote = run(from, "device", "list", "--computer", id);
    expect(remote.code, remote.output).toBe(0);
    expect(devices.parse(JSON.parse(remote.stdout)).devices).toContainEqual({
      id: request.deviceId,
    });
    await restartSource({ ...from, SIGO_ALLOW_REMOTE_WRITES: "0" });
    const update = run(from, "computer", "update", id);
    expect(update.code, update.output).toBe(7);
    expect(update.stdout).toContain("remote_write_disabled");
    expect(run(to, "device", "revoke", request.deviceId, "--yes").code).toBe(0);
    const revoked = run(from, "device", "list", "--computer", id);
    expect(revoked.code, revoked.output).toBe(1);
    expect(revoked.stdout).toContain("revoked");
    await stopDestination();
    await stopSource();
    const offline = { ...from, SIGO_ALLOW_REMOTE_WRITES: "1" };
    for (const args of [
      ["rename", id, "Bypassed approval"],
      ["unlink", id, "--yes"],
    ]) {
      const blocked = run(offline, "computer", ...args);
      expect(blocked.code, blocked.output).toBe(5);
      expect(JSON.parse(blocked.stdout)).toMatchObject({
        type: "error",
        error: { code: "computer_offline", next: "sigo daemon start" },
      });
    }
    const retained = run(offline, "computer", "view", id);
    expect(retained.code, retained.output).toBe(0);
    expect(retained.stdout).not.toContain("Bypassed approval");

    await restartSource();
    const renamed = run(from, "computer", "rename", id, "Offline fixture");
    expect(renamed.code, renamed.output).toBe(0);
    const unlinked = run(from, "computer", "unlink", id, "--yes");
    expect(unlinked.code, unlinked.output).toBe(0);
    const computers = run(from, "computer", "list");
    expect(computers.code, computers.output).toBe(0);
    expect(computers.stdout).not.toContain(id);
  });
});

test("remote Computer admits signed update only when both daemon gates are enabled", async () => {
  test.skip(
    !process.env.SIGO_TEST_HC || !process.env.SIGO_TEST_CLI_UPDATE,
    "Run the Linux signed runtime fixture.",
  );
  test.setTimeout(120_000);
  await withComputers(async ({ from, to, id, run, runNew, restartDestination }) => {
    expect(runNew(from, "computer", "connect", id).code).toBe(6);
    const { pending } = devices.parse(JSON.parse(run(to, "device", "list").stdout));
    expect(pending).toHaveLength(1);
    expect(run(to, "device", "approve", pending[0]!.deviceId, "--yes").code).toBe(0);
    const older = runNew(from, "computer", "connect", id);
    expect(older.code, older.output).toBe(0);
    expect(JSON.parse(older.stdout)).toMatchObject({
      type: "computer_connect",
      version: "1.0.0",
      updateAvailable: true,
    });

    await restartDestination({ ...to, SIGO_ALLOW_REMOTE_WRITES: "0" });
    const targetDisabled = runNew(from, "computer", "update", id);
    expect(targetDisabled.code, targetDisabled.output).toBe(7);
    await restartDestination();
    const updated = runNew(from, "computer", "update", id);
    expect(updated.code, updated.output).toBe(0);
    expect(JSON.parse(updated.stdout)).toMatchObject({ type: "computer_update", id });
    await expect
      .poll(
        () => {
          const connected = runNew(from, "computer", "connect", id);
          return JSON.parse(connected.stdout);
        },
        { timeout: 30_000 },
      )
      .toMatchObject({
        type: "computer_connect",
        version: "1.1.0",
        updateAvailable: false,
      });

    const sourceStatus = () => {
      const result = run(from, "status");
      expect(result.code, result.output).toBe(0);
      return z.object({ holder: z.object({ pid: z.number() }) }).parse(JSON.parse(result.stdout));
    };
    const before = sourceStatus();
    const terminalList = runNew(from, "terminal", "list");
    expect(terminalList.code, terminalList.output).toBe(0);
    expect(terminalList.stderr.trim()).toBe("Updating the Host daemon.");
    expect(JSON.parse(terminalList.stdout)).toMatchObject({
      terminals: expect.arrayContaining([expect.objectContaining({ name: "source-terminal" })]),
    });
    const spaceList = runNew(from, "space", "list");
    expect(spaceList.code, spaceList.output).toBe(0);
    expect(spaceList.stderr).toBe("");
    expect(sourceStatus().holder.pid).not.toBe(before.holder.pid);
  });
});

test("compiled Terminal and Space commands read the approved Computer's own core", async ({
  page,
}) => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated herdr-core.");
  test.setTimeout(120_000);
  await withComputers(
    async ({
      from,
      to,
      id,
      sourceSocket,
      destinationSocket,
      sourceOrigin,
      browserAccountSession,
      run,
    }) => {
      await seedSinglePaneSpace(sourceSocket);
      await seedSinglePaneSpace(destinationSocket);
      const pending = run(from, "terminal", "list", "--computer", id);
      expect(pending.code, pending.output).toBe(6);
      const partial = run(from, "terminal", "list");
      expect(partial.code, partial.output).toBe(0);
      expect(JSON.parse(partial.stdout)).toMatchObject({
        terminals: expect.arrayContaining([expect.objectContaining({ name: "source-terminal" })]),
        issues: [
          expect.objectContaining({
            computerId: id,
            error: expect.objectContaining({ code: "approval_required" }),
          }),
        ],
      });
      const { pending: approvals } = devices.parse(JSON.parse(run(to, "device", "list").stdout));
      expect(approvals).toHaveLength(1);
      expect(run(to, "device", "approve", approvals[0]!.deviceId, "--yes").code).toBe(0);

      const listed = run(from, "terminal", "list");
      expect(listed.code, listed.output).toBe(0);
      const { terminals } = z
        .object({
          terminals: z.array(
            z.object({ selector: z.string(), name: z.string(), address: z.string() }),
          ),
        })
        .parse(JSON.parse(listed.stdout));
      expect(terminals).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: "source-terminal", address: "t7" }),
          expect.objectContaining({ name: "destination-terminal", address: "t7" }),
        ]),
      );
      const target = terminals.find(({ name }) => name === "destination-terminal")!;
      const screen = await coreRpc(destinationSocket, "terminal.read", {
        terminal: "t7",
        lines: 0,
      });
      const { text } = z.object({ text: z.string() }).parse(screen.result);
      // Use the Account credential for the Relay read when the isolated CLI has no stored login.
      const json = run(from, "terminal", "view", target.selector);
      expect(json.code, json.output).toBe(0);
      expect(JSON.parse(json.stdout)).toMatchObject({ type: "terminal_view", text });
      const spaces = run(from, "space", "list", "--computer", id);
      expect(spaces.code, spaces.output).toBe(0);
      const { spaces: remoteSpaces } = z
        .object({
          spaces: z.array(z.object({ id: z.string(), targetId: z.string() })),
        })
        .parse(JSON.parse(spaces.stdout));
      const remoteSpace = remoteSpaces.find(({ id: spaceId }) => spaceId === "probe-space");
      expect(remoteSpace).toBeDefined();
      const opened = run(from, "space", "open", `${id}/probe-space`, "--print");
      expect(opened.code, opened.output).toBe(0);
      const url = new URL(z.object({ url: z.string() }).parse(JSON.parse(opened.stdout)).url);
      expect(url.origin).toBe(sourceOrigin);
      expect(url.searchParams.has("token")).toBe(false);
      expect(url.pathname).toBe(`/computers/${id}`);
      expect(url.searchParams.get("space")).toBe("probe-space");
      expect(url.searchParams.get("core")).toBe(remoteSpace?.targetId);
      await page.addInitScript(
        ({ service, session }) => {
          localStorage.setItem(`sigo-account:${service}`, session);
        },
        { service: from.SIGO_SERVICE_ORIGIN, session: browserAccountSession },
      );
      await page.goto(url.href);
      let browserDevice: string | undefined;
      await expect
        .poll(() => {
          const { pending } = devices.parse(JSON.parse(run(to, "device", "list").stdout));
          browserDevice = pending[0]?.deviceId;
          return browserDevice;
        })
        .toBeTruthy();
      expect(run(to, "device", "approve", browserDevice!, "--yes").code).toBe(0);
      await expect(page.locator('[data-scene-space="probe-space"]:not([hidden])')).toBeVisible();
    },
  );
});
