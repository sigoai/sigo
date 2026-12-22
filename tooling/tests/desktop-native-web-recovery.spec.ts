import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { connect, createServer, type AddressInfo, type Server } from "node:net";

import { expect, test } from "@playwright/test";

import { DEFAULT_GITHUB_USER, fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { desktopLaunchEnvironment } from "../dev/src/desktop-launch.ts";
import { startAccountSite, type AccountSite } from "./account-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { signInNativeDesktop } from "./desktop-native-sign-in.ts";

// The Web surface host always reaches a page or says why it cannot (ADR-0093):
// - an unreachable Web app is reported, retried and opened once it responds;
// - one WebKit crash reloads with every Web tab kept, and a second within a minute stops;
// - an invalid development launch configuration stops Desktop with the reason.

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

/** Serves `target` on `port`, as a dev server that starts late. */
async function forward(port: number, target: string): Promise<Server> {
  const { hostname, port: targetPort } = new URL(target);
  const server = createServer((client) => {
    const upstream = connect(Number(targetPort), hostname);
    client.pipe(upstream).pipe(client);
    client.on("error", () => upstream.destroy());
    upstream.on("error", () => client.destroy());
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  return server;
}

test.describe("native NSH desktop Web surface recovery @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );

  let root: string;
  let site: AccountSite | undefined;
  let session: NativeDesktopSession | undefined;
  let proxy: Server | undefined;

  test.beforeEach(() => {
    root = mkdtempSync("/tmp/sigo-web-recovery-");
    chmodSync(root, 0o700);
  });

  test.afterEach(async () => {
    await session?.close();
    proxy?.close();
    await site?.dispose();
    session = undefined;
    proxy = undefined;
    site = undefined;
    rmSync(root, { recursive: true, force: true });
  });

  const host = async () => (await session!.client.webviewState()).host;

  /** Web tabs the page itself has mounted. */
  const shownTabs = () =>
    session!.client.webviewEval(
      `Array.from(document.querySelectorAll('[data-slot="desktop-web-tab"]'), (tab) => tab.dataset.tabId)`,
    );

  /** Kills this app's own WebKit content process. */
  async function crashWebContent(): Promise<number> {
    const pid = await session!.client.webviewProcessId();
    if (pid === null) throw new Error("The Web surface host has no WebKit content process.");
    process.kill(pid, "SIGKILL");
    return pid;
  }

  test("an unreachable Web app is reported and opens by itself once it responds", async () => {
    test.setTimeout(120_000);
    site = await startAccountSite();
    const port = await freePort();
    session = await launchNativeDesktop(root, {
      serviceOrigin: site.service.origin.origin,
      env: desktopLaunchEnvironment({
        webOrigin: `http://127.0.0.1:${port}`,
        webData: "ephemeral",
      }),
    });

    await session.client.webviewOpenTab({ route: "/", title: "Sigo" });
    await expect
      .poll(host, { timeout: 20_000 })
      .toEqual({ kind: "failed", reason: { kind: "unreachable" } });

    proxy = await forward(port, site.webOrigin);
    await expect.poll(host, { timeout: 45_000 }).toEqual({ kind: "ready" });
  });

  test("one WebKit crash reloads with every tab kept and a second one stops", async () => {
    test.setTimeout(120_000);
    const github = fakeGitHub({ ...DEFAULT_GITHUB_USER });
    site = await startAccountSite({ github });
    session = await launchNativeDesktop(root, {
      serviceOrigin: site.service.origin.origin,
      env: desktopLaunchEnvironment({ webOrigin: site.webOrigin, webData: "ephemeral" }),
    });
    // Only a signed-in page mounts Web tabs.
    await signInNativeDesktop(session, site.service, github);
    await session.client.webviewOpenTab({ tabId: "tab-a", route: "/", title: "A" });
    await session.client.webviewOpenTab({ tabId: "tab-b", route: "/?explainers=", title: "B" });
    await expect.poll(host, { timeout: 25_000 }).toEqual({ kind: "ready" });

    await expect.poll(shownTabs, { timeout: 10_000 }).toContain("tab-b");

    const first = await crashWebContent();
    await expect
      .poll(
        async () => {
          const pid = await session!.client.webviewProcessId();
          return (await host()).kind === "ready" && pid !== null && pid !== first;
        },
        { timeout: 25_000 },
      )
      .toBe(true);
    const recovered = await session.client.webviewState();
    expect(recovered.openTabs.map((tab) => tab.tabId)).toEqual(["tab-a", "tab-b"]);
    expect(recovered.activeTabId).toBe("tab-b");
    await expect.poll(shownTabs, { timeout: 10_000 }).toContain("tab-b");

    await crashWebContent();
    await expect
      .poll(host, { timeout: 10_000 })
      .toEqual({ kind: "failed", reason: { kind: "crashed" } });
  });

  test("an invalid launch configuration stops Desktop with the reason", async () => {
    await expect(
      launchNativeDesktop(root, {
        env: { SIGO_DEV_LAUNCH: '{"webDevOrigin":"http://127.0.0.1:5173"}' },
      }),
    ).rejects.toThrow(/Invalid SIGO_DEV_LAUNCH: unknown field `webDevOrigin`/);
  });
});
