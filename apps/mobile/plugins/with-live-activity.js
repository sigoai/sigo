// Custom Sigo config plugin: adds the iOS lock-screen Live Activity Widget Extension (SigoActivityWidget;
// cannot be named SigoLiveActivity or the extension's Swift module would shadow the native module pod).
// Live Activities are started by the server gateway via APNs push-to-start, and the widget uses the display key
// in the App Group file to decrypt the top "Needs you" item during rendering (Widgets cannot read Keychain, SIGO-73).
// Main app declares Live Activities support; App Group is added by with-notification-service.js. Does not duplicate target on repeated prebuild.
const fs = require("node:fs");
const path = require("node:path");

const { withDangerousMod, withInfoPlist, withXcodeProject } = require("expo/config-plugins");

const TARGET = "SigoActivityWidget";
const SOURCE = path.join(__dirname, "live-activity");
const SWIFT = ["SigoLiveActivityWidget.swift", "SigoActivityAttributes.swift"];
const GROUP_FILES = [...SWIFT, `${TARGET}.entitlements`];
const FILES = [...GROUP_FILES, "Info.plist"];
/** push-to-start requires iOS 17.2; set deployment target on the extension alone so the main app is unaffected. */
const DEPLOYMENT_TARGET = "17.2";

function withLiveActivitySupport(config) {
  return withInfoPlist(config, (mod) => {
    mod.modResults.NSSupportsLiveActivities = true;
    return mod;
  });
}

function withExtensionFiles(config) {
  return withDangerousMod(config, [
    "ios",
    (mod) => {
      const directory = path.join(mod.modRequest.platformProjectRoot, TARGET);
      fs.mkdirSync(directory, { recursive: true });
      for (const file of FILES)
        fs.copyFileSync(path.join(SOURCE, file), path.join(directory, file));
      return mod;
    },
  ]);
}

function withExtensionTarget(config) {
  return withXcodeProject(config, (mod) => {
    const project = mod.modResults;
    if (project.pbxTargetByName(TARGET)) return mod;
    const bundleId = `${config.ios.bundleIdentifier}.LiveActivity`;
    // INFOPLIST_FILE already locates the plist. The group helper deduplicates paths across targets.
    const group = project.addPbxGroup(GROUP_FILES, TARGET, TARGET);
    project.addToPbxGroup(group.uuid, project.getFirstProject().firstProject.mainGroup);
    const target = project.addTarget(TARGET, "app_extension", TARGET, bundleId);
    project.addBuildPhase(SWIFT, "PBXSourcesBuildPhase", "Sources", target.uuid);
    project.addBuildPhase([], "PBXResourcesBuildPhase", "Resources", target.uuid);
    // WidgetKit / SwiftUI / ActivityKit are auto-linked via Swift imports.
    project.addBuildPhase([], "PBXFrameworksBuildPhase", "Frameworks", target.uuid);

    const configurations = project.pbxXCBuildConfigurationSection();
    const appSettings = Object.values(configurations).find(
      (entry) => entry?.buildSettings?.PRODUCT_BUNDLE_IDENTIFIER === config.ios.bundleIdentifier,
    )?.buildSettings;
    for (const entry of Object.values(configurations)) {
      const settings = entry?.buildSettings;
      if (!settings || settings.PRODUCT_NAME !== `"${TARGET}"`) continue;
      Object.assign(settings, {
        INFOPLIST_FILE: `${TARGET}/Info.plist`,
        CODE_SIGN_ENTITLEMENTS: `${TARGET}/${TARGET}.entitlements`,
        CODE_SIGN_STYLE: "Automatic",
        IPHONEOS_DEPLOYMENT_TARGET: DEPLOYMENT_TARGET,
        SWIFT_VERSION: "5.0",
        TARGETED_DEVICE_FAMILY: '"1,2"',
        MARKETING_VERSION: "1.0",
        CURRENT_PROJECT_VERSION: "1",
        GENERATE_INFOPLIST_FILE: "NO",
        ...(appSettings?.DEVELOPMENT_TEAM && { DEVELOPMENT_TEAM: appSettings.DEVELOPMENT_TEAM }),
      });
    }
    return mod;
  });
}

module.exports = function withLiveActivity(config) {
  return withExtensionTarget(withExtensionFiles(withLiveActivitySupport(config)));
};
