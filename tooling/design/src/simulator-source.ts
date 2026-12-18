import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import sharp from "sharp";
import { z } from "zod";

import type {
  ConformanceRequest,
  ImplementationCapture,
  ImplementationSource,
} from "./conformance.ts";
import {
  sharedDeviceClaim,
  sharedDeviceLock,
  type DeviceClaimChecker,
  type DeviceLock,
} from "./device-lock.ts";
import { errorMessage } from "./errors.ts";
import { RENDER_DPR } from "./render-shots.ts";

export {
  parseDeviceClaimStatus,
  sharedDeviceLock,
  type DeviceClaimChecker,
  type DeviceClaimStatus,
  type DeviceLock,
  type DeviceLockScope,
} from "./device-lock.ts";

/**
 * Implementation screenshots from the mobile Gallery on a booted iOS simulator (`mobile-gallery:<component>` fixtures),
 * driven with the same `xcrun simctl` commands as the verify-mobile skill, only on the simulator named by `device`. The source needs a dev build of this checkout
 * installed on the simulator with Metro serving it (`pnpm --filter @sigo/mobile ios --device <UDID>`); without one, every
 * state is missing its screenshot rather than failing.
 *
 * Capture link protocol, shared with `apps/mobile/src/dev/gallery/capture-screen.tsx`. Paired protocol definition:
 * apps/mobile/src/dev/gallery/gallery-capture.ts (the app side); change both together. the app is relaunched with the link
 * in the {@link CAPTURE_SETTING} launch argument (a deep link would raise the iOS "Open in Sigo?" prompt). With `component`,
 * `state` (space-separated `axis=value` pairs), `scheme` and optional `width` (points), the app renders the Gallery state of that component that matches the board state, at the given
 * width, horizontally centred {@link CAPTURE_INSET} points below the top edge on the chroma background, or paints the whole screen in
 * {@link CAPTURE_NO_MATCH} when the component has no such state. The inset gives the device scale, so the crop is resized
 * to the board render's 2x.
 */

export const SIGO_BUNDLE_ID = "sh.sigo.app";
export const CAPTURE_LINK = "sigo://dev/gallery/capture";
/** Launch argument (an iOS user default) carrying the capture link. */
export const CAPTURE_SETTING = "SigoGalleryCapture";
/** Background of the capture screen: a colour no state uses at the screen edge. */
export const CAPTURE_CHROMA = [255, 0, 255] as const;
/** Screen colour when the mobile Gallery has no state for the requested component and board state. */
export const CAPTURE_NO_MATCH = [0, 255, 255] as const;
/** Distance in points between the top edge and the captured state. */
export const CAPTURE_INSET = 20;

const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_POLL_MS = 400;
/** Per-channel tolerance when reading the protocol colours (screenshots go through colour conversion). */
const COLOUR_TOLERANCE = 8;

export type BootedSimulator = { udid: string; name: string; appInstalled: boolean };

/** The simulator commands the source needs; the default runs `xcrun simctl`, tests pass a fake. */
export type SimulatorDriver = {
  /** Booted iOS simulators; throws when the simulator tools are unavailable. */
  devices: () => Promise<BootedSimulator[]>;
  /** (Re)launches the dev build with the capture link. */
  launch: (udid: string, link: string) => Promise<void>;
  screenshot: (udid: string) => Promise<Buffer>;
};

export type SimulatorSourceOptions = {
  /** UDID or name of the simulator to capture on; without it every state is missing (capture relaunches the app). */
  device?: string;
  /** Metro port serving this checkout; without it the dev build uses the port it was built with. */
  metroPort?: number;
  driver?: SimulatorDriver;
  /** How long one state may take to appear and settle. */
  timeoutMs?: number;
  pollMs?: number;
  /** Repository root whose git common dir holds device-locks/<device>.lock; defaults to process.cwd(). */
  lockRoot?: string;
  /** Shared device directory lock override for tests. */
  lock?: DeviceLock;
  /** Agent-device claim check override for tests. */
  claimCheck?: DeviceClaimChecker;
};

const run = promisify(execFile);

let cachedDeveloperDir: string | undefined;

type RunExec = (
  file: string,
  args: string[],
  options?: { env?: NodeJS.ProcessEnv; cwd?: string },
) => Promise<{ stdout: string; stderr: string }>;

/**
 * Discovers installed `/Applications/Xcode*.app/Contents/Developer` paths on macOS
 * (default `/Applications/Xcode.app` first, then versioned bundles sorted newest-first).
 */
export async function discoverXcodeDeveloperDirs({
  appsDir = "/Applications",
  readdirImpl = readdir,
  existsImpl = existsSync,
}: {
  appsDir?: string;
  readdirImpl?: (dir: string) => Promise<string[]>;
  existsImpl?: (path: string) => boolean;
} = {}): Promise<string[]> {
  let entries: string[];
  try {
    entries = await readdirImpl(appsDir);
  } catch {
    // Non-macOS or unreadable /Applications: no fallback candidates.
    return [];
  }
  const xcodeApps = entries
    .filter((entry) => /^Xcode(?:[- ].*)?\.app$/.test(entry))
    .sort((a, b) => {
      if (a === "Xcode.app") return -1;
      if (b === "Xcode.app") return 1;
      return b.localeCompare(a, undefined, { numeric: true });
    });
  return xcodeApps
    .map((app) => join(appsDir, app, "Contents", "Developer"))
    .filter((candidate) => existsImpl(candidate));
}

/**
 * Runs `xcrun simctl ...`, falling back to `/Applications/Xcode*.app/Contents/Developer`
 * on macOS when `xcode-select` points at CommandLineTools and `DEVELOPER_DIR` is unset.
 */
export async function runSimctl(
  args: string[],
  {
    env = process.env,
    platform = process.platform,
    runImpl = run,
    discover = discoverXcodeDeveloperDirs,
  }: {
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    runImpl?: RunExec;
    discover?: () => Promise<string[]>;
  } = {},
): Promise<{ stdout: string; stderr: string }> {
  const effectiveEnv =
    !env.DEVELOPER_DIR && cachedDeveloperDir ? { ...env, DEVELOPER_DIR: cachedDeveloperDir } : env;
  try {
    return await runImpl("xcrun", ["simctl", ...args], { env: effectiveEnv });
  } catch (initialError) {
    if (platform !== "darwin" || env.DEVELOPER_DIR) throw initialError;
    const candidates = await discover();
    for (const developerDir of candidates) {
      if (developerDir === cachedDeveloperDir) continue;
      try {
        const result = await runImpl("xcrun", ["simctl", ...args], {
          env: { ...env, DEVELOPER_DIR: developerDir },
        });
        cachedDeveloperDir = developerDir;
        return result;
      } catch {
        // Try the next installed Xcode bundle before surfacing the original error.
      }
    }
    throw initialError;
  }
}

const simctlListSchema = z.object({
  devices: z.record(
    z.string(),
    z.array(z.object({ udid: z.string(), name: z.string(), state: z.string() })),
  ),
});

export type SimulatorDevice = z.infer<typeof simctlListSchema>["devices"][string][number];

/** Available iOS simulator devices with their state (`Booted`, `Shutdown`, ...); rejects when `xcrun simctl` is missing. */
export async function listIosSimulators(): Promise<SimulatorDevice[]> {
  const { stdout } = await runSimctl(["list", "devices", "available", "--json"]);
  const list = simctlListSchema.parse(JSON.parse(stdout));
  return Object.entries(list.devices)
    .filter(([runtime]) => runtime.includes("iOS"))
    .flatMap(([, devices]) => devices);
}

/** `xcrun simctl`, as in the verify-mobile skill's iOS reference. */
export const simctlDriver = (metroPort?: number): SimulatorDriver => ({
  devices: async () => {
    const booted = (await listIosSimulators()).filter((device) => device.state === "Booted");
    return Promise.all(
      booted.map(async ({ udid, name }) => ({
        udid,
        name,
        appInstalled: await runSimctl(["get_app_container", udid, SIGO_BUNDLE_ID]).then(
          () => true,
          () => false,
        ),
      })),
    );
  },
  launch: async (udid, link) => {
    await runSimctl([
      "launch",
      "--terminate-running-process",
      udid,
      SIGO_BUNDLE_ID,
      ...(metroPort === undefined ? [] : ["-RCT_jsLocation", `localhost:${metroPort}`]),
      `-${CAPTURE_SETTING}`,
      link,
    ]);
  },
  screenshot: async (udid) => {
    const dir = await mkdtemp(join(tmpdir(), "design-simulator-"));
    try {
      const path = join(dir, "screen.png");
      await runSimctl(["io", udid, "screenshot", "--display=primary", "--type=png", path]);
      return await readFile(path);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
});

/** The simulator to capture on, or why there is none. */
async function pickDevice(
  driver: SimulatorDriver,
  wanted: string,
): Promise<{ udid: string } | { problem: string }> {
  let devices: BootedSimulator[];
  try {
    devices = await driver.devices();
  } catch (error) {
    return { problem: `iOS simulator tools are unavailable (${errorMessage(error)})` };
  }
  const device = devices.find((candidate) => [candidate.udid, candidate.name].includes(wanted));
  if (device === undefined)
    return {
      problem: `No booted iOS simulator named ${wanted}; boot it and install the Sigo dev build (see the verify-mobile skill)`,
    };
  if (!device.appInstalled)
    return {
      problem: `${device.name} has no Sigo dev build (${SIGO_BUNDLE_ID}); install one with pnpm --filter @sigo/mobile ios --device ${device.udid}`,
    };
  return device;
}

const stateCode = (state: Record<string, string>) =>
  Object.entries(state)
    .map(([axis, value]) => `${axis}=${value}`)
    .join(" ");

/** The capture link for one request (scheme from the board theme, width from the board frame). */
export function captureLink(request: ConformanceRequest): string {
  if (request.fixture.kind !== "mobile-gallery")
    throw new Error(`Not a mobile-gallery fixture: ${request.fixture.kind}`);
  const params = new URLSearchParams({
    component: request.fixture.component,
    state: stateCode(request.shot.state),
    scheme: request.shot.theme === "light" ? "light" : "dark",
  });
  const width = request.board.size?.width;
  if (width !== undefined) params.set("width", String(width));
  return `${CAPTURE_LINK}?${params.toString()}`;
}

type Screen =
  | { kind: "other" }
  | { kind: "no-match" }
  | { kind: "state"; png: Buffer; raw: Buffer };

/** Reads one screenshot against the capture protocol and crops the state, resized to the board render's scale. */
async function readScreen(png: Buffer): Promise<Screen> {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const pixelIs = (x: number, y: number, colour: readonly number[]) => {
    const offset = (y * info.width + x) * info.channels;
    return colour.every(
      (channel, index) => Math.abs(data[offset + index]! - channel) <= COLOUR_TOLERANCE,
    );
  };
  // Read along the centre column: simulator screenshots mask the rounded display corners.
  const centre = Math.floor(info.width / 2);
  if (pixelIs(centre, 0, CAPTURE_NO_MATCH)) return { kind: "no-match" };
  if (!pixelIs(centre, 0, CAPTURE_CHROMA)) return { kind: "other" };
  let top = 0;
  while (top < info.height && pixelIs(centre, top, CAPTURE_CHROMA)) top += 1;
  if (top === info.height) return { kind: "other" };
  const scale = top / CAPTURE_INSET;
  if (scale < 1) return { kind: "other" };
  let height = 0;
  while (top + height < info.height && !pixelIs(centre, top + height, CAPTURE_CHROMA)) height += 1;
  let left = centre;
  while (left > 0 && !pixelIs(left - 1, top, CAPTURE_CHROMA)) left -= 1;
  let right = centre;
  while (right < info.width && !pixelIs(right, top, CAPTURE_CHROMA)) right += 1;
  const width = right - left;
  const crop = sharp(png).extract({ left, top, width, height });
  const resized = crop.resize(
    Math.round((width / scale) * RENDER_DPR),
    Math.round((height / scale) * RENDER_DPR),
  );
  const raw = await resized.clone().raw().toBuffer();
  return { kind: "state", png: await resized.png().toBuffer(), raw };
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls screenshots until `accept` returns a result or the time runs out. */
async function waitFor<T>(
  shoot: () => Promise<Buffer>,
  accept: (screen: Screen, previous: Screen | undefined) => T | undefined,
  timeoutMs: number,
  pollMs: number,
): Promise<T | undefined> {
  const deadline = Date.now() + timeoutMs;
  let previous: Screen | undefined;
  do {
    const screen = await readScreen(await shoot());
    const result = accept(screen, previous);
    if (result !== undefined) return result;
    previous = screen;
    await delay(pollMs);
  } while (Date.now() < deadline);
  return undefined;
}

/** Capture relaunches the app, so it never picks a simulator on its own (check:affected runs conformance unattended). */
const OPT_IN =
  "iOS simulator capture is opt-in: pass --simulator <UDID|name> of a booted simulator with the Sigo dev build";

const NOT_SHOWN =
  "the dev build never showed the capture screen; is Metro serving this checkout (pnpm --filter @sigo/mobile ios --device <UDID>)?";

const onIos = (request: ConformanceRequest) =>
  request.platforms.some((platform) => platform === "ios" || platform === "ipad");

export function simulatorSource(options: SimulatorSourceOptions = {}): ImplementationSource {
  const driver = options.driver ?? simctlDriver(options.metroPort);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;
  const lockRoot = options.lockRoot ?? process.cwd();
  const lock = options.lock ?? sharedDeviceLock(lockRoot);
  const claimCheck = options.claimCheck ?? sharedDeviceClaim(lockRoot);

  async function captureOne(
    udid: string,
    request: ConformanceRequest,
  ): Promise<ImplementationCapture> {
    const shoot = () => driver.screenshot(udid);
    await driver.launch(udid, captureLink(request));
    const settled = await waitFor<ImplementationCapture>(
      shoot,
      (screen, previous) => {
        if (screen.kind === "no-match")
          return {
            status: "missing",
            reason: `mobile Gallery has no ${request.fixture.kind === "mobile-gallery" ? request.fixture.component : ""} state matching ${stateCode(request.shot.state)}`,
          };
        if (
          screen.kind === "state" &&
          previous?.kind === "state" &&
          screen.raw.equals(previous.raw)
        )
          return { status: "captured", png: screen.png };
        return undefined;
      },
      timeoutMs,
      pollMs,
    );
    return (
      settled ?? { status: "missing", reason: `Simulator: the state did not settle; ${NOT_SHOWN}` }
    );
  }

  return {
    kind: "mobile-gallery",
    // The board frame pads the component and the capture frame carries the screen background: compare content boxes.
    crop: true,
    capture: async (requests) => {
      const captureWith = async (
        device: { udid: string } | { problem: string } | undefined,
      ): Promise<ImplementationCapture[]> => {
        const captures: ImplementationCapture[] = [];
        for (const request of requests) {
          if (!onIos(request)) {
            captures.push({
              status: "missing",
              reason: "Android emulator screenshots are not wired into conformance yet",
            });
          } else if (device === undefined || "problem" in device) {
            captures.push({ status: "missing", reason: device?.problem ?? "No simulator" });
          } else {
            try {
              captures.push(await captureOne(device.udid, request));
            } catch (error) {
              captures.push({ status: "missing", reason: `Simulator: ${errorMessage(error)}` });
            }
          }
        }
        return captures;
      };
      const needed = requests.some(onIos);
      if (!needed) return captureWith(undefined);
      if (options.device === undefined) return captureWith({ problem: OPT_IN });
      const requestedDevice = options.device;
      let releaseRequested: (() => Promise<void>) | undefined;
      try {
        try {
          releaseRequested = await lock.acquire(`design:conformance:${requestedDevice}`, {
            kind: "device",
            id: requestedDevice,
          });
        } catch (error) {
          return captureWith({
            problem: `Shared device lock unavailable: ${errorMessage(error)}`,
          });
        }
        const requestedClaim = await claimCheck(requestedDevice);
        if (requestedClaim.status === "claimed") {
          return captureWith({
            problem: `Device ${requestedDevice} is claimed by ${requestedClaim.holder}${
              requestedClaim.blockedBy === undefined ? "" : ` (${requestedClaim.blockedBy})`
            }; skipping simulator capture.`,
          });
        }
        if (requestedClaim.status === "unknown") {
          return captureWith({
            problem: `Unable to verify agent-device claim for device ${requestedDevice}: ${requestedClaim.reason}; skipping simulator capture.`,
          });
        }
        const device = await pickDevice(driver, requestedDevice);
        if ("problem" in device) return captureWith(device);
        if (device.udid === requestedDevice) return await captureWith(device);
        let releaseCanonical: (() => Promise<void>) | undefined;
        try {
          try {
            releaseCanonical = await lock.acquire(`design:conformance:${device.udid}`, {
              kind: "device",
              id: device.udid,
            });
          } catch (error) {
            return captureWith({
              problem: `Shared device lock unavailable: ${errorMessage(error)}`,
            });
          }
          const canonicalClaim = await claimCheck(device.udid);
          if (canonicalClaim.status === "claimed") {
            return captureWith({
              problem: `Device ${device.udid} is claimed by ${canonicalClaim.holder}${
                canonicalClaim.blockedBy === undefined ? "" : ` (${canonicalClaim.blockedBy})`
              }; skipping simulator capture.`,
            });
          }
          if (canonicalClaim.status === "unknown") {
            return captureWith({
              problem: `Unable to verify agent-device claim for device ${device.udid}: ${canonicalClaim.reason}; skipping simulator capture.`,
            });
          }
          return await captureWith(device);
        } finally {
          if (releaseCanonical !== undefined) await releaseCanonical();
        }
      } finally {
        if (releaseRequested !== undefined) await releaseRequested();
      }
    },
  };
}
