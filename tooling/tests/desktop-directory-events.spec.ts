import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type ElectronApplication, type Page } from "@playwright/test";

import {
  applyEnvironmentStreamEvent,
  ENVIRONMENT_STREAM_PATH,
  environmentStreamEventSchema,
  type EnvironmentProjectionState,
} from "../../contexts/environment/src/contract.ts";
import { startCoreFaultProxy, type CoreFaultProxy } from "./core-fault-fixture.ts";
import { cleanUp, coreRpc, evidenceDir, layoutRpc, startCore } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { openRecordsChannel } from "./records-channel.ts";

// SIGO-258: End-to-end acceptance for event-pushed desktop directory:
// 1. Each shared local core session maintains a single logical event subscription; desktop receives a versioned initial snapshot followed by ordered deltas, with zero steady-state periodic terminal.list calls.
// 2. When only the event stream drops while core stays responsive, the previous directory is preserved and resubscribed automatically; terminal view and input stay usable with no global disconnect banner.
// 3. Missed snapshots and on-demand backfill accurately surface exited terminals and exit codes, and concurrent updates/removals are not overwritten or resurrected by late queries.
// 4. Terminal addressing resolves candidates via the shared projection, while actual operations are validated by core for identity and state.

const hc = process.env.SIGO_TEST_HC;
const noService = new URL("http://127.0.0.1:9");
const hex = (text: string) => Buffer.from(text).toString("hex");

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  return haystack.split(needle).length - 1;
}

async function seedSpace(socketPath: string, address = "t7") {
  const { version } = (await layoutRpc(socketPath, "doc.get")).result as { version: number };
  const value = {
    spaces: [
      {
        id: "sp-events",
        name: "事件推送测试",
        folder: "",
        tabs: [
          {
            id: "tb-events",
            name: "主标签",
            root: { id: "p-events", type: "block", content: { terminal: address } },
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

test("protocol fixture + fault proxy: isolated event stream drop keeps terminal alive, missed snapshot + concurrent resync prevents races, and addressing triggers zero full terminal.list", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-dir-events-web-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let proxy: CoreFaultProxy | undefined;
  let env: LocalEnvironment | undefined;

  try {
    core = await startCore(join(root, "core"), "events-probe", join(root, "upstream.sock"));
    await seedSpace(core.socketPath);
    proxy = await startCoreFaultProxy(core.socketPath, join(root, "proxy.sock"));
    env = await startLocalEnvironment({ root, coreSocket: proxy.socketPath });
    const owner = await env.owner();

    await env.signIn(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(env.href);

    const pane = page.locator('[data-slot="pane-card"]');
    const output = pane.getByRole("list", { name: "Terminal output" });
    await expect(pane).toHaveCount(1, { timeout: 20_000 });
    await expect(output).toContainText("KEYS[", { timeout: 20_000 });

    const dirRes = await owner("/api/terminals");
    expect(dirRes.status).toBe(200);
    const { cores } = (await dirRes.json()) as { cores: { coreId: string }[] };
    const coreId = cores[0]?.coreId;
    expect(coreId).toBeTruthy();

    // Perform one input take-control pass first (stabilizing the active terminal connection), then assert steady-state addressing and event stream resubscription add neither control connections nor full terminal.list calls.
    await pane.locator("canvas").click();
    await page.keyboard.type("INIT");
    await expect
      .poll(async () => countOccurrences((await core!.probe()).keys, hex("INIT")), {
        timeout: 10_000,
      })
      .toBe(1);

    // Verify steady-state addressing (/api/layout, /api/terminals) adds no terminal.list calls and no new framed connections.
    const statsBefore = proxy.stats();
    expect(statsBefore.framedConnections).toBeGreaterThanOrEqual(1);
    const framedBefore = statsBefore.framedConnections;
    const listBefore = statsBefore.methodCounts["terminal.list"] ?? 0;
    // The unified Rust Host daemon shares a single Core control connection and event subscription.
    expect(statsBefore.eventChannelsPerConnection).toEqual([1]);

    expect((await owner("/api/layout", { coreId })).status).toBe(200);
    expect((await owner("/api/terminals")).status).toBe(200);
    expect(proxy.stats().methodCounts["terminal.list"] ?? 0).toBe(listBefore);
    expect(proxy.stats().framedConnections).toBe(framedBefore);

    // Open /api/environment/stream to verify the initial snapshot and incremental pushes.
    const streamRes = await owner(ENVIRONMENT_STREAM_PATH);
    expect(streamRes.status).toBe(200);
    const reader = streamRes.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const readNextEvent = async () => {
      while (true) {
        const nl = buffer.indexOf("\n");
        if (nl >= 0) {
          const line = buffer.slice(0, nl);
          buffer = buffer.slice(nl + 1);
          if (line) return environmentStreamEventSchema.parse(JSON.parse(line));
        }
        const { value, done } = await reader.read();
        if (done) throw new Error("Environment projection stream ended unexpectedly.");
        buffer += decoder.decode(value, { stream: true });
      }
    };

    const first = await readNextEvent();
    expect(first.kind).toBe("snapshot");
    let projected: EnvironmentProjectionState | undefined = applyEnvironmentStreamEvent(
      undefined,
      first,
    ).state;
    expect(projected?.localCore.state).toBe("connected");

    // The supervisor reads the Browser layout on its own control session. Its Terminal I/O has
    // a separate pooled transport. The Runtime worker has an independent event subscription.
    // 1. Drop only the event stream (close only the event channel, keeping channel 0 and terminal channel): verify the shared control session maintains only 1 logical event subscription,
    //    preserves the last directory, marks syncing, and resubscribes while terminal I/O stays live.
    const subsBeforeDrop = proxy.stats().methodCounts["events.subscribe"] ?? 0;
    const closedCount = proxy.closeEventStreams("doc.get");
    expect(closedCount).toBe(1);
    expect(proxy.stats().eventChannelsPerConnection).toEqual([]);

    // During drop and resubscription, terminal view and input remain usable with no global disconnect banner.
    core.update("q");
    await expect(output).toContainText(hex("q"), { timeout: 10_000 });
    const token = "EVLIVE";
    await pane.locator("canvas").click();
    await page.keyboard.type(token);
    await expect
      .poll(async () => countOccurrences((await core!.probe()).keys, hex(token)), {
        timeout: 10_000,
      })
      .toBe(1);
    await expect(page.getByRole("region", { name: "Can't reach local core" })).toHaveCount(0);
    expect(await opacity(page, ".workbench-tree")).toBe("1");

    // Wait for automatic resubscription to finish and receive the resync snapshot (reusing the same control framed connection without opening a new one).
    let sawResync = false;
    for (let i = 0; i < 8 && !sawResync; i += 1) {
      const ev = await readNextEvent();
      projected = applyEnvironmentStreamEvent(projected, ev).state;
      if (ev.kind === "snapshot" && ev.reason === "resync") {
        sawResync = true;
      }
    }
    expect(sawResync).toBe(true);
    expect(proxy.stats().framedConnections).toBe(framedBefore);
    expect(proxy.stats().methodCounts["events.subscribe"] ?? 0).toBe(subsBeforeDrop + 1);
    expect(proxy.stats().eventChannelsPerConnection).toEqual([1]);

    // 2. Inject a missed snapshot and hold the subsequent terminal.list backfill to trigger a concurrent removal race: stale queries must never resurrect a removed terminal.
    const created = await coreRpc(core.socketPath, "terminal.run", {
      argv: ["/bin/sh"],
      cwd: "/",
      name: "ephemeral",
      labels: {},
      keep: false,
      no_parent: true,
      no_notify: true,
    });
    const ephemeralAddr = (created.result as { address: string }).address;
    expect(ephemeralAddr).toBeTruthy();

    const heldList = proxy.holdNextReply("terminal.list");
    expect(
      proxy.injectMissedSnapshot(
        {
          seq: 500,
          terminals: [
            { address: "t7", name: "events-probe", state: "live" },
            { address: ephemeralAddr, name: "ephemeral", state: "live" },
          ],
        },
        "doc.get",
      ),
    ).toBe(1);
    await heldList.held;

    // Before backfill returns, concurrently update t7's title and remove ephemeral.
    proxy.injectEventNotification(
      {
        seq: 501,
        type: "title",
        terminal: "t7",
        data: { title: "fresh-concurrent-title" },
      },
      "doc.get",
    );
    proxy.injectEventNotification(
      {
        seq: 502,
        type: "removed",
        terminal: ephemeralAddr,
        data: null,
      },
      "doc.get",
    );
    await page.waitForTimeout(50);
    heldList.release();

    await expect
      .poll(
        async () => {
          const latest = await (await owner("/api/terminals")).json();
          const terms = (
            latest as {
              cores: { coreId: string; terminals: { terminalId: string; title: string }[] }[];
            }
          ).cores.find((c) => c.coreId === coreId)?.terminals;
          return {
            hasEphemeral: terms?.some((t) => t.terminalId === ephemeralAddr) ?? true,
            t7Title: terms?.find((t) => t.terminalId === "t7")?.title,
          };
        },
        { timeout: 10_000 },
      )
      .toEqual({ hasEphemeral: false, t7Title: "fresh-concurrent-title" });

    // 3. Addressing uses the projection, while actual operations validate state in core: mounting a nonexistent terminal on the data channel yields terminal_unavailable after core verification.
    const records = await openRecordsChannel(env.origin, owner.cookie);
    records.send({
      kind: "mount",
      mountId: 1,
      visible: true,
      reference: { environmentId: env.environmentId, coreId: coreId!, terminalId: "t9999" },
    });
    await expect
      .poll(() => records.records.find((record) => record.kind === "unmounted"), {
        timeout: 10_000,
      })
      .toEqual({ kind: "unmounted", mountId: 1, reason: "terminal_unavailable" });
    records.close();

    await reader.cancel().catch(() => undefined);
  } finally {
    await cleanUp(
      () => env?.dispose(),
      () => proxy?.stop(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("desktop real isolated core: event-driven directory, zero steady-state terminal.list polling, live exit code push, and event drop keeps terminal alive @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1" || !hc,
    "Requires a graphical session able to run Electron and an isolated hc (SIGO_TEST_HC).",
  );
  test.setTimeout(150_000);

  const root = mkdtempSync("/tmp/sigo-dir-events-desktop-");
  const shots = evidenceDir("SIGO-258");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let proxy: CoreFaultProxy | undefined;
  let app: ElectronApplication | undefined;

  try {
    core = await startCore(join(root, "core"), "events-desktop", join(root, "upstream.sock"));
    await seedSpace(core.socketPath);
    proxy = await startCoreFaultProxy(core.socketPath, join(root, "herdr-core", "default.sock"));

    app = await launchDesktop(root, noService);
    const page = await app.firstWindow({ timeout: 10_000 });
    await page.setViewportSize({ width: 1440, height: 900 });

    const pane = page.locator('[data-slot="pane-card"]');
    const output = pane.getByRole("list", { name: "Terminal output" });
    await expect(pane).toHaveCount(1, { timeout: 20_000 });
    await expect(page.getByRole("button", { name: "事件推送测试" })).toBeVisible();
    await expect(output).toContainText("KEYS[", { timeout: 20_000 });
    expect(await opacity(page, ".workbench-tree")).toBe("1");

    const beforeProbe = await core.probe();
    expect(beforeProbe.pid).toBeDefined();

    // 1. Steady-state observation for 6.5s (past the old 5s directory polling interval): no new framed connections, no periodic full terminal.list, no duplicate subscriptions.
    await page.waitForTimeout(800);
    const steadyStartStats = proxy.stats();
    expect(steadyStartStats.framedConnections).toBeGreaterThanOrEqual(1);
    expect(steadyStartStats.eventChannelsPerConnection.length).toBeGreaterThanOrEqual(1);
    expect(steadyStartStats.eventChannelsPerConnection.every((count) => count === 1)).toBe(true);
    const steadyListStart = steadyStartStats.methodCounts["terminal.list"] ?? 0;
    const steadySubsStart = steadyStartStats.methodCounts["events.subscribe"] ?? 0;
    await page.waitForTimeout(6_500);
    const steadyEndStats = proxy.stats();
    expect(steadyEndStats.framedConnections).toBe(steadyStartStats.framedConnections);
    expect(steadyEndStats.methodCounts["terminal.list"] ?? 0).toBe(steadyListStart);
    expect(steadyEndStats.methodCounts["events.subscribe"] ?? 0).toBe(steadySubsStart);
    expect(steadyEndStats.eventChannelsPerConnection).toEqual(
      steadyStartStats.eventChannelsPerConnection,
    );

    // 2. Start and exit a kept terminal (exit 42) directly on the real isolated core, then place it into the layout to verify desktop receives the exit code in real time.
    const coreEnv = {
      PATH: process.env.PATH ?? "",
      HOME: join(root, "core"),
      HC_SOCKET: core.socketPath,
      XDG_RUNTIME_DIR: join(root, "core"),
      XDG_CONFIG_HOME: join(root, "core"),
      XDG_STATE_HOME: join(root, "core"),
      XDG_DATA_HOME: join(root, "core"),
      XDG_CACHE_HOME: join(root, "core"),
    };
    const exitedRun = JSON.parse(
      execFileSync(
        hc!,
        [
          "run",
          "--bg",
          "--no-parent",
          "--no-notify",
          "--keep",
          "--name",
          "exited-job",
          "/bin/sh",
          "-c",
          "exit 42",
        ],
        { env: coreEnv, cwd: root, encoding: "utf8", timeout: 10_000 },
      ),
    ) as { address: string };
    expect(exitedRun.address).toBeTruthy();

    // Mount the exited terminal into the second pane of the layout and assert desktop displays "code 42" without polling.
    const { version } = (await layoutRpc(core.socketPath, "doc.get")).result as { version: number };
    await layoutRpc(core.socketPath, "doc.set", {
      version,
      value: {
        spaces: [
          {
            id: "sp-events",
            name: "事件推送测试",
            folder: "",
            tabs: [
              {
                id: "tb-events",
                name: "主标签",
                root: {
                  id: "split-events",
                  type: "row",
                  children: [
                    { id: "p-events", type: "block", content: { terminal: "t7" } },
                    { id: "p-exited", type: "block", content: { terminal: exitedRun.address } },
                  ],
                },
              },
            ],
          },
        ],
      },
    });
    await expect(page.getByText(/code 42/)).toBeVisible({ timeout: 15_000 });
    await page.screenshot({ path: join(shots, "desktop-events-finished-terminal.png") });

    // 3. Activate the input channel first, then drop only the event channel of the real isolated core (keeping channel 0 and terminal channel):
    //    verify the shared session keeps only 1 logical event subscription, desktop shows no global disconnect banner and does not dim panes, probe screen and input continue working, and resubscription happens automatically on the same session.
    await pane.first().locator("canvas").click();
    await page.keyboard.type("PRE");
    await expect
      .poll(async () => countOccurrences((await core!.probe()).keys, hex("PRE")), {
        timeout: 10_000,
      })
      .toBe(1);

    const framedBeforeDrop = proxy.stats().framedConnections;
    const subsBeforeDrop = proxy.stats().methodCounts["events.subscribe"] ?? 0;
    expect(proxy.closeEventStreams("doc.get")).toBe(1);

    await expect(page.getByRole("region", { name: "Can't reach local core" })).toHaveCount(0);
    expect(await opacity(page, ".workbench-tree")).toBe("1");

    core.update("z");
    await expect(output).toContainText(hex("z"), { timeout: 10_000 });

    const token = "DESKEVOK";
    await pane.first().locator("canvas").click();
    await page.keyboard.type(token);
    await expect
      .poll(async () => countOccurrences((await core!.probe()).keys, hex(token)), {
        timeout: 10_000,
      })
      .toBe(1);
    const afterProbe = await core.probe();
    expect(afterProbe.pid).toBe(beforeProbe.pid);
    expect(countOccurrences(afterProbe.keys, hex(token))).toBe(1);

    // Automatically resubscribe and recover on the same session without opening a new control framed connection.
    await expect
      .poll(() => proxy!.stats().methodCounts["events.subscribe"] ?? 0, { timeout: 10_000 })
      .toBe(subsBeforeDrop + 1);
    expect(proxy.stats().eventChannelsPerConnection).toEqual(
      steadyStartStats.eventChannelsPerConnection,
    );
    expect(proxy.stats().framedConnections).toBe(framedBeforeDrop);
    await expect(page.getByRole("region", { name: "Can't reach local core" })).toHaveCount(0);
    await page.screenshot({ path: join(shots, "desktop-events-resubscribed.png") });
  } finally {
    await cleanUp(
      () => app?.close(),
      () => proxy?.stop(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
