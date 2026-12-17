import { describe, expect, it } from "vitest";

import {
  computeNativeFingerprint,
  DevMobileUsageError,
  hasDevelopmentTeam,
  parseDevMobileArguments,
  physicalIosBuildArguments,
  readOfficialMobileEnv,
  resolveDeveloperDir,
  resolveMobileServiceEnv,
  shouldClearMetroCache,
  shouldRebuildNative,
} from "./dev-mobile-config.ts";
import {
  parseAdbDevices,
  parseDevicectlDevices,
  parseDevicectlInstalledApp,
  parseSimctlDevices,
  selectMobileTarget,
  type MobileTarget,
} from "./dev-mobile-targets.ts";

describe("parseDevMobileArguments", () => {
  it("uses sensible defaults with no flags", () => {
    expect(parseDevMobileArguments([])).toEqual({
      filter: "auto",
      service: { kind: "default" },
      rebuild: false,
      clear: false,
      metro: true,
      detach: false,
      help: false,
    });
  });

  it("parses physical, device, service, port, and lifecycle flags", () => {
    expect(
      parseDevMobileArguments([
        "--",
        "--physical",
        "--device",
        "00008140-00091C643E6B001C",
        "--service=http://127.0.0.1:8787/",
        "--port",
        "8085",
        "--rebuild",
        "--clear",
        "--detach",
      ]),
    ).toEqual({
      filter: "physical",
      device: "00008140-00091C643E6B001C",
      service: { kind: "explicit", origin: "http://127.0.0.1:8787" },
      port: 8085,
      rebuild: true,
      clear: true,
      metro: true,
      detach: true,
      help: false,
    });
  });

  it("accepts --service none and --no-metro", () => {
    expect(parseDevMobileArguments(["--service", "none", "--no-metro"])).toMatchObject({
      service: { kind: "none" },
      metro: false,
    });
  });

  it("rejects mutually exclusive platform filters and invalid values", () => {
    expect(() => parseDevMobileArguments(["--physical", "--simulator"])).toThrow(
      DevMobileUsageError,
    );
    expect(() => parseDevMobileArguments(["--port", "80"])).toThrow(DevMobileUsageError);
    expect(() => parseDevMobileArguments(["--service", "https://api.sigo.sh/v1"])).toThrow(
      DevMobileUsageError,
    );
    expect(() => parseDevMobileArguments(["--unknown"])).toThrow(DevMobileUsageError);
  });
});

describe("service and Xcode environment resolution", () => {
  const official = readOfficialMobileEnv(
    JSON.stringify({
      build: {
        production: {
          env: {
            EXPO_PUBLIC_SIGO_SERVICE_ORIGIN: "https://api.sigo.sh",
            EXPO_PUBLIC_EAS_PROJECT_ID: "95eecd9b-f145-4d9c-b039-128711383f75",
          },
        },
      },
    }),
  );

  it("defaults to official eas.json production service when env is unset", () => {
    expect(
      resolveMobileServiceEnv({
        service: { kind: "default" },
        env: {},
        official,
      }),
    ).toEqual({
      serviceOrigin: "https://api.sigo.sh",
      easProjectId: "95eecd9b-f145-4d9c-b039-128711383f75",
    });
  });

  it("respects explicit --service, --service none, and caller empty env", () => {
    expect(
      resolveMobileServiceEnv({
        service: { kind: "explicit", origin: "http://127.0.0.1:8787" },
        env: { EXPO_PUBLIC_SIGO_SERVICE_ORIGIN: "https://ignored.example" },
        official,
      }).serviceOrigin,
    ).toBe("http://127.0.0.1:8787");

    expect(
      resolveMobileServiceEnv({
        service: { kind: "none" },
        env: { EXPO_PUBLIC_SIGO_SERVICE_ORIGIN: "https://api.sigo.sh" },
        official,
      }).serviceOrigin,
    ).toBeUndefined();

    expect(
      resolveMobileServiceEnv({
        service: { kind: "default" },
        env: { EXPO_PUBLIC_SIGO_SERVICE_ORIGIN: "" },
        official,
      }).serviceOrigin,
    ).toBeUndefined();
  });

  it("selects newest Xcode when xcode-select points at CommandLineTools", () => {
    expect(
      resolveDeveloperDir({
        env: {},
        selectedXcodePath: "/Library/Developer/CommandLineTools",
        xcodeApps: ["/Applications/Xcode-26.2.app", "/Applications/Xcode-27.1.0.app"],
      }),
    ).toBe("/Applications/Xcode-27.1.0.app/Contents/Developer");

    expect(
      resolveDeveloperDir({
        env: { DEVELOPER_DIR: "/Applications/Xcode.app/Contents/Developer" },
        selectedXcodePath: "/Library/Developer/CommandLineTools",
        xcodeApps: [],
      }),
    ).toBeUndefined();

    expect(
      resolveDeveloperDir({
        env: {},
        selectedXcodePath: "/Applications/Xcode-27.1.0.app/Contents/Developer",
        xcodeApps: [],
      }),
    ).toBeUndefined();

    expect(() =>
      resolveDeveloperDir({
        env: {},
        selectedXcodePath: "/Library/Developer/CommandLineTools",
        xcodeApps: [],
      }),
    ).toThrow(/Command Line Tools/);
  });
});

describe("device discovery parsers and selection", () => {
  it("parses Xcode 27 devicectl JSON, simctl JSON, and adb output", () => {
    const physical = parseDevicectlDevices(
      JSON.stringify({
        result: {
          devices: [
            {
              identifier: "2FBE08F6-ABBE-5030-83AF-F23116E123F4",
              properties: {
                connection: { pairingState: "paired", transportType: "wired" },
                hardware: {
                  reality: "physical",
                  platform: "iOS",
                  marketingName: "iPhone 16",
                  udid: "00008140-00091C643E6B001C",
                },
                software: { osVersionNumber: { stringValue: "27.3" } },
                state: { name: "iPhone", developerModeStatus: { enabled: { mode: 1 } } },
              },
            },
            {
              identifier: "SIM-IGNORED",
              properties: {
                hardware: { reality: "simulated", platform: "iOS" },
              },
            },
          ],
        },
      }),
    );

    expect(physical).toEqual([
      {
        platform: "ios",
        kind: "physical",
        id: "00008140-00091C643E6B001C",
        coreDeviceId: "2FBE08F6-ABBE-5030-83AF-F23116E123F4",
        name: "iPhone",
        model: "iPhone 16",
        osVersion: "27.3",
        paired: true,
        transportType: "wired",
        developerModeEnabled: true,
      },
    ]);

    const sims = parseSimctlDevices(
      JSON.stringify({
        devices: {
          "com.apple.CoreSimulator.SimRuntime.iOS-27-1": [
            { udid: "SIM-1", name: "iPhone 18 Pro", state: "Shutdown", isAvailable: true },
            { udid: "SIM-2", name: "iPhone Duo", state: "Booted", isAvailable: true },
          ],
        },
      }),
    );
    expect(sims).toHaveLength(2);

    const android = parseAdbDevices(
      [
        "List of devices attached",
        "emulator-5554          device product:sdk_gphone64_arm64 model:Pixel_9 transport_id:1",
        "R5CX123456A            unauthorized transport_id:2",
      ].join("\n"),
    );
    expect(android).toEqual([
      {
        platform: "android",
        kind: "emulator",
        id: "emulator-5554",
        name: "Pixel 9",
        state: "device",
      },
      {
        platform: "android",
        kind: "physical",
        id: "R5CX123456A",
        name: "R5CX123456A",
        state: "unauthorized",
      },
    ]);
  });

  it("parses installed app probe from devicectl", () => {
    expect(
      parseDevicectlInstalledApp(
        JSON.stringify({
          result: {
            apps: [{ bundleIdentifier: "sh.sigo.app", builtByDeveloper: true, bundleVersion: "1" }],
          },
        }),
      ),
    ).toEqual({ installed: true, builtByDeveloper: true, bundleVersion: "1" });
    expect(parseDevicectlInstalledApp(JSON.stringify({ result: { apps: [] } }))).toEqual({
      installed: false,
    });
  });

  it("selects targets deterministically across auto, physical, simulator, and explicit modes", () => {
    const targets: MobileTarget[] = [
      {
        platform: "ios",
        kind: "physical",
        id: "00008140-00091C643E6B001C",
        coreDeviceId: "2FBE08F6-ABBE-5030-83AF-F23116E123F4",
        name: "iPhone",
        model: "iPhone 16",
        paired: true,
      },
      {
        platform: "ios",
        kind: "simulator",
        id: "SIM-1",
        name: "iPhone 18 Pro",
        state: "Shutdown",
        runtime: "com.apple.CoreSimulator.SimRuntime.iOS-27-1",
      },
      {
        platform: "ios",
        kind: "simulator",
        id: "SIM-2",
        name: "iPhone Duo",
        state: "Booted",
        runtime: "com.apple.CoreSimulator.SimRuntime.iOS-27-1",
      },
    ];

    expect(selectMobileTarget(targets, { filter: "auto" }).id).toBe("SIM-2");
    expect(selectMobileTarget(targets, { filter: "physical" }).id).toBe(
      "00008140-00091C643E6B001C",
    );
    expect(
      selectMobileTarget(targets, {
        filter: "auto",
        device: "2FBE08F6-ABBE-5030-83AF-F23116E123F4",
      }).id,
    ).toBe("00008140-00091C643E6B001C");
    expect(() => selectMobileTarget(targets, { filter: "android" })).toThrow(DevMobileUsageError);
  });
});

describe("physical iPhone signing", () => {
  it("allows provisioning updates so new capabilities refresh the cached profile", () => {
    const args = physicalIosBuildArguments({ deviceId: "udid-1", derivedDataPath: "/tmp/dd" });
    expect(args).toContain("-allowProvisioningUpdates");
    expect(args).toContain("-allowProvisioningDeviceRegistration");
    expect(args).toContain("id=udid-1");
  });

  it("detects whether the generated project pins a development team", () => {
    expect(hasDevelopmentTeam("DEVELOPMENT_TEAM = ABCDE12345;")).toBe(true);
    expect(hasDevelopmentTeam('DEVELOPMENT_TEAM = "";')).toBe(false);
    expect(hasDevelopmentTeam("CODE_SIGN_STYLE = Automatic;")).toBe(false);
  });
});

describe("native rebuild and Metro cache decisions", () => {
  it("computes stable order-independent fingerprints", () => {
    const a = computeNativeFingerprint([
      { path: "package.json", content: "{}" },
      { path: "app.json", content: '{"name":"Sigo"}' },
    ]);
    const b = computeNativeFingerprint([
      { path: "app.json", content: '{"name":"Sigo"}' },
      { path: "package.json", content: "{}" },
    ]);
    expect(a).toBe(b);
  });

  it("reuses only when installed debug build matches fingerprint and bundleVersion", () => {
    const record = {
      fingerprint: "abc123",
      bundleVersion: "1",
      serviceOrigin: "https://api.sigo.sh",
      installedAt: "2026-12-13T14:00:00Z",
    };

    expect(
      shouldRebuildNative({
        forceRebuild: false,
        installedApp: { installed: true, builtByDeveloper: true, bundleVersion: "1" },
        expectedFingerprint: "abc123",
        lastRecord: record,
        isPhysicalIos: true,
      }).rebuild,
    ).toBe(false);

    expect(
      shouldRebuildNative({
        forceRebuild: false,
        installedApp: { installed: true, builtByDeveloper: true, bundleVersion: "16" },
        expectedFingerprint: "abc123",
        lastRecord: record,
        isPhysicalIos: true,
      }).rebuild,
    ).toBe(true);

    expect(
      shouldRebuildNative({
        forceRebuild: false,
        installedApp: { installed: true, builtByDeveloper: false, bundleVersion: "1" },
        expectedFingerprint: "abc123",
        lastRecord: record,
        isPhysicalIos: true,
      }).rebuild,
    ).toBe(true);

    expect(
      shouldRebuildNative({
        forceRebuild: false,
        installedApp: { installed: true, builtByDeveloper: true, bundleVersion: "1" },
        expectedFingerprint: "def456",
        lastRecord: record,
        isPhysicalIos: true,
      }).rebuild,
    ).toBe(true);
  });

  it("clears Metro cache when service origin changes or --clear is requested", () => {
    expect(
      shouldClearMetroCache({
        forceClear: false,
        currentServiceOrigin: "https://api.sigo.sh",
        hasLastRecord: true,
      }),
    ).toBe(true);

    expect(
      shouldClearMetroCache({
        forceClear: false,
        currentServiceOrigin: "https://api.sigo.sh",
        lastServiceOrigin: "https://api.sigo.sh",
        hasLastRecord: true,
      }),
    ).toBe(false);

    expect(
      shouldClearMetroCache({
        forceClear: true,
        currentServiceOrigin: "https://api.sigo.sh",
        lastServiceOrigin: "https://api.sigo.sh",
        hasLastRecord: true,
      }),
    ).toBe(true);
  });
});
