// iOS native project self-check: `apps/mobile/ios/` is a gitignored generated directory and will not
// auto-update when renaming, changing bundle IDs, or installing Pods before downloading GhosttyKit;
// builds then either fail to find libghostty or install an app with the old bundle ID.

/** All PRODUCT_BUNDLE_IDENTIFIER values appearing in the project. */
function bundleIdentifiers(pbxproj) {
  const ids = pbxproj.matchAll(/PRODUCT_BUNDLE_IDENTIFIER = "?([^";\s]+)"?;/g);
  return [...new Set([...ids].map((match) => match[1]))];
}

/** Returns a human-readable remediation message when project bundle ID disagrees with app.json, or undefined if matching. */
export function iosProjectProblem({ expected, pbxproj }) {
  const found = bundleIdentifiers(pbxproj);
  if (found.includes(expected)) return undefined;
  return [
    `apps/mobile/ios 的包名是 ${found.join("、") || "（未找到）"}，app.json 是 ${expected}。`,
    "原生工程是改名前生成的，深链和登录回跳会落到旧 App。先重新生成：",
    "  pnpm --filter @sigo/mobile exec expo prebuild --platform ios --clean",
  ].join("\n");
}

/** When Pods were installed before GhosttyKit.xcframework, the project does not link it and needs pod install again. */
export function podsStale({ podfileLock, framework }) {
  return podfileLock < framework;
}
