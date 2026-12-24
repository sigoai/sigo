import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { cleanUp, coreRpc, linkCoreMachine, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { clickView, expectViewVisible } from "./desktop-native-ui.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";
import { hc, space, writeSpaces } from "./worktree-entry-fixture.ts";

// The sidebar, the Files rail and the folds of Computers outlive the app (SIGO-1212). Two Spaces on
// different folders tell the Files of the current Space from what an earlier launch listed.

const railSchema = z.object({ rail: z.object({ rootPath: z.string() }) });
const elementTextSchema = z.object({ text: z.string().nullable() });
const coreIdentitySchema = z.object({ core: z.object({ id: z.string() }) });

test("the sidebar, the Files rail and a folded Computer stay as they were after a restart @desktop-native", async () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64" || !hc,
    "Requires Apple Silicon macOS Native Desktop and isolated real herdr-core.",
  );
  if (!hc) throw new Error("Missing isolated herdr-core.");
  test.setTimeout(180_000);

  const root = realpathSync(mkdtempSync("/tmp/sigo-nsh-chrome-"));
  const folders = ["alpha", "beta"].map((name) => {
    const folder = join(root, name);
    mkdirSync(folder);
    writeFileSync(join(folder, `only-in-${name}.txt`), name);
    return folder;
  });
  const [alpha, beta] = folders as [string, string];
  const frontHome = join(root, "front");
  const machineHome = join(root, "machine");
  const socket = join(frontHome, "herdr-core", "default.sock");
  let front: Awaited<ReturnType<typeof startCore>> | undefined;
  let machine: Awaited<ReturnType<typeof startCore>> | undefined;
  let app: NativeDesktopSession | undefined;

  const launch = async () => {
    app = await launchNativeDesktop(join(root, "desktop"), {
      coreSocket: socket,
      env: {
        SIGO_HOST_DAEMON_BIN: compiledSigo(),
        SIGO_MANAGE_HOST_DAEMON: "1",
        SIGO_DISABLE_AUTO_UPDATE: "1",
      },
    });
    const { client } = app;
    await expect
      .poll(async () => (await client.layoutSnapshot()).activeSpaceId, { timeout: 20_000 })
      .not.toBe("");
    return client;
  };

  try {
    front = await startCore(frontHome, "chrome-front", socket, {
      extraTerminals: [
        { name: "alpha", cwd: alpha },
        { name: "beta", cwd: beta },
      ],
    });
    machine = await startCore(machineHome, "chrome-machine");
    await linkCoreMachine(
      hc,
      { home: frontHome, socket },
      { home: machineHome, socket: machine.socketPath },
      join(root, "via"),
    );
    const coreId = async (path: string) =>
      coreIdentitySchema.parse((await coreRpc(path, "server.status", {})).result).core.id;
    const frontCore = await coreId(socket);
    const machineCore = await coreId(machine.socketPath);
    const [terminalA, terminalB] = front.extraAddresses;
    await writeSpaces(socket, [
      space("sp-a", "alpha", terminalA!, alpha),
      space("sp-b", "beta", terminalB!, beta),
    ]);
    await writeSpaces(machine.socketPath, [space("sp-m", "machine", "t7", machineHome)]);

    let client = await launch();
    const environmentId = (await client.daemonHello()).daemon!.environmentId;
    const computerRow = `sidebar-row-computer:${environmentId}`;
    const spaceRow = (id: string) => `sidebar-row-space:${environmentId}:${frontCore}:${id}`;
    const railRoot = async () =>
      railSchema.parse(await client.call("files.snapshot")).rail.rootPath;
    const listed = async () =>
      elementTextSchema.parse(
        await client.call("test.window.elementText", { testId: "files-tree-list" }),
      ).text ?? "";
    const visibleIds = async () =>
      z.object({ ids: z.array(z.string()) }).parse(await client.call("test.ui.visibleIds")).ids;

    /** The room of the terminals, which a hidden sidebar leaves to them. */
    const stageWidth = async () => (await client.layoutSnapshot()).stagePanes?.[0]?.width ?? 0;
    let withSidebar = 0;

    await test.step("choose the frame: Files open, the Computer folded, the sidebar hidden", async () => {
      await clickView(client, spaceRow("sp-b"));
      await expect.poll(async () => (await client.layoutSnapshot()).activeSpaceId).toBe("sp-b");
      await clickView(client, "tab-files");
      await expect.poll(railRoot, { timeout: 25_000 }).toBe(beta);

      await clickView(client, computerRow);
      await expect.poll(visibleIds).not.toContain(spaceRow("sp-b"));
      withSidebar = await stageWidth();
      expect(withSidebar).toBeGreaterThan(0);
      await clickView(client, "workbench-sidebar-toggle");
      await expect
        .poll(async () => await client.sidebarChrome())
        .toEqual({
          sidebarCollapsed: true,
          filesRailOpen: true,
          computerFolds: [{ environmentId, open: false }],
        });
    });
    const chosen = await client.sidebarChrome();

    await test.step("a Remote machine does not bring the sidebar back", async () => {
      await client.layoutDispatchIntent({
        type: "selectRemoteMachine",
        environmentId,
        machineId: machineCore,
      });
      await expect
        .poll(async () => (await client.layoutSnapshot()).coreId, { timeout: 20_000 })
        .toBe(machineCore);
      expect(await client.sidebarChrome()).toEqual(chosen);
      await expect.poll(stageWidth).toBeGreaterThan(withSidebar);
    });

    await test.step("a restart keeps the frame and lists the files of the current Space", async () => {
      await app!.close();
      client = await launch();
      expect(await client.sidebarChrome()).toEqual(chosen);
      await expect
        .poll(async () => (await client.layoutSnapshot()).coreId, { timeout: 20_000 })
        .toBe(frontCore);
      await expectViewVisible(client, "desk-files-rail");
      await expect.poll(stageWidth).toBeGreaterThan(withSidebar);

      const { activeSpaceId } = await client.layoutSnapshot();
      const [folder, file] =
        activeSpaceId === "sp-b" ? [beta, "only-in-beta.txt"] : [alpha, "only-in-alpha.txt"];
      await expect.poll(railRoot, { timeout: 25_000 }).toBe(folder);
      await expect.poll(listed).toContain(file);

      await clickView(client, "workbench-sidebar-toggle");
      await expectViewVisible(client, computerRow);
      expect(await visibleIds()).not.toContain(spaceRow(activeSpaceId));
      await client.windowScreenshot({ path: test.info().outputPath("restarted.png") });
    });
  } finally {
    await cleanUp(
      () => app?.close(),
      () => machine?.stop(),
      () => front?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
