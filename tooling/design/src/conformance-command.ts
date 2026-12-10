import { resolve } from "node:path";
import process from "node:process";

import { readBoards } from "./boards.ts";
import { implementationSources } from "./conformance-sources.ts";
import { CONFORMANCE_RECORD_PATH, recordReport } from "./conformance-status.ts";
import { runConformance, type ConformanceReport, type ConformanceResult } from "./conformance.ts";
import { DEFAULT_DESIGN_SHOTS, DESIGN_SHOTS_ENV } from "./design-shots.ts";
import { PLATFORMS, readManifest, type Platform } from "./manifest.ts";
import { HostFontError } from "./render-shots.ts";

export const CONFORMANCE_USAGE =
  "conformance [board…] [--json] [--record] [--platform p[,p…]] [--out dir] [--shots dir] [--gallery-origin URL] [--simulator UDID|name] [--metro-port port] [--root dir]";

const USAGE = `Usage: ${CONFORMANCE_USAGE}. Compares each manifest state with an implementation target and a fixture against its board render; without boards, every board. Implementation screenshots come from the Gallery (gallery: fixtures), a booted iOS simulator (mobile-gallery: fixtures; --simulator, --metro-port) or the design shot store (e2e: and manual:verify-web|verify-desktop fixtures; --shots, default $${DESIGN_SHOTS_ENV} or ${DEFAULT_DESIGN_SHOTS}). Reports only: exit 0 whatever the outcomes. --record also writes the compared outcomes into ${CONFORMANCE_RECORD_PATH}; run pnpm design:generate afterwards to compute manifest statuses.`;

/** Default output directory, relative to the root. */
export const DEFAULT_CONFORMANCE_OUT = ".scratch/design-conformance";

type Args = {
  boards: string[];
  json: boolean;
  record: boolean;
  out: string | undefined;
  shots: string | undefined;
  platforms: Platform[] | undefined;
  galleryOrigin: string | undefined;
  simulator: string | undefined;
  metroPort: number | undefined;
  root: string | undefined;
};

class UsageError extends Error {}

function parseArgs(args: string[]): Args {
  const parsed: Args = {
    boards: [],
    json: false,
    record: false,
    out: undefined,
    shots: undefined,
    platforms: undefined,
    galleryOrigin: undefined,
    simulator: undefined,
    metroPort: undefined,
    root: undefined,
  };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === undefined || arg === "--") continue;
    if (arg === "--json") {
      parsed.json = true;
      continue;
    }
    if (arg === "--record") {
      parsed.record = true;
      continue;
    }
    if (!arg.startsWith("--")) {
      parsed.boards.push(arg);
      continue;
    }
    const value = args[index + 1];
    if (value === undefined || value.startsWith("--"))
      throw new UsageError(`${arg} is missing a value. ${USAGE}`);
    index += 1;
    if (arg === "--out") parsed.out = value;
    else if (arg === "--shots") parsed.shots = value;
    else if (arg === "--platform") parsed.platforms = parsePlatforms(value);
    else if (arg === "--gallery-origin") parsed.galleryOrigin = value;
    else if (arg === "--simulator") parsed.simulator = value;
    else if (arg === "--metro-port") {
      const port = Number(value);
      if (!Number.isInteger(port) || port <= 0)
        throw new UsageError(`--metro-port must be a port number. ${USAGE}`);
      parsed.metroPort = port;
    } else if (arg === "--root") parsed.root = value;
    else throw new UsageError(`Unknown argument ${arg}. ${USAGE}`);
  }
  return parsed;
}

function parsePlatforms(value: string): Platform[] {
  const names = value.split(",").map((name) => name.trim());
  const unknown = names.filter((name) => !(PLATFORMS as readonly string[]).includes(name));
  if (unknown.length > 0)
    throw new UsageError(
      `Unknown platform ${unknown.join(", ")} (available: ${PLATFORMS.join(", ")}). ${USAGE}`,
    );
  return names as Platform[];
}

const percent = (ratio: number) => `${(ratio * 100).toFixed(2)}%`;

function line(result: ConformanceResult): string {
  const label = `${result.board}/${result.file} [${result.fixture}]`;
  switch (result.status) {
    case "pass":
    case "over-threshold":
      return `  ${result.status === "pass" ? "pass" : "OVER"} ${label}: ${percent(result.diff?.ratio ?? 0)} differ (threshold ${percent(result.threshold)}) -> ${result.images?.sideBySide ?? ""}`;
    case "missing-implementation":
      return `  missing ${label}: ${result.reason ?? ""}`;
    case "exception":
      return `  exception ${label}: ${result.reason ?? ""}`;
  }
}

function printSummary(report: ConformanceReport) {
  const { summary } = report;
  console.log(
    `Design conformance: ${summary.total} state(s): ${summary.pass} pass, ${summary["over-threshold"]} over threshold, ${summary["missing-implementation"]} missing implementation screenshot, ${summary.exception} exception(s).`,
  );
  for (const result of report.results) console.log(line(result));
  console.log(`Report: ${report.out}/report.json`);
}

/** `pnpm design:conformance`: human summary by default, the report JSON on stdout with `--json`. */
export async function runConformanceCommand(repoRoot: string, args: string[]): Promise<void> {
  try {
    const options = parseArgs(args);
    // The record is replaced board by board, so a platform-filtered run would drop the other platforms' outcomes.
    if (options.record && options.platforms !== undefined)
      throw new UsageError(`--record cannot be combined with --platform. ${USAGE}`);
    const root = options.root === undefined ? repoRoot : resolve(options.root);
    const read = readManifest(root);
    if (!read.ok) throw new UsageError(read.problems.join("\n"));
    const { boards } = readBoards(root);
    const unknown = options.boards.filter((name) => !boards.some((board) => board.name === name));
    if (unknown.length > 0) throw new UsageError(`No such boards: ${unknown.join(", ")}`);
    const threshold = read.manifest.conformance?.threshold;
    const report = await runConformance(root, {
      boards,
      entries: read.manifest.entries,
      boardNames: options.boards,
      ...(options.platforms === undefined ? {} : { platforms: options.platforms }),
      sources: implementationSources(root, {
        ...(options.galleryOrigin === undefined ? {} : { galleryOrigin: options.galleryOrigin }),
        shots: resolve(
          root,
          options.shots ?? process.env[DESIGN_SHOTS_ENV] ?? DEFAULT_DESIGN_SHOTS,
        ),
        ...(options.simulator === undefined ? {} : { simulator: options.simulator }),
        ...(options.metroPort === undefined ? {} : { metroPort: options.metroPort }),
      }),
      out: resolve(root, options.out ?? DEFAULT_CONFORMANCE_OUT),
      ...(threshold === undefined ? {} : { defaultThreshold: threshold }),
    });
    if (options.record) recordReport(root, report, options.boards);
    if (options.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      return;
    }
    printSummary(report);
    if (options.record) {
      console.log(
        `Recorded compared outcomes in ${CONFORMANCE_RECORD_PATH}; run pnpm design:generate to compute manifest statuses.`,
      );
    }
  } catch (error) {
    if (error instanceof UsageError || error instanceof HostFontError) {
      console.error(error.message);
      process.exit(1);
    }
    throw error;
  }
}
