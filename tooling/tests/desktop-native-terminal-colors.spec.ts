import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { coreRpc, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";

// Programs such as Codex pick their surface colors from OSC 11, which core answers with the colors
// the lease holder reports (ADR-0028). Runs the real probe through core, Host daemon and Desktop.

const hc = process.env.SIGO_TEST_HC;
const colorProbe = fileURLToPath(new URL("color-probe.py", import.meta.url));

function resolveSigoBin(): string | undefined {
  try {
    const bin = compiledSigo();
    return existsSync(bin) ? bin : undefined;
  } catch {
    return undefined;
  }
}

test.describe("native NSH desktop terminal default colors @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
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

  test("a program started before Desktop attaches learns the light and dark card backgrounds", async () => {
    const sigoBin = resolveSigoBin();
    test.skip(!hc, "Requires SIGO_TEST_HC for real isolated herdr-core.");
    test.skip(!sigoBin, "Requires compiled Rust sigo binary.");
    test.setTimeout(120_000);

    root = mkdtempSync("/tmp/sigo-colors-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    const coreSocket = join(root, "herdr-core", "default.sock");
    core = await startCore(join(root, "core"), "colors-seed", coreSocket);
    const run = await coreRpc(coreSocket, "terminal.run", {
      argv: ["python3", "-u", colorProbe, "100"],
      cwd: root,
      name: "color-probe",
      no_parent: true,
      no_notify: true,
    });
    const { address } = z.object({ address: z.string() }).parse(run.result);
    await seedSinglePaneSpace(coreSocket, address);

    session = await launchNativeDesktop(root, {
      coreSocket,
      daemon: true,
    });
    const { client } = session;
    await expect
      .poll(async () => (await client.snapshot()).panes.length, { timeout: 20_000 })
      .toBe(1);
    // Opening a pane only observes (ADR-0095), and core hears colors from the holder alone.
    await client.dispatchIntent({ type: "takeControl", paneId: "pane-0" });

    const lastBackground = async () =>
      (await client.paneGridText("pane-0")).text.match(/color-bg=rgb:[\da-f/]+/g)?.at(-1);

    await client.webviewSetAppearance({ theme: "light" });
    await expect.poll(lastBackground, { timeout: 15_000 }).toBe("color-bg=rgb:ffff/ffff/ffff");

    await client.webviewSetAppearance({ theme: "dark" });
    await expect.poll(lastBackground, { timeout: 15_000 }).toBe("color-bg=rgb:1d1d/1d1d/2323");
  });
});
