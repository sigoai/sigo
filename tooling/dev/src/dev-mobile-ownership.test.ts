import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  createDevMobileSessionIdentity,
  devMobileSessionRecordPath,
  isPhysicalIosTarget,
  launchDevMobileApp,
  readDevMobileSessionRecord,
  shouldUseAgentDeviceSession,
  withDevMobileDeviceOwnership,
  writeDevMobileSessionRecord,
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

const ok: ProcessResult = { status: 0, stdout: "", stderr: "" };

function agentDeviceArgs(call: RecordedCall): string[] | undefined {
  if (call.command !== "pnpm") return undefined;
  if (call.args[0] !== "exec" || call.args[1] !== "agent-device") return undefined;
  return call.args.slice(2);
}

function lockScriptArgs(call: RecordedCall): string[] | undefined {
  if (call.command !== "bash") return undefined;
  return [...call.args];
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

const PHYSICAL_IOS: MobileTarget = {
  platform: "ios",
  kind: "physical",
  id: "00008140-00091C643E6B001C",
  coreDeviceId: "2FBE08F6-ABBE-5030-83AF-F23116E123F4",
  name: "iPhone",
  model: "iPhone 16",
  paired: true,
};

const tempDirs: string[] = [];

function tempStateDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "sigo-dev-mobile-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const CHECKOUT = "/checkouts/sigo";
const LOCK_SCRIPT = "/checkouts/sigo/tooling/accept/device-lock.sh";
const LOCK_TOKEN = "lock-token-123";

function lifecycleRunner(options: {
  sessions?: unknown[];
  claim?: ProcessResult;
  launch?: ProcessResult;
  close?: ProcessResult;
  lockAcquire?: ProcessResult;
  lockRelease?: ProcessResult;
  deviceStatus?: ProcessResult;
  onCall?: Handler;
}): FakeRunner {
  const sessions = options.sessions ?? [];
  return new FakeRunner((call) => {
    const override = options.onCall?.(call);
    if (override) return override;
    const lock = lockScriptArgs(call);
    if (lock) {
      if (lock[1] === "acquire") {
        return options.lockAcquire ?? { status: 0, stdout: `${LOCK_TOKEN}\n`, stderr: "" };
      }
      if (lock[1] === "release") return options.lockRelease ?? ok;
    }
    const agent = agentDeviceArgs(call);
    if (!agent) return ok;
    if (agent[0] === "session" && agent[1] === "list") {
      return {
        status: 0,
        stdout: JSON.stringify({ success: true, data: { sessions } }),
        stderr: "",
      };
    }
    if (agent[0] === "device" && agent[1] === "status") {
      return (
        options.deviceStatus ?? {
          status: 0,
          stdout: JSON.stringify({ success: true, data: { claims: [], devices: [] } }),
          stderr: "",
        }
      );
    }
    if (agent[0] === "open" && agent[1] === "--platform") {
      return options.claim ?? ok;
    }
    if (agent[0] === "open" && agent[1] === MOBILE_BUNDLE_ID) {
      return options.launch ?? ok;
    }
    if (agent[0] === "close") return options.close ?? ok;
    return ok;
  });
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

describe("dev:mobile ownership lifecycle", () => {
  it("acquires lock before claim, claims before probe/build/install, and releases lock after launch", async () => {
    const stateDir = tempStateDir();
    const events: string[] = [];
    const runner = lifecycleRunner({
      onCall: (call) => {
        if (lockScriptArgs(call)?.[1] === "acquire") events.push("lock-acquire");
        if (lockScriptArgs(call)?.[1] === "release") events.push("lock-release");
        const agent = agentDeviceArgs(call);
        if (agent?.[0] === "session") events.push("session-list");
        if (agent?.[0] === "open" && agent[1] === "--platform") events.push("claim-open");
        if (agent?.[0] === "open" && agent[1] === MOBILE_BUNDLE_ID) events.push("launch-open");
        if (agent?.[0] === "close") events.push("close");
        return undefined;
      },
    });

    const result = await withDevMobileDeviceOwnership({
      target: IOS_SIMULATOR,
      checkoutRoot: CHECKOUT,
      stateDir,
      lockScriptPath: LOCK_SCRIPT,
      runner,
      pid: 4242,
      command: "pnpm dev:mobile --simulator",
      realpath: (path) => path,
      env: {},
      run: async ({ identity, lease }) => {
        events.push("probe");
        expect(lease).toEqual({ session: identity.session, claimed: true, reused: false });
        events.push("build");
        events.push("install");
        launchDevMobileApp({
          runner,
          cwd: CHECKOUT,
          target: IOS_SIMULATOR,
          session: identity.session,
          metroPort: 8081,
        });
        return "ok";
      },
    });

    expect(result.result).toBe("ok");
    expect(result.lease).toEqual({
      session: result.identity.session,
      claimed: true,
      reused: false,
    });
    expect(result.releaseCommand).toBe(
      `pnpm exec agent-device close --session ${result.identity.session}`,
    );
    expect(events).toEqual([
      "lock-acquire",
      "session-list",
      "claim-open",
      "probe",
      "build",
      "install",
      "launch-open",
      "lock-release",
    ]);
    const acquireCall = runner.calls[0];
    expect(acquireCall?.command).toBe("bash");
    expect(acquireCall?.args.slice(0, 3)).toEqual([
      LOCK_SCRIPT,
      "acquire",
      `dev-mobile:${result.identity.checkoutHash}:${result.identity.session}`,
    ]);
    expect(acquireCall?.args).toContain("--pid");
    expect(acquireCall?.args).toContain("4242");
    expect(acquireCall?.args).toEqual(expect.arrayContaining(["--device", IOS_SIMULATOR.id]));
    expect(acquireCall?.args).toContain("--command");
    expect(acquireCall?.args).toContain("pnpm dev:mobile --simulator");
    const releaseCall = runner.calls.at(-1);
    expect(releaseCall?.args).toEqual([LOCK_SCRIPT, "release", LOCK_TOKEN]);
    expect(readDevMobileSessionRecord(stateDir, result.identity.session)?.targetId).toBe(
      IOS_SIMULATOR.id,
    );
  });

  it("does not touch the device when the outer lock is busy", async () => {
    const stateDir = tempStateDir();
    const runner = lifecycleRunner({
      lockAcquire: {
        status: 1,
        stdout: "",
        stderr: "Device lock busy: /repo/.git/device.lock\nHolder: verify-mobile\nRecovery: wait",
      },
    });
    let ran = false;
    await expect(
      withDevMobileDeviceOwnership({
        target: IOS_SIMULATOR,
        checkoutRoot: CHECKOUT,
        stateDir,
        lockScriptPath: LOCK_SCRIPT,
        runner,
        realpath: (path) => path,
        env: {},
        run: () => {
          ran = true;
        },
      }),
    ).rejects.toThrow(/Device lock busy/);
    expect(ran).toBe(false);
    expect(runner.calls).toHaveLength(1);
    expect(runner.calls[0]?.command).toBe("bash");
    expect(agentDeviceArgs(runner.calls[0]!)).toBeUndefined();
  });

  it("stops before probe/build/install when the app-less claim fails, and releases the lock", async () => {
    const stateDir = tempStateDir();
    const runner = lifecycleRunner({
      claim: {
        status: 1,
        stdout: "",
        stderr: "UNSUPPORTED_OPERATION app-less open is not supported",
      },
    });
    let ran = false;
    await expect(
      withDevMobileDeviceOwnership({
        target: ANDROID_EMULATOR,
        checkoutRoot: CHECKOUT,
        stateDir,
        lockScriptPath: LOCK_SCRIPT,
        runner,
        realpath: (path) => path,
        env: {},
        run: () => {
          ran = true;
        },
      }),
    ).rejects.toThrow(/No native build, install, or launch was attempted/);
    expect(ran).toBe(false);
    const agentCalls = runner.calls.map(agentDeviceArgs).filter((args) => args !== undefined);
    expect(agentCalls.map((args) => args?.[0])).toEqual(["session", "open"]);
    expect(agentCalls.some((args) => args?.[0] === "close")).toBe(false);
    expect(runner.calls.at(-1)?.args.slice(0, 2)).toEqual([LOCK_SCRIPT, "release"]);
  });

  it("closes the owned session and releases the lock when build/install/launch fails", async () => {
    const stateDir = tempStateDir();
    const runner = lifecycleRunner({});
    await expect(
      withDevMobileDeviceOwnership({
        target: ANDROID_EMULATOR,
        checkoutRoot: CHECKOUT,
        stateDir,
        lockScriptPath: LOCK_SCRIPT,
        runner,
        realpath: (path) => path,
        env: {},
        run: ({ identity }) => {
          expect(readDevMobileSessionRecord(stateDir, identity.session)).toBeDefined();
          throw new Error("native build failed");
        },
      }),
    ).rejects.toThrow("native build failed");

    const agentCalls = runner.calls.map(agentDeviceArgs).filter((args) => args !== undefined);
    const closeCall = agentCalls.find((args) => args?.[0] === "close");
    expect(closeCall).toBeDefined();
    expect(closeCall?.slice(0, 3)).toEqual(["close", "--session", expect.any(String)]);
    const session = closeCall?.[2] ?? "";
    expect(readDevMobileSessionRecord(stateDir, session)).toBeUndefined();
    expect(runner.calls.at(-1)?.args.slice(0, 2)).toEqual([LOCK_SCRIPT, "release"]);
  });

  it("releases the lock even when cleanup close fails", async () => {
    const stateDir = tempStateDir();
    const logs: string[] = [];
    const runner = lifecycleRunner({
      close: { status: 1, stdout: "", stderr: "close failed" },
    });
    await expect(
      withDevMobileDeviceOwnership({
        target: IOS_SIMULATOR,
        checkoutRoot: CHECKOUT,
        stateDir,
        lockScriptPath: LOCK_SCRIPT,
        runner,
        realpath: (path) => path,
        env: {},
        log: (message) => logs.push(message),
        run: () => {
          throw new Error("launch failed");
        },
      }),
    ).rejects.toThrow("launch failed");
    expect(runner.calls.some((call) => agentDeviceArgs(call)?.[0] === "close")).toBe(true);
    expect(runner.calls.at(-1)?.args.slice(0, 2)).toEqual([LOCK_SCRIPT, "release"]);
    expect(logs.join("\n")).toContain("failed to close owned agent-device session");
  });

  it("reuses an existing owned session after verifying metadata and device", async () => {
    const stateDir = tempStateDir();
    const identity = createDevMobileSessionIdentity({
      checkoutRoot: CHECKOUT,
      realpath: (path) => path,
      platform: "ios",
      targetId: IOS_SIMULATOR.id,
    });
    writeDevMobileSessionRecord(stateDir, matchingRecord({ identity, target: IOS_SIMULATOR }));
    const runner = lifecycleRunner({
      sessions: [
        {
          name: identity.session,
          device: {
            platform: "ios",
            id: IOS_SIMULATOR.id,
            identifiers: { deviceId: IOS_SIMULATOR.id },
          },
        },
      ],
    });
    const result = await withDevMobileDeviceOwnership({
      target: IOS_SIMULATOR,
      checkoutRoot: CHECKOUT,
      stateDir,
      lockScriptPath: LOCK_SCRIPT,
      runner,
      realpath: (path) => path,
      env: {},
      run: ({ lease }) => lease,
    });
    expect(result.lease).toEqual({
      session: identity.session,
      claimed: true,
      reused: true,
    });
    const agentCalls = runner.calls.map(agentDeviceArgs).filter((args) => args !== undefined);
    expect(agentCalls.map((args) => args?.[0])).toEqual(["session"]);
    expect(agentCalls.some((args) => args?.[0] === "open" || args?.[0] === "close")).toBe(false);
    expect(result.releaseCommand).toBe(
      `pnpm exec agent-device close --session ${identity.session}`,
    );
  });

  it("refuses to reuse or close an existing session without matching ownership proof", async () => {
    const stateDir = tempStateDir();
    const identity = createDevMobileSessionIdentity({
      checkoutRoot: CHECKOUT,
      realpath: (path) => path,
      platform: "android",
      targetId: ANDROID_EMULATOR.id,
    });
    const runner = lifecycleRunner({
      sessions: [
        {
          name: identity.session,
          device: { platform: "android", id: ANDROID_EMULATOR.id },
        },
      ],
    });
    let ran = false;
    await expect(
      withDevMobileDeviceOwnership({
        target: ANDROID_EMULATOR,
        checkoutRoot: CHECKOUT,
        stateDir,
        lockScriptPath: LOCK_SCRIPT,
        runner,
        realpath: (path) => path,
        env: {},
        run: () => {
          ran = true;
        },
      }),
    ).rejects.toThrow(/Refusing to reuse agent-device session/);
    expect(ran).toBe(false);
    const agentCalls = runner.calls.map(agentDeviceArgs).filter((args) => args !== undefined);
    expect(agentCalls.map((args) => args?.[0])).toEqual(["session"]);
    expect(agentCalls.some((args) => args?.[0] === "open" || args?.[0] === "close")).toBe(false);
    expect(runner.calls.at(-1)?.args.slice(0, 2)).toEqual([LOCK_SCRIPT, "release"]);
  });

  it("keeps the physical iPhone on the native path with outer lock and claim preflight", async () => {
    expect(isPhysicalIosTarget(PHYSICAL_IOS)).toBe(true);
    expect(shouldUseAgentDeviceSession(PHYSICAL_IOS)).toBe(false);
    expect(shouldUseAgentDeviceSession(IOS_SIMULATOR)).toBe(true);
    expect(shouldUseAgentDeviceSession(ANDROID_EMULATOR)).toBe(true);

    const stateDir = tempStateDir();
    const runner = lifecycleRunner({});
    const events: string[] = [];
    const result = await withDevMobileDeviceOwnership({
      target: PHYSICAL_IOS,
      checkoutRoot: CHECKOUT,
      stateDir,
      lockScriptPath: LOCK_SCRIPT,
      runner,
      realpath: (path) => path,
      env: {},
      run: ({ lease }) => {
        events.push("probe");
        events.push("build");
        events.push("install");
        events.push("devicectl-launch");
        expect(lease).toEqual({
          session: expect.stringMatching(/^sigo-dev-/),
          claimed: false,
          reused: false,
        });
        return "native";
      },
    });
    expect(result.result).toBe("native");
    expect(result.releaseCommand).toBeUndefined();
    expect(events).toEqual(["probe", "build", "install", "devicectl-launch"]);
    const lockCalls = runner.calls.filter((call) => call.command === "bash");
    expect(lockCalls.map((call) => call.args[1])).toEqual(["acquire", "release"]);
    expect(lockCalls[0]?.args).toEqual(expect.arrayContaining(["--device", PHYSICAL_IOS.id]));
    const agentCalls = runner.calls.map(agentDeviceArgs).filter((args) => args !== undefined);
    expect(agentCalls).toEqual([["device", "status", "--json"]]);
    expect(readDevMobileSessionRecord(stateDir, result.identity.session)).toBeUndefined();
  });

  it("refuses the physical iPhone devicectl path when agent-device already claims the device", async () => {
    const stateDir = tempStateDir();
    const runner = lifecycleRunner({
      deviceStatus: {
        status: 0,
        stdout: JSON.stringify({
          success: true,
          data: {
            claims: [],
            devices: [
              {
                device: { id: PHYSICAL_IOS.id, name: PHYSICAL_IOS.name },
                acquirable: false,
                blockedBy: "live-owner",
                owner: { session: "manual-handoff", workspace: CHECKOUT },
              },
            ],
          },
        }),
        stderr: "",
      },
    });
    let ran = false;
    await expect(
      withDevMobileDeviceOwnership({
        target: PHYSICAL_IOS,
        checkoutRoot: CHECKOUT,
        stateDir,
        lockScriptPath: LOCK_SCRIPT,
        runner,
        realpath: (path) => path,
        env: {},
        run: () => {
          ran = true;
        },
      }),
    ).rejects.toThrow(/already claimed by manual-handoff/);
    expect(ran).toBe(false);
    const lockCalls = runner.calls.filter((call) => call.command === "bash");
    expect(lockCalls.map((call) => call.args[1])).toEqual(["acquire", "release"]);
    expect(lockCalls[0]?.args).toEqual(expect.arrayContaining(["--device", PHYSICAL_IOS.id]));
  });

  it("refuses the physical iPhone path when the claim preflight is unreadable", async () => {
    const stateDir = tempStateDir();
    const runner = lifecycleRunner({
      deviceStatus: { status: 1, stdout: "", stderr: "agent-device device status failed" },
    });
    let ran = false;
    await expect(
      withDevMobileDeviceOwnership({
        target: PHYSICAL_IOS,
        checkoutRoot: CHECKOUT,
        stateDir,
        lockScriptPath: LOCK_SCRIPT,
        runner,
        realpath: (path) => path,
        env: {},
        run: () => {
          ran = true;
        },
      }),
    ).rejects.toThrow(/Unable to verify agent-device claim/);
    expect(ran).toBe(false);
    expect(runner.calls.at(-1)?.args.slice(0, 2)).toEqual([LOCK_SCRIPT, "release"]);
  });

  it("passes the resolved tool environment to lock/claim/close subprocesses", async () => {
    const stateDir = tempStateDir();
    const runner = lifecycleRunner({});
    const env = {
      DEVELOPER_DIR: "/Applications/Xcode-27.app/Contents/Developer",
      LANG: "en_US.UTF-8",
    };
    await withDevMobileDeviceOwnership({
      target: IOS_SIMULATOR,
      checkoutRoot: CHECKOUT,
      stateDir,
      lockScriptPath: LOCK_SCRIPT,
      runner,
      realpath: (path) => path,
      env,
      run: ({ identity }) => {
        launchDevMobileApp({
          runner,
          cwd: CHECKOUT,
          env,
          target: IOS_SIMULATOR,
          session: identity.session,
          metroPort: 8081,
        });
        return "ok";
      },
    });
    expect(runner.calls.length).toBeGreaterThan(3);
    expect(runner.calls.every((call) => call.env?.DEVELOPER_DIR === env.DEVELOPER_DIR)).toBe(true);
  });

  it("does not close an agent-device session for physical iPhone failures", async () => {
    const stateDir = tempStateDir();
    const runner = lifecycleRunner({});
    await expect(
      withDevMobileDeviceOwnership({
        target: PHYSICAL_IOS,
        checkoutRoot: CHECKOUT,
        stateDir,
        lockScriptPath: LOCK_SCRIPT,
        runner,
        realpath: (path) => path,
        env: {},
        run: () => {
          throw new Error("devicectl install failed");
        },
      }),
    ).rejects.toThrow("devicectl install failed");
    const lockCalls = runner.calls.filter((call) => call.command === "bash");
    expect(lockCalls.map((call) => call.args[1])).toEqual(["acquire", "release"]);
    expect(runner.calls.some((call) => agentDeviceArgs(call)?.[0] === "close")).toBe(false);
  });

  it("writes and reads local session metadata with corrupt files ignored", () => {
    const stateDir = tempStateDir();
    const identity = createDevMobileSessionIdentity({
      checkoutRoot: CHECKOUT,
      realpath: (path) => path,
      platform: "ios",
      targetId: IOS_SIMULATOR.id,
    });
    const record = matchingRecord({ identity, target: IOS_SIMULATOR });
    writeDevMobileSessionRecord(stateDir, record);
    expect(readDevMobileSessionRecord(stateDir, identity.session)).toEqual(record);
    expect(
      JSON.parse(readFileSync(devMobileSessionRecordPath(stateDir, identity.session), "utf8")),
    ).toEqual(record);
    const corruptSession = "sigo-dev-corrupt";
    const corruptPath = devMobileSessionRecordPath(stateDir, corruptSession);
    writeDevMobileSessionRecord(stateDir, { ...record, session: corruptSession });
    writeFileSync(corruptPath, "{not valid json\n");
    expect(readDevMobileSessionRecord(stateDir, corruptSession)).toBeUndefined();
  });
});
