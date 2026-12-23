import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { cleanUp, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { clickView } from "./desktop-native-ui.ts";
import { runHostDaemon } from "./host-daemon-fixture.ts";
import { hc, space, writeSpaces } from "./worktree-entry-fixture.ts";

// The Files rail of a computer that is away after the app started again (SIGO-1224). The Host daemon
// runs outside the app, so stopping it takes this computer away from the app.

const elementTextSchema = z.object({ text: z.string().nullable() });
const peekSchema = z.object({ peek: z.object({ open: z.boolean() }) });

test("after a restart an offline computer shows its last files and their age, then follows it again @desktop-native", async () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64" || !hc,
    "Requires Apple Silicon macOS Native Desktop and isolated real herdr-core.",
  );
  test.setTimeout(180_000);

  const root = realpathSync(mkdtempSync("/tmp/sigo-files-off-"));
  const repo = join(root, "repo");
  const coreHome = join(root, "core");
  const stateDir = join(root, "state");
  const socket = join(coreHome, "herdr-core", "default.sock");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  let app: NativeDesktopSession | undefined;

  const startDaemon = async () => {
    daemon = runHostDaemon(
      {
        PATH: process.env.PATH ?? "",
        HOME: root,
        XDG_RUNTIME_DIR: root,
        HC_SOCKET: socket,
        SIGO_STATE_DIR: stateDir,
        SIGO_PORT: "0",
      },
      20_000,
    );
    await daemon.origin;
  };
  const launch = async () => {
    app = await launchNativeDesktop(join(root, "desktop"), {
      coreSocket: socket,
      env: {
        SIGO_STATE_DIR: stateDir,
        SIGO_MANAGE_HOST_DAEMON: "0",
        SIGO_DISABLE_AUTO_UPDATE: "1",
      },
    });
    return app.client;
  };
  /** What the element shows; empty while no window shows it. */
  const read = async (testId: string) =>
    elementTextSchema.parse(await app!.client.call("test.window.elementText", { testId })).text ??
    "";

  try {
    mkdirSync(join(repo, "src"), { recursive: true });
    mkdirSync(stateDir, { mode: 0o700 });
    writeFileSync(join(repo, "src", "kept.rs"), "fn secret_body() {}\n");
    core = await startCore(coreHome, "files-offline", socket, {
      extraTerminals: [{ name: "repo", cwd: repo }],
    });
    await writeSpaces(socket, [space("sp-a", "repo", core.extraAddresses[0]!, repo)]);
    await startDaemon();
    let client = await launch();

    await test.step("load the tree and quit", async () => {
      await clickView(client, "pane-files-p-sp-a-0");
      await clickView(client, "files-tree-row-src");
      await expect.poll(() => read("files-tree-list"), { timeout: 25_000 }).toContain("kept.rs");
      await expect
        .poll(() => {
          try {
            return readdirSync(join(stateDir, "files-snapshots")).length;
          } catch {
            return 0;
          }
        })
        .toBe(1);
      // An open folder is written shortly after the root.
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      await app!.close();
    });

    await test.step("the restarted app shows the same files and their age, and opens none", async () => {
      await daemon!.stop();
      daemon = undefined;
      writeFileSync(join(repo, "while-away.rs"), "fn new() {}\n");
      client = await launch();
      await expect
        .poll(() => read("files-offline-notice"), { timeout: 25_000 })
        .toMatch(/offline[\s\S]*These are its files from .* ago\./u);
      await expect.poll(() => read("files-tree-list")).toContain("kept.rs");
      expect(await read("files-tree-list")).not.toContain("while-away.rs");
      await clickView(client, "files-tree-row-src/kept.rs");
      await expect
        .poll(() => read("files-offline-refused"))
        .toBe("Cannot open kept.rs while offline.");
      expect(peekSchema.parse(await client.call("files.snapshot")).peek.open).toBe(false);
      await client.windowScreenshot({ path: test.info().outputPath("offline.png") });
    });

    await test.step("once the computer is back the rail shows the new file by itself", async () => {
      await startDaemon();
      await expect
        .poll(() => read("files-tree-list"), { timeout: 40_000 })
        .toContain("while-away.rs");
      await expect.poll(() => read("files-offline-notice")).toBe("");
    });
  } finally {
    await cleanUp(
      () => app?.close(),
      () => daemon?.stop(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
