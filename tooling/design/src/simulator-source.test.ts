import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import sharp from "sharp";
import { describe, expect, test } from "vitest";

import type { Board } from "./boards.ts";
import type { ConformanceRequest, ImplementationCapture } from "./conformance.ts";
import type { Platform } from "./manifest.ts";
import {
  CAPTURE_CHROMA,
  CAPTURE_INSET,
  CAPTURE_NO_MATCH,
  discoverXcodeDeveloperDirs,
  parseDeviceClaimStatus,
  runSimctl,
  sharedDeviceLock,
  simulatorSource,
  type BootedSimulator,
  type DeviceClaimChecker,
  type DeviceLock,
  type SimulatorDriver,
} from "./simulator-source.ts";

type Rgb = readonly [number, number, number];
const GREY: Rgb = [40, 40, 48];
const RED: Rgb = [230, 20, 60];

/** Fake simulator screen in points, at the 3x scale of current iPhones. */
const SCREEN = { width: 60, height: 100 };
const SCALE = 3;
/** Height of the fake component, in points. */
const CONTENT_HEIGHT = 12;

/**
 * A fake dev build that follows the capture link protocol: launched with a link whose component and state the app knows,
 * it paints the state horizontally centred below the inset (grey with a red top-left point) on the chroma screen; an unknown component or
 * state paints the no-match colour.
 */
function fakeApp(states: Record<string, string[]>) {
  const opened: string[] = [];
  let url: URL | undefined;
  const paint = async () => {
    const width = SCREEN.width * SCALE;
    const height = SCREEN.height * SCALE;
    const data = Buffer.alloc(width * height * 4);
    const fill = (color: Rgb, x0: number, y0: number, w: number, h: number) => {
      for (let y = y0; y < y0 + h; y++)
        for (let x = x0; x < x0 + w; x++) data.set([...color, 255], (y * width + x) * 4);
    };
    const component = url?.searchParams.get("component");
    const known = component ? states[component] : undefined;
    const state = url?.searchParams.get("state") ?? "";
    if (component && (!known || !known.includes(state))) {
      fill(CAPTURE_NO_MATCH, 0, 0, width, height);
    } else {
      fill(CAPTURE_CHROMA, 0, 0, width, height);
      if (component) {
        const points = Math.min(
          Number(url?.searchParams.get("width") ?? SCREEN.width),
          SCREEN.width,
        );
        const left = ((SCREEN.width - points) / 2) * SCALE;
        fill(GREY, left, CAPTURE_INSET * SCALE, points * SCALE, CONTENT_HEIGHT * SCALE);
        fill(RED, left, CAPTURE_INSET * SCALE, SCALE, SCALE);
      }
      // Home indicator, centred near the bottom edge: never part of the capture.
      fill(GREY, width / 2 - 30, height - 15, 60, 6);
    }
    // Simulator screenshots mask the rounded display corners.
    const corner = 3 * SCALE;
    for (const [x, y] of [
      [0, 0],
      [width - corner, 0],
      [0, height - corner],
      [width - corner, height - corner],
    ] as const)
      fill([0, 0, 0], x, y, corner, corner);
    return sharp(data, { raw: { width, height, channels: 4 } })
      .png()
      .toBuffer();
  };
  return {
    opened,
    launch: async (_udid: string, link: string) => {
      opened.push(link);
      url = new URL(link);
    },
    screenshot: async () => paint(),
  };
}

function driver(
  devices: BootedSimulator[] | Error,
  states: Record<string, string[]> = {},
): SimulatorDriver & { opened: string[] } {
  const app = fakeApp(states);
  return {
    ...app,
    devices: async () => {
      if (devices instanceof Error) throw devices;
      return devices;
    },
  };
}

const IPHONE: BootedSimulator = { udid: "UDID-1", name: "iPhone 17 Pro", appInstalled: true };

const board: Board = {
  name: "RequestCard",
  file: "RequestCard.dc.html",
  title: "Component · Request card",
  group: "Shared components",
  axes: [{ name: "requestMode", options: ["options", "terminal"] }],
  themes: ["dark", "light"],
  size: { width: 40, height: 20 },
};

function request(
  state: Record<string, string>,
  theme = "dark",
  platforms: Platform[] = ["ios"],
  component = "RequestCard",
): ConformanceRequest {
  return {
    board,
    shot: { file: `state.${theme}.png`, state, theme },
    fixture: { kind: "mobile-gallery", component },
    platforms,
  };
}

const noopLock: DeviceLock = { acquire: async () => async () => undefined };
const freeClaim: DeviceClaimChecker = async () => ({ status: "free" });

const FAST = {
  pollMs: 1,
  timeoutMs: 2000,
  device: IPHONE.udid,
  lock: noopLock,
  claimCheck: freeClaim,
};

const DEVICE_LOCK_HELPER = fileURLToPath(new URL("../../accept/device-lock.sh", import.meta.url));

function tempGitRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), "sigo-device-lock-"));
  execFileSync("git", ["init", "-q"], { cwd: repo });
  return repo;
}

const missingReasons = (captures: ImplementationCapture[]) =>
  captures.map((capture) => (capture.status === "missing" ? capture.reason : "captured"));

describe("iOS simulator implementation screenshots", () => {
  test("captures a mobile Gallery state at the board render's 2x scale, cropped to the state", async () => {
    const fake = driver([IPHONE], { RequestCard: ["platform=ios requestMode=options"] });
    const [capture] = await simulatorSource({ driver: fake, ...FAST }).capture([
      request({ platform: "ios", requestMode: "options" }, "light"),
    ]);
    expect(capture?.status).toBe("captured");
    if (capture?.status !== "captured") return;
    const image = sharp(capture.png);
    expect(await image.metadata()).toMatchObject({ width: 40 * 2, height: CONTENT_HEIGHT * 2 });
    const { data, info } = await image.raw().toBuffer({ resolveWithObject: true });
    const pixel = (x: number, y: number) => [
      ...data.subarray(
        (y * info.width + x) * info.channels,
        (y * info.width + x) * info.channels + 3,
      ),
    ];
    // Resizing from the device scale may shift a channel slightly, within the comparison tolerance.
    const near = (actual: number[], expected: Rgb) =>
      actual.every((channel, index) => Math.abs(channel - expected[index]!) <= 8);
    expect(near(pixel(0, 0), RED)).toBe(true);
    expect(near(pixel(10, 10), GREY)).toBe(true);
    const link = new URL(fake.opened.at(-1)!);
    expect(link.protocol + "//" + link.host + link.pathname).toBe("sigo://dev/gallery/capture");
    expect(Object.fromEntries(link.searchParams)).toEqual({
      component: "RequestCard",
      state: "platform=ios requestMode=options",
      scheme: "light",
      width: "40",
    });
  });

  test("without a booted simulator, every state is missing its screenshot instead of failing", async () => {
    const captures = await simulatorSource({ driver: driver([]), ...FAST }).capture([
      request({ requestMode: "options" }),
      request({ requestMode: "terminal" }),
    ]);
    expect(missingReasons(captures)).toEqual([
      expect.stringContaining("No booted iOS simulator"),
      expect.stringContaining("No booted iOS simulator"),
    ]);
  });

  test("when the simulator tools are not installed, states are missing their screenshot", async () => {
    const captures = await simulatorSource({
      driver: driver(new Error("spawn xcrun ENOENT")),
      ...FAST,
    }).capture([request({ requestMode: "options" })]);
    expect(missingReasons(captures)).toEqual([expect.stringContaining("spawn xcrun ENOENT")]);
  });

  test("a booted simulator without the Sigo dev build is not used", async () => {
    const captures = await simulatorSource({
      driver: driver([{ ...IPHONE, appInstalled: false }]),
      ...FAST,
    }).capture([request({ requestMode: "options" })]);
    expect(missingReasons(captures)).toEqual([expect.stringContaining("sh.sigo.app")]);
  });

  test("capture is opt-in: without a chosen simulator the source leaves booted simulators alone", async () => {
    const fake = driver([IPHONE], { RequestCard: ["platform=ios requestMode=options"] });
    const captures = await simulatorSource({ driver: fake }).capture([
      request({ platform: "ios", requestMode: "options" }),
    ]);
    expect(missingReasons(captures)).toEqual([expect.stringContaining("--simulator")]);
    expect(fake.opened).toEqual([]);
  });

  test("the simulator can be chosen by name", async () => {
    const second = { ...IPHONE, udid: "UDID-2", name: "iPhone Air" };
    const captures = await simulatorSource({
      ...FAST,
      driver: driver([IPHONE, second], { RequestCard: ["platform=ios requestMode=options"] }),
      device: "iPhone Air",
    }).capture([request({ platform: "ios", requestMode: "options" })]);
    expect(missingReasons(captures)).toEqual(["captured"]);
  });

  test("a state the mobile Gallery cannot show is missing, and later states are still captured", async () => {
    const captures = await simulatorSource({
      driver: driver([IPHONE], { RequestCard: ["platform=ios requestMode=options"] }),
      ...FAST,
    }).capture([
      request({ platform: "ios", requestMode: "terminal" }),
      request({ platform: "ios", requestMode: "options" }),
    ]);
    expect(missingReasons(captures)).toEqual([
      expect.stringContaining("no RequestCard state matching platform=ios requestMode=terminal"),
      "captured",
    ]);
  });

  test("a dev build that never shows the capture screen times out per state", async () => {
    const stuck: SimulatorDriver = {
      devices: async () => [IPHONE],
      launch: async () => undefined,
      screenshot: async () =>
        sharp({ create: { width: 30, height: 30, channels: 4, background: "#ffffff" } })
          .png()
          .toBuffer(),
    };
    const captures = await simulatorSource({
      driver: stuck,
      device: IPHONE.udid,
      pollMs: 1,
      timeoutMs: 30,
      lock: noopLock,
      claimCheck: freeClaim,
    }).capture([request({ requestMode: "options" })]);
    expect(missingReasons(captures)).toEqual([expect.stringContaining("Metro")]);
  });

  test("Android-only states are missing until an emulator source exists", async () => {
    const captures = await simulatorSource({ driver: driver([IPHONE]), ...FAST }).capture([
      request({ requestMode: "options" }, "dark", ["android"]),
    ]);
    expect(missingReasons(captures)).toEqual([expect.stringContaining("Android")]);
  });

  test("discoverXcodeDeveloperDirs orders Xcode.app first then versioned bundles newest-first", async () => {
    const dirs = await discoverXcodeDeveloperDirs({
      appsDir: "/Applications",
      readdirImpl: async () => [
        "Safari.app",
        "Xcode-16.2.app",
        "Xcode-27.1.0.app",
        "Xcode.app",
        "Xcode-missing.app",
      ],
      existsImpl: (candidate) => !candidate.includes("Xcode-missing.app"),
    });
    expect(dirs).toEqual([
      "/Applications/Xcode.app/Contents/Developer",
      "/Applications/Xcode-27.1.0.app/Contents/Developer",
      "/Applications/Xcode-16.2.app/Contents/Developer",
    ]);
  });

  test("runSimctl falls back to discovered Xcode DEVELOPER_DIR on macOS when default xcrun fails", async () => {
    const seenDeveloperDirs: Array<string | undefined> = [];
    const result = await runSimctl(["list", "devices"], {
      env: {},
      platform: "darwin",
      discover: async () => ["/Applications/Xcode-27.1.0.app/Contents/Developer"],
      runImpl: async (_file, _args, options) => {
        seenDeveloperDirs.push(options?.env?.DEVELOPER_DIR);
        if (!options?.env?.DEVELOPER_DIR) {
          throw new Error('xcrun: error: unable to find utility "simctl"');
        }
        return { stdout: '{"devices":{}}', stderr: "" };
      },
    });
    expect(result.stdout).toBe('{"devices":{}}');
    expect(seenDeveloperDirs).toEqual([
      undefined,
      "/Applications/Xcode-27.1.0.app/Contents/Developer",
    ]);
  });
});

describe("shared device directory lock", () => {
  test("holds the target device lock during simulator capture and releases it afterwards", async () => {
    const repo = tempGitRepo();
    try {
      const lockPath = join(repo, ".git", "device-locks", `device-${IPHONE.udid}.lock`);
      const seen: boolean[] = [];
      const fake = driver([IPHONE], { RequestCard: ["platform=ios requestMode=options"] });
      const watched: SimulatorDriver = {
        devices: async () => {
          seen.push(existsSync(lockPath));
          return fake.devices();
        },
        launch: async (udid, link) => {
          seen.push(existsSync(lockPath));
          return fake.launch(udid, link);
        },
        screenshot: async (udid) => {
          seen.push(existsSync(lockPath));
          return fake.screenshot(udid);
        },
      };
      const captures = await simulatorSource({
        driver: watched,
        device: IPHONE.udid,
        pollMs: 1,
        timeoutMs: 2000,
        lockRoot: repo,
        claimCheck: freeClaim,
      }).capture([request({ platform: "ios", requestMode: "options" })]);
      expect(missingReasons(captures)).toEqual(["captured"]);
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.every(Boolean)).toBe(true);
      expect(existsSync(lockPath)).toBe(false);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test("does not touch the simulator when the target device lock is busy and reports holder/recovery", async () => {
    const repo = tempGitRepo();
    const release = await sharedDeviceLock(repo).acquire("other-flow", {
      kind: "device",
      id: IPHONE.udid,
    });
    try {
      const fake = driver([IPHONE], { RequestCard: ["platform=ios requestMode=options"] });
      let touched = false;
      const watched: SimulatorDriver = {
        devices: async () => {
          touched = true;
          return fake.devices();
        },
        launch: async (udid, link) => {
          touched = true;
          return fake.launch(udid, link);
        },
        screenshot: async (udid) => {
          touched = true;
          return fake.screenshot(udid);
        },
      };
      const captures = await simulatorSource({
        driver: watched,
        device: IPHONE.udid,
        pollMs: 1,
        timeoutMs: 2000,
        lockRoot: repo,
        claimCheck: freeClaim,
      }).capture([request({ platform: "ios", requestMode: "options" })]);
      expect(missingReasons(captures)).toEqual([expect.stringContaining("Device lock busy")]);
      const reason = missingReasons(captures)[0] ?? "";
      expect(reason).toContain("Holder: other-flow");
      expect(reason).toContain("Recovery:");
      expect(reason).toContain("Never use agent-device device release --stale for a live owner");
      expect(touched).toBe(false);
    } finally {
      await release();
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test("skips the simulator without touching it when agent-device already claims the target", async () => {
    const fake = driver([IPHONE], { RequestCard: ["platform=ios requestMode=options"] });
    let touched = false;
    let released = false;
    const watched: SimulatorDriver = {
      devices: async () => {
        touched = true;
        return fake.devices();
      },
      launch: async (udid, link) => {
        touched = true;
        return fake.launch(udid, link);
      },
      screenshot: async (udid) => {
        touched = true;
        return fake.screenshot(udid);
      },
    };
    const lock: DeviceLock = {
      acquire: async () => async () => {
        released = true;
      },
    };
    const captures = await simulatorSource({
      driver: watched,
      device: IPHONE.udid,
      pollMs: 1,
      timeoutMs: 2000,
      lock,
      claimCheck: async () => ({
        status: "claimed",
        holder: "sigo-dev-manual",
        blockedBy: "live-owner",
      }),
    }).capture([request({ platform: "ios", requestMode: "options" })]);
    expect(missingReasons(captures)).toEqual([
      expect.stringContaining("claimed by sigo-dev-manual"),
    ]);
    expect(missingReasons(captures)[0]).toContain("skipping simulator capture");
    expect(touched).toBe(false);
    expect(released).toBe(true);
  });

  test("skips the simulator when the agent-device claim check is unreadable", async () => {
    const fake = driver([IPHONE], { RequestCard: ["platform=ios requestMode=options"] });
    const captures = await simulatorSource({
      driver: fake,
      device: IPHONE.udid,
      pollMs: 1,
      timeoutMs: 2000,
      lock: noopLock,
      claimCheck: async () => ({ status: "unknown", reason: "device status failed" }),
    }).capture([request({ platform: "ios", requestMode: "options" })]);
    expect(missingReasons(captures)).toEqual([
      expect.stringContaining("Unable to verify agent-device claim"),
    ]);
    expect(fake.opened).toEqual([]);
  });

  test("releases the shared device lock when a simulator capture fails", async () => {
    const events: string[] = [];
    const lock: DeviceLock = {
      acquire: async () => {
        events.push("acquire");
        return async () => {
          events.push("release");
        };
      },
    };
    const failing: SimulatorDriver = {
      devices: async () => [IPHONE],
      launch: async () => {
        events.push("launch");
        throw new Error("launch failed");
      },
      screenshot: async () => {
        throw new Error("unreachable");
      },
    };
    const captures = await simulatorSource({
      driver: failing,
      device: IPHONE.udid,
      pollMs: 1,
      timeoutMs: 30,
      lock,
      claimCheck: freeClaim,
    }).capture([request({ platform: "ios", requestMode: "options" })]);
    expect(missingReasons(captures)).toEqual([expect.stringContaining("launch failed")]);
    expect(events).toEqual(["acquire", "launch", "release"]);
  });

  test("locks are scoped per device and display lock is separate", async () => {
    const repo = tempGitRepo();
    try {
      const lock = sharedDeviceLock(repo);
      const releaseIphone = await lock.acquire("iphone-owner", {
        kind: "device",
        id: IPHONE.udid,
      });
      const releaseOther = await lock.acquire("other-owner", {
        kind: "device",
        id: "other-udid",
      });
      const releaseDisplay = await lock.acquire("display-owner", { kind: "display" });
      expect(existsSync(join(repo, ".git", "device-locks", `device-${IPHONE.udid}.lock`))).toBe(
        true,
      );
      expect(existsSync(join(repo, ".git", "device-locks", "device-other-udid.lock"))).toBe(true);
      expect(existsSync(join(repo, ".git", "device-locks", "display.lock"))).toBe(true);
      await expect(lock.acquire("contender", { kind: "device", id: IPHONE.udid })).rejects.toThrow(
        /Device lock busy/,
      );
      await releaseOther();
      await releaseDisplay();
      await releaseIphone();
      expect(existsSync(join(repo, ".git", "device-locks", "device-other-udid.lock"))).toBe(false);
      expect(existsSync(join(repo, ".git", "device-locks", "display.lock"))).toBe(false);
      expect(existsSync(join(repo, ".git", "device-locks", `device-${IPHONE.udid}.lock`))).toBe(
        false,
      );
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test("device-lock.sh refuses a mismatched token and releases the exact holder token", () => {
    const repo = tempGitRepo();
    try {
      const lockPath = join(repo, ".git", "device-locks", "device-HELPER-UDID.lock");
      const token = execFileSync(
        "bash",
        [
          DEVICE_LOCK_HELPER,
          "acquire",
          "helper-owner",
          "--device",
          "HELPER-UDID",
          "--pid",
          String(process.pid),
          "--hc-terminal",
          "t2gn",
        ],
        { cwd: repo, encoding: "utf8" },
      ).trim();
      expect(token).not.toBe("");
      expect(existsSync(lockPath)).toBe(true);

      const busy = spawnSync(
        "bash",
        [DEVICE_LOCK_HELPER, "acquire", "second-owner", "--device", "HELPER-UDID"],
        { cwd: repo, encoding: "utf8" },
      );
      expect(busy.status).toBe(1);
      expect(busy.stderr).toContain("Device lock busy");
      expect(busy.stderr).toContain("Holder: helper-owner");
      expect(busy.stderr).toContain("hc terminal t2gn");
      expect(busy.stderr).toContain("Recovery:");
      expect(busy.stderr).toContain(
        "Never use agent-device device release --stale for a live owner",
      );

      const wrong = spawnSync("bash", [DEVICE_LOCK_HELPER, "release", "wrong-token"], {
        cwd: repo,
        encoding: "utf8",
      });
      expect(wrong.status).toBe(1);
      expect(wrong.stderr).toContain("token does not match");
      expect(existsSync(lockPath)).toBe(true);

      const released = spawnSync("bash", [DEVICE_LOCK_HELPER, "release", token], {
        cwd: repo,
        encoding: "utf8",
      });
      expect(released.status).toBe(0);
      expect(existsSync(lockPath)).toBe(false);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test("device-lock.sh --wait times out with holder details and succeeds when released", () => {
    const repo = tempGitRepo();
    try {
      const held = execFileSync(
        "bash",
        [
          DEVICE_LOCK_HELPER,
          "acquire",
          "holder-owner",
          "--device",
          "WAIT-UDID",
          "--pid",
          String(process.pid),
        ],
        { cwd: repo, encoding: "utf8" },
      ).trim();
      const waited = spawnSync(
        "bash",
        [DEVICE_LOCK_HELPER, "acquire", "waiter", "--device", "WAIT-UDID", "--wait", "1"],
        { cwd: repo, encoding: "utf8" },
      );
      expect(waited.status).toBe(1);
      expect(waited.stderr).toContain("after waiting 1 seconds");
      expect(waited.stderr).toContain("Holder: holder-owner");
      const released = spawnSync("bash", [DEVICE_LOCK_HELPER, "release", held], {
        cwd: repo,
        encoding: "utf8",
      });
      expect(released.status).toBe(0);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test("device-lock.sh --wait acquires after a concurrent holder releases", async () => {
    const repo = tempGitRepo();
    try {
      const held = execFileSync(
        "bash",
        [
          DEVICE_LOCK_HELPER,
          "acquire",
          "holder-owner",
          "--device",
          "WAIT-UDID",
          "--pid",
          String(process.pid),
        ],
        { cwd: repo, encoding: "utf8" },
      ).trim();
      const waiter = spawn(
        "bash",
        [DEVICE_LOCK_HELPER, "acquire", "waiter", "--device", "WAIT-UDID", "--wait", "5"],
        { cwd: repo },
      );
      let stdout = "";
      waiter.stdout?.on("data", (data: Buffer) => {
        stdout += data.toString();
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
      execFileSync("bash", [DEVICE_LOCK_HELPER, "release", held], {
        cwd: repo,
        encoding: "utf8",
      });
      const code = await new Promise<number | null>((resolve) =>
        waiter.once("close", (exitCode: number | null) => resolve(exitCode)),
      );
      expect(code).toBe(0);
      const token = stdout.trim();
      expect(token).not.toBe("");
      execFileSync("bash", [DEVICE_LOCK_HELPER, "release", token], {
        cwd: repo,
        encoding: "utf8",
      });
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test("parses device status JSON claims and reports holder details", () => {
    const claimed = parseDeviceClaimStatus(
      JSON.stringify({
        success: true,
        data: {
          claims: [],
          devices: [
            {
              device: { id: IPHONE.udid, name: IPHONE.name },
              acquirable: false,
              blockedBy: "live-owner",
              owner: { session: "manual-session", workspace: "/repo" },
            },
          ],
        },
      }),
      IPHONE.udid,
    );
    expect(claimed).toEqual({
      status: "claimed",
      holder: "manual-session",
      blockedBy: "live-owner",
      session: "manual-session",
    });
    expect(
      parseDeviceClaimStatus(
        JSON.stringify({ success: true, data: { claims: [], devices: [] } }),
        IPHONE.udid,
      ),
    ).toEqual({ status: "free" });
    expect(parseDeviceClaimStatus("not json", IPHONE.udid).status).toBe("unknown");
  });
});
