// macOS host discovery, per-process CPU/RSS + Physical footprint monitor, and Host daemon Unix socket sampler (SIGO-458).
import { execFile, execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { promisify } from "node:util";

import { z } from "zod";

import { connectedDisplaySchema, type ConnectedDisplayInfo } from "./display-schema.ts";
import {
  countHostDaemonCoreUnixSockets,
  parseFootprintBytesOutput,
  parsePsPidMetrics,
  summarizeProcessResourceSamples,
  type DesktopProcessMap,
  type DesktopResourceSummary,
  type FootprintPidMetric,
  type ProcessResourceTick,
  type PsPidMetric,
  type UnixSocketCount,
} from "./metrics.ts";

const execFileAsync = promisify(execFile);

function runSyncTrimmed(command: string, args: readonly string[], cwd?: string): string {
  return execFileSync(command, [...args], {
    encoding: "utf8",
    ...(cwd !== undefined && { cwd }),
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

export interface HostMetadata {
  readonly machine: string;
  readonly chip: string;
  readonly os: string;
  readonly hcVersion: string;
  readonly sigoCommit: string;
}

/** Collect macOS hardware, OS, `hc`, and git commit metadata for benchmark provenance. */
export function detectHostMetadata(repoDir: string, hcPath: string): HostMetadata {
  const machine = runSyncTrimmed("sysctl", ["-n", "hw.model"]);
  let chip = "Apple Silicon";
  try {
    chip = runSyncTrimmed("sysctl", ["-n", "machdep.cpu.brand_string"]);
  } catch {
    // Fallback on hosts without machdep.cpu.brand_string.
  }
  const productVersion = runSyncTrimmed("sw_vers", ["-productVersion"]);
  const buildVersion = runSyncTrimmed("sw_vers", ["-buildVersion"]);
  const hcVersion = runSyncTrimmed(hcPath, ["--version"]);
  const sigoCommit = runSyncTrimmed("git", ["rev-parse", "--short", "HEAD"], repoDir);
  return {
    machine,
    chip,
    os: `macOS ${productVersion} (${buildVersion})`,
    hcVersion,
    sigoCommit,
  };
}

/** Query connected macOS displays (`localizedName`, `maximumFramesPerSecond`, `backingScaleFactor`, `CGDisplayBounds`). */
export function detectConnectedDisplays(): ConnectedDisplayInfo[] {
  const swiftSource = [
    "import AppKit",
    "import CoreGraphics",
    "import Foundation",
    "var list: [[String: Any]] = []",
    "for s in NSScreen.screens {",
    '  guard let num = s.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber else { continue }',
    "  let id = CGDirectDisplayID(num.uint32Value)",
    "  let b = CGDisplayBounds(id)",
    "  list.append([",
    '    "name": s.localizedName,',
    '    "refreshHz": max(30, s.maximumFramesPerSecond),',
    '    "scaleFactor": Double(s.backingScaleFactor),',
    '    "x": Int(b.origin.x),',
    '    "y": Int(b.origin.y),',
    '    "width": Int(b.size.width),',
    '    "height": Int(b.size.height),',
    "  ])",
    "}",
    "let data = try! JSONSerialization.data(withJSONObject: list)",
    "print(String(data: data, encoding: .utf8)!)",
  ].join("\n");

  const raw = runSyncTrimmed("swift", ["-e", swiftSource]);
  const parsed = z.array(connectedDisplaySchema).safeParse(JSON.parse(raw) as unknown);
  if (!parsed.success) {
    throw new Error(`Invalid macOS display probe JSON: ${raw}`);
  }
  return parsed.data;
}

const ZERO_PS_METRIC: PsPidMetric = { cpuPercent: 0, rssBytes: 0 };

async function samplePsTick(pids: DesktopProcessMap, atMs: number): Promise<ProcessResourceTick> {
  const pidArg = pids.allClientPids.join(",");
  const { stdout } = await execFileAsync("ps", ["-p", pidArg, "-o", "pid=,pcpu=,rss="], {
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
  });
  const map = parsePsPidMetrics(stdout);
  return {
    atMs,
    main: map.get(pids.mainPid) ?? ZERO_PS_METRIC,
    renderer: map.get(pids.rendererPid) ?? ZERO_PS_METRIC,
    gpu: map.get(pids.gpuPid) ?? ZERO_PS_METRIC,
    companion: map.get(pids.hostDaemonPid) ?? ZERO_PS_METRIC,
  };
}

async function sampleFootprintMap(
  pids: DesktopProcessMap,
): Promise<Map<number, FootprintPidMetric>> {
  const args = ["-f", "bytes", "--noCategories"];
  for (const pid of pids.allClientPids) {
    args.push("-p", String(pid));
  }
  try {
    const { stdout } = await execFileAsync("/usr/bin/footprint", args, {
      encoding: "utf8",
      maxBuffer: 4 * 1024 * 1024,
      timeout: 15_000,
    });
    return parseFootprintBytesOutput(stdout);
  } catch {
    // Fall back to RSS when `/usr/bin/footprint` is unavailable or restricted.
    return new Map();
  }
}

export interface DesktopResourceMonitorHandle {
  stop(): Promise<DesktopResourceSummary>;
}

/** Periodically sample CPU % and RSS across the 4 Sigo client PIDs, then snapshot Physical footprint on stop(). */
export function startDesktopResourceMonitor(
  pids: DesktopProcessMap,
  intervalMs = 250,
): DesktopResourceMonitorHandle {
  const samples: ProcessResourceTick[] = [];
  const startedAt = Date.now();
  let stopped = false;
  let inFlight: Promise<void> | undefined;

  const tick = () => {
    if (stopped || inFlight) return;
    inFlight = samplePsTick(pids, Date.now() - startedAt)
      .then((snap) => {
        if (!stopped) samples.push(snap);
      })
      .catch(() => {
        // Ignore a single transient `ps` read failure.
      })
      .finally(() => {
        inFlight = undefined;
      });
  };

  tick();
  const timer = setInterval(tick, intervalMs);

  return {
    async stop(): Promise<DesktopResourceSummary> {
      stopped = true;
      clearInterval(timer);
      if (inFlight) await inFlight;
      if (samples.length === 0) {
        const fallback = await samplePsTick(pids, Date.now() - startedAt).catch(() => ({
          atMs: Date.now() - startedAt,
          main: ZERO_PS_METRIC,
          renderer: ZERO_PS_METRIC,
          gpu: ZERO_PS_METRIC,
          companion: ZERO_PS_METRIC,
        }));
        samples.push(fallback);
      }
      const footprints = await sampleFootprintMap(pids);
      return summarizeProcessResourceSamples(samples, footprints, pids);
    },
  };
}

/** Count open Unix domain sockets from Host daemon UtilityProcess to the isolated local `herdr-core` PID. */
export async function sampleHostDaemonUnixSockets(params: {
  readonly hostDaemonPid: number;
  readonly hostCorePid: number;
  readonly hostSocketPath: string;
}): Promise<UnixSocketCount> {
  const candidates = [params.hostSocketPath];
  try {
    const resolved = realpathSync(params.hostSocketPath);
    if (resolved !== params.hostSocketPath) candidates.push(resolved);
  } catch {
    // Socket file path is already canonical or temporarily unreachable.
  }

  let stdout = "";
  try {
    const res = await execFileAsync(
      "/usr/sbin/lsof",
      ["-U", "-a", "-p", `${params.hostDaemonPid},${params.hostCorePid}`, "-Fpfdn"],
      {
        encoding: "utf8",
        maxBuffer: 4 * 1024 * 1024,
        timeout: 10_000,
      },
    );
    stdout = res.stdout;
  } catch (error: unknown) {
    if (error instanceof Error && "stdout" in error && typeof error.stdout === "string") {
      stdout = error.stdout;
    }
  }

  return countHostDaemonCoreUnixSockets({
    lsofOutput: stdout,
    hostDaemonPid: params.hostDaemonPid,
    corePid: params.hostCorePid,
    socketPaths: candidates,
  });
}
