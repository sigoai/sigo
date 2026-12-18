import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  ghosttyBuildKey,
  ghosttyCacheRoot,
  prepareGhosttySource,
  prepareGhosttyZig,
  readGhosttyPin,
  sha256,
} from "../../../tooling/ghostty/toolchain.ts";
import {
  ghosttyFramework as frameworkName,
  installMobileGhosttyPrebuild,
} from "./mobile-ghostty-prebuild.mjs";

function run(command, args, options) {
  execFileSync(command, args, { stdio: "inherit", ...options });
}

const targets = [
  { target: "aarch64-ios", flags: [] },
  { target: "aarch64-ios-simulator", flags: ["-Dcpu=apple_a17"] },
  { target: "x86_64-ios-simulator", flags: [] },
];

async function buildFramework(output, pin) {
  if (process.platform !== "darwin") throw new Error("The iOS Ghostty framework requires macOS.");
  const workspace = mkdtempSync(join(tmpdir(), "sigo-ghostty-ios-"));
  try {
    const zig = await prepareGhosttyZig(pin);
    const source = join(workspace, "ghostty");
    await prepareGhosttySource(source, pin, "ios");
    const env = { ...process.env, GIT_CEILING_DIRECTORIES: workspace };
    delete env.ZIG_LOCAL_CACHE_DIR;
    const archives = [];
    for (const { target, flags } of targets) {
      const prefix = join(workspace, target);
      run(
        zig,
        [
          "build",
          `-Dtarget=${target}`,
          ...flags,
          "-Doptimize=ReleaseFast",
          "-Dapp-runtime=none",
          "-Demit-exe=false",
          "-Demit-xcframework=false",
          "-Demit-macos-app=false",
          "-Demit-docs=false",
          "-Dsentry=false",
          "-Dcustom-shaders=false",
          "-Dinspector=false",
          "--prefix",
          prefix,
        ],
        { cwd: source, env },
      );
      archives.push(join(prefix, "lib", "libghostty.a"));
    }
    const [device, simulatorArm, simulatorX64] = archives;
    const simulator = join(workspace, "simulator", "libghostty.a");
    mkdirSync(join(workspace, "simulator"));
    run("xcrun", ["lipo", "-create", simulatorArm, simulatorX64, "-output", simulator]);
    const headers = join(workspace, "headers");
    mkdirSync(headers);
    cpSync(join(source, "include", "ghostty.h"), join(headers, "ghostty.h"));
    writeFileSync(
      join(headers, "module.modulemap"),
      'module libghostty {\n    umbrella header "ghostty.h"\n    export *\n}\n',
    );
    const temporaryOutput = join(workspace, frameworkName);
    run("xcodebuild", [
      "-create-xcframework",
      "-library",
      device,
      "-headers",
      headers,
      "-library",
      simulator,
      "-headers",
      headers,
      "-output",
      temporaryOutput,
    ]);
    // Stage on the cache volume so the published directory appears in one rename.
    const cacheParent = mkdtempSync(`${output}-`);
    try {
      const staged = join(cacheParent, frameworkName);
      cpSync(temporaryOutput, staged, { recursive: true });
      try {
        renameSync(staged, output);
      } catch (error) {
        if (!existsSync(output)) throw error;
      }
    } finally {
      rmSync(cacheParent, { recursive: true, force: true });
    }
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}

export async function prepareIosGhostty(
  packageRoot,
  pin = readGhosttyPin(),
  { sourceOnly = false } = {},
) {
  const stamp = `sigo-${ghosttyBuildKey(pin, "ios")}-${sha256(readFileSync(fileURLToPath(import.meta.url))).slice(0, 12)}`;
  const frameworkRoot = join(packageRoot, "ios", "vendor", "Frameworks");
  const installed = join(frameworkRoot, frameworkName);
  const checksumFile = join(frameworkRoot, ".checksum");
  if (
    !sourceOnly &&
    (await installMobileGhosttyPrebuild({
      pin,
      platform: "ios",
      destination: installed,
      checksumFile,
    }))
  ) {
    return;
  }
  if (
    existsSync(installed) &&
    existsSync(checksumFile) &&
    readFileSync(checksumFile, "utf8").trim() === stamp
  ) {
    return;
  }

  const cache = join(ghosttyCacheRoot(), "ghostty-ios");
  mkdirSync(cache, { recursive: true });
  const output = join(cache, stamp);
  if (!existsSync(output)) await buildFramework(output, pin);
  mkdirSync(frameworkRoot, { recursive: true });
  rmSync(installed, { recursive: true, force: true });
  cpSync(output, installed, { recursive: true });
  writeFileSync(checksumFile, `${stamp}\n`);
}
