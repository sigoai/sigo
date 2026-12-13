import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";

import { z } from "zod";

import {
  computeNativeFingerprint,
  MOBILE_BUNDLE_ID,
  readOfficialMobileEnv,
  resolveDeveloperDir,
  resolveMobileServiceEnv,
  shouldRebuildNative,
  type DevMobileArguments,
} from "./dev-mobile-config.ts";
import {
  ensureMetroRunning,
  readInstallRecord,
  writeInstallRecord,
  type MetroSession,
} from "./dev-mobile-metro.ts";
import {
  formatTargetSummary,
  parseAdbDevices,
  parseDevicectlDevices,
  parseDevicectlInstalledApp,
  parseSimctlDevices,
  selectMobileTarget,
  type InstalledAppProbe,
  type MobileTarget,
} from "./dev-mobile-targets.ts";
import { repositoryRoot } from "./workspace-sources.ts";

// Imperative orchestrator for `pnpm dev:mobile`: resolves toolchain, builds workspace deps,
// manages Metro with the default official service origin, rebuilds native binaries only when
// needed, and launches Sigo on the selected physical phone, iOS simulator, or Android device.

const MOBILE_DIR = join(repositoryRoot, "apps/mobile");
const IGNORED_MODULE_DIRS = new Set(["build", ".build", "node_modules", ".git"]);

const mobilePackageSchema = z.object({
  dependencies: z.record(z.string(), z.string()).optional(),
});

function readCommandStdout(
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  try {
    return execFileSync(command, args, {
      encoding: "utf8",
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    // Tool not installed or command unavailable on this host.
    return undefined;
  }
}

/** Resolve DEVELOPER_DIR and UTF-8 locale for xcrun, xcodebuild, and CocoaPods on macOS. */
export function resolveIosToolEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...baseEnv,
    LANG: "en_US.UTF-8",
    LC_ALL: "en_US.UTF-8",
  };
  if (process.platform !== "darwin") return env;
  const selected = readCommandStdout("xcode-select", ["-p"], baseEnv)?.trim() ?? "";
  let xcodeApps: string[] = [];
  try {
    xcodeApps = readdirSync("/Applications")
      .filter((entry) => entry.startsWith("Xcode") && entry.endsWith(".app"))
      .map((entry) => `/Applications/${entry}`);
  } catch {
    // /Applications unreadable; resolveDeveloperDir reports an actionable error if needed.
  }
  const override = resolveDeveloperDir({ env: baseEnv, selectedXcodePath: selected, xcodeApps });
  if (override) env["DEVELOPER_DIR"] = override;
  return env;
}

/** Locate adb on PATH or common Android SDK locations. */
export function resolveAdbBinary(baseEnv: NodeJS.ProcessEnv = process.env): string | undefined {
  const onPath = readCommandStdout("which", ["adb"], baseEnv)?.trim();
  if (onPath && existsSync(onPath)) return onPath;
  const candidates = [
    baseEnv["ANDROID_HOME"] && join(baseEnv["ANDROID_HOME"], "platform-tools/adb"),
    baseEnv["ANDROID_SDK_ROOT"] && join(baseEnv["ANDROID_SDK_ROOT"], "platform-tools/adb"),
    join(homedir(), "Library/Android/sdk/platform-tools/adb"),
    join(homedir(), "Android/Sdk/platform-tools/adb"),
  ];
  return candidates.find((candidate): candidate is string =>
    Boolean(candidate && existsSync(candidate)),
  );
}

function discoverTargets(iosEnv: NodeJS.ProcessEnv, adbPath?: string): MobileTarget[] {
  const targets: MobileTarget[] = [];
  if (process.platform === "darwin") {
    const physicalJson = readCommandStdout(
      "xcrun",
      ["devicectl", "list", "devices", "--json-output", "-"],
      iosEnv,
    );
    if (physicalJson) targets.push(...parseDevicectlDevices(physicalJson));

    const simJson = readCommandStdout(
      "xcrun",
      ["simctl", "list", "devices", "available", "-j"],
      iosEnv,
    );
    if (simJson) targets.push(...parseSimctlDevices(simJson));
  }
  if (adbPath) {
    const adbOut = readCommandStdout(adbPath, ["devices", "-l"]);
    if (adbOut) targets.push(...parseAdbDevices(adbOut));
  }
  return targets;
}

function walkFiles(dir: string, root: string, entries: { path: string; content: string }[]): void {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    if (IGNORED_MODULE_DIRS.has(name) || name === ".DS_Store") continue;
    const full = join(dir, name);
    const stats = statSync(full);
    if (stats.isDirectory()) {
      walkFiles(full, root, entries);
    } else if (stats.isFile()) {
      entries.push({ path: relative(root, full), content: readFileSync(full, "utf8") });
    }
  }
}

function collectNativeFingerprint(mobileDir: string): string {
  const entries: { path: string; content: string }[] = [];
  const pkgPath = join(mobileDir, "package.json");
  const pkg = mobilePackageSchema.safeParse(JSON.parse(readFileSync(pkgPath, "utf8")));
  const deps = pkg.success && pkg.data.dependencies ? pkg.data.dependencies : {};
  const sortedDeps = Object.keys(deps)
    .sort()
    .map((key) => `${key}:${deps[key] ?? ""}`)
    .join("\n");
  entries.push({ path: "package.json#dependencies", content: sortedDeps });

  for (const rel of ["app.json", "ios/Podfile"]) {
    const full = join(mobileDir, rel);
    if (existsSync(full)) entries.push({ path: rel, content: readFileSync(full, "utf8") });
  }
  walkFiles(join(mobileDir, "modules"), mobileDir, entries);
  return computeNativeFingerprint(entries);
}

function probeInstalledApp(
  target: MobileTarget,
  iosEnv: NodeJS.ProcessEnv,
  adbPath?: string,
): InstalledAppProbe {
  if (target.platform === "ios" && target.kind === "physical") {
    const out = readCommandStdout(
      "xcrun",
      [
        "devicectl",
        "device",
        "info",
        "apps",
        "--device",
        target.id,
        "--bundle-id",
        MOBILE_BUNDLE_ID,
        "--json-output",
        "-",
      ],
      iosEnv,
    );
    return out ? parseDevicectlInstalledApp(out) : { installed: false };
  }
  if (target.platform === "ios") {
    const container = readCommandStdout(
      "xcrun",
      ["simctl", "get_app_container", target.id, MOBILE_BUNDLE_ID],
      iosEnv,
    );
    return { installed: Boolean(container?.trim()) };
  }
  if (!adbPath) return { installed: false };
  const pmPath = readCommandStdout(adbPath, [
    "-s",
    target.id,
    "shell",
    "pm",
    "path",
    MOBILE_BUNDLE_ID,
  ]);
  return { installed: Boolean(pmPath?.includes("package:")) };
}

function buildWorkspaceDependencies(): void {
  console.log("Syncing workspace package builds for @sigo/mobile...");
  execFileSync(
    "pnpm",
    ["exec", "turbo", "run", "build", "--filter=@sigo/mobile^...", "--output-logs=errors-only"],
    { cwd: repositoryRoot, stdio: "inherit" },
  );
}

function resolveAndroidExpoDevice(
  target: Extract<MobileTarget, { platform: "android" }>,
  adbPath: string,
): string {
  if (target.kind !== "emulator") return target.id;
  const avd = readCommandStdout(adbPath, ["-s", target.id, "emu", "avd", "name"])
    ?.split(/\r?\n/)[0]
    ?.trim();
  return avd || target.id;
}

function buildAndInstallNative(options: {
  target: MobileTarget;
  port: number;
  iosEnv: NodeJS.ProcessEnv;
  adbPath?: string;
}): void {
  const buildEnv: NodeJS.ProcessEnv = {
    ...options.iosEnv,
    RCT_METRO_PORT: String(options.port),
  };
  if (options.target.platform === "ios") {
    execFileSync("node", ["scripts/prepare-ghostty.mjs", "ios"], {
      cwd: MOBILE_DIR,
      env: buildEnv,
      stdio: "inherit",
    });
    const iosDir = join(MOBILE_DIR, "ios");
    if (existsSync(join(iosDir, "Pods"))) {
      console.log("Syncing CocoaPods in apps/mobile/ios...");
      execFileSync("pod", ["install"], { cwd: iosDir, env: buildEnv, stdio: "inherit" });
    }
    execFileSync(
      "pnpm",
      ["exec", "expo", "run:ios", "--device", options.target.id, "--no-bundler"],
      { cwd: MOBILE_DIR, env: buildEnv, stdio: "inherit" },
    );
    return;
  }

  if (!options.adbPath) throw new Error("adb is required to build and install on Android.");
  execFileSync("node", ["scripts/prepare-ghostty.mjs", "android"], {
    cwd: MOBILE_DIR,
    env: buildEnv,
    stdio: "inherit",
  });
  const deviceArg = resolveAndroidExpoDevice(options.target, options.adbPath);
  execFileSync("pnpm", ["exec", "expo", "run:android", "--device", deviceArg, "--no-bundler"], {
    cwd: MOBILE_DIR,
    env: buildEnv,
    stdio: "inherit",
  });
}

function launchMobileApp(options: {
  target: MobileTarget;
  metroHost: string;
  port: number;
  iosEnv: NodeJS.ProcessEnv;
  adbPath?: string;
}): void {
  const { target, metroHost, port, iosEnv, adbPath } = options;
  if (target.platform === "ios" && target.kind === "physical") {
    execFileSync(
      "xcrun",
      [
        "devicectl",
        "device",
        "process",
        "launch",
        "--terminate-existing",
        "--device",
        target.id,
        MOBILE_BUNDLE_ID,
        "--",
        "-RCT_jsLocation",
        `${metroHost}:${port}`,
      ],
      { env: iosEnv, stdio: "inherit" },
    );
    return;
  }
  if (target.platform === "ios") {
    execFileSync("xcrun", ["simctl", "bootstatus", target.id, "-b"], {
      env: iosEnv,
      stdio: "inherit",
    });
    execFileSync(
      "xcrun",
      [
        "simctl",
        "launch",
        "--terminate-running-process",
        target.id,
        MOBILE_BUNDLE_ID,
        "-RCT_jsLocation",
        `localhost:${port}`,
      ],
      { env: iosEnv, stdio: "inherit" },
    );
    return;
  }
  if (!adbPath) throw new Error("adb is required to launch Android.");
  execFileSync(adbPath, ["-s", target.id, "reverse", `tcp:${port}`, `tcp:${port}`], {
    stdio: "inherit",
  });
  execFileSync(adbPath, ["-s", target.id, "shell", "am", "force-stop", MOBILE_BUNDLE_ID], {
    stdio: "ignore",
  });
  execFileSync(
    adbPath,
    [
      "-s",
      target.id,
      "shell",
      "monkey",
      "-p",
      MOBILE_BUNDLE_ID,
      "-c",
      "android.intent.category.LAUNCHER",
      "1",
    ],
    { stdio: "inherit" },
  );
}

export interface DevMobileResult {
  readonly target: MobileTarget;
  readonly metro: MetroSession;
  readonly serviceOrigin?: string;
  readonly rebuilt: boolean;
  readonly rebuildReason: string;
}

export async function runDevMobile(args: DevMobileArguments): Promise<DevMobileResult> {
  const iosEnv = resolveIosToolEnv();
  const adbPath = resolveAdbBinary();
  const targets = discoverTargets(iosEnv, adbPath);
  const target = selectMobileTarget(targets, {
    filter: args.filter,
    ...(args.device !== undefined && { device: args.device }),
  });

  const official = readOfficialMobileEnv(readFileSync(join(MOBILE_DIR, "eas.json"), "utf8"));
  const serviceEnv = resolveMobileServiceEnv({
    service: args.service,
    env: process.env,
    official,
  });

  buildWorkspaceDependencies();

  const fingerprint = collectNativeFingerprint(MOBILE_DIR);
  const installedBefore = probeInstalledApp(target, iosEnv, adbPath);
  const lastRecord = readInstallRecord(repositoryRoot, target.id);
  const rebuildDecision = shouldRebuildNative({
    forceRebuild: args.rebuild,
    installedApp: installedBefore,
    expectedFingerprint: fingerprint,
    ...(lastRecord !== undefined && { lastRecord }),
    isPhysicalIos: target.platform === "ios" && target.kind === "physical",
  });

  const hostMode = target.platform === "ios" && target.kind === "physical" ? "lan" : "localhost";
  console.log(`Target:  ${formatTargetSummary(target)}`);
  console.log(`Service: ${serviceEnv.serviceOrigin ?? "(unset - self-hosted selection screen)"}`);
  console.log(
    `Native:  ${rebuildDecision.rebuild ? "rebuild" : "reuse"} (${rebuildDecision.reason})`,
  );

  const metro = await ensureMetroRunning({
    mobileDir: MOBILE_DIR,
    hostMode,
    serviceEnv,
    ...(args.port !== undefined && { requestedPort: args.port }),
    clear: args.clear,
    detach: args.detach,
    startIfMissing: args.metro,
    baseEnv: iosEnv,
  });

  if (rebuildDecision.rebuild) {
    buildAndInstallNative({
      target,
      port: metro.port,
      iosEnv,
      ...(adbPath !== undefined && { adbPath }),
    });
  }

  launchMobileApp({
    target,
    metroHost: metro.host,
    port: metro.port,
    iosEnv,
    ...(adbPath !== undefined && { adbPath }),
  });

  const installedAfter = rebuildDecision.rebuild
    ? probeInstalledApp(target, iosEnv, adbPath)
    : installedBefore;
  writeInstallRecord(repositoryRoot, target.id, {
    fingerprint,
    ...(installedAfter.bundleVersion !== undefined && {
      bundleVersion: installedAfter.bundleVersion,
    }),
    ...(serviceEnv.serviceOrigin !== undefined && { serviceOrigin: serviceEnv.serviceOrigin }),
    installedAt: new Date().toISOString(),
  });

  console.log("");
  console.log("Sigo Mobile is running:");
  console.log(`  Device:   ${formatTargetSummary(target)}`);
  console.log(`  Checkout: ${repositoryRoot}`);
  console.log(
    `  Metro:    http://${metro.host}:${metro.port} (${metro.reused ? "reused" : args.detach ? "detached" : "attached"})`,
  );
  if (metro.logPath) console.log(`  Log:      ${metro.logPath}`);
  console.log(`  Service:  ${serviceEnv.serviceOrigin ?? "(unset)"}`);

  return {
    target,
    metro,
    ...(serviceEnv.serviceOrigin !== undefined && { serviceOrigin: serviceEnv.serviceOrigin }),
    rebuilt: rebuildDecision.rebuild,
    rebuildReason: rebuildDecision.reason,
  };
}
