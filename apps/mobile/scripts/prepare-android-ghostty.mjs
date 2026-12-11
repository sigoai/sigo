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

// Share the parser revision and terminal patch with prepare-ios-ghostty.mjs.
const ghostty = "35e1a0160c4f6797e1bb1ef8e7a2b8c6b114ab58";
const zigVersion = "0.15.2";
const zigChecksums = {
  "aarch64-macos": "3cc2bab367e185cdfb27501c4b30b1b0653c28d9f73df8dc91488e66ece5fa6b",
  "x86_64-macos": "375b6909fc1495d16fc2c7db9538f707456bfc3373b14ee83fdd3e22b3d43f7f",
  "aarch64-linux": "958ed7d1e00d0ea76590d27666efbf7a932281b3d7ba0c6b01b0ff26498f667f",
  "x86_64-linux": "02aa270f183da276e5b5920b1dac44a63f1a49e55050ebde3aecc9eb82f93239",
  "aarch64-windows": "b926465f8872bf983422257cd9ec248bb2b270996fbe8d57872cca13b56fc370",
  "x86_64-windows": "3a0ed1e8799a2f8ce2a6e6290a9ff22e6906f8227865911fb7ddedc3cc14cb0c",
};
const patches = [
  "ghostty-ios-observer-snapshot.patch",
  "ghostty-android-observer-snapshot.patch",
].map((name) => fileURLToPath(new URL(`../../../patches/${name}`, import.meta.url)));

const androidTargets = [
  ["arm64-v8a", "aarch64-linux-android"],
  ["x86_64", "x86_64-linux-android"],
];
const libraries = androidTargets.map(([abi]) => join(abi, "libghostty-vt.a"));
const vendorFiles = ["include", ...libraries];

function checksum(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function run(command, args, options) {
  execFileSync(command, args, { stdio: "inherit", ...options });
}

async function prepareZig(workspace) {
  const arch = { arm64: "aarch64", x64: "x86_64" }[process.arch];
  const os = { darwin: "macos", linux: "linux", win32: "windows" }[process.platform];
  const host = `${arch}-${os}`;
  const hash = zigChecksums[host];
  if (!hash) throw new Error(`No pinned Zig build for Android preparation on ${host}.`);
  const extension = os === "windows" ? "zip" : "tar.xz";
  const response = await fetch(
    `https://ziglang.org/download/${zigVersion}/zig-${host}-${zigVersion}.${extension}`,
  );
  if (!response.ok)
    throw new Error(`Could not download Zig ${zigVersion} (HTTP ${response.status}).`);
  const data = Buffer.from(await response.arrayBuffer());
  if (checksum(data) !== hash) throw new Error("Zig archive failed its SHA-256 check.");
  const archive = join(workspace, `zig.${extension}`);
  const compiler = join(workspace, "zig");
  writeFileSync(archive, data);
  mkdirSync(compiler);
  run("tar", ["-xf", archive, "--strip-components=1", "-C", compiler]);
  return join(compiler, os === "windows" ? "zig.exe" : "zig");
}

function buildEnvironment(workspace) {
  if (process.platform !== "darwin") return process.env;
  if (Number(release().split(".")[0]) < 27 && !process.env.SIGO_GHOSTTY_MACOS_SDK) {
    return process.env;
  }

  // Zig 0.15 host tools cannot link against the newest macOS SDK stubs.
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
  return {
    ...process.env,
    PATH: [shim, process.env.PATH].filter(Boolean).join(delimiter),
    SIGO_GHOSTTY_HOST_SDK: sdk,
  };
}

async function buildLibraries(output) {
  const workspace = mkdtempSync(join(tmpdir(), "sigo-ghostty-android-"));
  try {
    const zig = await prepareZig(workspace);
    const source = join(workspace, "ghostty");
    run("git", ["init", "-q", source]);
    run("git", [
      "-C",
      source,
      "fetch",
      "--depth=1",
      "https://github.com/ghostty-org/ghostty.git",
      ghostty,
    ]);
    run("git", ["-C", source, "checkout", "--detach", "FETCH_HEAD"]);
    run("git", ["-C", source, "apply", "--include=src/terminal/*.zig", patches[0]]);
    run("git", ["-C", source, "apply", patches[1]]);
    const env = buildEnvironment(workspace);

    // Publish the complete cache entry in one rename on the cache volume.
    const staging = mkdtempSync(`${output}-`);
    try {
      for (const [abi, target] of androidTargets) {
        const prefix = join(workspace, abi);
        run(
          zig,
          [
            "build",
            "-Demit-lib-vt",
            `-Dtarget=${target}`,
            "-Dsimd=false",
            "-Doptimize=ReleaseFast",
            "--prefix",
            prefix,
          ],
          { cwd: source, env },
        );
        mkdirSync(join(staging, abi));
        cpSync(join(prefix, "lib", "libghostty-vt.a"), join(staging, abi, "libghostty-vt.a"));
        if (!existsSync(join(staging, "include"))) {
          cpSync(join(prefix, "include"), join(staging, "include"), { recursive: true });
        }
      }
      try {
        renameSync(staging, output);
      } catch (error) {
        if (!existsSync(output)) throw error;
      }
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}

export async function prepareAndroidGhostty(packageRoot) {
  const stamp = `sigo-${checksum(
    Buffer.concat([
      ...patches.map((patch) => readFileSync(patch)),
      readFileSync(new URL(import.meta.url)),
    ]),
  )}`;
  const vendor = join(packageRoot, "android", "vendor");
  const stampFile = join(vendor, ".sigo-checksum");
  if (
    existsSync(stampFile) &&
    readFileSync(stampFile, "utf8").trim() === stamp &&
    vendorFiles.every((name) => existsSync(join(vendor, name))) &&
    existsSync(join(vendor, "fonts", "SymbolsNerdFontMono-Regular.ttf"))
  ) {
    return;
  }

  const cache = join(homedir(), ".cache", "sigo", "ghostty-android");
  mkdirSync(cache, { recursive: true });
  const output = join(cache, stamp);
  if (!existsSync(output)) await buildLibraries(output);

  // Retain the font assets from the npm package's pinned vendor bundle.
  run(process.execPath, [join(packageRoot, "scripts", "download-android-libs.mjs")]);
  rmSync(stampFile, { force: true });
  rmSync(join(vendor, "include"), { recursive: true, force: true });
  for (const name of vendorFiles) {
    cpSync(join(output, name), join(vendor, name), { recursive: true });
  }
  writeFileSync(stampFile, `${stamp}\n`);
}
