// Seam 3 measurement helpers (SIGO-182): distribution stats, local calibration baseline, and simulated agent output.
// Calibration and output lines follow the SIGO-154 seam A gate (removed with the old renderer in SIGO-187) so normalized values stay comparable to the old baseline.

export interface Distribution {
  readonly p50: number;
  readonly p95: number;
  readonly p99: number;
  readonly max: number;
  readonly mean: number;
  readonly n: number;
}

function quantile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return Number.NaN;
  const index = Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1);
  return sorted[Math.max(0, index)] ?? Number.NaN;
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function distribution(samples: readonly number[]): Distribution {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((total, value) => total + value, 0);
  return {
    p50: round(quantile(sorted, 0.5)),
    p95: round(quantile(sorted, 0.95)),
    p99: round(quantile(sorted, 0.99)),
    max: round(sorted.at(-1) ?? Number.NaN),
    mean: round(sum / sorted.length),
    n: sorted.length,
  };
}

/** Wait for the next animation frame and return the callback start timestamp. */
export function frame(): Promise<number> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => resolve(performance.now()));
  });
}

/**
 * Local calibration baseline: median Canvas 2D draw time for an 80x24 full screen (background fills + glyphs),
 * matching the terminal-view gate algorithm. Gates compare "duration / baseline" to cancel out machine and browser backend speed differences.
 */
export function calibrate(
  cellSize: { width: number; height: number },
  batches = 8,
  perBatch = 6,
): number {
  const cols = 80;
  const rows = 24;
  const scale = window.devicePixelRatio || 1;
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(cols * cellSize.width * scale);
  canvas.height = Math.ceil(rows * cellSize.height * scale);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("标尺取不到 2d 上下文");
  context.scale(scale, scale);
  context.font = "16px monospace";
  context.textBaseline = "alphabetic";
  const glyphs = "abcdefghijklmnopqrstuvwxyz0123456789{}[]()<>=+-*/";
  const samples: number[] = [];
  let round = 0;
  for (let batch = 0; batch < batches; batch += 1) {
    const begin = performance.now();
    for (let repeat = 0; repeat < perBatch; repeat += 1, round += 1) {
      for (let row = 0; row < rows; row += 1) {
        for (let col = 0; col < cols; col += 1) {
          context.fillStyle = (row + col + round) % 7 === 0 ? "#203040" : "#101010";
          context.fillRect(
            col * cellSize.width,
            row * cellSize.height,
            cellSize.width,
            cellSize.height,
          );
          context.fillStyle = "#f0f0f0";
          context.fillText(
            glyphs[(row * cols + col + round) % glyphs.length] ?? "x",
            col * cellSize.width,
            row * cellSize.height + cellSize.height - 4,
          );
        }
      }
      context.getImageData(0, 0, 1, 1);
    }
    samples.push((performance.now() - begin) / perBatch);
  }
  return distribution(samples).p50;
}

/** Simulated agent output line (matching the terminal-view gate): SGR colors, mixed CJK/Latin, and trailing newline. */
export function outputLine(seed: number): string {
  const colors = [31, 32, 33, 34, 35, 36, 0];
  const words = ["const", "value", "终端", "render", "=>", "await", "输入法", "frame", "42", "{}"];
  let line = "";
  for (let step = 0; step < 12; step += 1) {
    const index = seed + step * 7;
    line += `\x1b[${colors[index % colors.length] ?? 0}m${words[index % words.length] ?? "x"}\x1b[0m `;
  }
  return `${line}\r\n`;
}
