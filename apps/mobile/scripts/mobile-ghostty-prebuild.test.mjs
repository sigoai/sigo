import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { readGhosttyPin, sha256 } from "../../../tooling/ghostty/toolchain.ts";
import {
  mobileGhosttyAssetName,
  mobileGhosttyBuildKey,
  readMobileGhosttyPrebuild,
} from "./mobile-ghostty-prebuild.mjs";
import { prepareAndroidGhostty } from "./prepare-android-ghostty.mjs";
import { prepareIosGhostty } from "./prepare-ios-ghostty.mjs";

let sandbox;
let packageRoot;
const pin = readGhosttyPin();
const release = "mobile-ghostty-v1.0.0";
const androidSharedLibraries = ["arm64-v8a/libexpolibghostty.so", "x86_64/libexpolibghostty.so"];

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), "sigo-mobile-ghostty-test-"));
  packageRoot = join(sandbox, "module");
  vi.stubEnv("XDG_CACHE_HOME", join(sandbox, "cache"));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(sandbox, { recursive: true, force: true });
});

function archive(files) {
  const source = join(sandbox, "archive-directory");
  const tar = join(sandbox, "fixture.tar.gz");
  for (const file of files) {
    const path = join(source, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, file);
  }
  execFileSync("tar", ["-czf", tar, "-C", source, "."]);
  return readFileSync(tar);
}

function withPrebuild(platform, bytes, buildKey = mobileGhosttyBuildKey(pin, platform)) {
  return { ...pin, mobilePrebuilds: { release, [platform]: { buildKey, sha256: sha256(bytes) } } };
}

it("installs both Android JNI ABIs from the verified asset and reuses it in another checkout", async () => {
  const bytes = archive(androidSharedLibraries);
  const fetchArchive = vi.fn(() => Promise.resolve(new Response(bytes)));
  vi.stubGlobal("fetch", fetchArchive);

  const pinned = withPrebuild("android", bytes);
  const checkout2 = join(sandbox, "another-module");
  await prepareAndroidGhostty(packageRoot, pinned);
  await prepareAndroidGhostty(checkout2, pinned);

  expect(fetchArchive).toHaveBeenCalledTimes(1);
  expect(String(fetchArchive.mock.calls[0][0])).toContain(
    `/${release}/${mobileGhosttyAssetName("android")}`,
  );
  for (const checkout of [packageRoot, checkout2]) {
    for (const filename of androidSharedLibraries) {
      const binary = join(checkout, "android", "vendor", "jniLibs", filename);
      expect(readFileSync(binary, "utf8")).toBe(filename);
    }
  }
});

it("rejects a corrupted cached download in a fresh checkout", async () => {
  const bytes = archive(androidSharedLibraries);
  const fetchArchive = vi.fn(() => Promise.resolve(new Response(bytes)));
  vi.stubGlobal("fetch", fetchArchive);
  const pinned = withPrebuild("android", bytes);
  await prepareAndroidGhostty(packageRoot, pinned);
  const cache = join(sandbox, "cache", "sigo", "ghostty-native-prebuilds");
  writeFileSync(join(cache, readdirSync(cache)[0]), "cached bytes changed");

  await expect(prepareAndroidGhostty(join(sandbox, "other-module"), pinned)).rejects.toThrow(
    /SHA-256/,
  );
  expect(fetchArchive).toHaveBeenCalledTimes(1);
});

it("rejects a corrupted library in an existing installation", async () => {
  const bytes = archive(androidSharedLibraries);
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.resolve(new Response(bytes))),
  );
  const pinned = withPrebuild("android", bytes);
  await prepareAndroidGhostty(packageRoot, pinned);
  const binary = join(packageRoot, "android", "vendor", "jniLibs", androidSharedLibraries[0]);
  writeFileSync(binary, "installed bytes changed");

  await expect(prepareAndroidGhostty(packageRoot, pinned)).rejects.toThrow(/SHA-256/);
});

it("checks the pinned archive again when reusing an installation", async () => {
  const bytes = archive(androidSharedLibraries);
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.resolve(new Response(bytes))),
  );
  const pinned = withPrebuild("android", bytes);
  await prepareAndroidGhostty(packageRoot, pinned);
  const cache = join(sandbox, "cache", "sigo", "ghostty-native-prebuilds");
  writeFileSync(join(cache, readdirSync(cache)[0]), "cached bytes changed");

  await expect(prepareAndroidGhostty(packageRoot, pinned)).rejects.toThrow(/SHA-256/);
});

it("reuses the same verified installation across simultaneous build processes", async () => {
  const bytes = archive(androidSharedLibraries);
  const pinned = withPrebuild("android", bytes);
  const cache = join(sandbox, "cache", "sigo", "ghostty-native-prebuilds");
  mkdirSync(cache, { recursive: true });
  writeFileSync(join(cache, `${sha256(bytes)}-${mobileGhosttyAssetName("android")}`), bytes);
  const builder = new URL("./prepare-android-ghostty.mjs", import.meta.url);
  const command = [
    "--input-type=module",
    "--eval",
    `import { prepareAndroidGhostty } from ${JSON.stringify(builder.href)};
    await prepareAndroidGhostty(process.argv[1], JSON.parse(process.argv[2]));`,
    packageRoot,
    JSON.stringify(pinned),
  ];
  const build = () => promisify(execFile)(process.execPath, command);

  await Promise.all([build(), build()]);
  for (const filename of androidSharedLibraries) {
    const installed = join(packageRoot, "android", "vendor", "jniLibs", filename);
    expect(readFileSync(installed, "utf8")).toBe(filename);
  }
});

it("rejects a mismatched download before opening the archive or invoking the source builder", async () => {
  const expected = archive(androidSharedLibraries);
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.resolve(new Response("not the agreed archive"))),
  );

  await expect(
    prepareAndroidGhostty(packageRoot, withPrebuild("android", expected)),
  ).rejects.toThrow(/SHA-256/);
});

it("rejects a valid Android archive that omits an ABI", async () => {
  const bytes = archive([androidSharedLibraries[0]]);
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.resolve(new Response(bytes))),
  );

  await expect(prepareAndroidGhostty(packageRoot, withPrebuild("android", bytes))).rejects.toThrow(
    /x86_64.*libexpolibghostty\.so/,
  );
});

it("selects local compilation when the locked build identity changes", async () => {
  const bytes = archive(androidSharedLibraries);
  const fetchArchive = vi.fn(() => Promise.reject(new Error("unexpected asset request")));
  vi.stubGlobal("fetch", fetchArchive);
  const pinned = {
    ...withPrebuild("android", bytes),
    zig: { ...pin.zig, version: "1.2.3", sha256: {} },
  };

  expect(readMobileGhosttyPrebuild(pinned, "android")).toBeUndefined();
  await expect(prepareAndroidGhostty(packageRoot, pinned)).rejects.toThrow(
    /no pinned Zig compiler/,
  );
  expect(fetchArchive).not.toHaveBeenCalled();
});

it("falls back to local compilation when the matching release asset is missing", async () => {
  const bytes = archive(androidSharedLibraries);
  const sourcePin = { ...pin, zig: { ...pin.zig, sha256: {} } };
  const pinned = {
    ...sourcePin,
    mobilePrebuilds: {
      release,
      android: { buildKey: mobileGhosttyBuildKey(sourcePin, "android"), sha256: sha256(bytes) },
    },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.resolve(new Response(null, { status: 404 }))),
  );

  await expect(prepareAndroidGhostty(packageRoot, pinned)).rejects.toThrow(
    /no pinned Zig compiler/,
  );
});

it("installs the iOS device and simulator slices from the locked archive", async () => {
  const framework = "GhosttyKit.xcframework";
  const files = [
    join(framework, "Info.plist"),
    ...["ios-arm64", "ios-arm64_x86_64-simulator"].flatMap((slice) =>
      ["libghostty.a", "Headers/ghostty.h", "Headers/module.modulemap"].map((file) =>
        join(framework, slice, file),
      ),
    ),
  ];
  const bytes = archive(files);
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.resolve(new Response(bytes))),
  );

  await prepareIosGhostty(packageRoot, withPrebuild("ios", bytes));

  for (const filename of files) {
    const installed = join(packageRoot, "ios", "vendor", "Frameworks", filename);
    expect(readFileSync(installed, "utf8")).toBe(filename);
  }
});
