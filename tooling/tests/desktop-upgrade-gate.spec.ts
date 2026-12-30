import { execFileSync } from "node:child_process";
import { readlinkSync } from "node:fs";
import { join } from "node:path";

import { expect, test as base } from "@playwright/test";

import {
  createBotResponseSchema,
  sendBotMessageResponseSchema,
} from "../../contexts/bots/src/contract.ts";
import { startScriptedClaude } from "./bot-streaming-fixture.ts";
import { waitForProcessesExit } from "./core-fixture.ts";
import {
  loadGateRuntimes,
  startOlderComputer,
  type GateRuntimes,
  type OlderComputer,
} from "./desktop-upgrade-fixture.ts";
import { rustDaemonSocketPath } from "./host-daemon-fixture.ts";
import { localOwnerFetch } from "./local-environment.ts";
import { botWithMainSchema } from "./proto-backend/bot-read.ts";
import { connectProtoLocalDaemon, DEFAULT_PROTO_PROTOCOL_VERSIONS } from "./proto-backend/index.ts";
import { BOT_API_PATHS } from "./proto-backend/test-paths.ts";

// The release gate of ADR-0101: the new Desktop takes over computers that run a published Sigo.
// `SIGO_GATE_DRIVER=desktop` starts the signed app and is what a release needs. `updater` runs the
// same scenarios with the bundled updater alone, for a Mac without a signed app.

// `SIGO_GATE_OLDER_RUNTIME` and `SIGO_GATE_NEWER_RUNTIME` are release variants of `sigo` from this
// tree: SIGO_RUNTIME_PUBLIC_KEY=<any key> SIGO_RUNTIME_RELEASE_VERSION=<version> cargo build -p sigo.

/** The protocol of this tree, and protocol 2 of the published 0.1.30. */
const ANSWERED_PROTOCOLS = [...DEFAULT_PROTO_PROTOCOL_VERSIONS, 2];
const UPGRADE_TIMEOUT = 90_000;
/** Long enough for Desktop to start, look at the daemon and act on it. */
const SETTLED_MS = 15_000;

const test = base.extend<{ computer: OlderComputer }, { runtimes: GateRuntimes }>({
  runtimes: [
    // oxlint-disable-next-line no-empty-pattern -- Playwright requires a destructured first argument.
    async ({}, use) => {
      const runtimes = loadGateRuntimes();
      await use(runtimes);
      runtimes.dispose();
    },
    { scope: "worker" },
  ],
  computer: async ({ runtimes }, use) => {
    const computer = await startOlderComputer(runtimes);
    try {
      await use(computer);
    } finally {
      await computer.dispose();
    }
  },
});

test.describe.configure({ timeout: 240_000 });

/** The process that serves, who started it, and whether launchd owns it. */
async function daemon(computer: OlderComputer) {
  const holder = await computer.holder();
  return holder && { pid: holder.pid, owned: computer.service().pid === holder.pid };
}

async function servingPid(computer: OlderComputer, owned: boolean): Promise<number> {
  await expect.poll(async () => (await daemon(computer))?.owned, { timeout: 30_000 }).toBe(owned);
  const { pid } = (await daemon(computer)) ?? {};
  if (pid === undefined) throw new Error("The daemon ended right after it started.");
  return pid;
}

async function answeringVersion(computer: OlderComputer): Promise<string | undefined> {
  try {
    const client = await connectProtoLocalDaemon(computer.state);
    try {
      return (await client.hello({ protocolVersions: ANSWERED_PROTOCOLS })).daemon?.appVersion;
    } finally {
      client.close();
    }
  } catch {
    return undefined;
  }
}

async function expectUpgraded(computer: OlderComputer, runtimes: GateRuntimes, replaced: number) {
  await expect
    .poll(() => answeringVersion(computer), { timeout: UPGRADE_TIMEOUT })
    .toBe(runtimes.candidate.version);
  await waitForProcessesExit([replaced], "replaced Host daemon");
  expect(await servingPid(computer, true)).not.toBe(replaced);
  expect(computer.selectedRuntime()).toBe(runtimes.candidate.version);
  // The command comes with the runtime, without a step for the person (ADR-0126).
  expect(readlinkSync(join(computer.home, ".local", "bin", "sigo"))).toBe(
    join(computer.home, ".sigo-host", "runtime", "current", "sigo"),
  );
}

async function expectTerminalsUntouched(computer: OlderComputer) {
  const before = await computer.terminals();
  expect(before).toMatchObject({ samePids: true, complete: true });
  await expect
    .poll(async () => (await computer.terminals()).ticks, { timeout: 10_000 })
    .toBeGreaterThan(before.ticks);
}

test.describe("Desktop upgrade gate @desktop-upgrade", () => {
  for (const version of ["0.1.25", "0.1.30"] as const) {
    test(`replaces the ${version} service`, async ({ computer, runtimes }) => {
      computer.installService(runtimes.published(version));
      const replaced = await servingPid(computer, true);
      await computer.upgrade().finished;
      await expectUpgraded(computer, runtimes, replaced);
      await expectTerminalsUntouched(computer);
    });

    for (const [host, origin] of [
      ["desktop", "that an older Desktop left behind"],
      ["cli", "that was started by hand"],
    ] as const) {
      test(`moves a ${version} daemon ${origin} into the service`, async ({
        computer,
        runtimes,
      }) => {
        computer.startDaemon(runtimes.published(version), host);
        const replaced = await servingPid(computer, false);
        await computer.upgrade().finished;
        await expectUpgraded(computer, runtimes, replaced);
        await expectTerminalsUntouched(computer);
      });
    }
  }

  test("returns to 0.1.30 when the new version does not start", async ({ computer, runtimes }) => {
    computer.installService(runtimes.published("0.1.30"));
    const replaced = await servingPid(computer, true);
    const upgrade = computer.upgrade();
    await computer.breakInstalledCandidate(UPGRADE_TIMEOUT);
    await upgrade.finished;
    await waitForProcessesExit([replaced], "replaced Host daemon");
    await expect
      .poll(() => answeringVersion(computer), { timeout: UPGRADE_TIMEOUT })
      .toBe("0.1.30");
    await servingPid(computer, true);
    expect(computer.selectedRuntime()).toBe("0.1.30");
    await expectTerminalsUntouched(computer);
  });

  test("returns to the 0.1.30 that an older Desktop left behind", async ({
    computer,
    runtimes,
  }) => {
    // Desktop 0.1.30 ran the runtime of its own bundle, so the store has nothing to return to.
    computer.startDaemon(runtimes.published("0.1.30"), "desktop");
    const replaced = await servingPid(computer, false);
    const upgrade = computer.upgrade();
    await computer.breakInstalledCandidate(UPGRADE_TIMEOUT);
    await upgrade.finished;
    await waitForProcessesExit([replaced], "replaced Host daemon");
    await expect
      .poll(() => answeringVersion(computer), { timeout: UPGRADE_TIMEOUT })
      .toBe("0.1.30");
    await servingPid(computer, true);
    expect(computer.selectedRuntime()).toBe("0.1.30");
    await expectTerminalsUntouched(computer);
  });

  test("finishes the upgrade when Desktop quits in the middle", async ({ computer, runtimes }) => {
    computer.installService(runtimes.published("0.1.25"));
    const replaced = await servingPid(computer, true);
    const upgrade = computer.upgrade();
    await expect
      .poll(async () => (await daemon(computer))?.pid, {
        timeout: UPGRADE_TIMEOUT,
        intervals: [20],
      })
      .not.toBe(replaced);
    await upgrade.quit();
    await expectUpgraded(computer, runtimes, replaced);
    await expectTerminalsUntouched(computer);
  });

  test("keeps a computer turned off", async ({ computer, runtimes }) => {
    const published = runtimes.published("0.1.30");
    computer.installService(published);
    const stopped = await servingPid(computer, true);
    // `daemon stop` of 0.1.30 only ends the process. Turn off is a function of this version.
    computer.turnOff(runtimes.candidate.executable);
    await waitForProcessesExit([stopped], "0.1.30 Host daemon");
    await computer.upgrade().finished;
    await expect
      .poll(() => computer.selectedRuntime(), { timeout: UPGRADE_TIMEOUT })
      .toBe(runtimes.candidate.version);
    await new Promise((resolve) => setTimeout(resolve, SETTLED_MS));
    expect(await computer.holder()).toBeUndefined();
    expect(computer.service()).toMatchObject({ state: "turned_off", pid: null });
    await expectTerminalsUntouched(computer);
  });

  test("does not downgrade a newer daemon", async ({ computer, runtimes }) => {
    computer.installBuiltService(runtimes.newer);
    const newer = await servingPid(computer, true);
    const selected = computer.selectedRuntime();
    const upgrade = computer.upgrade();
    await upgrade.finished;
    await new Promise((resolve) => setTimeout(resolve, SETTLED_MS));
    expect(upgrade.foundNewerDaemon({ pid: newer, version: selected })).toBe(true);
    expect(await servingPid(computer, true)).toBe(newer);
    expect(computer.selectedRuntime()).toBe(selected);
    await expectTerminalsUntouched(computer);
  });

  test("replaces a service whose socket refuses connections", async ({ computer, runtimes }) => {
    computer.installService(runtimes.published("0.1.30"));
    const replaced = await servingPid(computer, true);
    const socket = rustDaemonSocketPath(computer.state);
    await expect.poll(() => answeringVersion(computer)).toBe("0.1.30");
    execFileSync("/usr/bin/python3", [
      "-I",
      "-c",
      "import os, socket, sys\nos.unlink(sys.argv[1])\nsocket.socket(socket.AF_UNIX).bind(sys.argv[1])",
      socket,
    ]);
    expect(await answeringVersion(computer)).toBeUndefined();
    await computer.upgrade().finished;
    await expectUpgraded(computer, runtimes, replaced);
    await expectTerminalsUntouched(computer);
  });

  test("lets a running Bot turn finish first", async ({ computer, runtimes }) => {
    const model = await startScriptedClaude(computer.home);
    try {
      computer.installBuiltService(runtimes.older);
      const replaced = await servingPid(computer, true);
      await expect.poll(() => answeringVersion(computer)).toBeDefined();
      const botId = await startTurn(computer);
      await expect.poll(model.connected, { timeout: 30_000 }).toBe(true);
      model.send("Half of ");

      // Desktop decides when to upgrade. The updater alone does not wait, so it starts after the turn.
      if (runtimes.app) {
        computer.upgrade();
        await new Promise((resolve) => setTimeout(resolve, SETTLED_MS));
        expect(await servingPid(computer, true)).toBe(replaced);
      }

      model.send("the reply.");
      model.finish();
      if (!runtimes.app) {
        await expect
          .poll(() => conversation(computer, botId), { timeout: 30_000 })
          .toContain("Half of the reply.");
        await computer.upgrade().finished;
      }
      await expectUpgraded(computer, runtimes, replaced);
      expect(await conversation(computer, botId)).toContain("Half of the reply.");
      await expectTerminalsUntouched(computer);
    } finally {
      model.dispose();
    }
  });

  test("leaves the same daemon process when Desktop quits", async ({ computer, runtimes }) => {
    test.skip(!runtimes.app, "Needs Sigo.app.");
    computer.installService(runtimes.published("0.1.30"));
    const replaced = await servingPid(computer, true);
    const desktop = computer.upgrade();
    await expectUpgraded(computer, runtimes, replaced);
    const serving = await servingPid(computer, true);
    // A dialog would keep the app open, and `quit` waits until the process is gone.
    await desktop.quit();
    await new Promise((resolve) => setTimeout(resolve, SETTLED_MS));
    expect(await servingPid(computer, true)).toBe(serving);
    expect(await answeringVersion(computer)).toBe(runtimes.candidate.version);
    await expectTerminalsUntouched(computer);
  });
});

const owner = (computer: OlderComputer) =>
  localOwnerFetch(computer.state, rustDaemonSocketPath(computer.state));

async function startTurn(computer: OlderComputer): Promise<string> {
  const post = await owner(computer);
  const created = await post(BOT_API_PATHS.create, {
    name: "Iris",
    preset: "blank",
    avatar: { seed: 2, tone: 1 },
  });
  const { bot } = createBotResponseSchema.parse(await created.json());
  expect((await post("/api/models/cli/detect")).status).toBe(200);
  const brain = {
    mode: "subscription_cli",
    provider: "claude-agent-sdk",
    modelId: "claude-haiku-4-5",
    cliKind: "claude-code",
  };
  expect((await post("/api/models/slots/update", { botId: bot.id, brain })).status).toBe(200);
  const sent = await post(BOT_API_PATHS.message, {
    botId: bot.id,
    conversationId: bot.ownerConversationId,
    operationId: "upgrade-gate-turn",
    text: "Write one sentence.",
  });
  sendBotMessageResponseSchema.parse(await sent.json());
  return bot.id;
}

async function conversation(computer: OlderComputer, botId: string): Promise<string> {
  const reply = await (await owner(computer))(BOT_API_PATHS.get, { botId });
  return JSON.stringify(botWithMainSchema.parse(await reply.json()));
}
