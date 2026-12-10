// Pure before/after 94-pane desktop benchmark comparison formatter (SIGO-463).
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";

import {
  fmt,
  formatEffectiveRate,
  formatK2pDriverCell,
  formatReportK2pDriverSummary,
  formatVerifiedDomSummary,
  workbench94ReportSchema,
  type K2pTierResult,
  type Workbench94Report,
  type WorkloadMeasurement,
} from "./report.ts";

export interface ComparisonRenderOptions {
  readonly notes?: readonly string[];
}

function fmtSigned(delta: number, digits = 1, suffix = ""): string {
  if (!Number.isFinite(delta)) return "n/a";
  const sign = delta > 0 ? "+" : "";
  return `${sign}${delta.toFixed(digits)}${suffix}`;
}

function fmtPercentDelta(
  before: number | null | undefined,
  after: number | null | undefined,
): string {
  if (
    before === null ||
    before === undefined ||
    after === null ||
    after === undefined ||
    !Number.isFinite(before) ||
    !Number.isFinite(after)
  ) {
    return "n/a";
  }
  if (before === 0) {
    return after === 0 ? "0.0%" : "n/a";
  }
  const pct = ((after - before) / before) * 100;
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(1)}%`;
}

function fmtDeltaWithPercent(
  before: number | null | undefined,
  after: number | null | undefined,
  digits = 1,
  unitSuffix = "",
): string {
  if (
    before === null ||
    before === undefined ||
    after === null ||
    after === undefined ||
    !Number.isFinite(before) ||
    !Number.isFinite(after)
  ) {
    return "n/a";
  }
  const delta = after - before;
  return `${fmtSigned(delta, digits, unitSuffix)} (${fmtPercentDelta(before, after)})`;
}

function findMatchingK2p(
  tiers: readonly K2pTierResult[],
  requestedHz: number,
): K2pTierResult | undefined {
  return tiers.find((t) => t.requestedHz === requestedHz);
}

function attachCell(a: WorkloadMeasurement["attach"]): string {
  return a ? `${a.channels} (${a.observe} / ${a.active})` : "n/a";
}

function attachRatio(a: WorkloadMeasurement["attach"]): string {
  return a && a.mountedTerminals > 0 ? (a.channels / a.mountedTerminals).toFixed(2) : "n/a";
}

function assertApplesToApplesReports(before: Workbench94Report, after: Workbench94Report): void {
  if (
    before.env.windowPt.width !== after.env.windowPt.width ||
    before.env.windowPt.height !== after.env.windowPt.height
  ) {
    throw new Error(
      `Incompatible windowPt for comparison: before=${before.env.windowPt.width}x${before.env.windowPt.height}, after=${after.env.windowPt.width}x${after.env.windowPt.height}.`,
    );
  }
  const bCfg = before.topology.configured;
  const aCfg = after.topology.configured;
  if (bCfg.totalMountedTabs !== aCfg.totalMountedTabs) {
    throw new Error(
      `Incompatible totalMountedTabs for comparison: before=${bCfg.totalMountedTabs}, after=${aCfg.totalMountedTabs}.`,
    );
  }
  if (bCfg.totalMountedPanes !== aCfg.totalMountedPanes) {
    throw new Error(
      `Incompatible totalMountedPanes for comparison: before=${bCfg.totalMountedPanes}, after=${aCfg.totalMountedPanes}.`,
    );
  }
  if (bCfg.localTotalTerminals !== aCfg.localTotalTerminals) {
    throw new Error(
      `Incompatible localTotalTerminals for comparison: before=${bCfg.localTotalTerminals}, after=${aCfg.localTotalTerminals}.`,
    );
  }
}

/** Render a same-machine before/after 94-pane benchmark Markdown comparison report. */
export function renderWorkbench94ComparisonMarkdown(
  before: Workbench94Report,
  after: Workbench94Report,
  options?: ComparisonRenderOptions,
): string {
  assertApplesToApplesReports(before, after);
  const afterById = new Map(after.workloads.map((w) => [w.id, w] as const));
  const pairs: Array<{
    readonly before: WorkloadMeasurement;
    readonly after: WorkloadMeasurement;
  }> = [];
  for (const b of before.workloads) {
    const a = afterById.get(b.id);
    if (!a) {
      throw new Error(`Post-change report is missing workload "${b.id}" present in baseline.`);
    }
    pairs.push({ before: b, after: a });
  }

  const cfg = after.topology.configured;
  const dom = after.topology.verifiedDom;
  const scaleTag = `${after.env.retinaDisplay.scaleFactor}x Retina`;

  const lines: string[] = [
    `# Sigo 94-Pane Production-Scale Before/After Benchmark Comparison (${before.ticket} -> ${after.ticket})`,
    "",
    "## Provenance & Apples-to-Apples Parity",
    "",
    "| Dimension | Pre-Change Baseline (`" +
      before.ticket +
      "`) | Post-Change Integrated (`" +
      after.ticket +
      "`) |",
    "| --- | --- | --- |",
    `| **Commit** | \`${before.env.sigoCommit}\` | \`${after.env.sigoCommit}\` |`,
    `| **Measured at** | \`${before.measuredAt}\` | \`${after.measuredAt}\` |`,
    `| **Host & OS** | ${before.env.machine} (${before.env.chip}), ${before.env.os} | ${after.env.machine} (${after.env.chip}), ${after.env.os} |`,
    `| **Runtime** | \`${before.env.hcVersion}\` / Electron \`${before.env.electronVersion}\` | \`${after.env.hcVersion}\` / Electron \`${after.env.electronVersion}\` |`,
    `| **Window & Display** | ${before.env.windowPt.width}x${before.env.windowPt.height} pt (${before.env.retinaDisplay.scaleFactor}x Retina, DPR=${before.topology.verifiedDom.devicePixelRatio}) | ${after.env.windowPt.width}x${after.env.windowPt.height} pt (${scaleTag}, DPR=${dom.devicePixelRatio}) |`,
    `| **key-to-pixel Driver** | ${formatReportK2pDriverSummary(before)} | ${formatReportK2pDriverSummary(after)} |`,
    `| **Mounted Topology** | ${before.topology.configured.totalMountedTabs} mounted Tabs / ${before.topology.configured.totalMountedPanes} mounted Panes (DOM: ${formatVerifiedDomSummary(before.topology.verifiedDom)}) | ${cfg.totalMountedTabs} mounted Tabs / ${cfg.totalMountedPanes} mounted Panes (DOM: ${formatVerifiedDomSummary(dom)}) |`,
    `| **Local + Remote Cores** | ${before.topology.configured.localSpaces} local Projects (${before.topology.configured.localMountedLivePanes} live + ${before.topology.configured.localMountedFinishedPanes} finished mounted; directory ${before.topology.configured.localLiveTerminals} live + ${before.topology.configured.localFinishedTerminals} finished) + ${before.topology.configured.remoteSpaces} remote Project (${before.topology.configured.remoteMountedPanes} live) | ${cfg.localSpaces} local Projects (${cfg.localMountedLivePanes} live + ${cfg.localMountedFinishedPanes} finished mounted; directory ${cfg.localLiveTerminals} live + ${cfg.localFinishedTerminals} finished) + ${cfg.remoteSpaces} remote Project (${cfg.remoteMountedPanes} live) |`,
    "",
    "## 1. Per-Workload Process CPU Comparison (Mean / Peak)",
    "",
    "| Workload | Rate (Before / After) | Renderer CPU Mean (Before -> After / Delta) | Renderer CPU Peak (Before -> After) | GPU CPU Mean (Before -> After) | Companion CPU Mean (Before -> After) | Main CPU Mean (Before -> After) | Total Client CPU Mean (Before -> After / Delta) |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
  ];

  for (const { before: b, after: a } of pairs) {
    const bp = b.processes;
    const ap = a.processes;
    lines.push(
      `| \`${b.id}\` | ${formatEffectiveRate(b)} / ${formatEffectiveRate(a)} | ${fmt(bp.renderer.cpu.mean, 1, "%")} -> ${fmt(ap.renderer.cpu.mean, 1, "%")} (${fmtDeltaWithPercent(bp.renderer.cpu.mean, ap.renderer.cpu.mean, 1, " pp")}) | ${fmt(bp.renderer.cpu.peak, 1, "%")} -> ${fmt(ap.renderer.cpu.peak, 1, "%")} | ${fmt(bp.gpu.cpu.mean, 1, "%")} -> ${fmt(ap.gpu.cpu.mean, 1, "%")} | ${fmt(bp.companion.cpu.mean, 1, "%")} -> ${fmt(ap.companion.cpu.mean, 1, "%")} | ${fmt(bp.main.cpu.mean, 1, "%")} -> ${fmt(ap.main.cpu.mean, 1, "%")} | ${fmt(bp.totalClient.cpu.mean, 1, "%")} -> ${fmt(ap.totalClient.cpu.mean, 1, "%")} (${fmtDeltaWithPercent(bp.totalClient.cpu.mean, ap.totalClient.cpu.mean, 1, " pp")}) |`,
    );
  }

  lines.push(
    "",
    "## 2. Physical Footprint (MiB) & Persistent Unix Sockets",
    "",
    "| Workload | Renderer Footprint (Before -> After / Delta) | GPU Footprint (Before -> After / Delta) | Companion Footprint (Before -> After / Delta) | Total Client Footprint (Before -> After / Delta) | Peak Total Footprint (Before -> After / Delta) | Companion -> Local Core Sockets (Before -> After / Delta) |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  );

  for (const { before: b, after: a } of pairs) {
    const bp = b.processes;
    const ap = a.processes;
    const bs = b.unixSockets.companionToCoreSockets;
    const as = a.unixSockets.companionToCoreSockets;
    lines.push(
      `| \`${b.id}\` | ${fmt(bp.renderer.physicalFootprintMiB, 0, " MiB")} -> ${fmt(ap.renderer.physicalFootprintMiB, 0, " MiB")} (${fmtDeltaWithPercent(bp.renderer.physicalFootprintMiB, ap.renderer.physicalFootprintMiB, 0, " MiB")}) | ${fmt(bp.gpu.physicalFootprintMiB, 0, " MiB")} -> ${fmt(ap.gpu.physicalFootprintMiB, 0, " MiB")} (${fmtDeltaWithPercent(bp.gpu.physicalFootprintMiB, ap.gpu.physicalFootprintMiB, 0, " MiB")}) | ${fmt(bp.companion.physicalFootprintMiB, 0, " MiB")} -> ${fmt(ap.companion.physicalFootprintMiB, 0, " MiB")} (${fmtDeltaWithPercent(bp.companion.physicalFootprintMiB, ap.companion.physicalFootprintMiB, 0, " MiB")}) | ${fmt(bp.totalClient.physicalFootprintMiB, 0, " MiB")} -> ${fmt(ap.totalClient.physicalFootprintMiB, 0, " MiB")} (${fmtDeltaWithPercent(bp.totalClient.physicalFootprintMiB, ap.totalClient.physicalFootprintMiB, 0, " MiB")}) | ${fmt(bp.totalClient.physicalFootprintPeakMiB, 0, " MiB")} -> ${fmt(ap.totalClient.physicalFootprintPeakMiB, 0, " MiB")} (${fmtDeltaWithPercent(bp.totalClient.physicalFootprintPeakMiB, ap.totalClient.physicalFootprintPeakMiB, 0, " MiB")}) | ${bs} -> ${as} (${fmtDeltaWithPercent(bs, as, 0)}) |`,
    );
  }

  lines.push(
    "",
    "## 3. Main-Thread React Panel Commits, Long Tasks, rAF Jitter & Key-to-GPU Stage",
    "",
    "| Workload | Panel Commits/s (Before -> After) | Long Tasks >= 50ms (Before -> After) | rAF > 16.7ms / > 33.3ms (Before -> After) | GPU Submits/s (Before -> After) | Key -> GPU Submit p95 (Before -> After / Delta) |",
    "| --- | --- | --- | --- | --- | --- |",
  );

  for (const { before: b, after: a } of pairs) {
    const bSubmitP95 = b.keyStages.keydownToGpuSubmitMs?.p95;
    const aSubmitP95 = a.keyStages.keydownToGpuSubmitMs?.p95;
    lines.push(
      `| \`${b.id}\` | ${b.panelCommits.commitsPerSec.toFixed(1)}/s (${b.panelCommits.distinctPanelsCommitted}) -> ${a.panelCommits.commitsPerSec.toFixed(1)}/s (${a.panelCommits.distinctPanelsCommitted}) | ${b.stage.longTasks.over50MsCount} (max ${fmt(b.stage.longTasks.maxMs, 1, " ms")}) -> ${a.stage.longTasks.over50MsCount} (max ${fmt(a.stage.longTasks.maxMs, 1, " ms")}) | ${b.stage.raf.longFramesOver16}/${b.stage.raf.longFramesOver33} -> ${a.stage.raf.longFramesOver16}/${a.stage.raf.longFramesOver33} | ${b.stage.submitsPerSec.toFixed(1)}/s -> ${a.stage.submitsPerSec.toFixed(1)}/s | ${fmt(bSubmitP95, 1, " ms")} -> ${fmt(aSubmitP95, 1, " ms")} (${fmtDeltaWithPercent(bSubmitP95, aSubmitP95, 1, " ms")}) |`,
    );
  }

  lines.push(
    "",
    "## 4. ScreenCaptureKit `key-to-pixel` Latency Comparison (`120Hz` & `60Hz`)",
    "",
    "| Workload | Driver | Hz | Display | Hits / Misses / Unstable (Before -> After) | p50 (Before -> After / Delta) | p95 (Before -> After / Delta) | Max (Before -> After) |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
  );

  for (const { before: b, after: a } of pairs) {
    for (const bk of b.keyToPixel) {
      const ak = findMatchingK2p(a.keyToPixel, bk.requestedHz);
      if (!ak) continue;
      const beforeDriver = formatK2pDriverCell(bk.driver);
      const afterDriver = formatK2pDriverCell(ak.driver);
      const driverCell =
        beforeDriver === afterDriver ? afterDriver : `${beforeDriver} -> ${afterDriver}`;
      lines.push(
        `| \`${b.id}\` | ${driverCell} | ${bk.requestedHz}Hz | ${ak.display} (${ak.actualDisplayHz}Hz) | ${bk.hits} / ${bk.misses} / ${bk.unstable} -> ${ak.hits} / ${ak.misses} / ${ak.unstable} | ${fmt(bk.p50Ms, 1, " ms")} -> ${fmt(ak.p50Ms, 1, " ms")} (${fmtDeltaWithPercent(bk.p50Ms, ak.p50Ms, 1, " ms")}) | ${fmt(bk.p95Ms, 1, " ms")} -> ${fmt(ak.p95Ms, 1, " ms")} (${fmtDeltaWithPercent(bk.p95Ms, ak.p95Ms, 1, " ms")}) | ${fmt(bk.maxMs, 1, " ms")} -> ${fmt(ak.maxMs, 1, " ms")} |`,
      );
    }
  }

  const attachPairs = pairs.filter((pair) => pair.before.attach || pair.after.attach);
  if (attachPairs.length > 0) {
    lines.push(
      "",
      "## Attach Channels per Mounted Terminal (Companion -> Local Core)",
      "",
      "| Workload | Open Channels, observe / active (Before -> After) | Terminals with > 1 Channel (Before -> After) | Mounted Terminals (Before -> After) | Channels per Mounted Terminal (Before -> After) |",
      "| --- | --- | --- | --- | --- |",
    );
    for (const { before: b, after: a } of attachPairs) {
      lines.push(
        `| \`${b.id}\` | ${attachCell(b.attach)} -> ${attachCell(a.attach)} | ${b.attach?.duplicated ?? "n/a"} -> ${a.attach?.duplicated ?? "n/a"} | ${b.attach?.mountedTerminals ?? "n/a"} -> ${a.attach?.mountedTerminals ?? "n/a"} | ${attachRatio(b.attach)} -> ${attachRatio(a.attach)} |`,
      );
    }
  }

  const cjkPairs = pairs.filter(
    (pair) => pair.before.foregroundCjkCheck !== null || pair.after.foregroundCjkCheck !== null,
  );
  if (cjkPairs.length > 0) {
    lines.push("", "## 5. Foreground CJK + ASCII Delivery & Screen Rendering", "");
    for (const { before: b, after: a } of cjkPairs) {
      const bc = b.foregroundCjkCheck;
      const ac = a.foregroundCjkCheck;
      const imeDetail =
        ac?.imePreeditVerified !== undefined
          ? `, IME preedit verified: \`${ac.imePreeditVerified}\``
          : "";
      lines.push(
        `- \`${b.id}\`: Before **${bc?.passed ? "PASSED" : "N/A"}** -> After **${ac?.passed ? "PASSED" : "FAILED"}** (PTY matched: \`${ac?.ptyMatched ?? false}\`, Renderer screen matched: \`${ac?.screenMatched ?? false}\`${imeDetail}, token: \`${ac?.token ?? "n/a"}\`)`,
      );
    }
  }

  const notes = options?.notes ?? after.causalAttribution;
  if (notes && notes.length > 0) {
    lines.push("", "## 6. Post-Optimization Summary & Attribution", "");
    for (const note of notes) {
      lines.push(`- ${note}`);
    }
  }

  return `${lines.join("\n")}\n`;
}

if (import.meta.main) {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      before: { type: "string" },
      after: { type: "string" },
      out: { type: "string" },
    },
  });
  if (!values.before || !values.after) {
    throw new Error(
      "Usage: node compare.ts --before <baseline.json> --after <after.json> [--out <comparison.md>]",
    );
  }
  const before = workbench94ReportSchema.parse(
    JSON.parse(await readFile(resolve(values.before), "utf8")) as unknown,
  );
  const after = workbench94ReportSchema.parse(
    JSON.parse(await readFile(resolve(values.after), "utf8")) as unknown,
  );
  const markdown = renderWorkbench94ComparisonMarkdown(before, after);
  if (values.out) {
    const outPath = resolve(values.out);
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, markdown, "utf8");
  }
  process.stdout.write(markdown);
}
