import { mkdtempSync, rmSync } from "node:fs";

import { expect, test } from "@playwright/test";

import { runtimeMetricsSnapshotSchema } from "../bench/desktop-nsh/lib/runtime-metrics.ts";
import { computerClient } from "./desktop-native-computer-client.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";

// Native NSH Desktop typed tray projection E2E (ADR-0093, SIGO-1143).
// Proves equal-state/diagnostic snapshots produce zero additional native Tray.set commits and
// real displayed status/action changes update promptly without the retired JSON fetch path.

test.describe("native NSH desktop tray projection @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );

  let root: string | undefined;
  let session: NativeDesktopSession | undefined;

  test.afterEach(async () => {
    if (session) {
      await session.close();
      session = undefined;
    }
    if (root) {
      rmSync(root, { recursive: true, force: true });
      root = undefined;
    }
  });

  test("commits only displayed tray changes and ignores diagnostic revisions", async () => {
    test.setTimeout(90_000);
    root = mkdtempSync("/tmp/sigo-tray-");
    session = await launchNativeDesktop(root, {
      env: {
        SIGO_MANAGE_HOST_DAEMON: "0",
        SIGO_DISABLE_AUTO_UPDATE: "1",
        SIGO_AUTOMATION_NO_FRONT: "1",
      },
    });

    const readMetrics = async () =>
      runtimeMetricsSnapshotSchema.parse(
        await session!.client.call("test.runtimeMetrics.snapshot"),
      );

    // First menu presentation commits; let startup settle before the measured steady window.
    await expect
      .poll(async () => (await readMetrics()).tray.commits, { timeout: 15_000 })
      .toBeGreaterThan(0);
    await new Promise((resolve) => setTimeout(resolve, 500));
    const before = await readMetrics();
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    const steady = await readMetrics();

    // The event-driven supervisor emits no steady-state projection refreshes; the menu stays silent.
    expect(steady.desktop.projectionRefreshes - before.desktop.projectionRefreshes).toBe(0);
    expect(steady.desktop.periodicSupervisorTicks - before.desktop.periodicSupervisorTicks).toBe(0);
    expect(steady.tray.commits - before.tray.commits).toBe(0);
    expect(steady.tray.equivalentCommits - before.tray.equivalentCommits).toBe(0);
    expect(steady.tray.projectionFetches - before.tray.projectionFetches).toBe(0);

    // Diagnostic click logging changes only clickedIds, not the displayed projection.
    const clicked = await session.client.clickTray("diagnostic-only");
    expect(clicked.statusLabel).toBe("Tray action: diagnostic-only");
    await new Promise((resolve) => setTimeout(resolve, 600));
    const afterClick = await readMetrics();
    expect(afterClick.tray.commits - steady.tray.commits).toBe(0);
    expect(afterClick.tray.equivalentCommits - steady.tray.equivalentCommits).toBe(0);
    expect((await session.client.traySnapshot()).clickedIds).toContain("diagnostic-only");

    // A displayed status/action change commits promptly, once, without JSON projection fetches.
    const offline = await computerClient(session.client).computerGoOffline();
    expect(offline.servicePhase).toBe("offline");
    await expect
      .poll(async () => (await readMetrics()).tray.commits - steady.tray.commits, {
        timeout: 10_000,
      })
      .toBe(1);
    const afterChange = await readMetrics();
    expect(afterChange.tray.equivalentCommits - steady.tray.equivalentCommits).toBe(0);
    expect(afterChange.tray.projectionFetches - steady.tray.projectionFetches).toBe(0);
    const tray = await session.client.traySnapshot();
    expect(tray.status).toBe("Offline");
    expect(tray.items.map((item) => item.action)).toContain("go-online");
  });
});
