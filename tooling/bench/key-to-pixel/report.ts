// Render multiple measurement runs into a Markdown report: latency distribution by terminal x refresh rate, environment, and rerun commands.
import { compareCalibration, type Calibration } from "./calibration.ts";
import { detectGlyph, type DetectOptions } from "./detect.ts";
import type { RunFile } from "./run-file.ts";
import { summarizeLatencies, type LatencySummary } from "./stats.ts";

export type ReportEnv = {
  machine: string;
  os: string;
  sigoCommit: string;
};

export type RunAnalysis = {
  run: RunFile;
  latenciesMs: number[];
  misses: number;
  unstable: number;
  summary: LatencySummary | null;
};

export function analyzeRun(run: RunFile, options: DetectOptions): RunAnalysis {
  const latenciesMs: number[] = [];
  let misses = 0;
  let unstable = 0;
  for (const sample of run.samples) {
    const detection = detectGlyph(sample, options);
    if (detection.kind === "hit") latenciesMs.push(detection.latencyMs);
    else if (detection.kind === "miss") misses += 1;
    else unstable += 1;
  }
  const summary = latenciesMs.length > 0 ? summarizeLatencies(latenciesMs) : null;
  return { run, latenciesMs, misses, unstable, summary };
}

// Ticket requires at least 100 samples per terminal and refresh rate.
const MIN_SAMPLES = 100;

const ms = (value: number): string => value.toFixed(1);

function row(analysis: RunAnalysis): string {
  const { meta } = analysis.run;
  const s = analysis.summary;
  const dist = s
    ? [ms(s.p50), ms(s.p95), ms(s.p99), ms(s.min), ms(s.max)]
    : ["—", "—", "—", "—", "—"];
  const cells = [
    meta.terminal,
    meta.appVersion,
    `${meta.refreshHz} Hz`,
    String(s?.n ?? 0),
    String(analysis.misses),
    String(analysis.unstable),
    ...dist,
  ];
  return `| ${cells.join(" | ")} |`;
}

function calibrationSection(
  analyses: readonly RunAnalysis[],
  calibrations: readonly Calibration[],
): string[] {
  const header = [
    "## 误差校准",
    "",
    "手机慢动作抽查（物理按键压到底到字符亮起）对比自动工具同终端同刷新率的 p50，差值在一个显示帧以内为一致。",
    "",
  ];
  if (calibrations.length === 0) return [...header, "- 尚无慢动作抽查数据。", ""];
  const rows = calibrations.map((calibration) => {
    const match = analyses.find(
      (a) =>
        a.run.meta.terminal === calibration.terminal &&
        a.run.meta.refreshHz === calibration.refreshHz,
    );
    if (!match?.summary) {
      return {
        line: `| ${calibration.terminal} | ${calibration.refreshHz} Hz | ${calibration.presses.length} | — | — | — | — | 缺自动测量 |`,
        ok: false,
      };
    }
    const r = compareCalibration(calibration, match.summary.p50);
    const cells = [
      calibration.terminal,
      `${calibration.refreshHz} Hz`,
      String(calibration.presses.length),
      ms(r.slowMotionP50),
      ms(r.toolP50),
      ms(r.deltaMs),
      ms(r.frameBudgetMs),
      r.withinOneFrame ? "一致" : "超差",
    ];
    return { line: `| ${cells.join(" | ")} |`, ok: r.withinOneFrame };
  });
  return [
    ...header,
    "| 终端 | 刷新率 | 抽查次数 | 慢动作 p50 ms | 工具 p50 ms | 差值 ms | 1 帧 ms | 判定 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...rows.map((r) => r.line),
    "",
    ...(rows.every((r) => r.ok)
      ? []
      : [
          "超差项须在下方写明偏差来源（键盘扫描与 USB 轮询、面板扫描位置、像素响应、视频帧量化 ±1 帧）。",
          "",
        ]),
  ];
}

export function renderReport(
  runs: readonly RunFile[],
  env: ReportEnv,
  options: DetectOptions,
  calibrations: readonly Calibration[] = [],
): string {
  const analyses = runs
    .map((run) => analyzeRun(run, options))
    .toSorted(
      (a, b) =>
        b.run.meta.refreshHz - a.run.meta.refreshHz ||
        a.run.meta.terminal.localeCompare(b.run.meta.terminal),
    );
  const warnings = analyses
    .filter((a) => (a.summary?.n ?? 0) < MIN_SAMPLES)
    .map(
      (a) =>
        `- 注意：${a.run.meta.terminal} @ ${a.run.meta.refreshHz} Hz 只有 ${a.summary?.n ?? 0} 个有效样本，不足 ${MIN_SAMPLES}`,
    );
  const lines = [
    "# 按键到像素同机对比",
    "",
    `检测阈值：变化像素 ≥ ${options.minChangedPixels}，超时 ${options.timeoutMs} ms。延迟 = 合成按键注入时刻到 ScreenCaptureKit 报告该帧上屏时刻；不含面板扫描与像素响应，见「误差校准」。`,
    "",
    "| 终端 | 版本 | 刷新率 | 有效样本 | 未命中 | 不稳定 | p50 ms | p95 ms | p99 ms | 最小 ms | 最大 ms |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...analyses.map(row),
    "",
    ...warnings,
    ...(warnings.length > 0 ? [""] : []),
    ...calibrationSection(analyses, calibrations),
    "## 环境",
    "",
    `- 机型：${env.machine}`,
    `- 系统：${env.os}`,
    `- Sigo 提交：${env.sigoCommit}`,
    "",
    "| 终端 | 版本 | 显示器 | 窗口（pt） | 字体 | 开始时间 |",
    "| --- | --- | --- | --- | --- | --- |",
    ...analyses.map(
      ({ run: { meta } }) =>
        `| ${meta.terminal} | ${meta.appVersion} | ${meta.display} | ${meta.window.width}×${meta.window.height} | ${meta.font} | ${meta.startedAt} |`,
    ),
    "",
    "## 复跑命令",
    "",
    "```sh",
    ...analyses.map(({ run: { meta } }) => meta.command),
    "```",
  ];
  return `${lines.join("\n")}\n`;
}
