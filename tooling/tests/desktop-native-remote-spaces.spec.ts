import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { cleanUp, coreRpc, linkCoreMachine, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { clickView, expectViewVisible, messageText, openMenuFrom } from "./desktop-native-ui.ts";
import { hc, readSpaces, space, writeSpaces } from "./worktree-entry-fixture.ts";

// The sidebar lists the Spaces of this computer and of its Remote machines side by side
// (SIGO-1214, Decision 0168). The machine is an isolated second core on the same Mac.

const coreIdentitySchema = z.object({ core: z.object({ id: z.string() }) });
const visibleIdsSchema = z.object({ ids: z.array(z.string()) });

test("local Spaces stay listed while a Remote machine is open, and a click returns to them @desktop-native", async () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64" || !hc,
    "Requires Apple Silicon macOS Native Desktop and isolated real herdr-core.",
  );
  if (!hc) throw new Error("Missing isolated herdr-core.");
  test.setTimeout(150_000);

  const root = realpathSync(mkdtempSync("/tmp/sigo-nsh-spaces-"));
  const frontHome = join(root, "front");
  const machineHome = join(root, "machine");
  const via = join(root, "via");
  const socket = join(frontHome, "herdr-core", "default.sock");
  let front: Awaited<ReturnType<typeof startCore>> | undefined;
  let machine: Awaited<ReturnType<typeof startCore>> | undefined;
  let app: NativeDesktopSession | undefined;

  try {
    front = await startCore(frontHome, "spaces-front", socket);
    machine = await startCore(machineHome, "spaces-machine");
    const machineSocket = machine.socketPath;
    await linkCoreMachine(
      hc,
      { home: frontHome, socket },
      { home: machineHome, socket: machineSocket },
      via,
    );
    const coreId = async (path: string) =>
      coreIdentitySchema.parse((await coreRpc(path, "server.status", {})).result).core.id;
    const frontCore = await coreId(socket);
    const machineCore = await coreId(machineSocket);
    // Both cores use the same Space id, so only the core tells the two rows apart.
    await writeSpaces(socket, [space("sp-1", "here", "t7", frontHome)]);
    await writeSpaces(machineSocket, [space("sp-m", "there", "t7", machineHome)]);

    app = await launchNativeDesktop(join(root, "desktop"), {
      coreSocket: socket,
      daemon: true,
      env: {
        SIGO_DISABLE_AUTO_UPDATE: "1",
      },
    });
    const { client } = app;
    const frontTarget = async () => {
      const { coreId: core, activeSpaceId } = await client.layoutSnapshot();
      return { core, activeSpaceId };
    };
    const spaceIds = async (path: string) => (await readSpaces(path)).map(({ id }) => id);
    await expect
      .poll(frontTarget, { timeout: 20_000 })
      .toEqual({ core: frontCore, activeSpaceId: "sp-1" });
    const { environmentId } = await client.snapshot();
    const localRow = `sidebar-row-space:${environmentId}:${frontCore}:sp-1`;
    const remoteRow = `sidebar-row-space:${environmentId}:${machineCore}:sp-m`;
    /** `Offline` at the end of the row of the machine, which itself is always there. */
    const machineState = `sidebar-extra-machine:${environmentId}:${machineCore}`;

    await test.step("a Remote machine waits folded, and opens with a click", async () => {
      const machineRow = `sidebar-row-machine:${environmentId}:${machineCore}`;
      await expect(() => expectViewVisible(client, machineRow)).toPass({ timeout: 20_000 });
      const { ids } = visibleIdsSchema.parse(await client.call("test.ui.visibleIds"));
      expect(ids).not.toContain(remoteRow);
      await clickView(client, machineRow);
      await expect(() => expectViewVisible(client, remoteRow)).toPass();
      expect(await frontTarget()).toEqual({ core: frontCore, activeSpaceId: "sp-1" });
      expect((await client.sidebarChrome()).machineFolds).toEqual([
        { environmentId, machineId: machineCore, open: true },
      ]);
    });

    await test.step("open the Space of the Remote machine, then the local one", async () => {
      await clickView(client, remoteRow);
      await expect.poll(frontTarget).toEqual({ core: machineCore, activeSpaceId: "sp-m" });
      await expectViewVisible(client, localRow);
      await clickView(client, localRow);
      await expect.poll(frontTarget).toEqual({ core: frontCore, activeSpaceId: "sp-1" });
      expect(await spaceIds(socket)).toEqual(["sp-1"]);
      expect(await spaceIds(machineSocket)).toEqual(["sp-m"]);
      // Back here the terminal takes keys at once, not after `Continue here`.
      await expect
        .poll(async () => (await client.layoutSnapshot()).panes?.map((pane) => pane.controlState), {
          timeout: 15_000,
        })
        .toEqual(["Controlled"]);
    });

    await test.step("the Space of the Remote machine says why it has no worktree actions", async () => {
      expect(await openMenuFrom(client, remoteRow, "right")).toContain(
        "New worktree… (not available on a Remote machine) (off)",
      );
      await client.call("test.ui.chooseMenuItem", { path: ["Copy path"] });
    });

    await test.step("an offline Remote machine keeps its Space and says what to do", async () => {
      // Its front core starts it again as long as the way there works.
      rmSync(via);
      await machine?.stop();
      machine = undefined;
      await expect(() => expectViewVisible(client, machineState)).toPass({ timeout: 60_000 });
      await clickView(client, remoteRow);
      const message = await messageText(client);
      expect(message).toContain("is offline");
      expect(message).toContain("then try again");
      expect(await frontTarget()).toEqual({ core: frontCore, activeSpaceId: "sp-1" });
    });
  } finally {
    await cleanUp(
      () => app?.close(),
      () => machine?.stop(),
      () => front?.stop(),
      () => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
    );
  }
});
