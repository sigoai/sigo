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
  runSimctl,
  simulatorSource,
  type BootedSimulator,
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

const FAST = { pollMs: 1, timeoutMs: 2000, device: IPHONE.udid };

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
