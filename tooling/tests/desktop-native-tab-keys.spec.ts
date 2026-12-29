import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { layoutRpc, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { clickView, expectViewVisible } from "./desktop-native-ui.ts";

// The keys on the tabs while Command is held (design decision 0232). The events are real NSEvents
// sent through NSApplication, so they pass the monitor that watches the key. The window is said to
// be in front, because test apps stay behind: a real switch to another app is not covered.

test.describe("native Desktop keys on the tabs @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Requires Apple Silicon macOS.",
  );

  let root: string | undefined;
  let session: NativeDesktopSession | undefined;
  let core: Awaited<ReturnType<typeof startCore>> | undefined;

  test.afterEach(async () => {
    await session?.close();
    session = undefined;
    await core?.stop();
    core = undefined;
    if (root) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  test("shows them while Command is held alone, and types nothing", async () => {
    test.setTimeout(150_000);
    root = mkdtempSync("/tmp/sigo-tabkeys-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "tabkeys", coreSocket, { extraTerminals: ["two"] });
    const [second] = core.extraAddresses;
    if (!second) throw new Error("Missing extra terminal");
    const tab = (id: string, terminal: string) => ({
      id,
      root: { id: `p-${id}`, type: "block", content: { terminal } },
    });
    await layoutRpc(coreSocket, "doc.set", {
      version: 0,
      value: {
        spaces: [
          { id: "sp", name: "Keys", folder: root, tabs: [tab("one", "t7"), tab("two", second)] },
        ],
      },
    });
    session = await launchNativeDesktop(root, { coreSocket, daemon: true });
    const { client } = session;
    await expectViewVisible(client, "tab-two");
    await clickView(client, "tab-one");
    await client.call("window.setForeground", { foreground: true });

    const held = async (modifiers: Readonly<Record<string, boolean>>) => {
      expect(
        await client.call("test.window.modifiers", { testId: "tab-strip", ...modifiers }),
      ).toEqual({ sent: true });
    };
    const keys = async () => {
      const { ids } = (await client.call("test.ui.visibleIds")) as { ids: string[] };
      return ids.filter((id) => id.startsWith("tab-key-")).toSorted();
    };
    const both = ["tab-key-one", "tab-key-two"];

    await held({ command: true });
    await expect.poll(keys).toEqual(both);
    // The key works, and the keys stay for the next one.
    await client.call("test.window.pressKey", {
      testId: "tab-strip",
      text: "2",
      keyCode: 19,
      command: true,
    });
    await expect.poll(async () => (await client.layoutSnapshot()).activeTabId).toBe("two");
    expect(await keys()).toEqual(both);
    await held({});
    await expect.poll(keys).toEqual([]);

    await held({ command: true });
    await expect.poll(keys).toEqual(both);
    await held({ command: true, shift: true });
    await expect.poll(keys).toEqual([]);

    // The release goes to the window that came in front.
    await held({ command: true });
    await expect.poll(keys).toEqual(both);
    await client.call("window.setForeground", { foreground: false });
    await expect.poll(keys).toEqual([]);
    await held({ command: true });
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(await keys()).toEqual([]);

    expect((await core.probe()).keys).toBe("");
  });
});
