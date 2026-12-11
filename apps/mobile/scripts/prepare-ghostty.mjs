import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import process from "node:process";

import { iosProjectProblem, podsStale } from "./ios-native.mjs";
import { prepareIosGhostty } from "./prepare-ios-ghostty.mjs";

const require = createRequire(import.meta.url);
const root = dirname(require.resolve("expo-libghostty/package.json"));
const platform = process.argv[2];
if (platform === "ios") {
  await prepareIosGhostty(root);
  checkIosProject();
} else if (platform === "android") {
  execFileSync(process.execPath, [join(root, "scripts", "download-android-libs.mjs")], {
    stdio: "inherit",
  });
} else {
  throw new Error("Pass ios or android.");
}

// Generated ios/ does not update with app.json or a newly downloaded GhosttyKit: stop on bundle ID mismatch and reinstall stale Pods.
function checkIosProject() {
  const app = new URL("../", import.meta.url).pathname;
  const ios = join(app, "ios");
  if (!existsSync(ios)) return;

  const project = readdirSync(ios).find((name) => name.endsWith(".xcodeproj"));
  if (project) {
    const expected = JSON.parse(readFileSync(join(app, "app.json"), "utf8")).expo.ios
      .bundleIdentifier;
    const problem = iosProjectProblem({
      expected,
      pbxproj: readFileSync(join(ios, project, "project.pbxproj"), "utf8"),
    });
    if (problem) {
      console.error(problem);
      process.exit(1);
    }
  }

  const podfileLock = join(ios, "Podfile.lock");
  const framework = join(root, "ios", "vendor", "Frameworks", ".checksum");
  if (
    existsSync(podfileLock) &&
    existsSync(framework) &&
    podsStale({
      podfileLock: statSync(podfileLock).mtimeMs,
      framework: statSync(framework).mtimeMs,
    })
  ) {
    console.log("[prepare-ghostty] Pods 早于 GhosttyKit.xcframework，重新 pod install");
    execFileSync("pod", ["install"], { cwd: ios, stdio: "inherit" });
  }
}
