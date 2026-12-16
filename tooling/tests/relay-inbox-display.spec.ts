import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import type { TopicCursor } from "../../contexts/relay/src/contract.ts";
import { followOfflineInbox } from "../../contexts/terminals/src/client.ts";
import {
  INBOX_DISPLAY_SUBSCRIPTION_PATH,
  type OfflineInboxSnapshot,
} from "../../contexts/terminals/src/contract.ts";
import { createDevice } from "./environment-client.ts";
import { fixtureSecureChannel, withComputers } from "./remote-computer-fixture.ts";

const sigoInboxOutputSchema = z.object({
  agents: z.array(
    z.object({
      address: z.string(),
      name: z.string(),
      state: z.string(),
    }),
  ),
});

const PROBE_SCRIPT = String.raw`
import base64, sys
ctl = sys.argv[1]
initial = sys.argv[2]
msg = base64.b64encode("secret prompt".encode()).decode()
def report(state):
    sys.stdout.write(f"\x1b]7501;state={state}:app=claude:kind=question:msg={msg}\x1b\\")
    sys.stdout.flush()
report(initial)
while True:
    with open(ctl) as commands:
        for line in commands:
            cmd = line.strip()
            if cmd in ("blocked", "done", "working", "idle"):
                report(cmd)
`;

test("Relay Inbox display topic stays ordered and consistent with sigo inbox across Computer offline and recovery", async () => {
  const hc = process.env.SIGO_TEST_HC;
  test.skip(!hc, "Requires isolated herdr-core.");
  test.setTimeout(180_000);

  await withComputers(
    async ({
      service,
      account,
      destinationSocket,
      id,
      run,
      to,
      stopDestination,
      restartDestination,
    }) => {
      const coreDir = dirname(destinationSocket);
      const coreEnv = {
        PATH: process.env.PATH,
        HOME: coreDir,
        HC_SOCKET: destinationSocket,
        XDG_RUNTIME_DIR: coreDir,
        XDG_CONFIG_HOME: coreDir,
        XDG_STATE_HOME: coreDir,
        XDG_DATA_HOME: coreDir,
        XDG_CACHE_HOME: coreDir,
      };
      const core = (...args: string[]) =>
        execFileSync(hc!, args, { env: coreEnv, cwd: coreDir, encoding: "utf8", timeout: 15_000 });

      const probePath = join(coreDir, "display-probe.py");
      writeFileSync(probePath, PROBE_SCRIPT);

      const spawnAgent = (name: string, initialState: string) => {
        const ctl = join(coreDir, `ctl-${name}`);
        execFileSync("mkfifo", [ctl]);
        const { address } = z
          .object({ address: z.string() })
          .parse(
            JSON.parse(
              core(
                "run",
                "--bg",
                "--no-parent",
                "--no-notify",
                "--name",
                name,
                "python3",
                "-u",
                probePath,
                ctl,
                initialState,
              ),
            ),
          );
        return { address, ctl };
      };

      // Spawn two blocked agents with distinct timestamps plus one working agent so ordering is non-trivial.
      const firstBlocked = spawnAgent("agent-blocked-older", "blocked");
      await new Promise((resolve) => setTimeout(resolve, 60));
      const secondBlocked = spawnAgent("agent-blocked-newer", "blocked");
      const workingAgent = spawnAgent("agent-working", "working");

      const readCliInbox = () =>
        sigoInboxOutputSchema.parse(JSON.parse(run(to, "inbox").stdout)).agents;

      // Wait until local `sigo inbox` observes both blocked agents in deterministic order.
      let initialCliRows: ReturnType<typeof readCliInbox> = [];
      await expect
        .poll(
          () => {
            initialCliRows = readCliInbox();
            return initialCliRows.map((a) => a.address);
          },
          { timeout: 15_000 },
        )
        .toEqual([secondBlocked.address, firstBlocked.address]);

      const manager = await fixtureSecureChannel(service, account, id, await createDevice(), true);
      let cached: { value: OfflineInboxSnapshot; cursor: TopicCursor } | undefined;
      const cache = {
        async read() {
          return cached;
        },
        save(value: OfflineInboxSnapshot, cursor: TopicCursor) {
          cached = { value, cursor };
        },
      };

      const startDisplaySubscription = () => {
        const controller = new AbortController();
        const task = followOfflineInbox(
          cache,
          async function* (request) {
            const response = await manager.openRequest(
              id,
              INBOX_DISPLAY_SUBSCRIPTION_PATH,
              request,
              {
                signal: controller.signal,
              },
            );
            if (response.head.status !== 200) {
              throw new Error(`Unexpected display topic status: ${response.head.status}`);
            }
            yield* response.body;
          },
          controller.signal,
        ).catch(() => undefined);
        return {
          stop: async () => {
            controller.abort();
            await task;
          },
        };
      };

      let sub = startDisplaySubscription();
      try {
        // 1. Initial display topic snapshot matches `sigo inbox` order and strips non-display fields.
        await expect
          .poll(
            () =>
              cached?.value.entries
                .filter((e) => e.group === "attention")
                .map((e) => e.reference.address) ?? [],
            { timeout: 15_000 },
          )
          .toEqual(initialCliRows.map((a) => a.address));

        expect(cached?.value.entries.map((e) => [e.group, e.reference.address])).toEqual(
          expect.arrayContaining([
            ["attention", secondBlocked.address],
            ["attention", firstBlocked.address],
            ["active", workingAgent.address],
          ]),
        );
        for (const entry of cached?.value.entries ?? []) {
          expect("message" in entry).toBe(false);
          expect("request" in entry).toBe(false);
        }
        const cursorBeforeOffline = cached?.cursor;
        expect(cursorBeforeOffline).toBeDefined();

        // 2. Computer goes offline: cached display snapshot preserves ordered rows unchanged.
        await sub.stop();
        await stopDestination();
        expect(
          cached?.value.entries
            .filter((e) => e.group === "attention")
            .map((e) => e.reference.address),
        ).toEqual(initialCliRows.map((a) => a.address));

        // Mutate agent state while Computer is offline: the working agent becomes the newest Needs-you row.
        writeFileSync(workingAgent.ctl, "blocked\n");
        await expect
          .poll(
            () =>
              (
                JSON.parse(core("get", workingAgent.address, "--json")) as {
                  status?: { state?: string } | null;
                }
              ).status?.state,
            { timeout: 10_000 },
          )
          .toBe("blocked");

        // 3. Computer recovers and client resubscribes with previous cursor -> new generation snapshot
        //    arrives and its ordered attention rows match `sigo inbox` after recovery.
        await restartDestination();
        let recoveredCliRows: ReturnType<typeof readCliInbox> = [];
        await expect
          .poll(
            () => {
              recoveredCliRows = readCliInbox();
              return recoveredCliRows.map((a) => a.address);
            },
            { timeout: 15_000 },
          )
          .toEqual([workingAgent.address, secondBlocked.address, firstBlocked.address]);

        sub = startDisplaySubscription();
        await expect
          .poll(
            () =>
              cached?.value.entries
                .filter((e) => e.group === "attention")
                .map((e) => e.reference.address) ?? [],
            { timeout: 20_000 },
          )
          .toEqual(recoveredCliRows.map((a) => a.address));

        expect(cached?.cursor.generation).not.toBe(cursorBeforeOffline?.generation);
      } finally {
        await sub.stop();
        manager.dispose();
      }
    },
    { destinationRequiresApproval: false },
  );
});
