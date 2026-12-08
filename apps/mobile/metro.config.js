// Expo SDK 58's default Metro already recognizes pnpm monorepos (watchFolders / nodeModulesPaths / exports).
// Add NativeWind v4's Tailwind entry point here and alias Node's `crypto` to native quick-crypto:
// @hpke/core's fallback branch has `import("crypto")` (see docs/research/rn-relay-crypto.md).
const fs = require("node:fs");
const path = require("node:path");

const { getDefaultConfig } = require("expo/metro-config");
const { withNativeWind } = require("nativewind/metro");

const config = getDefaultConfig(__dirname);
const resolveRequest = config.resolver.resolveRequest;

// When a relative import includes an explicit extension (`./GlassBackdrop.tsx`), Metro matches the exact file instead of
// picking `.ios.tsx` / `.android.tsx` by platform. Check if a matching platform file exists first and resolve it if present,
// otherwise fall back to the original path so explicit extensions and platform dispatch coexist.
// Dispatch solely by file existence without swallowing resolution errors: if the platform file exists but fails to resolve, let it throw.
const RELATIVE_WITH_EXTENSION = /^(\.{1,2}\/.*)\.(tsx?|jsx?)$/;

function fileExists(context, filePath) {
  if (typeof context.fileSystemLookup === "function")
    return context.fileSystemLookup(filePath).exists;
  return fs.existsSync(filePath);
}

config.resolver.resolveRequest = (context, moduleName, platform) => {
  const resolve = resolveRequest ?? context.resolveRequest;
  const name = moduleName === "crypto" ? "react-native-quick-crypto" : moduleName;
  const match = platform ? RELATIVE_WITH_EXTENSION.exec(name) : null;
  if (match) {
    const platformName = `${match[1]}.${platform}.${match[2]}`;
    const platformPath = path.resolve(path.dirname(context.originModulePath), platformName);
    if (fileExists(context, platformPath)) return resolve(context, platformName, platform);
  }
  return resolve(context, name, platform);
};

module.exports = withNativeWind(config, { input: "./global.css" });
