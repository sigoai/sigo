import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { layoutRpc, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

// Verifies CLI -> Desktop `sigo://` workbench deep links (ADR-0087 §6, SIGO-1063) against the
// real packaged automation Sigo.app and an isolated herdr-core:
// - `sigo://open` brings the native workbench forward and hides an active Web surface tab.
// - `sigo://workbench/computers/<env>/spaces/<core>/<space>?tab=<tab>` selects the target Space.
// - `sigo://workbench/computers/<env>/terminals/<core>/<term>` focuses the target Terminal.
// `<env>` and `<core>` are the ids the CLI and the Web app put in a link; there is no alias.

const computersSchema = z.object({
  computers: z.array(z.object({ environmentId: z.string(), isSelf: z.boolean() })),
});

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
    extraTerminals: ["beta-term", "other-term"],
  });
  let session: NativeDesktopSession | undefined;
  try {
    const [betaAddr, otherAddr] = core.extraAddresses;
    expect(betaAddr).toBeDefined();
    if (!betaAddr || !otherAddr) throw new Error("Expected both terminal addresses");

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
                id: "tb-other",
                name: "Other",
                root: {
                  id: "p-other",
                  type: "block",
                  title: "Other",
                  content: { terminal: otherAddr },
                },
              },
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
      daemon: true,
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
    expect(webBefore.presentation.kind).toBe("page");

    const opened = await session.client.injectWorkbenchDeepLink("sigo://open");
    expect(opened.workbenchHandled).toBe(true);
    expect(opened.workbenchTarget).toMatchObject({ kind: "open" });
    await expect
      .poll(async () => (await session!.client.webviewState()).presentation.kind)
      .toBe("workbench");

    // This computer is listed as soon as its Environment connects, also while signed out (SIGO-1205).
    const thisComputer = async () =>
      computersSchema
        .parse(await session!.client.call("computers.snapshot"))
        .computers.find((computer) => computer.isSelf)?.environmentId ?? "";
    await expect.poll(thisComputer, { timeout: 15_000 }).not.toBe("");
    const environment = encodeURIComponent(await thisComputer());
    const coreId = encodeURIComponent((await session.client.layoutSnapshot()).coreId);
    expect(coreId).not.toBe("");

    // Switch to sp-beta via `sigo://workbench/computers/<env>/spaces/<core>/<space>?tab=<tab>`.
    const spaceRes = await session.client.injectWorkbenchDeepLink(
      `sigo://workbench/computers/${environment}/spaces/${coreId}/sp-beta?tab=tb-beta`,
    );
    expect(spaceRes.workbenchHandled).toBe(true);
    expect(spaceRes.workbenchTarget).toMatchObject({
      kind: "space",
      spaceId: "sp-beta",
      tabId: "tb-beta",
    });
    await expect
      .poll(async () => (await session!.client.layoutSnapshot()).activeSpaceId)
      .toBe("sp-beta");

    await expect
      .poll(async () => (await session!.client.layoutSnapshot()).activeTabId)
      .toBe("tb-beta");
    await expect
      .poll(async () => (await session!.client.layoutSnapshot()).focusedPaneId)
      .toBe("p-beta");

    // Focus terminal t7 (in sp-alpha) via `sigo://workbench/computers/<env>/terminals/<core>/<term>`.
    const termRes = await session.client.injectWorkbenchDeepLink(
      `sigo://workbench/computers/${environment}/terminals/${coreId}/t7`,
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
    expect(workspaces.presentation.kind).toBe("page");

    const missing = await session.client.layoutDispatchIntent({
      type: "selectSpace",
      spaceId: "missing-space",
    });
    expect(missing.activeSpaceId).toBe("sp-alpha");
    expect((await session.client.webviewState()).presentation.kind).toBe("page");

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
        presentation: { kind: "workbench" },
        openTabs: workspaces.openTabs,
      });
      expect((await session.client.webviewSelectTab(webBefore.activeTabId)).presentation.kind).toBe(
        "page",
      );
    }

    const focused = await session.client.layoutDispatchIntent({
      type: "focusTerminal",
      terminalId: "t7",
    });
    expect(focused).toMatchObject({
      activeSpaceId: "sp-alpha",
      activeTabId: "tb-alpha",
      focusedPaneId: "p-alpha",
    });
    expect((await session.client.webviewState()).presentation.kind).toBe("workbench");

    await session.client.webviewSelectTab(webBefore.activeTabId);
    const explainer = await session.client.webviewOpenTab({
      route: "/?explainers",
      title: "Explainers",
    });
    const close = { type: "closePane", disposition: "keep" };
    await session.client.layoutDispatchIntent(close);
    expect(await session.client.webviewState()).toMatchObject({
      presentation: { kind: "page" },
      activeTabId: webBefore.activeTabId,
    });
    expect(
      (await session.client.webviewState()).openTabs.some(
        (tab) => tab.tabId === explainer.activeTabId,
      ),
    ).toBe(false);
    await session.client.layoutDispatchIntent(close);
    expect((await session.client.webviewState()).presentation.kind).toBe("workbench");
    expect(await session.client.layoutSnapshot()).toMatchObject({
      activeSpaceId: "sp-alpha",
      activeTabId: "tb-alpha",
      focusedPaneId: "p-alpha",
    });
    await expect
      .poll(async () =>
        session!.client.call("test.window.keyDown", {
          windowPaneId: "p-alpha",
          expectedPaneId: "p-alpha",
          text: "z",
          keyCode: 6,
        }),
      )
      .toEqual({ firstResponderPaneId: "p-alpha" });
  } finally {
    await session?.close();
    await core.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
