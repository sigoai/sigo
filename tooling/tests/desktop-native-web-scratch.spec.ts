import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { cleanUp, startCore } from "./core-fixture.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { TOGGLE_SCRATCH_KEY } from "./scratch-chord.ts";
import { readCoreScreen } from "./scratch-terminal-fixture.ts";
import {
  enterSpace,
  input,
  openComputerPage,
  panes,
  startLoggedProgram,
  terminal,
} from "./web-space-page.ts";
import { space, writeSpaces } from "./web-spaces.ts";

// One Scratch for one folder on both clients (decision 0113, SIGO-1286): the shell that the browser
// opens is the shell that the Desktop opens, on one real isolated core.

test.describe("Scratch on Web and Desktop @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087).",
  );
  test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated real herdr-core (SIGO_TEST_HC).");

  test("the browser and the Desktop open the same shell for one folder", async ({ browser }) => {
    test.setTimeout(150_000);
    const root = mkdtempSync("/tmp/hb-web-desk-");
    let core: Awaited<ReturnType<typeof startCore>> | undefined;
    let linked: LinkedEnvironment | undefined;
    let app: NativeDesktopSession | undefined;
    try {
      core = await startCore(join(root, "core"), "web-desk-scratch");
      linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socketPath });
      const program = startLoggedProgram(core, root);
      await writeSpaces(core.socketPath, [space("work", program.address)]);

      const page = await openComputerPage(browser, linked);
      await enterSpace(page, "work");
      await terminal(panes(page).first()).click();
      await page.keyboard.press(TOGGLE_SCRATCH_KEY);
      const sheet = page.locator('[data-slot="scratch-sheet"]');
      await expect(input(sheet)).toBeFocused({ timeout: 20_000 });
      await page.keyboard.type("echo from-the-$((40 + 2))-browser\n");

      app = await launchNativeDesktop(join(root, "desktop"), {
        coreSocket: core.socketPath,
        env: { SIGO_HOST_DAEMON_BIN: compiledSigo(), SIGO_DISABLE_AUTO_UPDATE: "1" },
      });
      const { client } = app;
      await expect
        .poll(async () => (await client.layoutSnapshot()).focusedPaneId, { timeout: 25_000 })
        .toBe("work-tab-pane");
      const opened = await client.scratchOpen();
      expect(opened.phase).toBe("ready");
      expect(opened.terminalId).not.toBe(program.address);
      // The terminal in the Desktop's Scratch has what the browser typed.
      await expect
        .poll(() => readCoreScreen(core!.socketPath, opened.terminalId))
        .toContain("from-the-42-browser");
      await page.context().close();
    } finally {
      await cleanUp(
        () => app?.close(),
        () => linked?.dispose(),
        () => core?.stop(),
      );
      rmSync(root, { recursive: true, force: true });
    }
  });
});
