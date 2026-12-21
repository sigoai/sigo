import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { layoutRpc, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

// Verifies CLI -> Desktop `sigo://` workbench deep links (ADR-0087 §6, SIGO-1063) against the
// real packaged automation Sigo.app and an isolated herdr-core:
// - `sigo://open` brings the native workbench forward and hides an active Web surface tab.
// - `sigo://workbench/computers/<env>?core=<core>&space=<space>` selects the target Space.
// - `sigo://workbench/computers/<env>/terminals/<core>/<term>` focuses the target Terminal.

function resolveSigoBin(): string | undefined {
  try {
    const bin = compiledSigo();
    return existsSync(bin) ? bin : undefined;
  } catch {
    return undefined;
  }
}

test("native Desktop opens workbench deep links and brings selected Spaces forward @desktop-native", async () => {
  const sigoBin = resolveSigoBin();
  test.skip(process.platform !== "darwin", "Native NSH Desktop is macOS-only.");
  test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated herdr-core.");
  test.skip(!sigoBin, "Requires compiled Rust sigo binary.");
  test.setTimeout(120_000);

  const root = mkdtempSync("/tmp/sigo-native-deep-link-");
  chmodSync(root, 0o700);
  mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
  const coreSocket = join(root, "herdr-core", "default.sock");
  const core = await startCore(join(root, "core"), "alpha-term", coreSocket, {
    extraTerminals: ["beta-term"],
  });
  let session: NativeDesktopSession | undefined;
  try {
    const betaAddr = core.extraAddresses[0];
    expect(betaAddr).toBeDefined();
    if (!betaAddr) throw new Error("Expected second terminal address");

    const layoutRes = await layoutRpc(coreSocket, "doc.set", {
      version: 0,
      value: {
        spaces: [
          {
            id: "sp-alpha",
            name: "Alpha",
            folder: root,
            tabs: [
              {
                id: "tb-alpha",
                name: "Alpha",
                root: { id: "p-alpha", type: "block", title: "Alpha", content: { terminal: "t7" } },
              },
            ],
          },
          {
            id: "sp-beta",
            name: "Beta",
            folder: root,
            tabs: [
              {
                id: "tb-beta",
                name: "Beta",
                root: {
                  id: "p-beta",
                  type: "block",
                  title: "Beta",
                  content: { terminal: betaAddr },
                },
              },
            ],
          },
        ],
      },
    });
    expect(layoutRes.result).toEqual({ version: 1 });

    session = await launchNativeDesktop(root, {
      coreSocket,
      env: {
        SIGO_HOST_DAEMON_BIN: sigoBin,
        SIGO_MANAGE_HOST_DAEMON: "1",
      },
    });

    await expect
      .poll(async () => (await session!.client.layoutSnapshot()).connected, { timeout: 20_000 })
      .toBe(true);
    await expect
      .poll(async () => (await session!.client.layoutSnapshot()).activeSpaceId, { timeout: 15_000 })
      .toBe("sp-alpha");

    // Open a Web surface tab so we can verify `sigo://open` returns focus to the native workbench.
    const webBefore = await session.client.webviewOpenTab({
      route: "/workspaces",
      title: "Workspaces",
    });
    expect(webBefore.visible).toBe(true);

    const opened = await session.client.injectWorkbenchDeepLink("sigo://open");
    expect(opened.workbenchHandled).toBe(true);
    expect(opened.workbenchTarget).toMatchObject({ kind: "open" });
    await expect.poll(async () => (await session!.client.webviewState()).visible).toBe(false);

    // Switch to sp-beta via `sigo://workbench/computers/<env>?core=<core>&space=<space>`.
    const spaceRes = await session.client.injectWorkbenchDeepLink(
      "sigo://workbench/computers/local?core=local&space=sp-beta",
    );
    expect(spaceRes.workbenchHandled).toBe(true);
    expect(spaceRes.workbenchTarget).toMatchObject({
      kind: "space",
      spaceId: "sp-beta",
    });
    await expect
      .poll(async () => (await session!.client.layoutSnapshot()).activeSpaceId)
      .toBe("sp-beta");

    // Focus terminal t7 (in sp-alpha) via `sigo://workbench/computers/<env>/terminals/<core>/<term>`.
    const termRes = await session.client.injectWorkbenchDeepLink(
      "sigo://workbench/computers/local/terminals/local/t7",
    );
    expect(termRes.workbenchHandled).toBe(true);
    expect(termRes.workbenchTarget).toMatchObject({
      kind: "terminal",
      terminalId: "t7",
    });
    await expect
      .poll(async () => (await session!.client.layoutSnapshot()).activeSpaceId)
      .toBe("sp-alpha");
    await expect
      .poll(async () => (await session!.client.layoutSnapshot()).focusedPaneId)
      .toBe("p-alpha");

    const workspaces = await session.client.webviewSelectTab(webBefore.activeTabId);
    expect(workspaces.visible).toBe(true);

    const missing = await session.client.layoutDispatchIntent({
      type: "selectSpace",
      spaceId: "missing-space",
    });
    expect(missing.activeSpaceId).toBe("sp-alpha");
    expect((await session.client.webviewState()).visible).toBe(true);

    for (const target of [
      { spaceId: "sp-alpha", tabId: "tb-alpha", paneId: "p-alpha" },
      { spaceId: "sp-beta", tabId: "tb-beta", paneId: "p-beta" },
    ]) {
      const selected = await session.client.layoutDispatchIntent({
        type: "selectSpace",
        spaceId: target.spaceId,
      });
      expect(selected).toMatchObject({
        activeSpaceId: target.spaceId,
        activeTabId: target.tabId,
        focusedPaneId: target.paneId,
      });
      expect(await session.client.webviewState()).toMatchObject({
        visible: false,
        openTabs: workspaces.openTabs,
      });
      expect((await session.client.webviewSelectTab(webBefore.activeTabId)).visible).toBe(true);
    }
  } finally {
    await session?.close();
    await core.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
