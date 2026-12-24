import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { startCoreFaultProxy, type CoreFaultProxy } from "./core-fault-fixture.ts";
import { coreRpc, layoutRpc, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

function block(id: string, terminal: string) {
  return { id, type: "block", content: { terminal } };
}

test.describe("native Desktop pane focus @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Requires Apple Silicon macOS.",
  );

  let root: string | undefined;
  let session: NativeDesktopSession | undefined;
  let proxy: CoreFaultProxy | undefined;
  let core: Awaited<ReturnType<typeof startCore>> | undefined;

  test.afterEach(async () => {
    await session?.close();
    session = undefined;
    await proxy?.stop();
    proxy = undefined;
    await core?.stop();
    core = undefined;
    if (root) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  for (const firstDown of [false, true]) {
    test(`continues splitting from the new pane after splitting ${firstDown ? "down" : "right"}`, async () => {
      test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated real core.");
      const sigoBin = compiledSigo();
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
        const outcome = await client.call("shortcuts.dispatchKey", {
          key: "d",
          code: "KeyD",
          meta: true,
          shift,
          focus: "terminal",
        });
        expect(outcome).toMatchObject({
          action: shift ? "split-down" : "split-right",
          consumed: true,
        });
      };
      const initialProbe = await core.probeExtra?.(0);
      if (!initialProbe) throw new Error("Missing real split-source probe");
      let firstSplit: Promise<void> | undefined;
      let waitingPaneId = "";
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
      } finally {
        heldSplit.release();
        await firstSplit;
      }
      await expect.poll(async () => (await client.layoutSnapshot()).waitingPaneIds).toEqual([]);
      const first = await client.layoutSnapshot();
      const firstPane = first.stagePanes?.find(
        ({ paneId }) => paneId !== "neighbor" && paneId !== "source",
      );
      if (!firstPane) throw new Error("First split pane did not mount");
      expect(first.focusedPaneId).toBe(firstPane.paneId);
      expect(firstPane.paneId).toBe(waitingPaneId);
      expect((await core.probeExtra?.(0))?.pid).toBe(initialProbe.pid);
      expect((await core.probeExtra?.(0))?.keys).toBe(initialProbe.keys);

      await split(!firstDown);
      await expect.poll(async () => (await client.layoutSnapshot()).stagePanes?.length).toBe(4);
      const second = await client.layoutSnapshot();
      const secondPane = second.stagePanes?.find(
        ({ paneId }) => !first.stagePanes?.some((pane) => pane.paneId === paneId),
      );
      if (!secondPane) throw new Error("Second split pane did not mount");
      expect(second.focusedPaneId).toBe(secondPane.paneId);
      await expect
        .poll(() =>
          client.call("test.window.keyDown", {
            windowPaneId: "neighbor",
            expectedPaneId: secondPane.paneId,
            text: "z",
            keyCode: 6,
          }),
        )
        .toEqual({ firstResponderPaneId: secondPane.paneId });
      await expect
        .poll(async () => (await client.paneGridText(secondPane.paneId)).text.trimEnd())
        .toMatch(/z$/);
      await client.paneIme(secondPane.paneId, { action: "insertText", text: "你好" });
      await expect
        .poll(async () => (await client.paneGridText(secondPane.paneId)).text.trimEnd())
        .toMatch(/z你好$/);
      const firstResized = second.stagePanes?.find(({ paneId }) => paneId === firstPane.paneId);
      if (!firstResized) throw new Error("First split pane disappeared");
      if (firstDown) {
        expect(secondPane.x).toBeGreaterThanOrEqual(firstResized.x + firstResized.width);
      } else {
        expect(secondPane.y).toBeGreaterThanOrEqual(firstResized.y + firstResized.height);
      }
      expect(firstDown ? secondPane.y : secondPane.x).toBe(firstDown ? firstPane.y : firstPane.x);
      expect(second.stagePanes?.find(({ paneId }) => paneId === "neighbor")).toEqual(
        before.stagePanes?.find(({ paneId }) => paneId === "neighbor"),
      );
      const terminalId = second.panes.find(
        ({ paneId }) => paneId === secondPane.paneId,
      )?.terminalId;
      if (!terminalId) throw new Error("Missing terminal in confirmed split");
      const close = async () => {
        if (firstDown) {
          const result = await client.call("shortcuts.invokeMenuItem", { id: "close-pane" });
          expect(result).toMatchObject({ outcome: "executed" });
        } else {
          const result = await client.call("shortcuts.dispatchKey", {
            key: "w",
            code: "KeyW",
            meta: true,
            focus: "terminal",
          });
          expect(result).toMatchObject({ action: "close-pane", consumed: true });
        }
      };
      let closing: Promise<void> | undefined;
      const heldClose = proxy.holdNextReply("doc.set");
      try {
        closing = close();
        await expect
          .poll(async () => (await client.layoutSnapshot()).closingPaneIds?.[0])
          .toBe(secondPane.paneId);
        await heldClose.held;
        const pending = await client.layoutSnapshot();
        expect(pending.version).toBe(second.version);
        expect(pending.stagePanes?.map(({ paneId }) => paneId)).not.toContain(secondPane.paneId);
        expect(pending.focusedPaneId).toBe(firstPane.paneId);
        await expect
          .poll(() =>
            client.call("test.window.keyDown", {
              windowPaneId: "neighbor",
              expectedPaneId: firstPane.paneId,
              text: "x",
              keyCode: 7,
            }),
          )
          .toEqual({ firstResponderPaneId: firstPane.paneId });
      } finally {
        heldClose.release();
        await closing;
      }
      expect((await client.layoutSnapshot()).focusedPaneId).toBe(firstPane.paneId);
      expect(core.get?.(terminalId).state).toBe("live");
      expect(
        await client.call("shortcuts.dispatchKey", {
          key: "t",
          code: "KeyT",
          meta: true,
          shift: true,
          focus: "terminal",
        }),
      ).toMatchObject({ action: "reopen-closed", consumed: true });
      const reopened = await client.layoutSnapshot();
      const restored = reopened.panes.find((pane) => pane.terminalId === terminalId);
      if (!restored) throw new Error("Undo did not restore the running terminal");
      expect(reopened.focusedPaneId).toBe(restored.paneId);
      await expect
        .poll(() =>
          client.call("test.window.keyDown", {
            windowPaneId: "neighbor",
            expectedPaneId: restored.paneId,
            text: "v",
            keyCode: 9,
          }),
        )
        .toEqual({ firstResponderPaneId: restored.paneId });
      await expect
        .poll(async () => (await client.paneGridText(restored.paneId)).text.trimEnd())
        .toMatch(/v$/);
      // Closed and not undone: the program ends when the notice goes, not before (decision 0184).
      await client.layoutDispatchIntent({ type: "closePane", paneId: restored.paneId });
      expect(core.get?.(terminalId).state).toBe("live");
      const terminals = z.object({ terminals: z.array(z.object({ address: z.string() })) });
      await expect
        .poll(
          async () => {
            const { result } = await coreRpc(coreSocket, "terminal.list");
            return terminals.parse(result).terminals.map(({ address }) => address);
          },
          { timeout: 15_000 },
        )
        .not.toContain(terminalId);
    });
  }

  test("returns to the previous tab and reopens a tab at its last focused pane", async () => {
    test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated real core.");
    const sigoBin = compiledSigo();
    test.setTimeout(60_000);

    root = mkdtempSync("/tmp/sigo-tab-focus-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "first-pane", coreSocket, {
      extraTerminals: ["last-focused-pane", "unvisited-tab"],
    });
    const [lastFocused, unvisited] = core.extraAddresses;
    if (!lastFocused || !unvisited) throw new Error("Missing test terminals");
    await layoutRpc(coreSocket, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "sp-tabs",
            folder: root,
            tabs: [
              {
                id: "tb-first",
                root: {
                  id: "split",
                  type: "row",
                  children: [block("left", "t7"), block("right", lastFocused)],
                },
              },
              { id: "tb-unvisited", root: block("unvisited", unvisited) },
            ],
          },
        ],
      },
    });
    const desktop = await launchNativeDesktop(root, {
      coreSocket,
      env: { SIGO_HOST_DAEMON_BIN: sigoBin, SIGO_MANAGE_HOST_DAEMON: "1" },
    });
    session = desktop;
    const { client } = desktop;
    await expect.poll(async () => (await client.layoutSnapshot()).activeTabId).toBe("tb-first");
    await expect
      .poll(() => client.call("test.window.clickTerminal", { paneId: "right" }))
      .toEqual({ clicked: true });
    await expect.poll(async () => (await client.layoutSnapshot()).focusedPaneId).toBe("right");

    const sendShortcut = async (
      key: string,
      action: string,
      modifiers: { shift?: boolean; alt?: boolean } = {},
    ) => {
      expect(
        await client.call("shortcuts.dispatchKey", {
          key,
          code: `Key${key.toUpperCase()}`,
          meta: true,
          focus: "terminal",
          ...modifiers,
        }),
      ).toMatchObject({ action, consumed: true });
    };
    const typeInPane = async (paneId: string, text: string, keyCode: number) => {
      await expect
        .poll(() =>
          client.call("test.window.keyDown", {
            windowPaneId: paneId,
            expectedPaneId: paneId,
            text,
            keyCode,
          }),
        )
        .toEqual({ firstResponderPaneId: paneId });
    };

    await sendShortcut("t", "new-tab");
    const created = await client.layoutSnapshot();
    expect(created.activeTabId).not.toBe("tb-first");
    expect(created.activeTabId).not.toBe("tb-unvisited");
    expect(created.focusedPaneId).not.toBe("");
    await typeInPane(created.focusedPaneId, "x", 7);
    await expect
      .poll(async () => (await client.paneGridText(created.focusedPaneId)).text.trimEnd())
      .toMatch(/x$/);

    await sendShortcut("w", "close-pane");
    expect(await client.layoutSnapshot()).toMatchObject({
      activeTabId: "tb-first",
      focusedPaneId: "right",
    });
    await typeInPane("right", "v", 9);
    await expect.poll(async () => (await core?.probeExtra?.(0))?.keys).toBe("76");

    await sendShortcut("w", "close-tab", { alt: true });
    expect(await client.layoutSnapshot()).toMatchObject({
      activeTabId: "tb-unvisited",
      focusedPaneId: "unvisited",
    });
    await typeInPane("unvisited", "z", 6);

    await sendShortcut("t", "reopen-closed", { shift: true });
    expect(await client.layoutSnapshot()).toMatchObject({
      activeTabId: "tb-first",
      focusedPaneId: "right",
    });
    await typeInPane("right", "z", 6);
    await expect.poll(async () => (await core?.probeExtra?.(0))?.keys).toBe("767a");

    await sendShortcut("t", "reopen-closed", { shift: true });
    expect(await client.layoutSnapshot()).toMatchObject({
      activeTabId: created.activeTabId,
      focusedPaneId: created.focusedPaneId,
    });
    await typeInPane(created.focusedPaneId, "v", 9);
    await expect
      .poll(async () => (await client.paneGridText(created.focusedPaneId)).text.trimEnd())
      .toMatch(/xv$/);

    const backgroundClosed = await client.layoutDispatchIntent({
      type: "closeTab",
      spaceId: "sp-tabs",
      tabId: "tb-unvisited",
    });
    expect(backgroundClosed).toMatchObject({
      activeTabId: created.activeTabId,
      focusedPaneId: created.focusedPaneId,
    });
    await typeInPane(created.focusedPaneId, "m", 46);
    await expect
      .poll(async () => (await client.paneGridText(created.focusedPaneId)).text.trimEnd())
      .toMatch(/xvm$/);
  });
});
