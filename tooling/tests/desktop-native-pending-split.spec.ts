import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { startCoreFaultProxy, type CoreFaultProxy } from "./core-fault-fixture.ts";
import { coreRpc, layoutRpc, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

const hc = process.env.SIGO_TEST_HC;
const keyOutcome = z.object({ action: z.string(), consumed: z.boolean() });

function resolveSigoBin(): string | undefined {
  try {
    const bin = compiledSigo();
    return existsSync(bin) ? bin : undefined;
  } catch {
    return undefined;
  }
}

function block(id: string, terminal: string, title?: string) {
  return {
    id,
    type: "block",
    ...(title ? { title } : {}),
    content: { terminal },
  };
}

test.describe("native NSH desktop pending split input @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );

  let root: string | undefined;
  let session: NativeDesktopSession | undefined;
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let proxy: CoreFaultProxy | undefined;

  test.afterEach(async () => {
    if (session) {
      await session.close();
      session = undefined;
    }
    await proxy?.stop();
    proxy = undefined;
    if (core) {
      await core.stop();
      core = undefined;
    }
    if (root) {
      rmSync(root, { recursive: true, force: true });
      root = undefined;
    }
  });

  for (const firstDown of [false, true]) {
    test(`keeps queued input on its original split after splitting ${firstDown ? "down" : "right"}`, async () => {
      const sigoBin = resolveSigoBin();
      test.skip(!hc || !sigoBin, "Requires an isolated real core and compiled Sigo Host daemon.");
      if (!sigoBin) throw new Error("Missing Sigo Host daemon");
      test.setTimeout(60_000);

      root = mkdtempSync("/tmp/sigo-split-focus-");
      chmodSync(root, 0o700);
      mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
      const coreSocket = join(root, "herdr-core", "default.sock");
      core = await startCore(join(root, "core"), "split-source", coreSocket, {
        extraTerminals: ["split-neighbor"],
      });
      const [neighbor] = core.extraAddresses;
      if (!neighbor) throw new Error("Missing neighboring terminal");
      await layoutRpc(coreSocket, "doc.set", {
        version: 0,
        value: {
          spaces: [
            {
              id: "sp-splits",
              folder: root,
              tabs: [
                {
                  id: "tb-splits",
                  root: {
                    id: "split",
                    type: firstDown ? "column" : "row",
                    children: [block("neighbor", "t7"), block("source", neighbor)],
                  },
                },
              ],
            },
          ],
        },
      });

      proxy = await startCoreFaultProxy(coreSocket, join(root, "proxy.sock"));
      session = await launchNativeDesktop(root, {
        coreSocket: proxy.socketPath,
        env: { SIGO_HOST_DAEMON_BIN: sigoBin, SIGO_MANAGE_HOST_DAEMON: "1" },
      });
      const { client } = session;
      await expect.poll(async () => (await client.layoutSnapshot()).stagePanes?.length).toBe(2);
      expect((await client.layoutSnapshot()).focusedPaneId).toBe("neighbor");
      await expect
        .poll(() => client.call("test.window.clickTerminal", { paneId: "source" }))
        .toEqual({ clicked: true });
      await expect.poll(async () => (await client.layoutSnapshot()).focusedPaneId).toBe("source");
      const before = await client.layoutSnapshot();

      const split = async (shift: boolean) => {
        if (!session) throw new Error("Missing Desktop session");
        const outcome = keyOutcome.parse(
          await session.client.call("shortcuts.dispatchKey", {
            key: "d",
            code: "KeyD",
            meta: true,
            shift,
            focus: "terminal",
          }),
        );
        expect(outcome).toMatchObject({
          action: shift ? "split-down" : "split-right",
          consumed: true,
        });
      };
      const initialProbe = await core.probeExtra?.(0);
      if (!initialProbe) throw new Error("Missing real split-source probe");
      let firstSplit: Promise<void> | undefined;
      let secondSplit: Promise<void> | undefined;
      let waitingPaneId = "";
      let secondWaitingPaneId = "";
      let heldSecond: ReturnType<CoreFaultProxy["holdNextReply"]> | undefined;
      const heldSplit = proxy.holdNextReply("terminal.run");
      try {
        firstSplit = split(firstDown);
        await expect.poll(async () => (await client.layoutSnapshot()).stagePanes?.length).toBe(3);
        await heldSplit.held;
        const pending = await client.layoutSnapshot();
        waitingPaneId = pending.waitingPaneIds?.[0] ?? "";
        expect(waitingPaneId).not.toBe("");
        expect(pending.version).toBe(before.version);
        const shared = await layoutRpc(coreSocket, "doc.get");
        expect(shared.result).toMatchObject({ version: before.version });
        expect(pending.focusedPaneId).toBe(waitingPaneId);
        expect(pending.panes.find(({ paneId }) => paneId === waitingPaneId)?.terminalId).toBe("");
        expect(
          await client.call("test.window.keyDown", {
            windowPaneId: "source",
            expectedPaneId: "source",
            text: "z",
            keyCode: 6,
          }),
        ).toEqual({ firstResponderPaneId: "source" });
        expect((await core.probeExtra?.(0))?.keys).toBe(initialProbe.keys);
        heldSecond = proxy.holdNextReply("terminal.run");
        secondSplit = split(!firstDown);
        await expect
          .poll(async () => (await client.layoutSnapshot()).waitingPaneIds?.length)
          .toBe(2);
        const queued = await client.layoutSnapshot();
        secondWaitingPaneId = queued.waitingPaneIds?.[1] ?? "";
        expect(queued.stagePanes).toHaveLength(4);
        expect(queued.focusedPaneId).toBe(secondWaitingPaneId);
        expect((await layoutRpc(coreSocket, "doc.get")).result).toMatchObject({
          version: before.version,
        });
        const marked = await client.paneIme("source", { action: "setMarkedText", text: "nihao" });
        expect(marked.hasMarkedText).toBe(true);
        expect(marked.preeditText).toBe("nihao");
        expect((await core.probeExtra?.(0))?.keys).toBe(initialProbe.keys);

        if (!firstDown) {
          await client.paneIme("source", {
            action: "commitWithStrayCommand",
            text: "你好",
            unmark_first: true,
          });
          await expect
            .poll(() => client.call("test.window.clickTerminal", { paneId: "neighbor" }))
            .toEqual({ clicked: true });
        }
        heldSplit.release();
        await firstSplit;
        await heldSecond.held;
        await expect
          .poll(async () => (await client.layoutSnapshot()).waitingPaneIds)
          .toEqual([secondWaitingPaneId]);
      } finally {
        heldSplit.release();
        heldSecond?.release();
        await Promise.all([firstSplit, secondSplit]);
      }

      await expect.poll(async () => (await client.layoutSnapshot()).waitingPaneIds).toEqual([]);
      const second = await client.layoutSnapshot();
      const firstPane = second.stagePanes?.find(({ paneId }) => paneId === waitingPaneId);
      const secondPane = second.stagePanes?.find(({ paneId }) => paneId === secondWaitingPaneId);
      if (!firstPane || !secondPane) throw new Error("Confirmed split panes disappeared");
      expect(second.focusedPaneId).toBe(firstDown ? secondPane.paneId : "neighbor");
      if (firstDown) {
        const composing = await client.paneIme("source", { action: "state" });
        expect(composing.preeditText).toBe("nihao");
        await client.paneIme("source", {
          action: "commitWithStrayCommand",
          text: "你好",
          unmark_first: true,
        });
      }
      await expect
        .poll(async () => (await client.paneGridText(firstPane.paneId)).text.trimEnd())
        .toMatch(/z$/);
      await expect
        .poll(async () => (await client.paneGridText(secondPane.paneId)).text.trimEnd())
        .toMatch(/你好$/);
      expect((await core.probeExtra?.(0))?.pid).toBe(initialProbe.pid);
      expect((await core.probeExtra?.(0))?.keys).toBe(initialProbe.keys);

      if (!firstDown) {
        // Let a competing writer invalidate the split source while the core launch reply is held.
        await expect
          .poll(() => client.call("test.window.clickTerminal", { paneId: "source" }))
          .toEqual({ clicked: true });
        const terminalList = z.object({ terminals: z.array(z.object({ address: z.string() })) });
        const addresses = async () =>
          terminalList
            .parse((await coreRpc(coreSocket, "terminal.list")).result)
            .terminals.map(({ address }) => address)
            .sort();
        const originalTerminals = await addresses();
        const originalClipboard = "original clipboard";
        await client.call("test.clipboard.set", { kind: "text", text: originalClipboard });
        const heldFailure = proxy.holdNextReply("terminal.run");
        const failure = client
          .layoutDispatchIntent({ type: "createSplit", direction: "right" })
          .then(
            () => "unexpected success",
            () => "rejected",
          );
        try {
          await heldFailure.held;
          await expect
            .poll(async () => (await client.layoutSnapshot()).waitingPaneIds?.length)
            .toBe(1);
          const typeOnSource = async (text: string, keyCode: number) => {
            expect(
              await client.call("test.window.keyDown", {
                windowPaneId: "source",
                expectedPaneId: "source",
                text,
                keyCode,
              }),
            ).toEqual({ firstResponderPaneId: "source" });
          };
          await typeOnSource("x", 7);
          await expect(client.call("pane.paste", { paneId: "source" })).rejects.toThrow(
            /before pasting/,
          );
          await client.call("pane.secureInput", { action: "setManual", enabled: true });
          try {
            await typeOnSource("q", 12);
          } finally {
            await client.call("pane.secureInput", { action: "setManual", enabled: false });
          }
          const shared = z
            .object({ version: z.number(), value: z.json() })
            .parse((await layoutRpc(coreSocket, "doc.get")).result);
          const renamed = z
            .json()
            .parse(
              JSON.parse(
                JSON.stringify(shared.value).replace('"id":"source"', '"id":"external-pane"'),
              ),
            );
          expect(
            await layoutRpc(coreSocket, "doc.set", { version: shared.version, value: renamed }),
          ).toMatchObject({ result: { version: shared.version + 1 } });
        } finally {
          heldFailure.release();
          expect(await failure).toBe("rejected");
        }
        await expect.poll(addresses).toEqual(originalTerminals);
        const recoveries = (await client.layoutSnapshot()).pendingInputRecoveryIds ?? [];
        expect(recoveries).toHaveLength(1);
        expect(await client.call("test.clipboard.get")).toMatchObject({
          current: { kind: "text", text: originalClipboard },
        });
        await client.layoutDispatchIntent({ type: "copyPendingInput", recoveryId: recoveries[0] });
        expect(await client.call("test.clipboard.get")).toMatchObject({
          current: { kind: "text", text: "x" },
        });
        expect((await core.probeExtra?.(0))?.keys).toBe(initialProbe.keys);
      }
    });
  }
});
