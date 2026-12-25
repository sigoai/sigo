import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { expect, test } from "@playwright/test";

import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";

// "Install sigo command" in the Sigo menu (SIGO-1201). The runtimes are scripts and HOME is a temporary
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

  /** A script in place of a runtime. It reports its name and arguments. */
  function writeRuntime(path: string, name: string) {
    writeFileSync(path, `#!/bin/sh\necho "${name} $*" | tee -a "${root}/runs.log"\n`, {
      mode: 0o755,
    });
  }

  /** The runtime that this HOME already has. Its service may be serving with it. */
  function installRuntime() {
    const store = join(root, ".sigo-host", "runtime");
    mkdirSync(join(store, "versions", "0.1.30"), { recursive: true });
    writeRuntime(join(store, "versions", "0.1.30", "sigo"), "installed");
    symlinkSync("versions/0.1.30", join(store, "current"));
    return store;
  }

  async function chooseInstall() {
    const bundled = join(root, "bundled-sigo");
    writeRuntime(bundled, "bundled");
    // Without a daemon, this build looks for one first, and the command waits for that.
    session = await launchNativeDesktop(root, {
      daemon: true,
      env: { SIGO_HOST_DAEMON_BIN: bundled },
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
    return client.alerts();
  }

  test("the Sigo menu installs the command and says how to use it", async () => {
    const store = installRuntime();
    expect(await chooseInstall()).toEqual([
      {
        title: "Installed the sigo command",
        description: "Run sigo from a shell with ~/.local/bin on PATH.",
      },
    ]);
    // A cutover would run the bundled runtime, and add it to the store.
    expect(existsSync(join(root, "runs.log"))).toBe(false);
    expect(readdirSync(join(store, "versions"))).toEqual(["0.1.30"]);
    expect(readlinkSync(join(store, "current"))).toBe("versions/0.1.30");
    const output = execFileSync(join(root, ".local", "bin", "sigo"), ["status"], {
      env: { HOME: root, PATH: process.env.PATH },
      encoding: "utf8",
    });
    expect(output).toBe("installed status\n");
  });

  test("another command named sigo stays, and the alert says what to check", async () => {
    installRuntime();
    const command = join(root, ".local", "bin", "sigo");
    mkdirSync(dirname(command), { recursive: true });
    writeFileSync(command, "another program");
    expect(await chooseInstall()).toEqual([
      {
        title: "Could not install the sigo command",
        description: "Check that ~/.local/bin is writable and has no other command named sigo.",
      },
    ]);
    expect(readFileSync(command, "utf8")).toBe("another program");
  });
});
