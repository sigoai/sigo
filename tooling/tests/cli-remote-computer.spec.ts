import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { createdPersonalAccessTokenSchema } from "../../contexts/accounts/src/contract.ts";
import { startLocalService } from "./account-fixture.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import { runHostDaemon, runSigoCapture } from "./host-daemon-fixture.ts";

const catalog = z.object({
  computers: z.array(z.object({ id: z.string(), online: z.boolean(), local: z.boolean() })),
});
const devices = z.object({
  pending: z.array(z.object({ deviceId: z.string(), code: z.string() })),
  devices: z.array(z.object({ id: z.string() })),
});

type Run = (env: NodeJS.ProcessEnv, ...args: string[]) => ReturnType<typeof runSigoCapture>;
interface Computers {
  from: NodeJS.ProcessEnv;
  to: NodeJS.ProcessEnv;
  id: string;
  run: Run;
  runNew: Run;
  restartSource(env?: NodeJS.ProcessEnv): Promise<void>;
  restartDestination(env?: NodeJS.ProcessEnv): Promise<void>;
}

async function withComputers(check: (fixture: Computers) => Promise<void>) {
  const root = mkdtempSync("/tmp/sigo-remote-");
  const { service } = await startLocalService({ webOrigin: "https://web.example.test" });
  let source: ReturnType<typeof runHostDaemon> | undefined;
  let destination: ReturnType<typeof runHostDaemon> | undefined;
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  try {
    const account = await createTestAccount(await service.d1());
    const issued = await service.fetch("/api/auth/personal-access-token/create", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${account.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "Remote Computer acceptance", expiresInDays: 30 }),
    });
    expect(issued.status).toBe(200);
    const { token } = createdPersonalAccessTokenSchema.parse(await issued.json());
    core = await startCore(join(root, "core"), "remote-computer-probe");
    const settings = (name: string) => {
      const home = join(root, name);
      mkdirSync(home, { mode: 0o700 });
      return {
        PATH: process.env.PATH,
        HOME: home,
        HC_SOCKET: core?.socketPath,
        SIGO_CORE_SOCKETS: "[]",
        SIGO_STATE_DIR: join(home, "state"),
        SIGO_SERVICE_ORIGIN: service.origin.origin,
        SIGO_PORT: "0",
      };
    };
    const from = settings("source");
    const to = settings("destination");
    for (const env of [from, to]) {
      const link = runSigoCapture({ ...env, SIGO_TOKEN: token }, ["computer", "link", "--json"]);
      expect(link.code, link.output).toBe(0);
    }
    source = runHostDaemon(from, 15_000);
    destination = runHostDaemon(to, 15_000);
    await Promise.all([source.origin, destination.origin]);
    const run = (env: NodeJS.ProcessEnv, ...args: string[]) =>
      runSigoCapture({ ...env, SIGO_TOKEN: token }, [...args, "--json"]);
    const runNew = (env: NodeJS.ProcessEnv, ...args: string[]) =>
      runSigoCapture(
        { ...env, SIGO_TOKEN: token },
        [...args, "--json"],
        "",
        process.env.SIGO_TEST_CLI_UPDATE,
      );
    expect(run(to, "device", "approval", "on").code).toBe(0);
    let id = "";
    await expect
      .poll(() => {
        const listed = catalog.parse(JSON.parse(run(to, "computer", "list").stdout));
        const local = listed.computers.find((item) => item.local);
        id = local?.id ?? "";
        return local?.online;
      })
      .toBe(true);

    await check({
      from,
      to,
      id,
      run,
      runNew,
      async restartSource(env = from) {
        await source?.stop();
        source = runHostDaemon(env, 15_000);
        await source.origin;
      },
      async restartDestination(env = to) {
        await destination?.stop();
        destination = runHostDaemon(env, 15_000);
        await destination.origin;
        await expect
          .poll(
            () =>
              catalog
                .parse(JSON.parse(run(to, "computer", "list").stdout))
                .computers.find((item) => item.local)?.online,
          )
          .toBe(true);
      },
    });
  } finally {
    await cleanUp(
      () => source?.stop(),
      () => destination?.stop(),
      () => core?.stop(),
      () => service.dispose(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
}

test("compiled Computers share one approval over Relay and revocation fences the next request", async () => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated herdr-core.");
  test.setTimeout(120_000);
  await withComputers(async ({ from, to, id, run, restartSource }) => {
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
    const update = run({ ...from, SIGO_ALLOW_REMOTE_WRITES: "1" }, "computer", "update", id);
    expect(update.code, update.output).toBe(7);
    expect(update.stdout).toContain("remote_write_disabled");
    expect(run(to, "device", "revoke", request.deviceId, "--yes").code).toBe(0);
    const revoked = run(from, "device", "list", "--computer", id);
    expect(revoked.code, revoked.output).toBe(1);
    expect(revoked.stdout).toContain("revoked");
  });
});

test("remote Computer admits signed update only when both daemon gates are enabled", async () => {
  test.skip(
    !process.env.SIGO_TEST_HC || !process.env.SIGO_TEST_CLI_UPDATE,
    "Run the Linux signed runtime fixture.",
  );
  test.setTimeout(120_000);
  await withComputers(async ({ from, to, id, run, runNew, restartSource, restartDestination }) => {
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

    await restartSource({ ...from, SIGO_ALLOW_REMOTE_WRITES: "1" });
    const targetDisabled = runNew(from, "computer", "update", id);
    expect(targetDisabled.code, targetDisabled.output).toBe(7);
    await restartDestination({ ...to, SIGO_ALLOW_REMOTE_WRITES: "1" });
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
  });
});
