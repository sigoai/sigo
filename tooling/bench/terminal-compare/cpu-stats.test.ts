import { describe, expect, it } from "vitest";

import { parsePsOutput, summarizeCpuSamples, sumProcessTreeCpu } from "./cpu-stats.ts";

describe("cpu-stats", () => {
  it("解析 ps 输出的 pid / ppid / pcpu / command 字段，忽略空行与异常行", () => {
    const raw = [
      "  100     1  12.5 /Applications/Ghostty.app/Contents/MacOS/ghostty",
      "  200   100   4.2 /bin/zsh",
      "  bad line",
      "",
      "  300     1  88.4 /path/Electron Helper (Renderer) --type=renderer",
    ].join("\n");

    expect(parsePsOutput(raw)).toEqual([
      {
        pid: 100,
        ppid: 1,
        cpu: 12.5,
        command: "/Applications/Ghostty.app/Contents/MacOS/ghostty",
      },
      { pid: 200, ppid: 100, cpu: 4.2, command: "/bin/zsh" },
      {
        pid: 300,
        ppid: 1,
        cpu: 88.4,
        command: "/path/Electron Helper (Renderer) --type=renderer",
      },
    ]);
  });

  it("按根 PID 收集进程树并可区分整树总 CPU 与渲染器进程 CPU", () => {
    const table = [
      { pid: 10, ppid: 1, cpu: 5.0, command: "Electron" },
      { pid: 11, ppid: 10, cpu: 62.5, command: "Electron Helper (Renderer) --type=renderer" },
      { pid: 12, ppid: 10, cpu: 24.0, command: "Electron Helper (GPU) --type=gpu-process" },
      { pid: 13, ppid: 10, cpu: 8.5, command: "Electron Helper --type=utility" },
      { pid: 99, ppid: 1, cpu: 40.0, command: "unrelated" },
    ];

    expect(sumProcessTreeCpu(table, 10)).toEqual({
      rootCpu: 5.0,
      totalCpu: 100.0,
      rendererCpu: 62.5,
      gpuCpu: 24.0,
      processCount: 4,
    });
  });

  it("汇总多个 CPU 采样点得到峰值、均值与样本数", () => {
    const summary = summarizeCpuSamples([10, 45.5, 92.0, 52.5]);
    expect(summary).toEqual({
      n: 4,
      mean: 50,
      peak: 92,
      min: 10,
    });
  });

  it("空 CPU 采样抛出错误", () => {
    expect(() => summarizeCpuSamples([])).toThrow("没有 CPU 采样点");
  });
});
