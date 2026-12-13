import { z } from "zod";

import { DevMobileUsageError, MOBILE_BUNDLE_ID, type TargetFilter } from "./dev-mobile-config.ts";

// Pure parsers and selection logic for iOS physical devices, iOS simulators, and Android targets.

export type MobileTarget =
  | {
      platform: "ios";
      kind: "physical";
      id: string;
      coreDeviceId: string;
      name: string;
      model: string;
      osVersion?: string;
      paired: boolean;
      transportType?: string;
      developerModeEnabled?: boolean;
    }
  | {
      platform: "ios";
      kind: "simulator";
      id: string;
      name: string;
      state: string;
      runtime: string;
    }
  | {
      platform: "android";
      kind: "physical" | "emulator";
      id: string;
      name: string;
      state: string;
    };

export interface InstalledAppProbe {
  installed: boolean;
  builtByDeveloper?: boolean;
  bundleVersion?: string;
}

const devicectlDeviceSchema = z.object({
  identifier: z.string(),
  connectionProperties: z
    .object({
      pairingState: z.string().optional(),
      transportType: z.string().optional(),
    })
    .optional(),
  deviceProperties: z
    .object({
      name: z.string().optional(),
      osVersionNumber: z.string().optional(),
      developerModeStatus: z.string().optional(),
    })
    .optional(),
  hardwareProperties: z
    .object({
      reality: z.string().optional(),
      platform: z.string().optional(),
      marketingName: z.string().optional(),
      productType: z.string().optional(),
      udid: z.string().optional(),
    })
    .optional(),
  properties: z
    .object({
      connection: z
        .object({
          pairingState: z.string().optional(),
          transportType: z.string().optional(),
        })
        .optional(),
      hardware: z
        .object({
          reality: z.string().optional(),
          platform: z.string().optional(),
          marketingName: z.string().optional(),
          productType: z.string().optional(),
          udid: z.string().optional(),
        })
        .optional(),
      software: z
        .object({
          osVersionNumber: z
            .union([z.string(), z.object({ stringValue: z.string().optional() })])
            .optional(),
        })
        .optional(),
      state: z
        .object({
          name: z.string().optional(),
          developerModeStatus: z.unknown().optional(),
        })
        .optional(),
    })
    .optional(),
});

const devicectlListSchema = z.object({
  result: z.object({
    devices: z.array(devicectlDeviceSchema),
  }),
});

function parseDeveloperMode(raw: unknown): boolean | undefined {
  if (typeof raw === "string") return raw.toLowerCase() === "enabled";
  if (raw && typeof raw === "object" && "enabled" in raw) return true;
  if (raw && typeof raw === "object" && "disabled" in raw) return false;
  return undefined;
}

/** Parse physical iOS devices from `xcrun devicectl list devices --json-output -`. */
export function parseDevicectlDevices(rawJson: string): MobileTarget[] {
  const parsed = devicectlListSchema.safeParse(JSON.parse(rawJson));
  if (!parsed.success) return [];
  const targets: MobileTarget[] = [];
  for (const device of parsed.data.result.devices) {
    const hw = device.properties?.hardware ?? device.hardwareProperties;
    if (hw?.reality !== "physical" || hw.platform !== "iOS") continue;
    const udid = hw.udid ?? device.identifier;
    const conn = device.properties?.connection ?? device.connectionProperties;
    const name = device.properties?.state?.name ?? device.deviceProperties?.name ?? udid;
    const model = hw.marketingName ?? hw.productType ?? "iPhone";
    const osRaw =
      device.properties?.software?.osVersionNumber ?? device.deviceProperties?.osVersionNumber;
    const osVersion = typeof osRaw === "string" ? osRaw : osRaw?.stringValue;
    const developerModeEnabled =
      parseDeveloperMode(device.properties?.state?.developerModeStatus) ??
      parseDeveloperMode(device.deviceProperties?.developerModeStatus);
    targets.push({
      platform: "ios",
      kind: "physical",
      id: udid,
      coreDeviceId: device.identifier,
      name,
      model,
      ...(osVersion ? { osVersion } : {}),
      paired: conn?.pairingState === "paired",
      ...(conn?.transportType ? { transportType: conn.transportType } : {}),
      ...(developerModeEnabled !== undefined ? { developerModeEnabled } : {}),
    });
  }
  return targets;
}

const simctlListSchema = z.object({
  devices: z.record(
    z.string(),
    z.array(
      z.object({
        udid: z.string(),
        name: z.string(),
        state: z.string(),
        isAvailable: z.boolean().optional(),
      }),
    ),
  ),
});

/** Parse available iOS simulators from `xcrun simctl list devices available -j`. */
export function parseSimctlDevices(rawJson: string): MobileTarget[] {
  const parsed = simctlListSchema.safeParse(JSON.parse(rawJson));
  if (!parsed.success) return [];
  const targets: MobileTarget[] = [];
  for (const [runtime, devices] of Object.entries(parsed.data.devices)) {
    if (!runtime.includes(".iOS-")) continue;
    for (const device of devices) {
      if (device.isAvailable === false) continue;
      targets.push({
        platform: "ios",
        kind: "simulator",
        id: device.udid,
        name: device.name,
        state: device.state,
        runtime,
      });
    }
  }
  return targets;
}

/** Parse connected Android devices and emulators from `adb devices -l`. */
export function parseAdbDevices(stdout: string): MobileTarget[] {
  const targets: MobileTarget[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("List of devices") || line.startsWith("*")) continue;
    const parts = line.split(/\s+/);
    const serial = parts[0];
    const state = parts[1];
    if (!serial || !state) continue;
    const modelPart = parts.find((part) => part.startsWith("model:"));
    const name = modelPart ? modelPart.slice("model:".length).replaceAll("_", " ") : serial;
    targets.push({
      platform: "android",
      kind: serial.startsWith("emulator-") ? "emulator" : "physical",
      id: serial,
      name,
      state,
    });
  }
  return targets;
}

const devicectlAppsSchema = z.object({
  result: z.object({
    apps: z.array(
      z.object({
        bundleIdentifier: z.string(),
        builtByDeveloper: z.boolean().optional(),
        bundleVersion: z.string().optional(),
      }),
    ),
  }),
});

/** Parse `xcrun devicectl device info apps --bundle-id sh.sigo.app --json-output -`. */
export function parseDevicectlInstalledApp(rawJson: string): InstalledAppProbe {
  const parsed = devicectlAppsSchema.safeParse(JSON.parse(rawJson));
  if (!parsed.success) return { installed: false };
  const app = parsed.data.result.apps.find((item) => item.bundleIdentifier === MOBILE_BUNDLE_ID);
  if (!app) return { installed: false };
  return {
    installed: true,
    ...(app.builtByDeveloper !== undefined && { builtByDeveloper: app.builtByDeveloper }),
    ...(app.bundleVersion !== undefined && { bundleVersion: app.bundleVersion }),
  };
}

/** Human-readable description of a target device for logs and error messages. */
export function formatTargetSummary(target: MobileTarget): string {
  if (target.platform === "ios" && target.kind === "physical") {
    return `${target.name} (${target.model}, physical iOS, ${target.id})`;
  }
  if (target.platform === "ios") {
    return `${target.name} (iOS simulator, ${target.state}, ${target.id})`;
  }
  return `${target.name} (Android ${target.kind}, ${target.state}, ${target.id})`;
}

function isUsablePhysical(target: MobileTarget): boolean {
  if (target.kind !== "physical") return false;
  if (target.platform === "ios") return target.paired;
  return target.state === "device";
}

function matchExplicitDevice(targets: readonly MobileTarget[], device: string): MobileTarget {
  const needle = device.toLowerCase();
  const matches = targets.filter((target) => {
    if (target.id.toLowerCase() === needle) return true;
    if (target.platform === "ios" && target.kind === "physical") {
      if (target.coreDeviceId.toLowerCase() === needle) return true;
    }
    return target.name.toLowerCase() === needle;
  });
  if (matches.length === 1 && matches[0]) return matches[0];
  if (matches.length > 1) {
    const list = matches.map(formatTargetSummary).join("\n  ");
    throw new DevMobileUsageError(
      `Multiple devices match "${device}". Pass a unique UDID or serial:\n  ${list}`,
    );
  }
  const list = targets.map(formatTargetSummary).join("\n  ") || "(none found)";
  throw new DevMobileUsageError(`No device matches "${device}". Available devices:\n  ${list}`);
}

/** Deterministically choose a target device or throw an actionable error listing candidates. */
export function selectMobileTarget(
  targets: readonly MobileTarget[],
  options: { filter: TargetFilter; device?: string },
): MobileTarget {
  if (options.device) return matchExplicitDevice(targets, options.device);

  if (options.filter === "physical") {
    const physical = targets.filter(isUsablePhysical);
    if (physical.length === 1 && physical[0]) return physical[0];
    if (physical.length === 0) {
      throw new DevMobileUsageError(
        "No paired/connected physical phone found. Unlock and connect via USB, then retry.",
      );
    }
    const list = physical.map(formatTargetSummary).join("\n  ");
    throw new DevMobileUsageError(
      `Multiple physical phones found. Select one with --device <id>:\n  ${list}`,
    );
  }

  if (options.filter === "android") {
    const android = targets.filter((t) => t.platform === "android" && t.state === "device");
    const chosen = android.find((t) => t.kind === "physical") ?? android[0];
    if (chosen) return chosen;
    throw new DevMobileUsageError(
      "No online Android device or emulator found (adb devices reported none in 'device' state).",
    );
  }

  const simulators = targets.filter(
    (t): t is Extract<MobileTarget, { platform: "ios"; kind: "simulator" }> =>
      t.platform === "ios" && t.kind === "simulator",
  );
  const bootedSimulator = simulators.find((t) => t.state === "Booted");
  if (options.filter === "simulator") {
    const chosen =
      bootedSimulator ?? simulators.find((t) => t.name.startsWith("iPhone")) ?? simulators[0];
    if (chosen) return chosen;
    throw new DevMobileUsageError("No available iOS simulator found.");
  }

  const autoChoice =
    bootedSimulator ??
    simulators.find((t) => t.name.startsWith("iPhone")) ??
    simulators[0] ??
    targets.find((t) => t.platform === "android" && t.state === "device") ??
    targets.find(isUsablePhysical);
  if (autoChoice) return autoChoice;
  throw new DevMobileUsageError("No iOS simulator, Android device, or physical phone found.");
}
