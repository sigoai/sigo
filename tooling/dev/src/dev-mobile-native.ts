import { execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import {
  hasDevelopmentTeam,
  MOBILE_BUNDLE_ID,
  physicalIosBuildArguments,
  resolveDeveloperDir,
} from "./dev-mobile-config.ts";
import {
  parseAdbDevices,
  parseDevicectlDevices,
  parseDevicectlInstalledApp,
  parseSimctlDevices,
  type InstalledAppProbe,
  type MobileTarget,
} from "./dev-mobile-targets.ts";
import { repositoryRoot } from "./workspace-sources.ts";

// Native toolchain discovery, app probing, build/install, and platform launch commands used by
// `pnpm dev:mobile`. Ownership/claim orchestration lives in dev-mobile.ts and agent-device helpers.

const MOBILE_DIR = join(repositoryRoot, "apps/mobile");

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

export function discoverTargets(iosEnv: NodeJS.ProcessEnv, adbPath?: string): MobileTarget[] {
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

export function probeInstalledApp(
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

function runInherited(options: {
  command: string;
  args: readonly string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
}): Promise<void> {
  const { command, args, cwd, env, signal } = options;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error(`${command} interrupted`));
      return;
    }
    const child = spawn(command, args, {
      ...(cwd !== undefined ? { cwd } : {}),
      ...(env !== undefined ? { env } : {}),
      stdio: "inherit",
    });
    let settled = false;
    const cleanup = () => signal?.removeEventListener("abort", onAbort);
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      callback();
    };
    const onAbort = () => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    child.once("error", (error) => finish(() => reject(error)));
    child.once("exit", (code, signalName) => {
      if (signal?.aborted) {
        finish(() => reject(new Error(`${command} interrupted`)));
      } else if (code === 0) {
        finish(resolve);
      } else {
        finish(() =>
          reject(new Error(`${command} exited with ${code ?? signalName ?? "unknown status"}`)),
        );
      }
    });
  });
}

export async function buildWorkspaceDependencies(signal?: AbortSignal): Promise<void> {
  console.log("Syncing workspace package builds for @sigo/mobile...");
  await runInherited({
    command: "pnpm",
    args: [
      "exec",
      "turbo",
      "run",
      "build",
      "--filter=@sigo/mobile^...",
      "--output-logs=errors-only",
    ],
    cwd: repositoryRoot,
    ...(signal !== undefined ? { signal } : {}),
  });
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

async function buildAndInstallPhysicalIos(options: {
  deviceId: string;
  iosDir: string;
  buildEnv: NodeJS.ProcessEnv;
  signal?: AbortSignal;
}): Promise<void> {
  const derivedDataPath = join(options.iosDir, "build/run-mobile");
  console.log("Building Sigo for the physical iPhone (updates provisioning when needed)...");
  await runInherited({
    command: "xcodebuild",
    args: physicalIosBuildArguments({ deviceId: options.deviceId, derivedDataPath }),
    cwd: options.iosDir,
    env: options.buildEnv,
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
  });
  const appPath = join(derivedDataPath, "Build/Products/Debug-iphoneos/Sigo.app");
  await runInherited({
    command: "xcrun",
    args: ["devicectl", "device", "install", "app", "--device", options.deviceId, appPath],
    env: options.buildEnv,
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
  });
}

export async function buildAndInstallNative(options: {
  target: MobileTarget;
  port: number;
  iosEnv: NodeJS.ProcessEnv;
  adbPath?: string;
  signal?: AbortSignal;
}): Promise<void> {
  const buildEnv: NodeJS.ProcessEnv = {
    ...options.iosEnv,
    RCT_METRO_PORT: String(options.port),
  };
  const signalOption = options.signal !== undefined ? { signal: options.signal } : {};
  if (options.target.platform === "ios") {
    await runInherited({
      command: "node",
      args: ["scripts/prepare-ghostty.mjs", "ios"],
      cwd: MOBILE_DIR,
      env: buildEnv,
      ...signalOption,
    });
    const iosDir = join(MOBILE_DIR, "ios");
    if (existsSync(join(iosDir, "Pods"))) {
      console.log("Syncing CocoaPods in apps/mobile/ios...");
      await runInherited({
        command: "pod",
        args: ["install"],
        cwd: iosDir,
        env: buildEnv,
        ...signalOption,
      });
    }
    const pbxprojPath = join(iosDir, "Sigo.xcodeproj/project.pbxproj");
    if (
      options.target.kind === "physical" &&
      existsSync(join(iosDir, "Sigo.xcworkspace")) &&
      hasDevelopmentTeam(readFileSync(pbxprojPath, "utf8"))
    ) {
      await buildAndInstallPhysicalIos({
        deviceId: options.target.id,
        iosDir,
        buildEnv,
        ...signalOption,
      });
      return;
    }
    // Simulators need no provisioning; without a pinned team, Expo selects one and provisions it.
    await runInherited({
      command: "pnpm",
      args: ["exec", "expo", "run:ios", "--device", options.target.id, "--no-bundler"],
      cwd: MOBILE_DIR,
      env: buildEnv,
      ...signalOption,
    });
    return;
  }

  if (!options.adbPath) throw new Error("adb is required to build and install on Android.");
  await runInherited({
    command: "node",
    args: ["scripts/prepare-ghostty.mjs", "android"],
    cwd: MOBILE_DIR,
    env: buildEnv,
    ...signalOption,
  });
  const deviceArg = resolveAndroidExpoDevice(options.target, options.adbPath);
  await runInherited({
    command: "pnpm",
    args: ["exec", "expo", "run:android", "--device", deviceArg, "--no-bundler"],
    cwd: MOBILE_DIR,
    env: buildEnv,
    ...signalOption,
  });
}

export async function launchPhysicalIosApp(options: {
  target: Extract<MobileTarget, { platform: "ios"; kind: "physical" }>;
  metroHost: string;
  port: number;
  iosEnv: NodeJS.ProcessEnv;
  signal?: AbortSignal;
}): Promise<void> {
  const { target, metroHost, port, iosEnv, signal } = options;
  await runInherited({
    command: "xcrun",
    args: [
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
    env: iosEnv,
    ...(signal !== undefined ? { signal } : {}),
  });
}

export async function configureAndroidPortForward(options: {
  target: Extract<MobileTarget, { platform: "android" }>;
  adbPath: string;
  port: number;
  signal?: AbortSignal;
}): Promise<void> {
  await runInherited({
    command: options.adbPath,
    args: ["-s", options.target.id, "reverse", `tcp:${options.port}`, `tcp:${options.port}`],
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
  });
}
