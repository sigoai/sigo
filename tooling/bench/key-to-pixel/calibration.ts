// Mobile slow-motion spot check: manually count the frame numbers for key bottom-out and glyph appearance from high-fps video,
// convert to latency, and compare against the automated tool's median at the same terminal and refresh rate; delta should be within one display frame.
import { z } from "zod";

import { summarizeLatencies } from "./stats.ts";

export const calibrationSchema = z.object({
  terminal: z.string().min(1),
  refreshHz: z.number().positive(),
  fps: z.number().positive(),
  presses: z
    .array(
      z
        .object({
          keyFrame: z.number().int().nonnegative(),
          glyphFrame: z.number().int().nonnegative(),
        })
        .refine((p) => p.glyphFrame >= p.keyFrame, "glyphFrame 不能早于 keyFrame"),
    )
    .min(1),
});

export type Calibration = z.infer<typeof calibrationSchema>;

export type CalibrationResult = {
  calibration: Calibration;
  slowMotionP50: number;
  toolP50: number;
  // Slow-motion minus tool; positive means the tool undercounted by this amount (panel scan, pixel response, keyboard scan)
  deltaMs: number;
  frameBudgetMs: number;
  withinOneFrame: boolean;
};

export function parseCalibrations(text: string): Calibration[] {
  const parsed = z.array(calibrationSchema).safeParse(JSON.parse(text) as unknown);
  if (!parsed.success) throw new Error(`慢动作抽查文件格式不对：${parsed.error.message}`);
  return parsed.data;
}

export function compareCalibration(calibration: Calibration, toolP50: number): CalibrationResult {
  const latencies = calibration.presses.map(
    (p) => ((p.glyphFrame - p.keyFrame) * 1000) / calibration.fps,
  );
  const slowMotionP50 = summarizeLatencies(latencies).p50;
  const deltaMs = slowMotionP50 - toolP50;
  const frameBudgetMs = 1000 / calibration.refreshHz;
  return {
    calibration,
    slowMotionP50,
    toolP50,
    deltaMs,
    frameBudgetMs,
    withinOneFrame: Math.abs(deltaMs) <= frameBudgetMs,
  };
}
