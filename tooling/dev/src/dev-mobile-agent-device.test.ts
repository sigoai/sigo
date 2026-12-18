import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  buildClaimOpenArgs,
  buildCloseSessionArgs,
  buildLaunchOpenArgs,
  closeDevMobileSession,
  createDevMobileSessionIdentity,
  DevMobileOwnershipError,
  evaluateExistingSessionOwnership,
  launchDevMobileApp,
  parseAgentDeviceSessionList,
  type DevMobileSessionRecord,
  type ProcessResult,
  type ProcessRunner,
  type ProcessRunOptions,
} from "./dev-mobile-agent-device.ts";
import { MOBILE_BUNDLE_ID } from "./dev-mobile-config.ts";
import type { MobileTarget } from "./dev-mobile-targets.ts";

interface RecordedCall {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
}

type Handler = (call: RecordedCall) => ProcessResult | undefined;

class FakeRunner implements ProcessRunner {
  readonly calls: RecordedCall[] = [];
  private readonly handler: Handler;

  constructor(handler: Handler = () => undefined) {
    this.handler = handler;
  }

  run(command: string, args: readonly string[], options: ProcessRunOptions = {}): ProcessResult {
    const call: RecordedCall = {
      command,
      args: [...args],
      ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
      ...(options.env !== undefined ? { env: options.env } : {}),
    };
    this.calls.push(call);
    return this.handler(call) ?? { status: 0, stdout: "", stderr: "" };
  }
}

function agentDeviceArgs(call: RecordedCall): string[] | undefined {
  if (call.command !== "pnpm") return undefined;
  if (call.args[0] !== "exec" || call.args[1] !== "agent-device") return undefined;
  return call.args.slice(2);
}

const IOS_SIMULATOR: MobileTarget = {
  platform: "ios",
  kind: "simulator",
  id: "SIM-1",
  name: "iPhone 18 Pro",
  state: "Booted",
  runtime: "com.apple.CoreSimulator.SimRuntime.iOS-27-1",
};

const ANDROID_EMULATOR: MobileTarget = {
  platform: "android",
  kind: "emulator",
  id: "emulator-5554",
  name: "Pixel 9",
  state: "device",
};

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const CHECKOUT = "/checkouts/sigo";

function expectedSession(options: {
  checkout: string;
  platform: "ios" | "android";
  targetId: string;
}): string {
  const checkoutHash = createHash("sha256").update(options.checkout).digest("hex").slice(0, 8);
  const platformToken = options.platform === "ios" ? "ios" : "and";
  const deviceHash = createHash("sha256")
    .update(`${options.platform}:${options.targetId}`)
    .digest("hex")
    .slice(0, 6);
  return `sigo-dev-${checkoutHash}-${platformToken}-${deviceHash}`;
}

function matchingRecord(options: {
  identity: ReturnType<typeof createDevMobileSessionIdentity>;
  target: MobileTarget;
}): DevMobileSessionRecord {
  return {
    version: 1,
    owner: "dev-mobile",
    session: options.identity.session,
    ownerLabel: options.identity.ownerLabel,
    checkoutRoot: options.identity.checkoutRealpath,
    checkoutHash: options.identity.checkoutHash,
    platform: options.target.platform,
    targetId: options.target.id,
    deviceHash: options.identity.deviceHash,
    updatedAt: "2026-12-17T00:00:00.000Z",
  };
}

describe("dev:mobile session naming and hashes", () => {
  it("derives a <=30 character session from checkout realpath, platform, and target hash", () => {
    const identity = createDevMobileSessionIdentity({
      checkoutRoot: "/some/symlink",
      realpath: () => "/real/checkouts/sigo",
      platform: "ios",
      targetId: "SIM-1",
    });
    expect(identity.session).toBe(
      expectedSession({ checkout: "/real/checkouts/sigo", platform: "ios", targetId: "SIM-1" }),
    );
    expect(identity.session.length).toBeLessThanOrEqual(30);
    expect(identity.session).toMatch(/^sigo-dev-[0-9a-f]{8}-(ios|and)-[0-9a-f]{6}$/);
    expect(identity.platformToken).toBe("ios");
    expect(identity.ownerLabel).toBe(`dev-mobile:${identity.checkoutHash}:${identity.session}`);
    expect(identity.ownerLabel).toContain(identity.checkoutHash);
    expect(identity.ownerLabel).toContain(identity.session);
  });

  it("uses and for Android and hashes the resolved checkout path, not a symlink path", () => {
    const identity = createDevMobileSessionIdentity({
      checkoutRoot: "/some/symlink",
      realpath: () => "/real/checkouts/sigo",
      platform: "android",
      targetId: "emulator-5554",
    });
    expect(identity.session).toBe(
      expectedSession({
        checkout: "/real/checkouts/sigo",
        platform: "android",
        targetId: "emulator-5554",
      }),
    );
    expect(identity.platformToken).toBe("and");

    const root = mkdtempSync(join(tmpdir(), "sigo-dev-mobile-checkout-"));
    tempDirs.push(root);
    const link = join(root, "checkout-link");
    symlinkSync(root, link);
    const direct = createDevMobileSessionIdentity({
      checkoutRoot: root,
      platform: "ios",
      targetId: "SIM-1",
    });
    const linked = createDevMobileSessionIdentity({
      checkoutRoot: link,
      platform: "ios",
      targetId: "SIM-1",
    });
    expect(linked.session).toBe(direct.session);
  });

  it("changes the session when checkout or target changes", () => {
    const base = createDevMobileSessionIdentity({
      checkoutRoot: "/a",
      realpath: (path) => path,
      platform: "ios",
      targetId: "SIM-1",
    });
    const otherCheckout = createDevMobileSessionIdentity({
      checkoutRoot: "/b",
      realpath: (path) => path,
      platform: "ios",
      targetId: "SIM-1",
    });
    const otherTarget = createDevMobileSessionIdentity({
      checkoutRoot: "/a",
      realpath: (path) => path,
      platform: "ios",
      targetId: "SIM-2",
    });
    expect(otherCheckout.session).not.toBe(base.session);
    expect(otherTarget.session).not.toBe(base.session);
    expect(otherCheckout.checkoutHash).not.toBe(base.checkoutHash);
    expect(otherTarget.deviceHash).not.toBe(base.deviceHash);
  });
});

describe("agent-device command builders", () => {
  it("builds an app-less claim open command with no app target or Metro args", () => {
    const ios = buildClaimOpenArgs({ target: IOS_SIMULATOR, session: "sigo-dev-test" });
    expect(ios).toEqual([
      "open",
      "--platform",
      "ios",
      "--udid",
      "SIM-1",
      "--session",
      "sigo-dev-test",
    ]);
    expect(ios).not.toContain(MOBILE_BUNDLE_ID);
    expect(ios).not.toContain("--relaunch");
    expect(ios).not.toContain("--metro-port");

    const android = buildClaimOpenArgs({ target: ANDROID_EMULATOR, session: "sigo-dev-test" });
    expect(android).toEqual([
      "open",
      "--platform",
      "android",
      "--serial",
      "emulator-5554",
      "--session",
      "sigo-dev-test",
    ]);
  });

  it("builds launch open args with --relaunch, Metro args, and Android --no-test-ime", () => {
    const ios = buildLaunchOpenArgs({
      target: IOS_SIMULATOR,
      session: "sigo-dev-test",
      metroPort: 8083,
    });
    expect(ios).toEqual([
      "open",
      MOBILE_BUNDLE_ID,
      "--platform",
      "ios",
      "--udid",
      "SIM-1",
      "--relaunch",
      "--metro-port",
      "8083",
      "--session",
      "sigo-dev-test",
    ]);
    expect(ios).not.toContain("--no-test-ime");

    const android = buildLaunchOpenArgs({
      target: ANDROID_EMULATOR,
      session: "sigo-dev-test",
      metroHost: "192.168.1.5",
      metroPort: 8083,
    });
    expect(android).toContain("--relaunch");
    expect(android).toContain("--metro-port");
    expect(android).toContain("8083");
    expect(android).toContain("--metro-host");
    expect(android).toContain("192.168.1.5");
    expect(android).toContain("--no-test-ime");
    expect(android).toContain("--serial");
    expect(android).toContain("emulator-5554");
    expect(android).toContain("--session");
    expect(android).toContain("sigo-dev-test");
  });

  it("builds close args and runs launch/close through the injected runner", () => {
    expect(buildCloseSessionArgs("sigo-dev-test")).toEqual(["close", "--session", "sigo-dev-test"]);
    const runner = new FakeRunner();
    launchDevMobileApp({
      runner,
      cwd: CHECKOUT,
      target: IOS_SIMULATOR,
      session: "sigo-dev-test",
      metroPort: 8081,
    });
    closeDevMobileSession({ runner, cwd: CHECKOUT, session: "sigo-dev-test" });
    expect(runner.calls.map(agentDeviceArgs)).toEqual([
      buildLaunchOpenArgs({
        target: IOS_SIMULATOR,
        session: "sigo-dev-test",
        metroPort: 8081,
      }),
      buildCloseSessionArgs("sigo-dev-test"),
    ]);
    expect(runner.calls.every((call) => call.cwd === CHECKOUT)).toBe(true);
  });
});

describe("session list parsing and ownership evaluation", () => {
  it("parses wrapped and bare session list JSON with device identity", () => {
    const entry = {
      name: "sigo-dev-abc",
      device: {
        platform: "ios",
        id: "SIM-1",
        identifiers: { deviceId: "SIM-1", udid: "SIM-1" },
      },
    };
    expect(
      parseAgentDeviceSessionList(JSON.stringify({ success: true, data: { sessions: [entry] } })),
    ).toEqual([{ name: "sigo-dev-abc", platform: "ios", deviceId: "SIM-1" }]);
    expect(
      parseAgentDeviceSessionList(
        JSON.stringify({
          sessions: [
            {
              name: "sigo-dev-android",
              device: { platform: "android", identifiers: { serial: "emulator-5554" } },
            },
          ],
        }),
      ),
    ).toEqual([{ name: "sigo-dev-android", platform: "android", deviceId: "emulator-5554" }]);
    expect(() => parseAgentDeviceSessionList("not json")).toThrow(DevMobileOwnershipError);
  });

  it("allows reuse only when session device and local metadata match", () => {
    const identity = createDevMobileSessionIdentity({
      checkoutRoot: CHECKOUT,
      realpath: (path) => path,
      platform: "ios",
      targetId: IOS_SIMULATOR.id,
    });
    const record = matchingRecord({ identity, target: IOS_SIMULATOR });
    const session = { name: identity.session, platform: "ios", deviceId: IOS_SIMULATOR.id };

    expect(
      evaluateExistingSessionOwnership({
        identity,
        target: IOS_SIMULATOR,
        sessions: [],
      }),
    ).toEqual({ status: "absent" });

    expect(
      evaluateExistingSessionOwnership({
        identity,
        target: IOS_SIMULATOR,
        sessions: [session],
        record,
      }),
    ).toEqual({ status: "reuse" });

    const missingMetadata = evaluateExistingSessionOwnership({
      identity,
      target: IOS_SIMULATOR,
      sessions: [session],
    });
    expect(missingMetadata.status).toBe("conflict");
    expect(missingMetadata).toMatchObject({ status: "conflict" });
    expect(missingMetadata).toMatchObject({
      message: expect.stringContaining("Refusing to reuse"),
    });
    expect(missingMetadata).toMatchObject({
      message: expect.stringContaining(`close --session ${identity.session}`),
    });

    const wrongCheckout = evaluateExistingSessionOwnership({
      identity,
      target: IOS_SIMULATOR,
      sessions: [session],
      record: { ...record, checkoutHash: "00000000", checkoutRoot: "/other" },
    });
    expect(wrongCheckout.status).toBe("conflict");

    const wrongDevice = evaluateExistingSessionOwnership({
      identity,
      target: IOS_SIMULATOR,
      sessions: [{ ...session, deviceId: "SIM-OTHER" }],
      record,
    });
    expect(wrongDevice.status).toBe("conflict");
  });
});
