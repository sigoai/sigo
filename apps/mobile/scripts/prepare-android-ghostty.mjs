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
import { installMobileGhosttyPrebuild } from "./mobile-ghostty-prebuild.mjs";

const androidTargets = [
  ["arm64-v8a", "aarch64-linux-android"],
  ["x86_64", "x86_64-linux-android"],
];
const libraries = androidTargets.map(([abi]) => join(abi, "libghostty-vt.a"));
const vendorFiles = ["include", ...libraries];

function run(command, args, options) {
  execFileSync(command, args, { stdio: "inherit", ...options });
}

async function buildLibraries(output, pin) {
  const workspace = mkdtempSync(join(tmpdir(), "sigo-ghostty-android-"));
  try {
    const zig = await prepareGhosttyZig(pin);
    const source = join(workspace, "ghostty");
    await prepareGhosttySource(source, pin, "android");
    const env = { ...process.env, GIT_CEILING_DIRECTORIES: workspace };
    delete env.ZIG_LOCAL_CACHE_DIR;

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

export async function prepareAndroidGhostty(
  packageRoot,
  pin = readGhosttyPin(),
  { sourceOnly = false } = {},
) {
  const stamp = `sigo-${ghosttyBuildKey(pin, "android")}-${sha256(readFileSync(fileURLToPath(import.meta.url))).slice(0, 12)}`;
  const vendor = join(packageRoot, "android", "vendor");
  const stampFile = join(vendor, ".sigo-checksum");
  const prebuilt = join(vendor, "jniLibs");
  const prebuiltStamp = join(vendor, ".prebuilt-checksum");
  if (
    !sourceOnly &&
    (await installMobileGhosttyPrebuild({
      pin,
      platform: "android",
      destination: prebuilt,
      checksumFile: prebuiltStamp,
    }))
  ) {
    return;
  }
  rmSync(prebuiltStamp, { force: true });
  rmSync(prebuilt, { recursive: true, force: true });
  if (
    existsSync(stampFile) &&
    readFileSync(stampFile, "utf8").trim() === stamp &&
    vendorFiles.every((name) => existsSync(join(vendor, name)))
  ) {
    return;
  }

  const cache = join(ghosttyCacheRoot(), "ghostty-android");
  mkdirSync(cache, { recursive: true });
  const output = join(cache, stamp);
  if (!existsSync(output)) await buildLibraries(output, pin);

  mkdirSync(vendor, { recursive: true });
  rmSync(stampFile, { force: true });
  rmSync(join(vendor, "include"), { recursive: true, force: true });
  for (const name of vendorFiles) {
    cpSync(join(output, name), join(vendor, name), { recursive: true });
  }
  writeFileSync(stampFile, `${stamp}\n`);
}
