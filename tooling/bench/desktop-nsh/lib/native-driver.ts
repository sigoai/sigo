// Compiled Swift driver cache and typed Node wrapper around `helpers/desktop-driver.swift`.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { z } from "zod";

const BENCH_DIR = resolve(import.meta.dirname, "..");
const DRIVER_SOURCE = join(BENCH_DIR, "helpers", "desktop-driver.swift");
const CACHE_BIN_DIR = resolve(BENCH_DIR, "../../../.scratch/desktop-nsh-bench/bin");

export const resizeAuditJsonSchema = z.object({
  mode: z.literal("resize"),
  frames_total: z.number().int().nonnegative(),
  size_changes: z.number().int().nonnegative(),
  divider_frames_detected: z.number().int().nonnegative(),
  divider_x_min_px: z.number().nonnegative(),
  divider_x_max_px: z.number().nonnegative(),
  divider_span_px: z.number().nonnegative(),
  divider_reversal_px: z.number().nonnegative(),
  blank_frames: z.number().int().nonnegative(),
  stale_after_size_change: z.number().int().nonnegative(),
  pass: z.boolean(),
});
export type ResizeAuditJson = z.infer<typeof resizeAuditJsonSchema>;

export const tearAuditJsonSchema = z.object({
  mode: z.literal("tear"),
  frames_total: z.number().int().nonnegative(),
  valid_bar_frames: z.number().int().nonnegative(),
  torn_frames: z.number().int().nonnegative(),
  pass: z.boolean(),
});
export type TearAuditJson = z.infer<typeof tearAuditJsonSchema>;

export const captureManifestSchema = z.object({
  pid: z.number().int().positive(),
  fps: z.number().int().positive(),
  duration_ms: z.number().int().positive(),
  display_mode: z.boolean(),
  frame_gaps_ms: z.array(z.number()),
  frames: z.array(
    z.object({
      index: z.number().int().nonnegative(),
      file: z.string(),
      pts: z.number(),
      w: z.number().int().positive(),
      h: z.number().int().positive(),
    }),
  ),
});
export type CaptureManifest = z.infer<typeof captureManifestSchema>;

/** Return path to the compiled `desktop-driver` binary, building and caching by source hash if needed. */
export function ensureDesktopDriverBinary(): string {
  const hash = createHash("sha256").update(readFileSync(DRIVER_SOURCE)).digest("hex").slice(0, 12);
  const binPath = join(CACHE_BIN_DIR, `desktop-driver-${hash}`);
  if (!existsSync(binPath)) {
    mkdirSync(CACHE_BIN_DIR, { recursive: true });
    execFileSync(
      "swiftc",
      [
        "-O",
        "-parse-as-library",
        "-framework",
        "AppKit",
        "-framework",
        "ApplicationServices",
        "-framework",
        "CoreGraphics",
        "-framework",
        "CoreMedia",
        "-framework",
        "CoreVideo",
        "-framework",
        "ImageIO",
        "-framework",
        "ScreenCaptureKit",
        "-framework",
        "UniformTypeIdentifiers",
        DRIVER_SOURCE,
        "-o",
        binPath,
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
  }
  return binPath;
}

export function runDriver(args: readonly string[], timeoutMs = 60_000): string {
  const bin = ensureDesktopDriverBinary();
  return execFileSync(bin, [...args], {
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

export function spawnDriverCapture(params: {
  readonly pid: number;
  readonly durationMs: number;
  readonly fps: number;
  readonly outDir: string;
  readonly display?: boolean;
  readonly timestampsOnly?: boolean;
}): ChildProcess {
  const bin = ensureDesktopDriverBinary();
  const args = [
    "capture-frames",
    String(params.pid),
    String(params.durationMs),
    String(params.fps),
    params.outDir,
    ...(params.display ? ["--display"] : []),
    ...(params.timestampsOnly ? ["--timestamps-only"] : []),
  ];
  return spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
}

export function auditResizeFrames(
  framesDir: string,
  outPath: string,
  leftwardDrag = false,
): ResizeAuditJson {
  const raw = runDriver(
    ["audit-resize", framesDir, "--out", outPath, ...(leftwardDrag ? ["--leftward-drag"] : [])],
    120_000,
  );
  return resizeAuditJsonSchema.parse(JSON.parse(raw) as unknown);
}

export function auditTearFrames(framesDir: string, outPath: string): TearAuditJson {
  const raw = runDriver(["audit-tear", framesDir, "--out", outPath], 120_000);
  return tearAuditJsonSchema.parse(JSON.parse(raw) as unknown);
}

export function readCaptureManifest(framesDir: string): CaptureManifest {
  const raw = readFileSync(join(framesDir, "manifest.json"), "utf8");
  return captureManifestSchema.parse(JSON.parse(raw) as unknown);
}
