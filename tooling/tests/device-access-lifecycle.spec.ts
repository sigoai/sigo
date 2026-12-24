import { createHash, createPublicKey } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { cleanUp, startCore } from "./core-fixture.ts";
import {
  createDevice,
  environmentRequest,
  openTestChannel,
  proveGrant,
  readTestDeviceTrust,
  type TestDevice,
} from "./environment-client.ts";
import { runDevicesAsync, runSigo } from "./host-daemon-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";

// Black-box Access lifecycle over Relay Secure channel (SIGO-838 / Parity Matrix Section 8 gap):
// A Trusted device denies a pending device, confirms and revokes another Trusted device (tearing
// down its live Noise NK mux session immediately), then logs itself out; `sigo device list`
// reflects every step, `sigo device restore` lets the revoked device re-enroll cleanly, and that
// device then ends its own trust as signing out does.

interface CliDevicesRecord {
  schemaVersion?: number;
  type: "devices";
  policy: "trust" | "approve";
  devices: { id: string; confirmed: boolean; name: string | null }[];
  pending: { deviceId: string; code: string }[];
  revoked: { id: string; revokedAt: number }[];
}

function deviceIdOf(device: TestDevice): string {
  return createHash("sha256")
    .update(
      createPublicKey({ key: device.key, format: "jwk" }).export({
        format: "der",
        type: "spki",
      }),
    )
    .digest("hex");
}

function readCliDeviceList(env: NodeJS.ProcessEnv): CliDevicesRecord {
  const listed = runSigo(env, "device", "list", "--json");
  expect(listed.code, listed.output).toBe(0);
  const parsed = JSON.parse(listed.output.trim()) as CliDevicesRecord;
  expect(parsed.type).toBe("devices");
  return parsed;
}

test("Trusted device denies pending, confirms and revokes another device with immediate teardown, logs out, and owner restores", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/hb-access-lifecycle-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let linked: LinkedEnvironment | undefined;

  try {
    core = await startCore(join(root, "core"), "access-lifecycle-probe");
    linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socketPath });
    const { target, env, site, owner } = linked;

    async function requestGrant(device: TestDevice): Promise<string> {
      const response = await site.service.fetch(
        `/v1/account/environments/${target.environmentId}/grant`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${owner.sessionToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ key: device.key }),
        },
      );
      expect(response.status).toBe(200);
      const body = (await response.json()) as { grant: string };
      return body.grant;
    }

    // Enroll two Trusted devices (deviceA = actor, deviceB = peer to confirm & revoke).
    const deviceA = await createDevice();
    const deviceB = await createDevice();
    const deviceC = await createDevice();
    const idA = deviceIdOf(deviceA);
    const idB = deviceIdOf(deviceB);
    const idC = deviceIdOf(deviceC);

    const sessionA = await linked.trust(deviceA, { name: "Laptop A", kind: "computer" });
    const sessionB = await linked.trust(deviceB, { name: "Phone B", kind: "phone" });

    try {
      let cli = readCliDeviceList(env);
      expect(cli.policy).toBe("trust");
      expect(cli.devices.map((d) => d.id)).toContain(idA);
      expect(cli.devices.map((d) => d.id)).toContain(idB);
      expect(cli.devices.find((d) => d.id === idB)?.confirmed).toBe(false);

      // Enable new-device approval via Trusted device A over Secure channel.
      const setApprove = await environmentRequest(
        target,
        "/api/policy",
        { policy: "approve" },
        sessionA,
      );
      expect(setApprove.status).toBe(200);
      expect(setApprove.body).toEqual({ policy: "approve" });

      // Device C submits a BootstrapGrant and enters pending approval.
      const proofC = await proveGrant(target, deviceC);
      const pendingC = await environmentRequest(target, "/api/grant", {
        ...proofC,
        grant: await requestGrant(deviceC),
        device: { name: "Tablet C", kind: "tablet" },
      });
      expect(pendingC.status).toBe(202);
      const sessionC = pendingC.session;
      expect(sessionC).toBeDefined();

      cli = readCliDeviceList(env);
      expect(cli.policy).toBe("approve");
      expect(cli.pending.map((p) => p.deviceId)).toEqual([idC]);

      // Step 1: Trusted device A denies pending device C over Secure channel.
      const denied = await environmentRequest(
        target,
        "/api/approvals/deny",
        { deviceId: idC },
        sessionA,
      );
      expect(denied.status).toBe(200);
      expect(denied.body).toEqual({ denied: true });

      const pollC = await environmentRequest(target, "/api/approval", {}, sessionC);
      expect(pollC.status).toBe(200);
      expect(pollC.body).toEqual({ state: "denied" });
      sessionC?.close();

      cli = readCliDeviceList(env);
      expect(cli.pending).toEqual([]);
      expect(cli.revoked.map((r) => r.id)).toContain(idC);

      // Step 2: Trusted device A confirms device B over Secure channel.
      const confirmed = await environmentRequest(
        target,
        "/api/devices/confirm",
        { deviceId: idB },
        sessionA,
      );
      expect(confirmed.status).toBe(200);
      expect(confirmed.body).toEqual({ confirmed: true });

      cli = readCliDeviceList(env);
      expect(cli.devices.find((d) => d.id === idB)?.confirmed).toBe(true);

      // Step 3: Trusted device A revokes device B -> live mux session B tears down immediately!
      const bClosed = Promise.race([
        sessionB.closed.then(
          () => "closed" as const,
          () => "closed" as const,
        ),
        new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 5_000)),
      ]);
      const revoked = await environmentRequest(
        target,
        "/api/devices/revoke",
        { deviceId: idB },
        sessionA,
      );
      expect(revoked.status).toBe(200);
      expect(revoked.body).toEqual({ revoked: true });
      expect(await bClosed).toBe("closed");

      // Subsequent reconnect attempt by revoked device B receives `revoked`.
      expect(await readTestDeviceTrust(target, deviceB)).toBe("revoked");

      cli = readCliDeviceList(env);
      expect(cli.devices.map((d) => d.id)).toEqual([idA]);
      expect(cli.revoked.map((r) => r.id)).toContain(idB);

      // Step 4: Trusted device A logs itself out over Secure channel.
      const aClosed = Promise.race([
        sessionA.closed.then(
          () => "closed" as const,
          () => "closed" as const,
        ),
        new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 5_000)),
      ]);
      const loggedOut = await environmentRequest(target, "/api/logout", {}, sessionA);
      expect(loggedOut.status).toBe(200);
      expect(loggedOut.body).toEqual({ disconnected: true });
      expect(await aClosed).toBe("closed");

      // Device A remains trusted after logout (only its session disconnected) and can reconnect.
      cli = readCliDeviceList(env);
      expect(cli.devices.map((d) => d.id)).toEqual([idA]);
      const reconnectedA = await openTestChannel(target, deviceA);
      expect(reconnectedA.status.status).toBe("trusted");
      reconnectedA.session.close();

      // Step 5: Local owner restores device B via CLI and allows re-enrollment.
      const restored = await runDevicesAsync(env, "restore", idB.slice(0, 12));
      expect(restored.code, restored.output).toBe(0);
      cli = readCliDeviceList(env);
      expect(cli.revoked.map((r) => r.id)).not.toContain(idB);

      const relax = await runDevicesAsync(env, "approval", "off");
      expect(relax.code, relax.output).toBe(0);

      const reenrolling = await linked.trust(deviceB, { name: "Phone B", kind: "phone" });
      cli = readCliDeviceList(env);
      expect(cli.devices.map((d) => d.id)).toContain(idB);

      // Step 6: device B ends its own trust, as signing out does. The computer answers before it
      // closes the channel. The same key is a stranger then, not one that the owner has to restore.
      const ended = await environmentRequest(
        target,
        "/api/devices/revoke",
        { deviceId: idB },
        reenrolling,
      );
      expect(ended.status).toBe(200);
      expect(ended.body).toEqual({ revoked: true });
      await reenrolling.closed.catch(() => undefined);
      cli = readCliDeviceList(env);
      expect(cli.devices.map((d) => d.id)).toEqual([idA]);
      expect(cli.revoked.map((r) => r.id)).not.toContain(idB);
      expect(await readTestDeviceTrust(target, deviceB)).toBe("untrusted");
    } finally {
      sessionA.close();
      sessionB.close();
    }
  } finally {
    await cleanUp(
      () => linked?.dispose(),
      () => core?.stop(),
    );
    rmSync(root, { recursive: true, force: true });
  }
});
