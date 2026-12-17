import { beforeEach, describe, expect, it, vi } from "vitest";

import type { DevMobileOwnershipOptions } from "./dev-mobile-agent-device.ts";
import type { MobileTarget } from "./dev-mobile-targets.ts";

const mocks = vi.hoisted(() => ({
  withOwnership: vi.fn(),
  resolveIosToolEnv: vi.fn(),
  resolveAdbBinary: vi.fn(),
  discoverTargets: vi.fn(),
}));

vi.mock("./dev-mobile-agent-device.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./dev-mobile-agent-device.ts")>();
  return {
    ...actual,
    withDevMobileDeviceOwnership: mocks.withOwnership,
  };
});

vi.mock("./dev-mobile-native.ts", () => ({
  resolveIosToolEnv: mocks.resolveIosToolEnv,
  resolveAdbBinary: mocks.resolveAdbBinary,
  discoverTargets: mocks.discoverTargets,
  probeInstalledApp: vi.fn(() => ({ installed: true })),
  buildWorkspaceDependencies: vi.fn(async () => undefined),
  buildAndInstallNative: vi.fn(async () => undefined),
  launchPhysicalIosApp: vi.fn(async () => undefined),
  configureAndroidPortForward: vi.fn(async () => undefined),
}));

const IOS_SIMULATOR: MobileTarget = {
  platform: "ios",
  kind: "simulator",
  id: "SIM-ENV",
  name: "iPhone Env",
  state: "Booted",
  runtime: "com.apple.CoreSimulator.SimRuntime.iOS-27-1",
};

describe("runDevMobile ownership environment", () => {
  beforeEach(() => {
    mocks.withOwnership.mockReset();
    mocks.resolveIosToolEnv.mockReset();
    mocks.resolveAdbBinary.mockReset();
    mocks.discoverTargets.mockReset();
  });

  it("passes the resolved DEVELOPER_DIR tool environment into device ownership", async () => {
    const toolEnv = {
      PATH: "/usr/bin:/bin",
      DEVELOPER_DIR: "/Applications/Xcode-27.app/Contents/Developer",
      LANG: "en_US.UTF-8",
      LC_ALL: "en_US.UTF-8",
    };
    mocks.resolveIosToolEnv.mockReturnValue(toolEnv);
    mocks.resolveAdbBinary.mockReturnValue(undefined);
    mocks.discoverTargets.mockReturnValue([IOS_SIMULATOR]);
    mocks.withOwnership.mockImplementation(async () => ({
      result: {
        metro: { port: 8083, host: "localhost", hostMode: "localhost", reused: false },
        rebuildDecision: { rebuild: false, reason: "reuse" },
      },
      identity: {
        session: "sigo-dev-env-test",
        checkoutRealpath: "/checkout",
        checkoutHash: "12345678",
        platformToken: "ios",
        deviceHash: "abcdef",
        ownerLabel: "dev-mobile:12345678:sigo-dev-env-test",
      },
      lease: { session: "sigo-dev-env-test", claimed: false, reused: false },
    }));

    const { runDevMobile } = await import("./dev-mobile.ts");
    await runDevMobile({
      filter: "auto",
      service: { kind: "none" },
      rebuild: false,
      clear: false,
      metro: false,
      detach: true,
      help: false,
    });

    expect(mocks.withOwnership).toHaveBeenCalledTimes(1);
    const ownershipOptions = mocks.withOwnership.mock.calls[0]?.[0] as
      | DevMobileOwnershipOptions<unknown>
      | undefined;
    expect(ownershipOptions?.env).toBe(toolEnv);
    expect(ownershipOptions?.env?.DEVELOPER_DIR).toBe(toolEnv.DEVELOPER_DIR);
  });
});
