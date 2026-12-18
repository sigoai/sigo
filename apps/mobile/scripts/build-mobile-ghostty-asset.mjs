import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { readGhosttyPin, sha256 } from "../../../tooling/ghostty/toolchain.ts";
import { buildAndroidGhosttyJni } from "./android-ghostty-jni.mjs";
import {
  ghosttyFramework,
  mobileGhosttyAssetName,
  mobileGhosttyBuildKey,
} from "./mobile-ghostty-prebuild.mjs";
import { prepareAndroidGhostty } from "./prepare-android-ghostty.mjs";
import { prepareIosGhostty } from "./prepare-ios-ghostty.mjs";

const [platform, directory, ...rest] = process.argv.slice(2);
if ((platform !== "ios" && platform !== "android") || !directory || rest.length !== 0) {
  throw new Error(
    "Usage: node apps/mobile/scripts/build-mobile-ghostty-asset.mjs ios|android OUTPUT",
  );
}
const output = resolve(directory);
const asset = join(output, mobileGhosttyAssetName(platform));
const appAndroid = fileURLToPath(new URL("../modules/terminal-view/android/", import.meta.url));
const pin = readGhosttyPin();
const workspace = mkdtempSync(join(tmpdir(), "sigo-mobile-ghostty-release-"));
const sourceOptions = { sourceOnly: true };
try {
  mkdirSync(output, { recursive: true });
  const pack = (root, entry) =>
    execFileSync("tar", ["-czf", asset, "-C", root, entry], {
      env: { ...process.env, COPYFILE_DISABLE: "1" },
      stdio: "inherit",
    });

  if (platform === "ios") {
    await prepareIosGhostty(workspace, pin, sourceOptions);
    pack(join(workspace, "ios", "vendor", "Frameworks"), ghosttyFramework);
  } else {
    await prepareAndroidGhostty(workspace, pin, sourceOptions);
    const libraries = join(workspace, "jniLibs");
    buildAndroidGhosttyJni(appAndroid, join(workspace, "android", "vendor"), libraries);
    pack(libraries, ".");
  }
  const metadata = {
    buildKey: mobileGhosttyBuildKey(pin, platform),
    sha256: sha256(readFileSync(asset)),
  };
  writeFileSync(join(output, `${platform}.json`), `${JSON.stringify(metadata, null, 2)}\n`);
  console.log(`${metadata.sha256}  ${asset}`);
} finally {
  rmSync(workspace, { recursive: true, force: true });
}
