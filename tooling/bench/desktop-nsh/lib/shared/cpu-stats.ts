// Process and process-tree CPU sampling parser and statistics (SIGO-318): records peak and mean CPU for the Sigo renderer / full Electron tree and Ghostty.

export interface PsRow {
  readonly pid: number;
  readonly ppid: number;
  readonly cpu: number;
  readonly command: string;
}

export interface TreeCpuSnapshot {
  readonly rootCpu: number;
  readonly totalCpu: number;
  readonly rendererCpu: number;
  readonly gpuCpu: number;
  readonly processCount: number;
}

export interface CpuSummary {
  readonly n: number;
  readonly mean: number;
  readonly peak: number;
  readonly min: number;
}

/** Parse the output of `ps -axo pid=,ppid=,pcpu=,command=`. */
export function parsePsOutput(raw: string): PsRow[] {
  const rows: PsRow[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = /^(\d+)\s+(\d+)\s+(\d+(?:\.\d+)?)\s+(.+)$/.exec(trimmed);
    if (!match) continue;
    const pid = Number(match[1]);
    const ppid = Number(match[2]);
    const cpu = Number(match[3]);
    const command = match[4] ?? "";
    if (!Number.isFinite(pid) || !Number.isFinite(ppid) || !Number.isFinite(cpu)) continue;
    rows.push({ pid, ppid, cpu, command });
  }
  return rows;
}

/** Traverse the child process tree from root PID and aggregate total CPU, renderer CPU, and GPU process CPU. */
export function sumProcessTreeCpu(rows: readonly PsRow[], rootPid: number): TreeCpuSnapshot {
  const byParent = new Map<number, PsRow[]>();
  const byPid = new Map<number, PsRow>();
  for (const row of rows) {
    byPid.set(row.pid, row);
    const list = byParent.get(row.ppid) ?? [];
    list.push(row);
    byParent.set(row.ppid, list);
  }
  const root = byPid.get(rootPid);
  if (!root) return { rootCpu: 0, totalCpu: 0, rendererCpu: 0, gpuCpu: 0, processCount: 0 };

  const visited = new Set<number>();
  const queue: PsRow[] = [root];
  let totalCpu = 0;
  let rendererCpu = 0;
  let gpuCpu = 0;

  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || visited.has(current.pid)) continue;
    visited.add(current.pid);
    totalCpu += current.cpu;
    if (current.command.includes("--type=renderer") || current.command.includes("(Renderer)")) {
      rendererCpu += current.cpu;
    }
    if (current.command.includes("--type=gpu-process") || current.command.includes("(GPU)")) {
      gpuCpu += current.cpu;
    }
    for (const child of byParent.get(current.pid) ?? []) {
      if (!visited.has(child.pid)) queue.push(child);
    }
  }

  return {
    rootCpu: root.cpu,
    totalCpu,
    rendererCpu,
    gpuCpu,
    processCount: visited.size,
  };
}

/** Summarize the mean, peak, and minimum of a CPU sample sequence. */
export function summarizeCpuSamples(samples: readonly number[]): CpuSummary {
  if (samples.length === 0) throw new Error("没有 CPU 采样点，无法统计");
  let peak = Number.NEGATIVE_INFINITY;
  let min = Number.POSITIVE_INFINITY;
  let sum = 0;
  for (const value of samples) {
    if (value > peak) peak = value;
    if (value < min) min = value;
    sum += value;
  }
  return {
    n: samples.length,
    mean: sum / samples.length,
    peak,
    min,
  };
}
