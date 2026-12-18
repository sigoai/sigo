import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";

import { ghosttyBuildKey, ghosttyCacheRoot, sha256 } from "../../../tooling/ghostty/toolchain.ts";

export const androidAbis = ["arm64-v8a", "x86_64"];
export const androidSharedLibraries = androidAbis.map((abi) => `${abi}/libexpolibghostty.so`);
export const ghosttyFramework = "GhosttyKit.xcframework";
const iosFrameworkFiles = [
  "Info.plist",
  ...["ios-arm64", "ios-arm64_x86_64-simulator"].flatMap((slice) =>
    ["libghostty.a", "Headers/ghostty.h", "Headers/module.modulemap"].map(
      (file) => `${slice}/${file}`,
    ),
  ),
];

export function mobileGhosttyAssetName(platform) {
  return `mobile-ghostty-${platform}.tar.gz`;
}

export function mobileGhosttyBuildKey(pin, platform) {
  const builder = readFileSync(new URL(`./prepare-${platform}-ghostty.mjs`, import.meta.url));
  const recipeInputs = [ghosttyBuildKey(pin, platform), sha256(builder)];
  if (platform === "android") {
    const android = new URL("../modules/terminal-view/android/", import.meta.url);
    for (const input of [
      "CMakeLists.txt",
      "src/main/cpp/ghostty_jni.cpp",
      "src/main/java/expo/modules/libghostty/GhosttyVt.kt",
    ]) {
      recipeInputs.push(sha256(readFileSync(new URL(input, android))));
    }
    recipeInputs.push(sha256(readFileSync(new URL("./android-ghostty-jni.mjs", import.meta.url))));
  }
  return sha256(Buffer.from(JSON.stringify(recipeInputs)));
}

export function readMobileGhosttyPrebuild(pin, platform) {
  // Check the local patches even when there is no release entry.
  const buildKey = mobileGhosttyBuildKey(pin, platform);
  const prebuild = pin.mobilePrebuilds?.[platform];
  if (prebuild?.buildKey === buildKey) {
    return { ...prebuild, release: pin.mobilePrebuilds.release };
  }
}

function releaseAssetUrl(release, platform) {
  const base =
    process.env.SIGO_GHOSTTY_NATIVE_RELEASE_BASE_URL ??
    "https://github.com/sigoai/sigo/releases/download/";
  return new URL(`${release}/${mobileGhosttyAssetName(platform)}`, `${base.replace(/\/$/, "")}/`);
}

function verifyChecksum(archive, expected, name) {
  const actual = sha256(archive);
  if (actual !== expected) {
    throw new Error(`${name} failed its SHA-256 check: expected ${expected}, got ${actual}.`);
  }
}

async function downloadArchive(prebuild, platform) {
  const name = mobileGhosttyAssetName(platform);
  const cache = join(ghosttyCacheRoot(), "ghostty-native-prebuilds");
  const path = join(cache, `${prebuild.sha256}-${name}`);
  if (existsSync(path)) {
    const bytes = readFileSync(path);
    verifyChecksum(bytes, prebuild.sha256, name);
    return bytes;
  }

  const url = releaseAssetUrl(prebuild.release, platform);
  console.error(`Downloading ${name} from ${url}`);
  const response = await fetch(url);
  if (response.status === 404 || response.status === 410) {
    console.error(
      `${name} is unavailable (HTTP ${response.status}); building Ghostty from source.`,
    );
    return undefined;
  }
  if (!response.ok) throw new Error(`Could not download ${name}: HTTP ${response.status}.`);

  const bytes = Buffer.from(await response.arrayBuffer());
  verifyChecksum(bytes, prebuild.sha256, name);
  mkdirSync(cache, { recursive: true });
  const staging = mkdtempSync(join(cache, ".archive-"));
  try {
    const temporary = join(staging, name);
    writeFileSync(temporary, bytes);
    renameSync(temporary, path);
    return bytes;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

function missingFile(directory, files) {
  return files.find((file) => {
    const stat = lstatSync(join(directory, file), { throwIfNoEntry: false });
    return !stat?.isFile() || stat.size === 0;
  });
}

function matchesArchive(expected, installed) {
  if (!lstatSync(installed, { throwIfNoEntry: false })?.isDirectory()) return false;
  const entries = readdirSync(expected, { withFileTypes: true });
  if (entries.length !== readdirSync(installed).length) return false;
  return entries.every((entry) => {
    const source = join(expected, entry.name);
    const target = join(installed, entry.name);
    if (entry.isDirectory()) return matchesArchive(source, target);
    return (
      entry.isFile() &&
      lstatSync(target, { throwIfNoEntry: false })?.isFile() &&
      sha256(readFileSync(source)) === sha256(readFileSync(target))
    );
  });
}

/** Install a locked release from the download cache, leaving the source build as the absence fallback. */
export async function installMobileGhosttyPrebuild({ pin, platform, destination, checksumFile }) {
  const prebuild = readMobileGhosttyPrebuild(pin, platform);
  if (!prebuild) return false;

  const stamp = `sigo-prebuilt-${prebuild.buildKey}-${prebuild.sha256}`;
  const requiredFiles = platform === "android" ? androidSharedLibraries : iosFrameworkFiles;
  const archive = await downloadArchive(prebuild, platform);
  if (!archive) return false;

  const parent = dirname(destination);
  mkdirSync(parent, { recursive: true });
  const staging = mkdtempSync(join(parent, ".prebuild-"));
  try {
    const unpacked = join(staging, "payload");
    mkdirSync(unpacked);
    execFileSync("tar", ["-xzf", "-", "-C", unpacked], {
      input: archive,
      stdio: ["pipe", "inherit", "inherit"],
    });
    const prepared = platform === "ios" ? join(unpacked, ghosttyFramework) : unpacked;
    const missing = missingFile(prepared, requiredFiles);
    if (missing) throw new Error(`${mobileGhosttyAssetName(platform)} is missing ${missing}.`);

    // The transaction serializes publication across build processes and is released on exit.
    const lock = new DatabaseSync(join(parent, ".sigo-prebuild.lock"), { timeout: 30_000 });
    try {
      lock.exec("BEGIN IMMEDIATE");
      if (
        existsSync(destination) &&
        existsSync(checksumFile) &&
        readFileSync(checksumFile, "utf8").trim() === stamp
      ) {
        if (!matchesArchive(prepared, destination)) {
          throw new Error(`${destination} does not match the SHA-256 verified native archive.`);
        }
        return true;
      }

      const previous = join(staging, "previous");
      const replacing = existsSync(destination);
      const stagedChecksum = join(staging, "checksum");
      writeFileSync(stagedChecksum, `${stamp}\n`);
      if (replacing) renameSync(destination, previous);
      try {
        renameSync(prepared, destination);
      } catch (error) {
        if (replacing) renameSync(previous, destination);
        throw error;
      }
      renameSync(stagedChecksum, checksumFile);
      return true;
    } finally {
      lock.close();
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}
