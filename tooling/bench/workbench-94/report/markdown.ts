// Markdown summary formatters for the 94-pane desktop benchmark (SIGO-458).
import type { K2pDriver, Workbench94Report, WorkloadMeasurement } from "./schema.ts";

export function fmt(num: number | null | undefined, digits = 1, suffix = ""): string {
  if (num === null || num === undefined || !Number.isFinite(num)) return "n/a";
  return `${num.toFixed(digits)}${suffix}`;
}

export function formatEffectiveRate(w: WorkloadMeasurement): string {
  const r = w.effectiveRates;
  if (w.id === "agent-title-churn") {
    return `${r.agentTitleEventsPerSec.toFixed(1)} OSC/s`;
  }
  if (w.id === "neighbor-10hz") {
    return `${r.neighborFramesPerSec.toFixed(1)} Hz (${(r.neighborBytesPerSec / 1024).toFixed(1)} KiB/s)`;
  }
  if (w.id === "neighbor-cjk-flood") {
    return `${r.neighborMiBPerSec.toFixed(1)} MiB/s`;
  }
  return "quiet";
}

export function formatK2pDriverCell(driver: K2pDriver | undefined): string {
  return driver === "hid" ? "`hid` (OS CGEvent)" : "`window` (CDP key)";
}

export function formatReportK2pDriverSummary(report: Workbench94Report): string {
  const drivers = new Set<K2pDriver>();
  for (const w of report.workloads) {
    for (const k of w.keyToPixel) {
      drivers.add(k.driver ?? "window");
    }
  }
  if (drivers.size === 0) return "skipped";
  return [...drivers]
    .map((d) =>
      d === "hid"
        ? "`hid` (ScreenCaptureKit + frontmost OS CGEvent HID)"
        : "`window` (ScreenCaptureKit independent window + focus-emulated CDP key dispatch)",
    )
    .join(" + ");
}

export function formatVerifiedDomSummary(
  dom: Workbench94Report["topology"]["verifiedDom"],
): string {
  const runtime =
    dom.runtimeMounted === null || dom.runtimeMounted === undefined
      ? ""
      : `; runtime-mounted terminals: ${dom.runtimeMounted}`;
  if (dom.mountedPaneCards !== undefined && dom.mountedExitBars !== undefined) {
    return `${dom.mountedTabPanels} Tabs / ${dom.mountedPaneCards} pane cards (${dom.mountedSurfaceCanvases} surface canvases + ${dom.mountedExitBars} finished exit bars)${runtime}`;
  }
  return `${dom.mountedTabPanels} Tabs / ${dom.mountedSurfaceCanvases} surface canvases`;
}

/** Render a concise Markdown summary report from a validated Workbench94Report. */
export function renderWorkbench94MarkdownReport(report: Workbench94Report): string {
  const { env, topology } = report;
  const cfg = topology.configured;
  const dom = topology.verifiedDom;
  const scaleTag = `${env.retinaDisplay.scaleFactor}x Retina`;

  const lines: string[] = [
    `# Sigo 94-Pane Production-Scale Desktop Benchmark (${report.ticket}, ${report.mode})`,
    "",
    `- **Measured at**: \`${report.measuredAt}\``,
    `- **Commit**: \`${env.sigoCommit}\` | **hc**: \`${env.hcVersion}\` | **Electron**: \`${env.electronVersion}\``,
    `- **Host**: ${env.machine} (${env.chip}), ${env.os}`,
    `- **Window**: ${env.windowPt.width}x${env.windowPt.height} pt (${scaleTag}) -- ${env.retinaDisplay.name} @ ${env.retinaDisplay.refreshHz}Hz (DPR=${dom.devicePixelRatio})`,
    `- **key-to-pixel Driver**: ${formatReportK2pDriverSummary(report)}`,
    `- **Mounted Topology**: ${cfg.totalMountedTabs} mounted Tabs / ${cfg.totalMountedPanes} mounted Panes (DOM verified: ${formatVerifiedDomSummary(dom)})`,
    `  - Local \`default\` core: ${cfg.localSpaces} Spaces, ${cfg.localTabs} Tabs, ${cfg.localMountedPanes} panes (${cfg.localMountedLivePanes} live + ${cfg.localMountedFinishedPanes} finished; directory ${cfg.localLiveTerminals} live + ${cfg.localFinishedTerminals} finished = ${cfg.localTotalTerminals} terminals)`,
    `  - Loopback \`Machine target\`: ${cfg.remoteSpaces} Space, ${cfg.remoteTabs} Tabs, ${cfg.remoteMountedPanes} live panes`,
    "",
    "## 1. Process CPU, Physical Footprint & Unix Sockets",
    "",
    "| Workload | Effective Rate | Renderer CPU (mean / peak) | GPU CPU (mean / peak) | Host daemon CPU (mean / peak) | Main CPU (mean / peak) | Total Client CPU (mean / peak) | Footprint MiB (Renderer / GPU / Host daemon / Total) | Host daemon -> Core Sockets |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];

  for (const w of report.workloads) {
    const p = w.processes;
    lines.push(
      `| \`${w.id}\` | ${formatEffectiveRate(w)} | ${fmt(p.renderer.cpu.mean, 1, "%")} / ${fmt(p.renderer.cpu.peak, 1, "%")} | ${fmt(p.gpu.cpu.mean, 1, "%")} / ${fmt(p.gpu.cpu.peak, 1, "%")} | ${fmt(p.companion.cpu.mean, 1, "%")} / ${fmt(p.companion.cpu.peak, 1, "%")} | ${fmt(p.main.cpu.mean, 1, "%")} / ${fmt(p.main.cpu.peak, 1, "%")} | ${fmt(p.totalClient.cpu.mean, 1, "%")} / ${fmt(p.totalClient.cpu.peak, 1, "%")} | ${fmt(p.renderer.physicalFootprintMiB, 0)} / ${fmt(p.gpu.physicalFootprintMiB, 0)} / ${fmt(p.companion.physicalFootprintMiB, 0)} / ${fmt(p.totalClient.physicalFootprintMiB, 0)} | ${w.unixSockets.companionToCoreSockets} |`,
    );
  }

  lines.push(
    "",
    "## 2. Main-Thread Panel Commits, Long Tasks & Stage Timings",
    "",
    "| Workload | Panel Commits/s (Panels) | Long Tasks >= 50ms (max / p95) | rAF > 16.7ms / > 33.3ms | GPU Submits/s | Key -> GPU Submit (p50 / p95) | Key -> GPU Done (p50 / p95) | Key -> Next rAF (p50 / p95) |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
  );

  for (const w of report.workloads) {
    const ks = w.keyStages;
    lines.push(
      `| \`${w.id}\` | ${w.panelCommits.commitsPerSec.toFixed(1)}/s (${w.panelCommits.distinctPanelsCommitted}) | ${w.stage.longTasks.over50MsCount} (${fmt(w.stage.longTasks.maxMs, 1, " ms")} / ${fmt(w.stage.longTasks.p95Ms, 1, " ms")}) | ${w.stage.raf.longFramesOver16} / ${w.stage.raf.longFramesOver33} | ${w.stage.submitsPerSec.toFixed(1)}/s | ${fmt(ks.keydownToGpuSubmitMs?.p50, 1, " ms")} / ${fmt(ks.keydownToGpuSubmitMs?.p95, 1, " ms")} | ${fmt(ks.keydownToGpuDoneMs?.p50, 1, " ms")} / ${fmt(ks.keydownToGpuDoneMs?.p95, 1, " ms")} | ${fmt(ks.keydownToNextRafMs?.p50, 1, " ms")} / ${fmt(ks.keydownToNextRafMs?.p95, 1, " ms")} |`,
    );
  }

  lines.push(
    "",
    "## 3. ScreenCaptureKit `key-to-pixel` Latency",
    "",
    "| Workload | Driver | Requested Hz | Actual Display | Hits / Misses / Unstable | p50 | p95 | p99 | Mean | Max |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  );

  let hasK2p = false;
  for (const w of report.workloads) {
    for (const k of w.keyToPixel) {
      hasK2p = true;
      const displayNote = k.matchedPhysicalDisplay
        ? `${k.display} (${k.actualDisplayHz}Hz)`
        : `${k.display} (${k.actualDisplayHz}Hz, single-display fallback)`;
      lines.push(
        `| \`${w.id}\` | ${formatK2pDriverCell(k.driver)} | ${k.requestedHz}Hz | ${displayNote} | ${k.hits} / ${k.misses} / ${k.unstable} | ${fmt(k.p50Ms, 1, " ms")} | ${fmt(k.p95Ms, 1, " ms")} | ${fmt(k.p99Ms, 1, " ms")} | ${fmt(k.meanMs, 1, " ms")} | ${fmt(k.maxMs, 1, " ms")} |`,
      );
    }
  }
  if (!hasK2p) {
    lines.push("| (skipped) | - | - | - | - | - | - | - | - | - |");
  }

  const attached = report.workloads.filter((w) => w.attach !== undefined);
  if (attached.length > 0 || report.marginal) {
    lines.push(
      "",
      "## Attach Channels & Marginal Pane Memory",
      "",
      "| Workload | Open Attach Channels (observe / active) | Terminals with a Channel | Terminals with > 1 Channel | Mounted Terminals | Channels per Mounted Terminal |",
      "| --- | --- | --- | --- | --- | --- |",
    );
    for (const w of attached) {
      const a = w.attach;
      if (!a) continue;
      const ratio = a.mountedTerminals > 0 ? (a.channels / a.mountedTerminals).toFixed(2) : "n/a";
      lines.push(
        `| \`${w.id}\` | ${a.channels} (${a.observe} / ${a.active}) | ${a.terminals} | ${a.duplicated} | ${a.mountedTerminals} | ${ratio} |`,
      );
    }
    const m = report.marginal;
    if (m) {
      lines.push(
        "",
        `- Marginal background pane: +${m.addedPanes} never-shown panes (mounted ${m.mountedBefore} -> ${m.mountedAfter}); total footprint ${fmt(m.beforeTotalMiB, 0)} -> ${fmt(m.afterTotalMiB, 0)} MiB (renderer ${fmt(m.beforeRendererMiB, 0)} -> ${fmt(m.afterRendererMiB, 0)}, GPU ${fmt(m.beforeGpuMiB, 0)} -> ${fmt(m.afterGpuMiB, 0)}, Host daemon ${fmt(m.beforeCompanionMiB, 0)} -> ${fmt(m.afterCompanionMiB, 0)}) = **${fmt(m.perPaneMiB, 2)} MiB per pane**`,
      );
    }
  }

  const cjkChecks = report.workloads.filter((w) => w.foregroundCjkCheck !== null);
  if (cjkChecks.length > 0) {
    lines.push("", "## 4. Foreground CJK + ASCII Delivery & Screen Rendering", "");
    for (const w of cjkChecks) {
      const c = w.foregroundCjkCheck;
      if (c) {
        const imeDetail =
          c.imePreeditVerified !== undefined
            ? `, IME preedit verified: \`${c.imePreeditVerified}\``
            : "";
        lines.push(
          `- \`${w.id}\`: **${c.passed ? "PASSED" : "FAILED"}** (PTY matched: \`${c.ptyMatched}\`, Renderer screen matched: \`${c.screenMatched}\`${imeDetail}, token: \`${c.token}\`)`,
        );
      }
    }
  }

  if (report.causalAttribution && report.causalAttribution.length > 0) {
    lines.push("", "## 5. Hotspot & Causal Attribution", "");
    for (const item of report.causalAttribution) {
      lines.push(`- ${item}`);
    }
  }

  return `${lines.join("\n")}\n`;
}
