import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

import { androidAbis } from "./mobile-ghostty-prebuild.mjs";

export const ndkVersion = "27.1.12297006";
export const cmakeVersion = "3.22.1";
const minimumApi = "24";

export function buildAndroidGhosttyJni(android, vendor, output) {
  const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT;
  if (!sdk) throw new Error("Set ANDROID_HOME to the Android SDK directory.");
  const ndk = join(sdk, "ndk", ndkVersion);
  const toolchain = join(ndk, "build", "cmake", "android.toolchain.cmake");
  const tools = join(sdk, "cmake", cmakeVersion, "bin");
  const cmake = join(tools, "cmake");
  const ninja = join(tools, "ninja");
  if (![toolchain, cmake, ninja].every(existsSync)) {
    throw new Error(`Install Android SDK packages ndk;${ndkVersion} and cmake;${cmakeVersion}.`);
  }

  const workspace = mkdtempSync(join(tmpdir(), "sigo-ghostty-jni-"));
  const run = (args) => execFileSync(cmake, args, { stdio: "inherit" });
  try {
    for (const abi of androidAbis) {
      const build = join(workspace, abi);
      run([
        "-S",
        android,
        "-B",
        build,
        "-G",
        "Ninja",
        `-DCMAKE_MAKE_PROGRAM=${ninja}`,
        `-DCMAKE_TOOLCHAIN_FILE=${toolchain}`,
        "-DCMAKE_BUILD_TYPE=Release",
        `-DANDROID_PLATFORM=android-${minimumApi}`,
        `-DANDROID_ABI=${abi}`,
        "-DANDROID_STL=c++_static",
        `-DGHOSTTY_VENDOR_DIR=${vendor}`,
      ]);
      run(["--build", build]);
      mkdirSync(join(output, abi), { recursive: true });
      cpSync(join(build, "libexpolibghostty.so"), join(output, abi, "libexpolibghostty.so"));
    }
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}
