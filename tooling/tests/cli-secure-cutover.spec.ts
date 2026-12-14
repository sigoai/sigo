import { createHash } from "node:crypto";
import { existsSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { AccountApi } from "../../contexts/accounts/src/client.ts";
import { createDevice, environmentRequest, proveGrant } from "./environment-client.ts";
import { runSigoCapture } from "./host-daemon-fixture.ts";
import { fixtureSecureChannel, withComputers } from "./remote-computer-fixture.ts";

const directorySchema = z.object({
  terminals: z.array(
    z.object({
      selector: z.string(),
      name: z.string(),
      targetId: z.string(),
      address: z.string(),
    }),
  ),
});
const devicesSchema = z.object({
  policy: z.string(),
  devices: z.array(z.object({ id: z.string(), name: z.string().nullable() })),
});

for (const rollback of [false, true]) {
  test(
    rollback
      ? "signed v2 update rolls back after standby commit is rejected"
      : "signed legacy update reaches v2 after replacing the supervisor",
    async () => {
      const version = process.env.SIGO_TEST_CUTOVER_VERSION;
      const previousVersion = process.env.SIGO_TEST_CUTOVER_PREVIOUS_VERSION;
      const previousExecutable = process.env.SIGO_TEST_CLI;
      const executable = process.env.SIGO_TEST_CLI_UPDATE;
      test.skip(
        !version ||
          !previousVersion ||
          !previousExecutable ||
          !process.env.SIGO_TEST_HC ||
          !executable,
        "Run the isolated Linux signed cutover runner.",
      );
      test.setTimeout(180_000);
      if (!version || !previousVersion || !previousExecutable || !executable)
        throw new Error("Missing signed candidate.");

      await withComputers(
        async ({
          service,
          account,
          to,
          from,
          id,
          run,
          runNew,
          destinationProbe,
          destinationLog,
          restartDestination,
          restartSource,
          stopSource,
          stopDestination,
        }) => {
          const api = new AccountApi(service.origin, { bearer: () => account.sessionToken });
          const linked = async () =>
            (await api.readEnvironments()).environments.find((entry) => entry.id === id);
          const selected = await linked();
          if (!selected) throw new Error("Legacy Computer was not linked.");
          const original = run(from, "computer", "connect", id);
          expect(original.code, original.output).toBe(0);
          expect(JSON.parse(original.stdout)).toMatchObject({ version: previousVersion });

          const witness = await createDevice();
          const target = {
            relay: service.relayOrigin,
            webOrigin: service.webOrigin,
            environmentId: id,
            pin: selected.publicKey,
            accountToken: await api.readAccountToken(),
            account: { service: service.origin, session: account.sessionToken },
          };
          const grant = await api.requestBootstrapGrant(id, witness.key);
          const proof = await proveGrant(target, witness);
          const enrolled = await environmentRequest(target, "/api/grant", {
            ...proof,
            grant,
            device: { name: "Existing client", kind: "browser" },
          });
          expect(enrolled.status).toBe(200);
          expect(run(to, "device", "approval", "on").code).toBe(0);
          const trust = devicesSchema.parse(JSON.parse(run(to, "device", "list").stdout));
          expect(trust.policy).toBe("approve");
          expect(trust.devices).toHaveLength(2);

          const listed = run(from, "terminal", "list", "--computer", id);
          expect(listed.code, listed.output).toBe(0);
          const terminal = directorySchema
            .parse(JSON.parse(listed.stdout))
            .terminals.find(({ name }) => name === "destination-terminal");
          expect(terminal).toBeDefined();
          if (!terminal) throw new Error("Legacy CLI did not discover the probe.");
          const originalPty = await destinationProbe();
          const sent = run(from, "terminal", "send", terminal.selector, "p");
          expect(sent.code, sent.output).toBe(0);
          const keys = originalPty.keys + "70";
          await expect.poll(destinationProbe).toMatchObject({ pid: originalPty.pid, keys });

          const store = (home: string | undefined) => join(String(home), ".sigo", "runtime");
          const runtime = store(to.HOME);
          const current = join(runtime, "current");
          expect(readlinkSync(current)).toBe(`versions/${previousVersion}`);
          const accepted = run(from, "computer", "update", id);
          expect(accepted.code, accepted.output).toBe(0);
          expect(JSON.parse(accepted.stdout)).toMatchObject({ type: "computer_update", id });

          if (rollback) {
            await expect
              .poll(destinationLog, { timeout: 60_000 })
              .toMatch(
                /Runtime worker upgrade rolled back:.*Relay|Runtime worker upgrade rolled back: Worker \/commit failed/u,
              );
            console.log(
              destinationLog()
                .split("\n")
                .find((line) => line.startsWith("Runtime worker upgrade rolled back:")),
            );
            await expect
              .poll(() => existsSync(join(runtime, "pending")), { timeout: 60_000 })
              .toBe(false);
            expect(readlinkSync(current)).toBe(`versions/${previousVersion}`);
            const usable = run(from, "terminal", "view", terminal.selector);
            expect(usable.code, usable.output).toBe(0);
            expect(usable.stdout).toContain(`KEYS[${keys}]`);
            expect(await destinationProbe()).toMatchObject({ pid: originalPty.pid, keys });
            console.log(
              "Rollback preserved the original selected runtime, trusted terminal read and probe PID.",
            );
            return;
          }

          const replicaMismatch = () =>
            destinationLog().includes(
              "Runtime worker upgrade rolled back: The Replica schema changed",
            );
          await expect
            .poll(() => readlinkSync(current) === `versions/${version}` || replicaMismatch(), {
              timeout: 60_000,
            })
            .toBe(true);
          const requiresLocalBootstrap = replicaMismatch();
          if (requiresLocalBootstrap) {
            await expect
              .poll(() => existsSync(join(runtime, "pending")), { timeout: 60_000 })
              .toBe(false);
            expect(readlinkSync(current)).toBe(`versions/${previousVersion}`);
            console.log(
              "The old supervisor preserved v3 Replica storage and declined the hot promotion.",
            );
          }
          const stillV1 = run(from, "computer", "connect", id);
          expect(stillV1.code, stillV1.output).toBe(0);
          expect(JSON.parse(stillV1.stdout)).toMatchObject({
            version: requiresLocalBootstrap ? previousVersion : version,
          });

          await stopSource();
          const seeded = runNew(from, "update", "--bootstrap");
          expect(seeded.code, seeded.output).toBe(0);
          await restartSource(from, join(store(from.HOME), "current", "sigo"));
          const preRestart = runNew(from, "computer", "connect", id);
          expect(preRestart.stdout).toContain("Update this computer");
          if (requiresLocalBootstrap) {
            const staged = join(runtime, "versions", version, "sigo");
            const digest = (path: string) =>
              createHash("sha256").update(readFileSync(path)).digest("hex");
            expect(digest(staged)).toBe(digest(executable));
            await stopDestination();
            const recovered = runSigoCapture(to, ["update", "--bootstrap"], "", staged);
            expect(recovered.code, recovered.output).toBe(0);
            expect(readlinkSync(current)).toBe(`versions/${version}`);
          }
          await restartDestination(to, join(current, "sigo"));
          const sameComputer = runNew(from, "computer", "connect", id);
          expect(sameComputer.code, sameComputer.output).toBe(0);
          expect(JSON.parse(sameComputer.stdout)).toMatchObject({ id, version });
          const previousTrust = runNew(from, "device", "list", "--computer", id);
          expect(previousTrust.code, previousTrust.output).toBe(0);
          expect(devicesSchema.parse(JSON.parse(previousTrust.stdout))).toEqual(trust);
          expect(await linked()).toMatchObject({
            id,
            publicKey: selected.publicKey,
            generation: selected.generation,
            name: selected.name,
          });

          const client = await fixtureSecureChannel(service, account, id, witness);
          try {
            const result = await client.request(id, "/api/cli/workbench/screen", {
              reference: {
                environmentId: id,
                coreId: terminal.targetId,
                address: terminal.address,
              },
            });
            expect(result.status).toBe(200);
            expect(JSON.stringify(result.body)).toContain(`KEYS[${keys}]`);
          } finally {
            client.dispose();
          }
          expect(await destinationProbe()).toMatchObject({ pid: originalPty.pid, keys });
          console.log(
            "Cutover preserved the original Computer pin, link, trust, policy, PTY PID and exact input.",
          );

          await restartDestination(to, previousExecutable);
          await expect.poll(destinationLog).toContain("Replica worker active");
          expect(await destinationProbe()).toMatchObject({ pid: originalPty.pid, keys });
          console.log(
            "The prior executable reopened the migrated Replica in a fixture without queued mutations.",
          );
        },
        {
          bootstrapRuntime: true,
          destinationRequiresApproval: false,
          rejectStandbyCommit: rollback,
        },
      );
    },
  );
}
