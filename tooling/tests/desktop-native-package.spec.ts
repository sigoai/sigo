import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";

import { waitForProcessesExit } from "./core-fixture.ts";

// Packaged Apple Silicon NSH Desktop bundle verification (ADR-0087 sections 1 & 7, DP-120, SIGO-1051).
// Verifies the packaged `Sigo.app` built via `apps/desktop/scripts/package-nsh-mac.sh`:
// - Apple Silicon `arm64` Mach-O only, Hardened Runtime, `codesign --verify --deep --strict`, zero `.nshpkg`
// - Bundled `Contents/Resources/host-daemon/sigo` is `arm64`, signed with Hardened Runtime, and
//   discovers a real isolated `herdr-core` while delivering probe terminal input.

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const DEFAULT_RELEASE_DIR = join(REPO_ROOT, ".scratch/desktop-nsh-package/release");

function resolvePackagedBundleDir(): string {
  const configured = process.env.SIGO_TEST_NSH_PACKAGE_DIR?.trim();
  return configured || DEFAULT_RELEASE_DIR;
}

test.describe("packaged Apple Silicon NSH Desktop bundle @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop packaging targets Apple Silicon macOS (arm64) only (ADR-0087 section 1).",
  );

  let root: string | undefined;

  test.afterEach(() => {
    if (root) {
      rmSync(root, { recursive: true, force: true });
      root = undefined;
    }
  });

  test("DP-120: packaged arm64 Sigo.app passes Hardened Runtime & deep codesign checks, strips test hooks, and its bundled Host daemon discovers a real isolated core and delivers probe input", async () => {
    const hc = process.env.SIGO_TEST_HC?.trim();
    test.skip(!hc, "Requires isolated herdr-core (SIGO_TEST_HC).");
    test.setTimeout(120_000);

    const pkgDir = resolvePackagedBundleDir();
    const appBundle = join(pkgDir, "Sigo.app");
    const mainBinary = join(appBundle, "Contents/MacOS/Sigo");
    const bundledDaemon = join(appBundle, "Contents/Resources/host-daemon/sigo");
    test.skip(
      !existsSync(mainBinary) || !existsSync(bundledDaemon),
      `Requires packaged bundle at ${appBundle} (run apps/desktop/scripts/package-nsh-mac.sh first).`,
    );

    const version = execFileSync(
      "/usr/libexec/PlistBuddy",
      ["-c", "Print :CFBundleShortVersionString", join(appBundle, "Contents/Info.plist")],
      { encoding: "utf8" },
    ).trim();
    const archivePath = join(pkgDir, `Sigo-${version}-macos-aarch64.tar.gz`);

    // 1. Run full bundle + post-staple archive verification (arm64, Hardened Runtime, codesign --verify --deep --strict, zero .nshpkg, stripped release symbols).
    execFileSync(
      "bash",
      [
        join(REPO_ROOT, "apps/desktop/scripts/verify-nsh-bundle.sh"),
        "--app",
        appBundle,
        "--archive",
        archivePath,
        "--mode",
        "release",
        "--expected-version",
        version,
      ],
      { cwd: REPO_ROOT, stdio: "inherit" },
    );

    // 2. Verify bundled arm64 Host daemon discovers a real isolated herdr-core and delivers probe input.
    // Use /tmp directly so Unix domain socket paths stay below macOS's 103-byte sun_path limit.
    root = mkdtempSync("/tmp/sg-");
    const session = `p-${process.pid}`;
    const outputFile = join(root, "input.txt");
    const probeScript = join(root, "probe.cjs");
    const coreEnv: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: root,
      HC_SESSION: session,
      XDG_RUNTIME_DIR: root,
      XDG_CONFIG_HOME: root,
      XDG_STATE_HOME: root,
      XDG_DATA_HOME: root,
      XDG_CACHE_HOME: root,
      SIGO_STATE_DIR: join(root, "state"),
      SIGO_DISABLE_AUTO_UPDATE: "1",
    };
    const runHc = (...args: string[]) =>
      execFileSync(hc!, args, { env: coreEnv, cwd: root, timeout: 15_000, encoding: "utf8" });

    let coreStarted = false;
    let daemonPid: number | undefined;
    try {
      mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
      writeFileSync(
        probeScript,
        [
          'const { writeFileSync } = require("node:fs");',
          'const { createInterface } = require("node:readline");',
          "const rl = createInterface({ input: process.stdin, output: process.stdout });",
          'rl.question("Ready: ", (line) => {',
          '  writeFileSync(process.argv[2], line, "utf8");',
          "  rl.close();",
          "});",
        ].join("\n"),
      );

      runHc("server", "start");
      coreStarted = true;
      runHc(
        "run",
        "--bg",
        "--no-parent",
        "--no-notify",
        "--name",
        "nsh-release-probe",
        process.execPath,
        probeScript,
        outputFile,
      );
      await expect
        .poll(() => runHc("read", "nsh-release-probe"), { timeout: 15_000 })
        .toContain("Ready:");

      // Verify the bundled `sigo` executable runs natively and reports its version cleanly.
      const daemonVersionOut = execFileSync(bundledDaemon, ["version", "--json"], {
        env: coreEnv,
        encoding: "utf8",
        timeout: 10_000,
      });
      expect(daemonVersionOut.trim().length).toBeGreaterThan(0);

      // Start the bundled Host daemon against the isolated core and verify it comes up healthy
      // and discovers the live `nsh-release-probe` terminal.
      const daemonChild = spawn(bundledDaemon, ["daemon", "run"], {
        cwd: root,
        env: coreEnv,
        stdio: "ignore",
      });
      daemonPid = daemonChild.pid;
      expect(daemonPid).toBeDefined();

      await expect
        .poll(
          () => {
            try {
              return execFileSync(bundledDaemon, ["status", "--json"], {
                env: coreEnv,
                encoding: "utf8",
                timeout: 5_000,
              });
            } catch {
              return "";
            }
          },
          { timeout: 15_000 },
        )
        .toContain(String(daemonPid));

      await expect
        .poll(
          () => {
            try {
              return execFileSync(bundledDaemon, ["terminal", "list", "--json"], {
                env: coreEnv,
                encoding: "utf8",
                timeout: 5_000,
              });
            } catch {
              return "";
            }
          },
          { timeout: 15_000 },
        )
        .toContain("nsh-release-probe");

      // Deliver input to the isolated core probe via the bundled Host daemon and confirm exact delivery.
      execFileSync(
        bundledDaemon,
        ["terminal", "send", "nsh-release-probe", "sigo nsh release probe\n"],
        {
          env: coreEnv,
          encoding: "utf8",
          timeout: 10_000,
        },
      );
      await expect
        .poll(() => (existsSync(outputFile) ? readFileSync(outputFile, "utf8") : null), {
          timeout: 10_000,
        })
        .toBe("sigo nsh release probe");
    } finally {
      if (daemonPid !== undefined) {
        try {
          process.kill(daemonPid, "SIGTERM");
          await waitForProcessesExit([daemonPid], "bundled host daemon stop");
        } catch {
          try {
            process.kill(daemonPid, "SIGKILL");
            await waitForProcessesExit([daemonPid], "bundled host daemon SIGKILL");
          } catch {
            // Daemon already exited.
          }
        }
      }
      if (coreStarted) {
        try {
          runHc("server", "stop");
        } catch {
          // Core already stopped.
        }
      }
    }
  });
});
