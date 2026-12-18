import { createHash } from "node:crypto";

import { z } from "zod";

import type { InstalledAppProbe } from "./dev-mobile-targets.ts";

// Pure configuration, argument parsing, service resolution, DEVELOPER_DIR selection, and rebuild
// policies for `pnpm dev:mobile`. Kept I/O-free so every decision is covered by unit tests.

export const MOBILE_BUNDLE_ID = "sh.sigo.app";
export const DEFAULT_METRO_PORT = 8081;

export type TargetFilter = "auto" | "physical" | "simulator" | "android";

export type ServiceSelection =
  | { kind: "default" }
  | { kind: "none" }
  | { kind: "explicit"; origin: string };

export interface DevMobileArguments {
  filter: TargetFilter;
  device?: string;
  service: ServiceSelection;
  port?: number;
  rebuild: boolean;
  clear: boolean;
  metro: boolean;
  detach: boolean;
  help: boolean;
}

export const DEV_MOBILE_USAGE = `Usage: pnpm dev:mobile [--physical | --simulator | --android] [--device <id>]
                       [--service <origin | none>] [--port <port>]
                       [--rebuild] [--clear] [--no-metro] [--detach]

  --physical          Target a connected physical phone (iOS or Android)
  --simulator         Target an iOS simulator (prefers an already booted simulator)
  --android           Target a connected Android device or emulator
  --device <id>       Target an explicit UDID, CoreDevice ID, Android serial, or exact device name
  --service <origin>  Service origin for Metro (defaults to apps/mobile/eas.json production service;
                      pass "none" to leave EXPO_PUBLIC_SIGO_SERVICE_ORIGIN unset for self-host tests)
  --port <port>       Metro port (default: 8081 when free or owned by this checkout, else next free port)
  --rebuild           Force native build and install even when the native fingerprint matches
  --clear             Start Metro with --clear
  --no-metro          Reuse an already-running Metro without starting one
  --detach            Leave Metro running in the background and exit once the app is launched
  --help              Show this help message`;

export class DevMobileUsageError extends Error {}

function parsePort(raw: string | undefined): number {
  if (!raw || !/^\d+$/.test(raw)) {
    throw new DevMobileUsageError(`--port requires an integer port number, received: ${raw ?? ""}`);
  }
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new DevMobileUsageError(`--port must be between 1024 and 65535, received: ${raw}`);
  }
  return port;
}

/** Normalize and validate an explicit service origin for mobile development. */
export function normalizeServiceOrigin(raw: string): string {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new DevMobileUsageError(`Invalid --service URL: ${raw}`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new DevMobileUsageError(`--service must use https:// or http://, received: ${raw}`);
  }
  if (parsed.pathname !== "/" || parsed.search !== "" || parsed.hash !== "") {
    throw new DevMobileUsageError(`--service must be an origin without path or query: ${raw}`);
  }
  return parsed.origin;
}

export function parseDevMobileArguments(argv: readonly string[]): DevMobileArguments {
  let filter: TargetFilter = "auto";
  let filterChosen = false;
  let device: string | undefined;
  let service: ServiceSelection = { kind: "default" };
  let port: number | undefined;
  let rebuild = false;
  let clear = false;
  let metro = true;
  let detach = false;
  let help = false;

  const chooseFilter = (next: Exclude<TargetFilter, "auto">) => {
    if (filterChosen) {
      throw new DevMobileUsageError(
        "Only one of --physical, --simulator, or --android may be specified.",
      );
    }
    filterChosen = true;
    filter = next;
  };

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--") continue;
    if (arg === "--help" || arg === "-h") help = true;
    else if (arg === "--physical") chooseFilter("physical");
    else if (arg === "--simulator") chooseFilter("simulator");
    else if (arg === "--android") chooseFilter("android");
    else if (arg === "--rebuild") rebuild = true;
    else if (arg === "--clear") clear = true;
    else if (arg === "--no-metro") metro = false;
    else if (arg === "--detach") detach = true;
    else if (arg === "--device" || arg?.startsWith("--device=")) {
      const value = arg === "--device" ? argv[++index] : arg.slice("--device=".length);
      if (!value?.trim()) throw new DevMobileUsageError("--device requires a non-empty value.");
      device = value.trim();
    } else if (arg === "--service" || arg?.startsWith("--service=")) {
      const value = arg === "--service" ? argv[++index] : arg.slice("--service=".length);
      if (!value?.trim()) throw new DevMobileUsageError("--service requires an origin or 'none'.");
      service =
        value.trim().toLowerCase() === "none"
          ? { kind: "none" }
          : { kind: "explicit", origin: normalizeServiceOrigin(value) };
    } else if (arg === "--port" || arg?.startsWith("--port=")) {
      const value = arg === "--port" ? argv[++index] : arg.slice("--port=".length);
      port = parsePort(value);
    } else {
      throw new DevMobileUsageError(`Unknown argument: ${arg}`);
    }
  }

  return {
    filter,
    ...(device !== undefined && { device }),
    service,
    ...(port !== undefined && { port }),
    rebuild,
    clear,
    metro,
    detach,
    help,
  };
}

const easJsonSchema = z.object({
  build: z
    .object({
      production: z
        .object({
          env: z
            .object({
              EXPO_PUBLIC_SIGO_SERVICE_ORIGIN: z.string().optional(),
              EXPO_PUBLIC_EAS_PROJECT_ID: z.string().optional(),
            })
            .optional(),
        })
        .optional(),
    })
    .optional(),
});

export interface OfficialMobileEnv {
  serviceOrigin?: string;
  easProjectId?: string;
}

/** Extract public official service defaults from apps/mobile/eas.json. */
export function readOfficialMobileEnv(rawJson: string): OfficialMobileEnv {
  const parsed = easJsonSchema.safeParse(JSON.parse(rawJson));
  if (!parsed.success) {
    throw new Error("Unable to parse apps/mobile/eas.json build.production.env.");
  }
  const env = parsed.data.build?.production?.env;
  const serviceOrigin = env?.EXPO_PUBLIC_SIGO_SERVICE_ORIGIN?.trim();
  const easProjectId = env?.EXPO_PUBLIC_EAS_PROJECT_ID?.trim();
  return {
    ...(serviceOrigin ? { serviceOrigin: normalizeServiceOrigin(serviceOrigin) } : {}),
    ...(easProjectId ? { easProjectId } : {}),
  };
}

export interface ResolvedMobileServiceEnv {
  serviceOrigin?: string;
  easProjectId?: string;
}

/** Resolve Metro service environment: explicit --service > caller env > eas.json official defaults. */
export function resolveMobileServiceEnv(options: {
  service: ServiceSelection;
  env: NodeJS.ProcessEnv;
  official: OfficialMobileEnv;
}): ResolvedMobileServiceEnv {
  const easProjectId =
    options.env["EXPO_PUBLIC_EAS_PROJECT_ID"]?.trim() || options.official.easProjectId;
  if (options.service.kind === "none") {
    return easProjectId ? { easProjectId } : {};
  }
  if (options.service.kind === "explicit") {
    return {
      serviceOrigin: options.service.origin,
      ...(easProjectId ? { easProjectId } : {}),
    };
  }
  const inherited = options.env["EXPO_PUBLIC_SIGO_SERVICE_ORIGIN"];
  if (inherited !== undefined) {
    const trimmed = inherited.trim();
    return {
      ...(trimmed ? { serviceOrigin: normalizeServiceOrigin(trimmed) } : {}),
      ...(easProjectId ? { easProjectId } : {}),
    };
  }
  return {
    ...(options.official.serviceOrigin ? { serviceOrigin: options.official.serviceOrigin } : {}),
    ...(easProjectId ? { easProjectId } : {}),
  };
}

/**
 * Resolve DEVELOPER_DIR when xcode-select points at Command Line Tools instead of a full Xcode app.
 * Returns undefined when DEVELOPER_DIR is already set or xcode-select already points at Xcode.
 */
export function resolveDeveloperDir(options: {
  env: NodeJS.ProcessEnv;
  selectedXcodePath: string;
  xcodeApps: readonly string[];
}): string | undefined {
  if (options.env["DEVELOPER_DIR"]) return undefined;
  if (options.selectedXcodePath && !options.selectedXcodePath.includes("CommandLineTools")) {
    return undefined;
  }
  const newest = [...options.xcodeApps]
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
    .at(-1);
  if (!newest) {
    throw new Error(
      "xcode-select points at Command Line Tools and no /Applications/Xcode*.app was found.",
    );
  }
  return `${newest}/Contents/Developer`;
}

export const installedAppRecordSchema = z.object({
  fingerprint: z.string(),
  bundleVersion: z.string().optional(),
  serviceOrigin: z.string().optional(),
  installedAt: z.string(),
});

export type InstalledAppRecord = z.infer<typeof installedAppRecordSchema>;

export const metroInstanceRecordSchema = z.object({
  pid: z.number().int().positive(),
  port: z.number().int().positive(),
  mobileDir: z.string(),
  hostMode: z.enum(["lan", "localhost"]),
  serviceOrigin: z.string().optional(),
  startedAt: z.string(),
});

export type MetroInstanceRecord = z.infer<typeof metroInstanceRecordSchema>;

/** Whether the generated Xcode project already pins a development team. */
export function hasDevelopmentTeam(pbxproj: string): boolean {
  return /DEVELOPMENT_TEAM = "?[A-Z0-9]+"?;/.test(pbxproj);
}

/**
 * xcodebuild arguments for a signed physical-iPhone debug build. `expo run:ios` omits the
 * provisioning flags once the project pins a team, so a capability added in app.json would keep
 * failing against the stale cached profile.
 */
export function physicalIosBuildArguments(options: {
  deviceId: string;
  derivedDataPath: string;
}): string[] {
  return [
    "-workspace",
    "Sigo.xcworkspace",
    "-scheme",
    "Sigo",
    "-configuration",
    "Debug",
    "-destination",
    `id=${options.deviceId}`,
    "-derivedDataPath",
    options.derivedDataPath,
    "-allowProvisioningUpdates",
    "-allowProvisioningDeviceRegistration",
    "-quiet",
    "COCOAPODS_PARALLEL_CODE_SIGN=true",
    "COMPILER_INDEX_STORE_ENABLE=NO",
    "build",
  ];
}

/** Deterministic native fingerprint over manifests and local native Expo modules. */
export function computeNativeFingerprint(
  entries: readonly { path: string; content: string }[],
): string {
  const hash = createHash("sha256");
  const sorted = [...entries].sort((a, b) => a.path.localeCompare(b.path));
  for (const entry of sorted) {
    hash.update(entry.path);
    hash.update("\0");
    hash.update(entry.content);
    hash.update("\0");
  }
  return hash.digest("hex").slice(0, 24);
}

/** Decide whether to rebuild and reinstall the native app or reuse the existing debug build. */
export function shouldRebuildNative(options: {
  forceRebuild: boolean;
  installedApp: InstalledAppProbe;
  expectedFingerprint: string;
  lastRecord?: InstalledAppRecord;
  isPhysicalIos: boolean;
}): { rebuild: boolean; reason: string } {
  if (options.forceRebuild) return { rebuild: true, reason: "--rebuild requested" };
  if (!options.installedApp.installed) {
    return { rebuild: true, reason: `${MOBILE_BUNDLE_ID} is not installed on target` };
  }
  if (options.isPhysicalIos && options.installedApp.builtByDeveloper === false) {
    return { rebuild: true, reason: "installed app is not a developer debug build" };
  }
  if (!options.lastRecord) {
    return {
      rebuild: true,
      reason: "no recorded debug build fingerprint for this checkout and device",
    };
  }
  if (options.lastRecord.fingerprint !== options.expectedFingerprint) {
    return { rebuild: true, reason: "native dependencies or modules changed since last install" };
  }
  if (
    options.installedApp.bundleVersion &&
    options.lastRecord.bundleVersion &&
    options.installedApp.bundleVersion !== options.lastRecord.bundleVersion
  ) {
    return {
      rebuild: true,
      reason: `installed bundleVersion (${options.installedApp.bundleVersion}) differs from recorded debug build (${options.lastRecord.bundleVersion})`,
    };
  }
  return { rebuild: false, reason: "matching debug build already installed" };
}

/** Clear Metro transform cache when forced or when the configured service origin changed. */
export function shouldClearMetroCache(options: {
  forceClear: boolean;
  currentServiceOrigin?: string;
  lastServiceOrigin?: string;
  hasLastRecord: boolean;
}): boolean {
  if (options.forceClear) return true;
  if (!options.hasLastRecord) return false;
  return (options.currentServiceOrigin ?? "") !== (options.lastServiceOrigin ?? "");
}
