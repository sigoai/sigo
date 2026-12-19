// Pure parsers for macOS process CPU time (`ps -o time=`), WebKit XPC helper discovery
// (`lsappinfo list`), and memory footprint / RSS aggregation (SIGO-1058 Gates 2, 5, 9).

export interface PsTimeRow {
  readonly pid: number;
  readonly ppid: number;
  readonly cpuPct: number;
  readonly cpuTimeSec: number;
  readonly rssKiB: number;
  readonly comm: string;
}

/**
 * Parse macOS `ps` cumulative CPU time strings (`MM:SS.cc`, `HH:MM:SS`, or `D-HH:MM:SS`) into seconds.
 */
export function parsePsCpuTimeSeconds(raw: string): number {
  const trimmed = raw.trim();
  const dayMatch = /^(\d+)-(\d+):(\d+):(\d+(?:\.\d+)?)$/.exec(trimmed);
  if (dayMatch) {
    return (
      Number(dayMatch[1]) * 86_400 +
      Number(dayMatch[2]) * 3_600 +
      Number(dayMatch[3]) * 60 +
      Number(dayMatch[4])
    );
  }
  const hmsMatch = /^(\d+):(\d+):(\d+(?:\.\d+)?)$/.exec(trimmed);
  if (hmsMatch) {
    return Number(hmsMatch[1]) * 3_600 + Number(hmsMatch[2]) * 60 + Number(hmsMatch[3]);
  }
  const msMatch = /^(\d+):(\d+(?:\.\d+)?)$/.exec(trimmed);
  if (msMatch) {
    return Number(msMatch[1]) * 60 + Number(msMatch[2]);
  }
  throw new Error(`Unrecognized ps CPU time format: "${raw}"`);
}

/** Parse `ps -Ao pid=,ppid=,pcpu=,time=,rss=,comm=` output. */
export function parsePsTimeTable(raw: string): PsTimeRow[] {
  const rows: PsTimeRow[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = /^(\d+)\s+(\d+)\s+(\d+(?:\.\d+)?)\s+([0-9:.-]+)\s+(\d+)\s+(.*)$/.exec(trimmed);
    if (!match) continue;
    const pid = Number(match[1]);
    const ppid = Number(match[2]);
    const cpuPct = Number(match[3]);
    const rssKiB = Number(match[5]);
    const comm = (match[6] ?? "").trim();
    if (!Number.isFinite(pid) || !Number.isFinite(ppid) || !Number.isFinite(cpuPct)) continue;
    let cpuTimeSec: number;
    try {
      cpuTimeSec = parsePsCpuTimeSeconds(match[4] ?? "");
    } catch {
      continue;
    }
    rows.push({ pid, ppid, cpuPct, cpuTimeSec, rssKiB, comm });
  }
  return rows;
}

/** Collect all descendant PIDs (including roots) from a `ps` process table. */
export function collectDescendantPids(
  rows: readonly { readonly pid: number; readonly ppid: number }[],
  rootPids: readonly number[],
): Set<number> {
  const byParent = new Map<number, number[]>();
  for (const row of rows) {
    const list = byParent.get(row.ppid) ?? [];
    list.push(row.pid);
    byParent.set(row.ppid, list);
  }
  const visited = new Set<number>();
  const queue = rootPids.filter((p) => p > 0);
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined || visited.has(current)) continue;
    visited.add(current);
    for (const child of byParent.get(current) ?? []) {
      if (!visited.has(child)) queue.push(child);
    }
  }
  return visited;
}

export interface WebKitHelperProcess {
  readonly pid: number;
  readonly name: string;
}

/**
 * Parse `lsappinfo list` output to find launchd-parented WebKit XPC helper processes belonging to
 * `<appName>` (`<appName> Web Content`, `<appName> Graphics and Media`, `<appName> Networking`).
 */
export function parseLsAppInfoWebKitHelpers(
  raw: string,
  appDisplayName: string,
): WebKitHelperProcess[] {
  const suffixes = [" Web Content", " Graphics and Media", " Networking"];
  const helpers: WebKitHelperProcess[] = [];
  let activeName: string | undefined;

  for (const line of raw.split("\n")) {
    const headerMatch = /^\s*\d+\)\s+"([^"]+)"/.exec(line);
    if (headerMatch) {
      const candidate = headerMatch[1] ?? "";
      const matched = suffixes.some((suffix) => candidate === `${appDisplayName}${suffix}`);
      activeName = matched ? candidate : undefined;
      continue;
    }
    if (activeName) {
      const pidMatch = /\bpid\s*=\s*(\d+)/.exec(line);
      if (pidMatch) {
        const pid = Number(pidMatch[1]);
        if (Number.isInteger(pid) && pid > 0) {
          helpers.push({ pid, name: activeName });
        }
        activeName = undefined;
      }
    }
  }
  return helpers;
}

/**
 * Parse macOS `ps -M -p <pid>` output and return the main thread's `%CPU` (first thread row).
 * On macOS, `ps -M` prints a fixed header (`USER PID TT %CPU STAT PRI STIME UTIME COMMAND`)
 * followed by one line per Mach thread starting with the main thread.
 */
export function parseMacPsMainThreadCpu(raw: string): number {
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("USER ")) continue;
    const parts = trimmed.split(/\s+/);
    const cpuToken = parts[3];
    if (!cpuToken) continue;
    const value = Number(cpuToken);
    if (Number.isFinite(value)) return value;
  }
  return 0;
}

/** Compute nearest-rank percentile (q in [0, 1]) over a non-empty numeric array. */
export function percentileRank(values: readonly number[], q: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * q) - 1));
  return sorted[index] ?? 0;
}

/** Median of a numeric sequence (returns 0 if empty). */
export function medianOf(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? 0;
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}
