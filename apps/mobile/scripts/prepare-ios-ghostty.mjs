import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, release, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

const ghostty = "35e1a0160c4f6797e1bb1ef8e7a2b8c6b114ab58";
const ghosttySpm = "0fd72df213585df5c3fd865670bea805a938d48e";
const zigVersion = "0.15.2";
const zigPlatforms = {
  arm64: ["aarch64", "3cc2bab367e185cdfb27501c4b30b1b0653c28d9f73df8dc91488e66ece5fa6b"],
  x64: ["x86_64", "375b6909fc1495d16fc2c7db9538f707456bfc3373b14ee83fdd3e22b3d43f7f"],
};

// Applied in order; the Android parser build shares only the first one.
const patches = ["ghostty-ios-observer-snapshot.patch", "ghostty-ios-input-modes.patch"].map(
  (name) => fileURLToPath(new URL(`../../../patches/${name}`, import.meta.url)),
);
const frameworkName = "GhosttyKit.xcframework";

function run(command, args, options) {
  execFileSync(command, args, { stdio: "inherit", ...options });
}

function checkout(repository, commit, destination) {
  run("git", ["init", "-q", destination]);
  run("git", ["-C", destination, "fetch", "--depth=1", repository, commit]);
  run("git", ["-C", destination, "checkout", "--detach", "FETCH_HEAD"]);
}

function checksum(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function prepareZig(workspace) {
  const [arch, hash] = zigPlatforms[process.arch] ?? [];
  if (process.platform !== "darwin" || !arch || !hash) {
    throw new Error("The iOS Ghostty framework requires an Intel or Apple Silicon Mac.");
  }
  const response = await fetch(
    `https://ziglang.org/download/${zigVersion}/zig-${arch}-macos-${zigVersion}.tar.xz`,
  );
  if (!response.ok)
    throw new Error(`Could not download Zig ${zigVersion} (HTTP ${response.status}).`);
  const data = Buffer.from(await response.arrayBuffer());
  if (checksum(data) !== hash) throw new Error("Zig archive failed its SHA-256 check.");
  const archive = join(workspace, "zig.tar.xz");
  const compiler = join(workspace, "zig");
  writeFileSync(archive, data);
  mkdirSync(compiler);
  run("tar", ["-xf", archive, "--strip-components=1", "-C", compiler]);
  return compiler;
}

function macSdkShim(workspace) {
  // Zig 0.15 cannot link its host build runner with the system library stubs in recent
  // SDKs. Use a compatible macOS SDK only for the host, retaining the selected iOS SDK.
  if (Number(release().split(".")[0]) < 27 && !process.env.SIGO_GHOSTTY_MACOS_SDK) return [];
  const sdkDirectory = "/Library/Developer/CommandLineTools/SDKs";
  const sdkName = existsSync(sdkDirectory)
    ? readdirSync(sdkDirectory)
        .filter((name) => /^MacOSX15\.\d+\.sdk$/.test(name))
        .sort()
        .at(-1)
    : undefined;
  const sdk = process.env.SIGO_GHOSTTY_MACOS_SDK ?? (sdkName && join(sdkDirectory, sdkName));
  if (!sdk || !existsSync(sdk)) {
    throw new Error("Set SIGO_GHOSTTY_MACOS_SDK to a macOS 15.x SDK for the Zig 0.15 host tools.");
  }
  const shim = join(workspace, "bin");
  mkdirSync(shim);
  writeFileSync(
    join(shim, "xcrun"),
    '#!/bin/sh\nif [ "$*" = "--sdk macosx --show-sdk-path" ]; then\n  printf "%s\\n" "$SIGO_GHOSTTY_HOST_SDK"\nelse\n  exec /usr/bin/xcrun "$@"\nfi\n',
    { mode: 0o755 },
  );
  return [shim, sdk];
}

async function buildFramework(output, patchContents) {
  const workspace = mkdtempSync(join(tmpdir(), "sigo-ghostty-ios-"));
  try {
    const compiler = await prepareZig(workspace);
    const [shim, hostSdk] = macSdkShim(workspace);
    const source = join(workspace, "ghostty");
    const spm = join(workspace, "libghostty-spm");
    checkout("https://github.com/ghostty-org/ghostty.git", ghostty, source);
    checkout("https://github.com/Lakr233/libghostty-spm.git", ghosttySpm, spm);
    run(join(spm, "Script/apply-patches.sh"), [source]);
    for (const [index, bytes] of patchContents.entries()) {
      const sourcePatch = join(workspace, `sigo-ghostty-${index}.patch`);
      writeFileSync(sourcePatch, bytes);
      run("git", ["-C", source, "apply", sourcePatch]);
    }

    const env = {
      ...process.env,
      PATH: [shim, compiler, process.env.PATH].filter(Boolean).join(delimiter),
      ...(hostSdk && { SIGO_GHOSTTY_HOST_SDK: hostSdk }),
      ZIG_GLOBAL_CACHE_DIR: process.env.ZIG_GLOBAL_CACHE_DIR ?? join(homedir(), ".cache", "zig"),
    };
    const variants = join(workspace, "variants");
    run(join(spm, "Script/build-platform.sh"), [source, "ios", variants], { env });
    const temporaryOutput = join(workspace, frameworkName);
    const libraries = ["iphoneos", "iphonesimulator"].flatMap((platform) => [
      "-library",
      join(variants, platform, "lib", "libghostty.a"),
      "-headers",
      join(variants, platform, "include"),
    ]);
    run("xcodebuild", ["-create-xcframework", ...libraries, "-output", temporaryOutput]);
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

export async function prepareIosGhostty(packageRoot) {
  // Include the build recipe so compiler, script, or SDK compatibility fixes invalidate the cache.
  const patchContents = patches.map((patch) => readFileSync(patch));
  const stamp = `sigo-${checksum(Buffer.concat([...patchContents, readFileSync(new URL(import.meta.url))]))}`;
  const frameworkRoot = join(packageRoot, "ios", "vendor", "Frameworks");
  const installed = join(frameworkRoot, frameworkName);
  const checksumFile = join(frameworkRoot, ".checksum");
  if (
    existsSync(installed) &&
    existsSync(checksumFile) &&
    readFileSync(checksumFile, "utf8").trim() === stamp
  ) {
    return;
  }

  const cache = join(homedir(), ".cache", "sigo", "ghostty-ios");
  mkdirSync(cache, { recursive: true });
  const output = join(cache, stamp);
  if (!existsSync(output)) await buildFramework(output, patchContents);
  mkdirSync(frameworkRoot, { recursive: true });
  rmSync(installed, { recursive: true, force: true });
  cpSync(output, installed, { recursive: true });
  writeFileSync(checksumFile, `${stamp}\n`);
}
