import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import {
  CoreInputUnavailable,
  CoreSessionError,
  CoreSessions,
  isWriteOutcomeUnknown,
} from "../../contexts/environment/src/server.ts";
import { startCoreFaultProxy, type CoreFaultProxy } from "./core-fault-fixture.ts";
import { cleanUp, coreRpc, layoutRpc, startCore } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

// SIGO-260 E2E acceptance: show unknown write outcome when receipt is lost, strictly forbid auto-replay, reconcile via shared directory after recovery, and reject late stale receipts.
// Supports both the default protocol fixture and a real isolated `hc` (set `SIGO_TEST_HC=/abs/path/to/hc`).

const hex = (text: string) => Buffer.from(text).toString("hex");

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  return haystack.split(needle).length - 1;
}

async function captureRejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    return error;
  }
}

async function seedSpace(socketPath: string, address = "t7") {
  const { version } = (await layoutRpc(socketPath, "doc.get")).result as { version: number };
  const value = {
    spaces: [
      {
        id: "sp-write",
        name: "写操作核对",
        folder: "",
        tabs: [
          {
            id: "tb-write",
            name: "主标签",
            root: { id: "p-write", type: "block", content: { terminal: address } },
          },
        ],
      },
    ],
  };
  const reply = await layoutRpc(socketPath, "doc.set", { version, value });
  expect(reply.result).toEqual({ version: version + 1 });
}

test("输入写操作（terminal.keys / terminal.send）：丢弃回执返回结果未知、区分明确拒绝与未发送、断线重连与重订阅零重放", async () => {
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-write-input-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let proxy: CoreFaultProxy | undefined;
  let sessions: CoreSessions | undefined;

  try {
    core = await startCore(join(root, "core"), "write-input-probe", join(root, "upstream.sock"));
    proxy = await startCoreFaultProxy(core.socketPath, join(root, "proxy.sock"));
    sessions = new CoreSessions([proxy.socketPath], {
      persistent: true,
      environmentId: "env-write-input",
    });

    const [session] = await sessions.list(AbortSignal.timeout(10_000));
    expect(session).toBeDefined();
    const initialDir = (await coreRpc(core.socketPath, "terminal.list", { all: true })).result as {
      terminals: { address: string; name?: string | null; state: string }[];
    };
    const probeAddress =
      initialDir.terminals.find((t) => t.name === "write-input-probe")?.address ??
      initialDir.terminals.find((t) => t.state === "live")?.address ??
      "t7";
    expect(probeAddress).toBe("t7");

    await expect
      .poll(
        () =>
          core!.probe().then(
            () => true,
            () => false,
          ),
        { timeout: 10_000 },
      )
      .toBe(true);
    const probeBefore = await core.probe();

    // 1. Control A: aborted before send -> outcomeUnknown === false (not sent), core receives 0 calls.
    const preAborted = AbortSignal.abort(new Error("cancelled before send"));
    const preAbortError = await captureRejection(
      session!.input(probeAddress, { keys: ["z"] }, preAborted),
    );
    expect(preAbortError).toBeInstanceOf(CoreSessionError);
    expect(isWriteOutcomeUnknown(preAbortError)).toBe(false);
    expect(proxy.stats().methodCounts["terminal.keys"] ?? 0).toBe(0);

    // 2. Control B: explicit core rejection (nonexistent terminal) -> CoreInputUnavailable (not outcomeUnknown).
    const missingError = await captureRejection(
      session!.input("t9999", { keys: ["q"] }, AbortSignal.timeout(5_000)),
    );
    expect(missingError).toBeInstanceOf(CoreInputUnavailable);
    expect(isWriteOutcomeUnknown(missingError)).toBe(false);

    // 3. Fault injection: drop receipt after terminal.keys is sent -> caller gets outcomeUnknown = true.
    const keysBefore = proxy.stats().methodCounts["terminal.keys"] ?? 0;
    const droppedKeys = proxy.dropNextReply("terminal.keys");
    const keysPending = captureRejection(
      session!.input(probeAddress, { keys: ["k"] }, AbortSignal.timeout(5_000)),
    );
    await droppedKeys;
    // Immediately drop the connection to verify the in-flight write enters outcomeUnknown at once and reconnect/resubscribe never auto-replays.
    proxy.closeAllConnections();
    const keysError = await keysPending;
    expect(isWriteOutcomeUnknown(keysError)).toBe(true);

    // Wait for shared session to reconnect automatically to a new generation and resubscribe to the event stream.
    await expect
      .poll(
        async () => {
          const latest = await sessions!.list(AbortSignal.timeout(5_000)).catch(() => []);
          return (
            latest[0]?.status?.state === "connected" && (latest[0]?.status?.generation ?? 0) >= 2
          );
        },
        { timeout: 15_000 },
      )
      .toBe(true);

    // Probe and fault proxy counters jointly prove: terminal.keys ran exactly once with zero replay across reconnect and resubscribe.
    await expect
      .poll(async () => countOccurrences((await core!.probe()).keys, hex("k")), { timeout: 10_000 })
      .toBe(1);
    expect((proxy.stats().methodCounts["terminal.keys"] ?? 0) - keysBefore).toBe(1);

    // 4. Fault injection: drop/hold receipt after terminal.send is sent (late/timeout) -> no replay and probe receives the bytes exactly once.
    const [recoveredSession] = await sessions.list(AbortSignal.timeout(10_000));
    expect(recoveredSession).toBeDefined();
    const sendToken = "ONCE260";
    const sendBefore = proxy.stats().methodCounts["terminal.send"] ?? 0;
    const heldSend = proxy.holdNextReply("terminal.send");
    const sendPending = captureRejection(
      recoveredSession!.input(probeAddress, { text: sendToken }, AbortSignal.timeout(300)),
    );
    await heldSend.held;
    const sendError = await sendPending;
    expect(isWriteOutcomeUnknown(sendError)).toBe(true);

    // Release the late stale receipt and trigger another disconnect/reconnect to verify the stale receipt is safely discarded and probe still holds the bytes exactly once.
    heldSend.release();
    proxy.closeAllConnections();
    await expect
      .poll(
        async () => {
          const latest = await sessions!.list(AbortSignal.timeout(5_000)).catch(() => []);
          return (
            latest[0]?.status?.state === "connected" && (latest[0]?.status?.generation ?? 0) >= 3
          );
        },
        { timeout: 15_000 },
      )
      .toBe(true);

    await expect
      .poll(async () => countOccurrences((await core!.probe()).keys, hex(sendToken)), {
        timeout: 10_000,
      })
      .toBe(1);
    const probeAfter = await core.probe();
    expect(probeAfter.pid).toBe(probeBefore.pid);
    expect((proxy.stats().methodCounts["terminal.send"] ?? 0) - sendBefore).toBe(1);
  } finally {
    await cleanUp(
      () => sessions?.close(),
      () => proxy?.stop(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("创建终端（terminal.run / doc.set）：回执丢失展示结果未知、断线重连零重放、恢复后经共享目录核对并忽略迟到旧回执", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const root = mkdtempSync("/tmp/sigo-write-create-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let proxy: CoreFaultProxy | undefined;
  let env: LocalEnvironment | undefined;

  try {
    core = await startCore(join(root, "core"), "write-create-probe", join(root, "upstream.sock"));
    const initialList = (await coreRpc(core.socketPath, "terminal.list", { all: true })).result as {
      terminals: { address: string; name?: string | null; state: string }[];
    };
    const initialAddress =
      initialList.terminals.find((t) => t.name === "write-create-probe")?.address ??
      initialList.terminals.find((t) => t.state === "live")?.address ??
      "t7";
    await seedSpace(core.socketPath, initialAddress);

    proxy = await startCoreFaultProxy(core.socketPath, join(root, "proxy.sock"));
    env = await startLocalEnvironment({ root, coreSocket: proxy.socketPath });
    const owner = await env.owner();

    await env.signIn(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(env.href);

    const pane = page.locator('[data-slot="pane-card"]');
    await expect(pane).toHaveCount(1, { timeout: 20_000 });
    await expect(page.getByRole("button", { name: "写操作核对" })).toBeVisible();

    const dirRes = await owner("/api/terminals");
    expect(dirRes.status).toBe(200);
    const { cores } = (await dirRes.json()) as { cores: { coreId: string }[] };
    const coreId = cores[0]?.coreId;
    expect(coreId).toBeTruthy();

    // ---- Control: explicit rejections (invalid worktree / nonexistent core) never return outcome_unknown ----
    const rejectedWorktree = await owner("/api/layout/edit", {
      coreId,
      version: 1,
      intent: {
        kind: "create-terminal",
        id: crypto.randomUUID(),
        placement: { kind: "tab", spaceId: "sp-write" },
        run: { kind: "shell" },
        worktree: "/non-existent-worktree-260",
      },
    });
    expect(rejectedWorktree.status).toBe(400);
    await expect(rejectedWorktree.json()).resolves.toEqual({ error: "invalid_worktree" });

    const missingCore = await owner("/api/layout/edit", {
      coreId: "core-missing-260",
      version: 1,
      intent: {
        kind: "create-terminal",
        id: crypto.randomUUID(),
        placement: { kind: "tab", spaceId: "sp-write" },
        run: { kind: "shell" },
        worktree: null,
      },
    });
    expect(missingCore.status).toBe(404);
    await expect(missingCore.json()).resolves.toEqual({ error: "core_unavailable" });

    // ---- Scenario A: drop receipt after terminal.run + disconnect/reconnect ----
    const runCountBeforeA = proxy.stats().methodCounts["terminal.run"] ?? 0;
    const droppedRun = proxy.dropNextReply("terminal.run");

    // Open the "New terminal" dialog and submit creation (selecting the shell preset).
    await page.getByRole("button", { name: "New terminal" }).click();
    const dialog = page.getByRole("dialog", { name: "New terminal" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("radio", { name: /shell/i }).click();
    await dialog.getByLabel(/Task name/).fill("回执丢失核对A");
    await dialog.getByRole("button", { name: /Create/ }).click();

    // Wait until terminal.run has reached core and the fault proxy dropped its reply, then sever connections to simulate a drop.
    await droppedRun;
    proxy.closeAllConnections();

    // UI enters unknown-outcome reconciliation; once reconnected and shared directory syncs, it discovers the new terminal and prevents duplicate submission.
    const banner = dialog.locator('[data-slot="create-outcome-banner"]');
    await expect(banner).toBeVisible({ timeout: 15_000 });
    await expect(banner).toContainText(
      /Found the new terminal \(.+\) in the shared directory\. Do not create again\./,
      {
        timeout: 20_000,
      },
    );
    expect(await banner.getAttribute("data-outcome")).toBe("found_in_directory");
    await expect(dialog.getByRole("button", { name: /Create/ })).toBeDisabled();

    // Verify core records: terminal.run ran exactly once and core has exactly 1 new terminal.
    expect((proxy.stats().methodCounts["terminal.run"] ?? 0) - runCountBeforeA).toBe(1);
    const listAfterA = (await coreRpc(core.socketPath, "terminal.list", { all: true })).result as {
      terminals: { address: string }[];
    };
    expect(listAfterA.terminals.length).toBe(initialList.terminals.length + 1);

    await dialog.locator("form").getByRole("button", { name: "Close" }).click();
    await expect(dialog).toHaveCount(0);

    // ---- Scenario B: hold receipt after doc.set (late receipt) + timeout returns outcome_unknown + reconcile layout and directory after recovery ----
    const runCountBeforeB = proxy.stats().methodCounts["terminal.run"] ?? 0;
    const docSetBeforeB = proxy.stats().methodCounts["doc.set"] ?? 0;
    const heldDocSet = proxy.holdNextReply("doc.set");

    await page.getByRole("button", { name: "New terminal" }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole("radio", { name: /shell/i }).click();
    await dialog.getByLabel(/Task name/).fill("布局回执丢失B");
    await dialog.getByRole("button", { name: /Create/ }).click();

    // Wait until doc.set is written in core and the reply is held; do not sever connections, let the single RPC timeout (3s) return 504 outcome_unknown.
    await heldDocSet.held;

    const bannerB = dialog.locator('[data-slot="create-outcome-banner"]');
    await expect(bannerB).toBeVisible({ timeout: 15_000 });
    // Since doc.set persisted in core and createTerminal did not kill the newly opened terminal, reconciliation confirms it in both layout and directory.
    await expect(bannerB).toContainText(
      "Confirmed in the shared directory and layout that the terminal was created.",
      {
        timeout: 20_000,
      },
    );
    expect(await bannerB.getAttribute("data-outcome")).toBe("found_in_layout");

    // Release the late stale doc.set reply and trigger one disconnect/reconnect to verify the stale reply is safely discarded without replay or altering the new session state.
    heldDocSet.release();
    proxy.closeAllConnections();
    await page.waitForTimeout(400);

    expect((proxy.stats().methodCounts["terminal.run"] ?? 0) - runCountBeforeB).toBe(1);
    expect((proxy.stats().methodCounts["doc.set"] ?? 0) - docSetBeforeB).toBe(1);

    const listAfterB = (await coreRpc(core.socketPath, "terminal.list", { all: true })).result as {
      terminals: { address: string }[];
    };
    expect(listAfterB.terminals.length).toBe(initialList.terminals.length + 2);

    // Click "Open new terminal" to jump straight to the created Pane without creating again.
    await dialog.getByRole("button", { name: "Open new terminal" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("tab", { name: "布局回执丢失B" })).toBeVisible({ timeout: 10_000 });
    expect((proxy.stats().methodCounts["terminal.run"] ?? 0) - runCountBeforeB).toBe(1);
    expect((proxy.stats().methodCounts["doc.set"] ?? 0) - docSetBeforeB).toBe(1);
  } finally {
    await cleanUp(
      () => env?.dispose(),
      () => proxy?.stop(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
