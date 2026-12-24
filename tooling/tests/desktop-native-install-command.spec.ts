import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";

// "Install sigo command" in the Sigo menu (SIGO-1201). The runtime is a script and HOME is a temporary
// directory, so nothing is installed on the machine that runs the test.

const ITEM = ["Sigo", "Install sigo command"] as const;

test.describe("native install of the sigo command @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );

  let root: string;
  let session: NativeDesktopSession | undefined;

  test.beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "sigo-nsh-install-"));
  });

  test.afterEach(async () => {
    await session?.close();
    session = undefined;
    rmSync(root, { recursive: true, force: true });
  });

  async function chooseInstall(exitCode: number): Promise<string> {
    const runs = join(root, "runs.log");
    const runtime = join(root, "sigo");
    writeFileSync(runtime, `#!/bin/sh\necho "$HOME $*" >> "${runs}"\nexit ${exitCode}\n`);
    chmodSync(runtime, 0o755);
    session = await launchNativeDesktop(root, {
      env: { SIGO_HOST_DAEMON_BIN: runtime, SIGO_MANAGE_HOST_DAEMON: "0" },
    });
    const { client } = session;
    await expect.poll(() => client.applicationMenuItem(ITEM)).toBe(true);
    // A click can get lost while the app starts. Once one arrives, the item ignores the next ones.
    await expect
      .poll(async () => {
        await client.applicationMenuItem(ITEM, true);
        return (await client.alerts()).length;
      })
      .toBe(1);
    return existsSync(runs) ? readFileSync(runs, "utf8") : "";
  }

  test("the Sigo menu installs the bundled command and says how to use it", async () => {
    const runs = await chooseInstall(0);
    expect(runs).toBe(`${root} update --bootstrap --install-command\n`);
    expect(await session!.client.alerts()).toEqual([
      {
        title: "Installed the sigo command",
        description: "Run sigo from a shell with ~/.local/bin on PATH.",
      },
    ]);
  });

  test("a failed install says what to check", async () => {
    const runs = await chooseInstall(1);
    expect(runs).toBe(`${root} update --bootstrap --install-command\n`);
    expect(await session!.client.alerts()).toEqual([
      {
        title: "Could not install the sigo command",
        description: "Check that ~/.local/bin is writable and has no other command named sigo.",
      },
    ]);
  });
});
