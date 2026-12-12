import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { iosProjectProblem, podsStale } from "./ios-native.mjs";
import { prepareAndroidGhostty } from "./prepare-android-ghostty.mjs";
import { prepareIosGhostty } from "./prepare-ios-ghostty.mjs";

const root = fileURLToPath(new URL("../modules/terminal-view/", import.meta.url));
const platform = process.argv[2];
if (platform === "ios") {
  await prepareIosGhostty(root);
  checkIosProject();
} else if (platform === "android") {
  await prepareAndroidGhostty(root);
} else {
  throw new Error("Pass ios or android.");
}

// Generated ios/ does not update with app.json or a newly downloaded GhosttyKit: stop on bundle ID mismatch and reinstall stale Pods.
function checkIosProject() {
  const app = fileURLToPath(new URL("../", import.meta.url));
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
    console.log(
      "[prepare-ghostty] GhosttyKit.xcframework is newer than the Pods; reinstalling Pods",
    );
    execFileSync("pod", ["install"], { cwd: ios, stdio: "inherit" });
  }
}
