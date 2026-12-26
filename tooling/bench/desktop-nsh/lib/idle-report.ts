// Markdown report section for Gate 10 idle/recovery evidence (ADR-0093, SIGO-1140).
import type { Gate10Result, IdleScenarioResult, SteadyRoleMetrics } from "./idle-types.ts";
import type { Verdict } from "./metrics-types.ts";

function verdictLabel(verdict: Verdict): string {
  return verdict.toUpperCase();
}

function roleCell(role: SteadyRoleMetrics): string {
  return `${role.cpuPercentMean.toFixed(2)}% / ${role.cpuPercentPeak.toFixed(2)}% (${role.cpuTimeSec.toFixed(2)}s), ${role.wakeupsPerMinute.toFixed(2)}/min wakes, ${role.physicalFootprintMiBMean.toFixed(1)} MiB`;
}

function scenarioExtras(scenario: IdleScenarioResult): string {
  const parts: string[] = [];
  if (scenario.coldWebOpen) {
    const web = scenario.coldWebOpen;
    parts.push(
      `cold Web first-actionable ${web.firstActionableMs.toFixed(1)} ms (native feedback/ack ${web.openTabAckMs.toFixed(1)} ms), terminal startup ${web.terminalStartupMs.toFixed(1)} ms, idle physical memory ${web.idlePhysicalFootprintMiB.toFixed(1)} MiB before open, WebKit helpers ${web.webkitHelpersBeforeOpen} -> ${web.webkitHelpersAfterOpen} (unallocated before demand=${web.terminalOnlyWebkitUnallocated})`,
    );
  }
  if (scenario.mobileConnected) {
    const mobile = scenario.mobileConnected;
    parts.push(
      `mobile-style Relay/account client=${mobile.clientKind} connected=${mobile.relayConnected}, Desktop window closed=${mobile.desktopWindowClosed}, Desktop process running=${mobile.desktopProcessRunning} (${mobile.limitation})`,
    );
  }
  if (scenario.hiddenRestore) {
    const hidden = scenario.hiddenRestore;
    parts.push(
      `hidden ${hidden.hiddenDurationSec.toFixed(1)}s: renders=${hidden.hiddenRenderCountDelta}, frames=${hidden.hiddenFrameSubmissions}; restore renders=${hidden.restoredRenderCountDelta}, current=${hidden.restoredStateCurrent}`,
    );
  }
  if (scenario.recovery) {
    const rec = scenario.recovery;
    parts.push(
      `recovery ${rec.kind}: ${rec.elapsedMs.toFixed(1)} ms, recovered=${rec.recovered}, panes=${rec.panesRestored}, input=${rec.inputRestored}, current=${rec.stateCurrent}`,
    );
  }
  if (scenario.activeMultipane) {
    const active = scenario.activeMultipane;
    parts.push(
      `active ${active.panes} panes: output ${(active.outputBytes / (1024 * 1024)).toFixed(1)} MiB, renders=${active.renderCountDelta}, present p50/p95 ${active.presentP50Ms.toFixed(2)}/${active.presentP95Ms.toFixed(2)} ms, key-to-echo p50/p95 ${active.keyToEchoP50Ms.toFixed(2)}/${active.keyToEchoP95Ms.toFixed(2)} ms`,
    );
  }
  const delta = scenario.measurement.instrumentationDelta;
  parts.push(
    `instrumentation: tray commits=${delta.trayCommits} (equivalent=${delta.trayEquivalentCommits}, fetches=${delta.trayProjectionFetches}), liveness polls=${delta.daemonLivenessPolls}, local connect probes=${delta.localConnectProbes}, status=${delta.statusCalls}, coreState=${delta.coreStateCalls}, ping=${delta.pingCalls}`,
  );
  return parts.join("; ");
}

export function renderGate10(gate: Gate10Result): string[] {
  const candidate = gate.candidate;
  const lines: string[] = [
    "## Gate 10: Formal Idle/Recovery Baseline (ADR-0093)",
    "",
    `- Candidate commit: \`${candidate.candidateCommit}\` (repo HEAD \`${candidate.repoHead}\`, match=${candidate.commitMatchesRepo}${candidate.commitExplicit ? ", explicit" : ""}, dirty=${candidate.gitDirty})`,
    `- Package: version \`${candidate.packageVersion}\`${candidate.packageBuild ? ` (build ${candidate.packageBuild})` : ""} from ${candidate.packageVersionSource}; mode \`${candidate.appMode}\``,
    `- Package digest (${candidate.packageDigestSource}): \`${candidate.packageDigestSha256}\``,
    `- App bundle digest: \`${candidate.appBundleDigestSha256}\`; executable digest: \`${candidate.appExecutableDigestSha256}\``,
    `- Runner: ${candidate.runner.machine} (${candidate.runner.chip}), ${candidate.runner.os}, \`${candidate.runner.hcVersion}\`, Node ${candidate.runner.nodeVersion} (${candidate.runner.arch})`,
    `- Steady window: ${gate.steadyDurationSec}s idle and ${gate.recoveryDurationSec}s recovery scenarios, after ${gate.warmupSec}s warm-up; requested scenarios: ${gate.requestedScenarios.join(", ")}`,
    `- Gate quiet rule: ${gate.quiet.valid ? "quiet" : "NOISY (invalid; rerun)"} (load ${gate.quiet.loadBefore.toFixed(2)} -> ${gate.quiet.loadDuringMean.toFixed(2)}/${gate.quiet.loadDuringMax.toFixed(2)} -> ${gate.quiet.loadAfter.toFixed(2)}, external CPU ${gate.quiet.externalCpuMean.toFixed(0)}%/${gate.quiet.externalCpuMax.toFixed(0)}%)`,
    "",
    "| Scenario | Verdict | Desktop (CPU mean/peak, wakeups/min, footprint) | Host daemon | herdr-core | WebKit helpers | WindowServer CPU mean/peak | External CPU mean/max | Quiet |",
    "|---|---|---|---|---|---|---|---|---|---|",
  ];
  for (const scenario of gate.scenarios) {
    const roles = scenario.measurement.roles;
    lines.push(
      `| ${scenario.scenario} | **${verdictLabel(scenario.verdict)}** | ${roleCell(roles.desktop)} | ${roleCell(roles.hostDaemon)} | ${roleCell(roles.core)} | ${roleCell(roles.webkitHelpers)} | ${roles.windowServer.cpuPercentMean.toFixed(2)}% / ${roles.windowServer.cpuPercentPeak.toFixed(2)}% | ${scenario.measurement.external.cpuPercentMean.toFixed(0)}% / ${scenario.measurement.external.cpuPercentMax.toFixed(0)}% | ${scenario.measurement.quiet.valid ? "quiet" : "NOISY"} |`,
    );
  }
  lines.push("");
  for (const scenario of gate.scenarios) {
    lines.push(
      `- **${scenario.scenario}** (${scenario.measurement.durationSec.toFixed(1)}s, ${scenario.measurement.sampleCount} samples): ${scenarioExtras(scenario)}${scenario.reasons.length > 0 ? ` | reasons: ${scenario.reasons.join(" | ")}` : ""}`,
    );
  }
  lines.push("");
  return lines;
}
