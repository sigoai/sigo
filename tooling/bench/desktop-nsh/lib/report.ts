// Structured Markdown report generator for the Sigo NSH Desktop performance gate suite (SIGO-1058).
// Every reported table includes ADR-0087 quiet-machine load and external CPU metadata.
import { renderGate10 } from "./idle-report.ts";
import type {
  AnyGateResult,
  Gate1Result,
  Gate2StartupResult,
  Gate2ThroughputResult,
  Gate5Result,
  Gate7Result,
  Gate8Result,
  Gate9Result,
  QuietMetadata,
  SuiteReport,
  Verdict,
} from "./types.ts";

function formatVerdict(v: Verdict): string {
  switch (v) {
    case "pass":
      return "PASS";
    case "fail":
      return "FAIL";
    case "warn":
      return "WARN";
    case "skipped":
      return "SKIPPED";
  }
}

function formatQuietCell(q: QuietMetadata): string {
  const status = q.valid ? "quiet" : "NOISY";
  return `${q.loadBefore.toFixed(2)} -> ${q.loadDuringMean.toFixed(2)}/${q.loadDuringMax.toFixed(2)} -> ${q.loadAfter.toFixed(2)} (ext ${q.externalCpuMean.toFixed(0)}%/${q.externalCpuMax.toFixed(0)}%, ${status})`;
}

function gateSummaryLine(gate: AnyGateResult): string {
  switch (gate.gate) {
    case "gate1": {
      const parts = gate.runs.map(
        (r) => `${r.target} @ ${r.refreshHz}Hz: ${r.latency.p50Ms.toFixed(1)} ms p50`,
      );
      return parts.join("; ") || "No runs";
    }
    case "gate2-startup":
      return `cold ${gate.coldMedianPromptMs.toFixed(0)} ms / warm ${gate.warmMedianPromptMs.toFixed(0)} ms median`;
    case "gate2-throughput": {
      const maxP95 = Math.max(0, ...gate.scenarios.map((s) => s.frameP95Ms));
      const maxMain = Math.max(0, ...gate.scenarios.map((s) => s.mainThreadCpuMeanPct));
      return `${gate.scenarios.length} scenarios, max frame p95 ${maxP95.toFixed(2)} ms, max main-thread ${maxMain.toFixed(1)}%`;
    }
    case "gate5": {
      const idle = gate.nsh.find((s) => s.scene === "idle12-web" || s.scene === "idle12");
      const eIdle = gate.electronBaseline?.find((s) => s.scene === "idle12");
      if (!idle) return "No NSH scenes";
      const label = idle.scene === "idle12-web" ? "12-pane idle + Web" : "12-pane idle";
      return eIdle
        ? `${label} ${idle.medianFootprintMiB.toFixed(1)} MiB vs Electron ${eIdle.medianFootprintMiB.toFixed(1)} MiB`
        : `${label} ${idle.medianFootprintMiB.toFixed(1)} MiB footprint`;
    }
    case "gate7": {
      const htop = gate.scenarios.find((s) => s.workload === "htop");
      const mixed = gate.scenarios.find((s) => s.workload === "mixed");
      const parts: string[] = [];
      if (htop) parts.push(`htop p50 ${htop.latency.p50Ms.toFixed(2)} ms`);
      if (mixed) parts.push(`mixed render p95 ${mixed.clientRenderP95Ms.toFixed(2)} ms`);
      return parts.join("; ") || "No scenarios";
    }
    case "gate8": {
      const parts: string[] = [];
      if (gate.windowResize)
        parts.push(`resize p95 ${gate.windowResize.presentP95Ms.toFixed(2)} ms`);
      if (gate.dividerDrag)
        parts.push(`divider p95 ${gate.dividerDrag.presentP95Ms.toFixed(2)} ms`);
      if (gate.tearing.length > 0) {
        const torn = gate.tearing.reduce((acc, t) => acc + t.tornFrames, 0);
        parts.push(`tear ${torn} torn`);
      }
      if (gate.inertialScroll)
        parts.push(`scroll p95 ${gate.inertialScroll.presentP95Ms.toFixed(2)} ms`);
      return parts.join("; ") || "No sub-checks";
    }
    case "gate9": {
      const parts: string[] = [];
      if (gate.nshSteady) parts.push(`NSH ${gate.nshSteady.appCpuTimeDeltaSec.toFixed(2)}s CPU`);
      if (gate.electronSteady) {
        parts.push(`Electron ${gate.electronSteady.appCpuTimeDeltaSec.toFixed(2)}s CPU`);
      }
      if (gate.shellStall) parts.push(`stalls=${gate.shellStall.stallsOverOneFrame}`);
      for (const { name, p95Ms } of gate.switchCheck?.switches ?? []) {
        parts.push(`${name} click p95 ${p95Ms.toFixed(1)} ms`);
      }
      return parts.join("; ") || "No checks";
    }
    case "gate10-idle-recovery": {
      return `${gate.scenarios.length}/${gate.requestedScenarios.length} scenarios, pkg ${gate.candidate.packageVersion} @ ${gate.candidate.candidateCommit.slice(0, 12)} (${gate.candidate.packageDigestSha256.slice(0, 12)})`;
    }
  }
}

function renderGate1(gate: Gate1Result): string[] {
  const lines = [
    "## Gate 1: Keystroke-to-Photon Latency (Product Path)",
    "",
    "| Target | Hz | Mode | Hits / Miss | p50 (ms) | p95 (ms) | p99 (ms) | Load & External CPU |",
    "|---|---:|---|---:|---:|---:|---:|---|",
  ];
  for (const r of gate.runs) {
    lines.push(
      `| ${r.target} | ${r.refreshHz} | ${r.dp088Mode ? "DP-088 (200)" : `${r.samplesRequested}`} | ${r.latency.n} / ${r.latency.misses} | **${r.latency.p50Ms.toFixed(2)}** | ${r.latency.p95Ms.toFixed(2)} | ${r.latency.p99Ms.toFixed(2)} | ${formatQuietCell(r.quiet)} |`,
    );
  }
  lines.push("");
  return lines;
}

function renderGate2Startup(gate: Gate2StartupResult): string[] {
  const lines = [
    "## Gate 2a: Cold & Warm Startup Latency",
    "",
    `- Cold median to on-screen prompt: **${gate.coldMedianPromptMs.toFixed(0)} ms**`,
    `- Warm to on-screen prompt: p50 **${gate.warmMedianPromptMs.toFixed(0)} ms**, p95 ${gate.warmP95PromptMs.toFixed(0)} ms`,
    `- Quiet guard: ${formatQuietCell(gate.quiet)}`,
    "",
    "| Kind | Trial | Health (ms) | Connected (ms) | First Render (ms) | Prompt Text (ms) | On-Screen Prompt (ms) |",
    "|---|---:|---:|---:|---:|---:|---:|",
  ];
  for (const t of gate.trials) {
    lines.push(
      `| ${t.kind} | ${t.trialIndex + 1} | ${t.processSpawnToHealthMs.toFixed(0)} | ${t.processSpawnToConnectedMs.toFixed(0)} | ${t.processSpawnToFirstRenderMs.toFixed(0)} | ${t.processSpawnToPromptTextMs.toFixed(0)} | **${t.processSpawnToPromptMs.toFixed(0)}** |`,
    );
  }
  lines.push("");
  return lines;
}

function renderGate2Throughput(gate: Gate2ThroughputResult): string[] {
  const lines = [
    "## Gate 2b: Multi-Pane Throughput (4 & 12 Panes)",
    "",
    "| Scenario | Panes | Workload | Frame p50 (ms) | Frame p95 (ms) | Main-Thread CPU (%) | Post-Stop Idle FPS | Load & External CPU |",
    "|---|---:|---|---:|---:|---:|---:|---|",
  ];
  for (const s of gate.scenarios) {
    lines.push(
      `| ${s.scenario} | ${s.panes} | ${s.workload} | ${s.frameP50Ms.toFixed(2)} | **${s.frameP95Ms.toFixed(2)}** | ${s.mainThreadCpuMeanPct.toFixed(1)} (max ${s.mainThreadCpuMaxPct.toFixed(1)}) | ${s.idleFpsAfterStop.toFixed(2)} | ${formatQuietCell(s.quiet)} |`,
    );
  }
  lines.push("");
  return lines;
}

function renderGate5(gate: Gate5Result): string[] {
  const lines = [
    "## Gate 5: Memory Footprint (12 Panes)",
    "",
    `- Web surface included: ${gate.webSurfaceIncluded ? "yes" : "no (terminal-only baseline; SIGO-1062 re-runs with Web surface)"}`,
    "",
    "| Runtime | Scene | Median Footprint (MiB) | Median RSS (MiB) | WebKit Helpers (MiB) | Daemon (MiB) | Core (MiB) | Load & External CPU |",
    "|---|---|---:|---:|---:|---:|---:|---|",
  ];
  for (const s of gate.nsh) {
    lines.push(
      `| NSH Sigo.app | ${s.scene} | **${s.medianFootprintMiB.toFixed(1)}** | ${s.medianRssMiB.toFixed(1)} | ${s.webkitHelperFootprintMiB.toFixed(1)} | ${s.daemonFootprintMiB.toFixed(1)} | ${s.coreFootprintMiB.toFixed(1)} | ${formatQuietCell(s.quiet)} |`,
    );
  }
  for (const s of gate.electronBaseline ?? []) {
    lines.push(
      `| Electron | ${s.scene} | **${s.medianFootprintMiB.toFixed(1)}** | ${s.medianRssMiB.toFixed(1)} | 0.0 | ${s.daemonFootprintMiB.toFixed(1)} | ${s.coreFootprintMiB.toFixed(1)} | ${formatQuietCell(s.quiet)} |`,
    );
  }
  lines.push("");
  return lines;
}

function renderGate7(gate: Gate7Result): string[] {
  const lines = [
    "## Gate 7: Multiplex Latency Under Load (11 Flooding + 12th Interactive)",
    "",
    ...(gate.ghosttyIdleP50Ms !== undefined
      ? [
          `- Standalone Ghostty reference (120 Hz): **${gate.ghosttyIdleP50Ms.toFixed(2)} ms p50**`,
          "",
        ]
      : []),
    "| Workload | Hits / Miss | E2E p50 (ms) | E2E p95 (ms) | Client Render p95 (ms) | Flood Output (MB) | Backend Saturated | Load & External CPU |",
    "|---|---:|---:|---:|---:|---:|---|---|",
  ];
  for (const s of gate.scenarios) {
    const mb = s.floodOutputBytes / (1024 * 1024);
    lines.push(
      `| ${s.workload} | ${s.latency.n} / ${s.latency.misses} | **${s.latency.p50Ms.toFixed(2)}** | ${s.latency.p95Ms.toFixed(2)} | ${s.clientRenderP95Ms.toFixed(2)} | ${mb.toFixed(1)} | ${s.backendCpuIsolated ? "yes (isolated)" : "no"} | ${formatQuietCell(s.quiet)} |`,
    );
  }
  lines.push("");
  return lines;
}

function renderGate8(gate: Gate8Result): string[] {
  const lines = [
    "## Gate 8: Live Resize, Split Divider, Tearing, and Inertial Scrollback",
    "",
    "| Check | Frames | Blank / Stale / Torn | p50 (ms) | p95 (ms) | Verdict | Load & External CPU |",
    "|---|---:|---|---:|---:|---|---|",
  ];
  if (gate.windowResize) {
    const r = gate.windowResize;
    lines.push(
      `| Window resize | ${r.framesTotal} | blank=${r.blankFrames}, stale=${r.staleFrames} | ${r.presentP50Ms.toFixed(2)} | **${r.presentP95Ms.toFixed(2)}** | ${r.pass ? "PASS" : "FAIL"} | ${formatQuietCell(r.quiet)} |`,
    );
  }
  if (gate.dividerDrag) {
    const d = gate.dividerDrag;
    lines.push(
      `| sigo.divider drag (span ${d.dividerSpanPx}px) | ${d.framesTotal} | blank=${d.blankFrames}, stale=${d.staleFrames} | ${d.presentP50Ms.toFixed(2)} | **${d.presentP95Ms.toFixed(2)}** | ${d.pass ? "PASS" : "FAIL"} | ${formatQuietCell(d.quiet)} |`,
    );
  }
  for (const t of gate.tearing) {
    lines.push(
      `| Tear (${t.label}) | ${t.validBarFrames}/${t.framesTotal} | torn=${t.tornFrames} | - | - | ${t.pass ? "PASS" : "FAIL"} | ${formatQuietCell(t.quiet)} |`,
    );
  }
  if (gate.inertialScroll) {
    const sc = gate.inertialScroll;
    lines.push(
      `| Inertial scroll (idle ${sc.idleFpsAfterSettle.toFixed(2)} FPS) | ${sc.framesRendered} | - | ${sc.presentP50Ms.toFixed(2)} | **${sc.presentP95Ms.toFixed(2)}** | ${sc.pass ? "PASS" : "FAIL"} | ${formatQuietCell(sc.quiet)} |`,
    );
  }
  lines.push("");
  return lines;
}

function renderGate9(gate: Gate9Result): string[] {
  const lines = ["## Gate 9: Shell Stalls & 12-Agent Steady-State CPU vs Electron", ""];
  if (gate.shellStall) {
    const st = gate.shellStall;
    lines.push(
      `- Shell stall check: divider gap p95=${st.dividerDragFrameGapP95Ms.toFixed(2)} ms (max ${st.dividerDragFrameGapMaxMs.toFixed(2)} ms), stalls > 1 frame: **${st.stallsOverOneFrame}** (${formatQuietCell(st.quiet)})`,
      "",
    );
  }
  if (gate.switchCheck) {
    lines.push(
      `Mouse button down to content on screen (${formatQuietCell(gate.switchCheck.quiet)}):`,
      "",
      "| Click on | Clicks / Missed | p50 (ms) | p95 (ms) | Max (ms) | First visits (ms) |",
      "|---|---:|---:|---:|---:|---|",
      ...gate.switchCheck.switches.map(
        (s) =>
          `| ${s.name} | ${s.clicks} / ${s.missed} | ${s.p50Ms.toFixed(1)} | **${s.p95Ms.toFixed(1)}** | ${s.maxMs.toFixed(1)} | ${s.firstMs.map((ms) => ms.toFixed(1)).join(", ")} |`,
      ),
      "",
    );
  }
  const rows = [gate.nshSteady, gate.electronSteady, gate.unfocusedCapDiagnostic].filter(
    (entry): entry is NonNullable<typeof entry> => entry !== undefined,
  );
  if (rows.length > 0) {
    lines.push(
      "| Runtime | Window (s) | App CPU Time (s) | App CPU Mean / Peak (%) | Daemon CPU (s) | Core CPU (s) | Cap | Load & External CPU |",
      "|---|---:|---:|---|---:|---:|---|---|",
    );
    for (const r of rows) {
      lines.push(
        `| ${r.runtime} | ${r.durationSec.toFixed(1)} | **${r.appCpuTimeDeltaSec.toFixed(2)}** | ${r.appCpuPercentMean.toFixed(1)}% / ${r.appCpuPercentPeak.toFixed(1)}% | ${r.daemonCpuTimeDeltaSec.toFixed(2)} | ${r.coreCpuTimeDeltaSec.toFixed(2)} | ${r.unfocusedFpsCap ? `${r.unfocusedFpsCap} Hz` : "default"} | ${formatQuietCell(r.quiet)} |`,
      );
    }
    lines.push("");
  }
  return lines;
}

/** Render a complete SuiteReport into structured GitHub-Flavored Markdown. */
export function renderSuiteReportMarkdown(report: SuiteReport): string {
  const lines: string[] = [
    "# Sigo NSH Desktop Performance Gate Report (ADR-0087 / SIGO-1058)",
    "",
    `- Overall verdict: **${formatVerdict(report.overallVerdict)}**`,
    `- Commit: \`${report.host.sigoCommit}\` | App: \`${report.host.appBundle}\` (\`${report.host.appMode}\`)`,
    `- Hardware: ${report.host.machine} (${report.host.chip}), ${report.host.os}, \`${report.host.hcVersion}\``,
    `- Displays: ${report.host.displays.map((d) => `${d.name} (${d.width}x${d.height} @${d.scaleFactor}x, ${d.refreshHz} Hz)`).join("; ")}`,
    `- Window: ${report.host.startedAt} -> ${report.host.finishedAt}`,
    "",
    "## Executive Summary",
    "",
    "| Gate | Verdict | Summary | Load (before -> mean/max -> after; ext CPU) |",
    "|---|---|---|---|",
  ];

  for (const gate of report.gates) {
    lines.push(
      `| \`${gate.gate}\` | **${formatVerdict(gate.verdict)}** | ${gateSummaryLine(gate)} | ${formatQuietCell(gate.quiet)} |`,
    );
  }
  lines.push("");

  for (const gate of report.gates) {
    if (gate.reasons.length > 0) {
      lines.push(`> **${gate.gate} notes**: ${gate.reasons.join(" | ")}`, "");
    }
    switch (gate.gate) {
      case "gate1":
        lines.push(...renderGate1(gate));
        break;
      case "gate2-startup":
        lines.push(...renderGate2Startup(gate));
        break;
      case "gate2-throughput":
        lines.push(...renderGate2Throughput(gate));
        break;
      case "gate5":
        lines.push(...renderGate5(gate));
        break;
      case "gate7":
        lines.push(...renderGate7(gate));
        break;
      case "gate8":
        lines.push(...renderGate8(gate));
        break;
      case "gate9":
        lines.push(...renderGate9(gate));
        break;
      case "gate10-idle-recovery":
        lines.push(...renderGate10(gate));
        break;
    }
  }

  return `${lines.join("\n").trimEnd()}\n`;
}
