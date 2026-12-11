// Custom Sigo config plugin: adds the iOS Notification Service Extension (SigoNotificationService)
// so lock-screen notifications are decrypted before display. Main app and extension share the
// "group.sh.sigo.app" App Group as a Keychain access group where push keys are stored; main app also
// enables time-sensitive notifications. Does not duplicate the target on repeated prebuild.
const fs = require("node:fs");
const path = require("node:path");

const {
  withDangerousMod,
  withEntitlementsPlist,
  withXcodeProject,
} = require("expo/config-plugins");

const TARGET = "SigoNotificationService";
const APP_GROUP = "group.sh.sigo.app";
const SOURCE = path.join(__dirname, "notification-service");
const GROUP_FILES = ["NotificationService.swift", `${TARGET}.entitlements`];
const FILES = [...GROUP_FILES, "Info.plist"];

function withAppEntitlements(config) {
  return withEntitlementsPlist(config, (mod) => {
    const groups = new Set(mod.modResults["com.apple.security.application-groups"] ?? []);
    groups.add(APP_GROUP);
    mod.modResults["com.apple.security.application-groups"] = [...groups];
    mod.modResults["com.apple.developer.usernotifications.time-sensitive"] = true;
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
    const bundleId = `${config.ios.bundleIdentifier}.NotificationService`;
    // INFOPLIST_FILE already locates the plist. The group helper deduplicates paths across targets.
    const group = project.addPbxGroup(GROUP_FILES, TARGET, TARGET);
    project.addToPbxGroup(group.uuid, project.getFirstProject().firstProject.mainGroup);
    const target = project.addTarget(TARGET, "app_extension", TARGET, bundleId);
    project.addBuildPhase(
      ["NotificationService.swift"],
      "PBXSourcesBuildPhase",
      "Sources",
      target.uuid,
    );
    project.addBuildPhase([], "PBXResourcesBuildPhase", "Resources", target.uuid);
    project.addBuildPhase([], "PBXFrameworksBuildPhase", "Frameworks", target.uuid);

    const configurations = project.pbxXCBuildConfigurationSection();
    // Inherit deployment target and signing team from the main app.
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
        IPHONEOS_DEPLOYMENT_TARGET: appSettings?.IPHONEOS_DEPLOYMENT_TARGET ?? "16.4",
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

module.exports = function withNotificationService(config) {
  return withExtensionTarget(withExtensionFiles(withAppEntitlements(config)));
};
