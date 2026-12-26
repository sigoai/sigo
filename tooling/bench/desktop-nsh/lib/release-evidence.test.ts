import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  IDLE_RELEASE_TEST_COMMIT,
  IDLE_RELEASE_TEST_PACKAGE_DIGEST,
  IDLE_RELEASE_TEST_QUIET,
  IDLE_RELEASE_TEST_VERSION,
  makeCandidateIdentity,
  makeGate10Fixture,
  makeGate10FixtureInputs,
  makeIdleScenario,
  makePendingIdleReleasePolicy,
  makeSignedOffIdleReleasePolicy,
  makeIdleReleaseLimits,
} from "../../../tests/desktop-idle-release-fixture.ts";
import {
  assertDesktopIdleReleaseEvidence,
  buildDesktopIdleReleaseEvidence,
  desktopIdleReleaseEvidenceSchema,
  desktopIdleReleaseLimitsPolicySchema,
  isDesktopIdleReleaseWaived,
  readDesktopIdleReleaseLimitsPolicy,
  signOffDesktopIdleReleaseLimits,
  verifyDesktopIdleReleaseEvidence,
} from "./release-evidence.ts";

function evidenceFromGate10(recordedAt = "2026-12-21T00:00:00.000Z") {
  return buildDesktopIdleReleaseEvidence(makeGate10Fixture(), recordedAt);
}

function signedOffPolicy(overrides: Record<string, unknown> = {}) {
  return makeSignedOffIdleReleasePolicy(overrides);
}

function verify(
  evidence: unknown,
  policy: unknown = signedOffPolicy(),
  expected = makeGate10FixtureInputs(),
) {
  return verifyDesktopIdleReleaseEvidence({ evidence, policy, expected });
}

describe("ADR-0093 signed-candidate idle/release evidence", () => {
  it("builds strict evidence bound to candidate identity, quiet conditions, and all scenarios", () => {
    const gate = makeGate10Fixture();
    const evidence = buildDesktopIdleReleaseEvidence(gate, "2026-12-21T00:00:00.000Z");
    expect(evidence).toEqual({
      schemaVersion: 2,
      kind: "sigo.desktop.idle-release-evidence",
      recordedAt: "2026-12-21T00:00:00.000Z",
      candidate: gate.candidate,
      steadyDurationSec: 300,
      recoveryDurationSec: 60,
      warmupSec: 15,
      requiredScenarios: gate.requestedScenarios,
      scenarios: gate.scenarios,
      quiet: gate.quiet,
      verdict: "pass",
      reasons: [],
    });
    expect(desktopIdleReleaseEvidenceSchema.parse(evidence)).toEqual(evidence);
    expect(() => desktopIdleReleaseEvidenceSchema.parse({ ...evidence, unexpected: true })).toThrow(
      /Invalid input|Unrecognized/,
    );
    expect(verify(evidence)).toEqual({ valid: true, state: "ready", reasons: [] });
  });

  it("requires the full window of every kind of scenario", () => {
    const evidence = { ...evidenceFromGate10(), recoveryDurationSec: 30 };
    expect(verify(evidence).state).toBe("incomplete-scenarios");
    expect(verify(evidence).reasons.join()).toMatch(
      /Recovery window 30s is shorter than required 60s/,
    );
  });

  it("signs off numeric release limits only from repeated passing controlled reference runs", () => {
    const policy = makePendingIdleReleasePolicy();
    const evidence = evidenceFromGate10();
    const runs = [1, 2, 3].map((index) => ({
      evidence: structuredClone(evidence),
      bytes: Buffer.from(`${JSON.stringify(evidence)}\n${index}\n`),
    }));
    const signed = signOffDesktopIdleReleaseLimits({
      policy,
      runs,
      signedOffAt: "2026-12-21T01:00:00.000Z",
    });
    const parsed = desktopIdleReleaseLimitsPolicySchema.parse(signed);
    expect(parsed.status).toBe("signed-off");
    // Worst observed values across reference runs x 1.5 margin (rounded up, capped at ADR/engineering limits).
    expect(parsed.status === "signed-off" && parsed.releaseLimits).toEqual({
      desktopCpuPercentMean: 0.3,
      hostDaemonCpuPercentMean: 0.3,
      disconnectedIdleDaemonWakeupsPerMinute: 0.6,
      hostDaemonRestartWorstCaseMs: 375,
      sleepWakeRecoveryWorstCaseMs: 375,
      coreRestartWorstCaseMs: 375,
      activeMultipanePresentP95Ms: 7.2,
    });
    expect(parsed.status === "signed-off" && parsed.signoff.referenceRuns).toHaveLength(3);
    expect(
      parsed.status === "signed-off" && parsed.signoff.referenceRuns[0]?.observed,
    ).toMatchObject({
      desktopCpuPercentMeanMax: 0.2,
      hostDaemonCpuPercentMeanMax: 0.2,
      disconnectedIdleDaemonWakeupsPerMinuteMax: 0.4,
      hostDaemonRestartElapsedMsMax: 250,
      sleepWakeElapsedMsMax: 250,
      coreRestartElapsedMsMax: 250,
      activeMultipanePresentP95MsMax: 4.8,
    });
    expect(verify(evidence, parsed).state).toBe("ready");

    expect(() =>
      signOffDesktopIdleReleaseLimits({ policy, runs: runs.slice(0, 2), signedOffAt: "t" }),
    ).toThrow(/requires at least 3 reference runs/);

    const otherRunner = evidenceFromGate10();
    otherRunner.candidate = makeCandidateIdentity({
      runner: {
        machine: "Mac15,8",
        chip: "Apple M3 Max",
        os: "macOS 27.2.1 (26B131)",
        hcVersion: "hc 0.1.23",
        nodeVersion: "v26.3.1",
        arch: "arm64",
      },
    });
    expect(() =>
      signOffDesktopIdleReleaseLimits({
        policy,
        runs: [
          ...runs.slice(0, 2),
          {
            evidence: otherRunner,
            bytes: Buffer.from(JSON.stringify(otherRunner)),
          },
        ],
        signedOffAt: "t",
      }),
    ).toThrow(/same fixed reference runner/);

    const otherDigest = evidenceFromGate10();
    otherDigest.candidate = makeCandidateIdentity({
      packageDigestSha256: "f".repeat(64),
    });
    expect(() =>
      signOffDesktopIdleReleaseLimits({
        policy,
        runs: [
          ...runs.slice(0, 2),
          {
            evidence: otherDigest,
            bytes: Buffer.from(JSON.stringify(otherDigest)),
          },
        ],
        signedOffAt: "t",
      }),
    ).toThrow(/same candidate commit, version, and package digest/);

    const noisy = evidenceFromGate10();
    noisy.quiet = { ...IDLE_RELEASE_TEST_QUIET, valid: false, violations: ["load 5.1"] };
    expect(() =>
      signOffDesktopIdleReleaseLimits({
        policy,
        runs: [...runs.slice(0, 2), { evidence: noisy, bytes: Buffer.from(JSON.stringify(noisy)) }],
        signedOffAt: "t",
      }),
    ).toThrow(/noisy|rerun/i);

    const otherHc = evidenceFromGate10();
    otherHc.candidate = makeCandidateIdentity({
      runner: {
        machine: "Mac14,6",
        chip: "Apple M2 Max",
        os: "macOS 27.2.1 (26B131)",
        hcVersion: "hc 0.1.24",
        nodeVersion: "v26.3.1",
        arch: "arm64",
      },
    });
    expect(() =>
      signOffDesktopIdleReleaseLimits({
        policy,
        runs: [
          ...runs.slice(0, 2),
          { evidence: otherHc, bytes: Buffer.from(JSON.stringify(otherHc)) },
        ],
        signedOffAt: "t",
      }),
    ).toThrow(/same fixed reference runner/);

    // Derived limits use the worst observed run, rounded up with the documented 1.5 margin.
    const slower = evidenceFromGate10();
    slower.scenarios = slower.scenarios.map((scenario) =>
      scenario.scenario === "foreground-idle-terminal"
        ? {
            ...scenario,
            measurement: {
              ...scenario.measurement,
              roles: {
                ...scenario.measurement.roles,
                desktop: { ...scenario.measurement.roles.desktop, cpuPercentMean: 0.41 },
              },
            },
          }
        : scenario,
    );
    const derived = signOffDesktopIdleReleaseLimits({
      policy,
      runs: [...runs.slice(0, 2), { evidence: slower, bytes: Buffer.from(JSON.stringify(slower)) }],
      signedOffAt: "2026-12-21T01:00:00.000Z",
    });
    expect(derived.status === "signed-off" && derived.releaseLimits.desktopCpuPercentMean).toBe(
      0.62,
    );
    expect(
      derived.status === "signed-off" &&
        derived.signoff.referenceRuns[2]?.observed.desktopCpuPercentMeanMax,
    ).toBe(0.41);

    // Observed worst above the engineering target cannot hide behind the cap.
    const overCap = evidenceFromGate10();
    overCap.scenarios = overCap.scenarios.map((scenario) =>
      scenario.scenario === "foreground-idle-terminal"
        ? {
            ...scenario,
            measurement: {
              ...scenario.measurement,
              roles: {
                ...scenario.measurement.roles,
                desktop: { ...scenario.measurement.roles.desktop, cpuPercentMean: 1.2 },
              },
            },
          }
        : scenario,
    );
    expect(() =>
      signOffDesktopIdleReleaseLimits({
        policy,
        runs: [
          ...runs.slice(0, 2),
          { evidence: overCap, bytes: Buffer.from(JSON.stringify(overCap)) },
        ],
        signedOffAt: "t",
      }),
    ).toThrow(/exceeded its engineering\/ADR cap 1/);
  });

  it("rejects missing, invalid, pending-policy, and mismatched candidate evidence with clear reasons", () => {
    expect(verify(undefined)).toMatchObject({
      valid: false,
      state: "missing-evidence",
    });
    expect(verify(undefined).reasons.join("\n")).toMatch(/evidence is missing.*Gate 10/i);

    const invalid = verify({ schemaVersion: 2, kind: "sigo.desktop.idle-release-evidence" });
    expect(invalid.state).toBe("invalid-evidence");
    expect(invalid.reasons.join("\n")).toMatch(/invalid Desktop idle\/recovery evidence/i);

    const pending = verify(evidenceFromGate10(), makePendingIdleReleasePolicy());
    expect(pending.state).toBe("limits-not-signed-off");
    expect(pending.reasons.join("\n")).toMatch(/not signed off/);
    expect(pending.reasons.join("\n")).toMatch(/repeated controlled reference runs/);

    const evidence = evidenceFromGate10();

    const badCommit = verify(evidence, signedOffPolicy(), {
      ...makeGate10FixtureInputs(),
      commit: "b".repeat(40),
    });
    expect(badCommit.state).toBe("mismatched-candidate");
    expect(badCommit.reasons.join("\n")).toMatch(/Candidate commit mismatch/);

    const badVersion = verify(evidence, signedOffPolicy(), {
      ...makeGate10FixtureInputs(),
      version: "0.1.28",
    });
    expect(badVersion.state).toBe("mismatched-candidate");
    expect(badVersion.reasons.join("\n")).toMatch(/Package version mismatch/);

    const badDigest = verify(evidence, signedOffPolicy(), {
      ...makeGate10FixtureInputs(),
      packageDigestSha256: "f".repeat(64),
    });
    expect(badDigest.state).toBe("mismatched-candidate");
    expect(badDigest.reasons.join("\n")).toMatch(/Package digest mismatch/);

    const dirty = evidenceFromGate10();
    dirty.candidate = makeCandidateIdentity({ gitDirty: true });
    expect(verify(dirty).reasons.join("\n")).toMatch(/dirty/i);

    const missingSigned = evidenceFromGate10();
    delete missingSigned.candidate.signedPackage;
    const missingSignedResult = verify(missingSigned);
    expect(missingSignedResult.state).toBe("mismatched-candidate");
    expect(missingSignedResult.reasons.join("\n")).toMatch(/verified signed release package/);

    const wrongSignedCommit = evidenceFromGate10();
    wrongSignedCommit.candidate = makeCandidateIdentity({
      signedPackage: {
        ...makeCandidateIdentity().signedPackage!,
        manifestCommit: "f".repeat(40),
      },
    });
    expect(verify(wrongSignedCommit).reasons.join("\n")).toMatch(
      /Verified signed package manifest commit does not match/,
    );

    const wrongDaemon = evidenceFromGate10();
    wrongDaemon.candidate = makeCandidateIdentity({
      signedPackage: {
        ...makeCandidateIdentity().signedPackage!,
        measuredDaemonExecutableDigestSha256: "9".repeat(64),
      },
    });
    expect(verify(wrongDaemon).reasons.join("\n")).toMatch(
      /Measured Host daemon digest does not match/,
    );

    const appBundleOnly = evidenceFromGate10();
    appBundleOnly.candidate = makeCandidateIdentity({
      packageDigestSource: "app-bundle",
      packageDigestExplicit: false,
    });
    expect(verify(appBundleOnly).reasons.join("\n")).toMatch(/release archive digest/i);

    const wrongRunner = evidenceFromGate10();
    wrongRunner.candidate = makeCandidateIdentity({
      runner: {
        machine: "Mac14,6",
        chip: "Apple M2 Max",
        os: "macOS 27.2.1 (26B131)",
        hcVersion: "hc 0.1.23",
        nodeVersion: "v26.3.1",
        arch: "x64",
      },
    });
    expect(verify(wrongRunner).reasons.join("\n")).toMatch(/Apple Silicon arm64/);

    const runnerMismatch = verify(
      evidence,
      signedOffPolicy({
        referenceRunner: {
          machine: "Mac15,8",
          chip: "Apple M3 Max",
          os: "macOS 27.2.1 (26B131)",
          hcVersion: "hc 0.1.23",
          nodeVersion: "v26.3.1",
          arch: "arm64",
        },
      }),
    );
    expect(runnerMismatch.state).toBe("mismatched-candidate");
    expect(runnerMismatch.reasons.join("\n")).toMatch(/Reference runner mismatch/);

    const loosened = verify(
      evidence,
      signedOffPolicy({ releaseLimits: makeIdleReleaseLimits({ desktopCpuPercentMean: 2 }) }),
    );
    expect(loosened.state).toBe("invalid-policy");
    expect(loosened.reasons.join("\n")).toMatch(/must not exceed its engineering target/);

    const looseWakeups = verify(
      evidence,
      signedOffPolicy({
        releaseLimits: makeIdleReleaseLimits({ disconnectedIdleDaemonWakeupsPerMinute: 2 }),
      }),
    );
    expect(looseWakeups.state).toBe("invalid-policy");
    expect(looseWakeups.reasons.join("\n")).toMatch(/ADR-0072 budget of 1\/min/);
  });

  it("rejects incomplete scenarios and noisy measurements that must be remeasured", () => {
    const incomplete = evidenceFromGate10();
    incomplete.scenarios = incomplete.scenarios.filter(
      (scenario) => scenario.scenario !== "sleep-wake" && scenario.scenario !== "cold-web-open",
    );
    const incompleteResult = verify(incomplete);
    expect(incompleteResult.state).toBe("incomplete-scenarios");
    expect(incompleteResult.reasons.join("\n")).toMatch(/sleep-wake/);
    expect(incompleteResult.reasons.join("\n")).toMatch(/cold-web-open/);

    const wrongManifest = evidenceFromGate10();
    wrongManifest.requiredScenarios = ["foreground-idle-terminal"];
    expect(verify(wrongManifest).state).toBe("incomplete-scenarios");

    const duplicate = evidenceFromGate10();
    duplicate.scenarios = [...duplicate.scenarios, makeIdleScenario("foreground-idle-terminal")];
    expect(verify(duplicate).state).toBe("incomplete-scenarios");
    expect(verify(duplicate).reasons.join("\n")).toMatch(/Duplicate scenario/);

    const noisy = evidenceFromGate10();
    noisy.quiet = {
      ...IDLE_RELEASE_TEST_QUIET,
      valid: false,
      violations: ["load_before 5.40 exceeded threshold 4.00"],
    };
    const noisyResult = verify(noisy);
    expect(noisyResult.state).toBe("noisy-rerun-required");
    expect(noisyResult.reasons.join("\n")).toMatch(/load_before 5\.40 exceeded/);
    expect(noisyResult.reasons.join("\n")).toMatch(/rerun/i);

    const scenarioNoisy = evidenceFromGate10();
    scenarioNoisy.scenarios = scenarioNoisy.scenarios.map((scenario) =>
      scenario.scenario === "foreground-idle-terminal"
        ? {
            ...scenario,
            measurement: {
              ...scenario.measurement,
              quiet: {
                ...scenario.measurement.quiet,
                valid: false,
                violations: ["load_during_max 5 exceeded threshold 4"],
              },
            },
          }
        : scenario,
    );
    expect(verify(scenarioNoisy).state).toBe("noisy-rerun-required");
  });

  it("rejects candidate regressions with scenario-specific reasons and honors signed-off limits", () => {
    const evidence = evidenceFromGate10();

    const extraMenu = evidenceFromGate10();
    extraMenu.scenarios = extraMenu.scenarios.map((scenario) =>
      scenario.scenario === "menu-only-desktop"
        ? {
            ...scenario,
            measurement: {
              ...scenario.measurement,
              instrumentationDelta: {
                ...scenario.measurement.instrumentationDelta,
                trayCommits: 1200,
                trayEquivalentCommits: 1200,
              },
            },
          }
        : scenario,
    );
    const menuResult = verify(extraMenu);
    expect(menuResult.state).toBe("regression");
    expect(menuResult.reasons.join("\n")).toMatch(/Equal-state menu projections triggered 1200/);

    const probes = evidenceFromGate10();
    probes.scenarios = probes.scenarios.map((scenario) =>
      scenario.scenario === "foreground-idle-terminal"
        ? {
            ...scenario,
            measurement: {
              ...scenario.measurement,
              instrumentationDelta: {
                ...scenario.measurement.instrumentationDelta,
                daemonLivenessPolls: 300,
                localConnectProbes: 1,
              },
            },
          }
        : scenario,
    );
    expect(verify(probes).reasons.join("\n")).toMatch(/periodic liveness probe/);

    const hidden = evidenceFromGate10();
    hidden.scenarios = hidden.scenarios.map((scenario) =>
      scenario.scenario === "hidden-restored-pane"
        ? {
            ...scenario,
            hiddenRestore: {
              ...scenario.hiddenRestore!,
              hiddenRenderCountDelta: 2,
              hiddenFrameSubmissions: 3,
            },
          }
        : scenario,
    );
    expect(verify(hidden).reasons.join("\n")).toMatch(/Hidden pane rendered 2 time/);

    const wakeups = evidenceFromGate10();
    wakeups.scenarios = wakeups.scenarios.map((scenario) =>
      scenario.scenario === "disconnected-idle-host-daemon"
        ? {
            ...scenario,
            measurement: {
              ...scenario.measurement,
              roles: {
                ...scenario.measurement.roles,
                hostDaemon: {
                  ...scenario.measurement.roles.hostDaemon,
                  wakeups: 7,
                  wakeupsPerMinute: 1.4,
                },
              },
            },
          }
        : scenario,
    );
    expect(verify(wakeups).reasons.join("\n")).toMatch(/wakeups\/min/);

    const recovery = evidenceFromGate10();
    recovery.scenarios = recovery.scenarios.map((scenario) =>
      scenario.scenario === "host-daemon-restart"
        ? { ...scenario, recovery: { ...scenario.recovery!, elapsedMs: 2_500 } }
        : scenario,
    );
    expect(verify(recovery).reasons.join("\n")).toMatch(/ADR-0072 worst-case budget 2000 ms/);

    const cpu = evidenceFromGate10();
    cpu.scenarios = cpu.scenarios.map((scenario) =>
      scenario.scenario === "foreground-idle-terminal"
        ? {
            ...scenario,
            measurement: {
              ...scenario.measurement,
              roles: {
                ...scenario.measurement.roles,
                desktop: {
                  ...scenario.measurement.roles.desktop,
                  cpuPercentMean: 1.5,
                },
              },
            },
          }
        : scenario,
    );
    expect(verify(cpu).reasons.join("\n")).toMatch(/Desktop mean CPU 1\.50%/);

    const strictPolicy = signedOffPolicy({
      releaseLimits: makeIdleReleaseLimits({ desktopCpuPercentMean: 0.1 }),
    });
    expect(verify(evidence, strictPolicy).state).toBe("regression");

    const active = evidenceFromGate10();
    active.scenarios = active.scenarios.map((scenario) =>
      scenario.scenario === "active-multipane"
        ? {
            ...scenario,
            activeMultipane: { ...scenario.activeMultipane!, presentP95Ms: 9.5 },
          }
        : scenario,
    );
    expect(verify(active).reasons.join("\n")).toMatch(/Active multi-pane present p95/);
  });

  it("reads the committed policy as pending 1% engineering targets and supports the CLI verify/signoff flow", () => {
    const policyPath = resolve(import.meta.dirname, "../release-limits.json");
    const policy = readDesktopIdleReleaseLimitsPolicy(policyPath);
    expect(policy.status).toBe("pending-reference-signoff");
    expect(policy.engineeringTargets).toEqual({
      desktopCpuPercentMean: 1,
      hostDaemonCpuPercentMean: 1,
    });
    expect(policy.requiredReferenceRuns).toBe(3);
    expect(policy.requiredSteadyDurationSec).toBe(300);
    expect(policy.requiredRecoveryDurationSec).toBe(60);
    expect(policy.releaseLimits).toBeNull();

    const root = mkdtempSync(join(tmpdir(), "sigo-release-evidence-cli-"));
    try {
      const evidence = evidenceFromGate10();
      const evidenceText = `${JSON.stringify(evidence, null, 2)}\n`;
      const evidencePath = join(root, "release-evidence.json");
      writeFileSync(evidencePath, evidenceText);
      const cli = resolve(import.meta.dirname, "../release-evidence.mjs");
      const runInputs = makeGate10FixtureInputs();

      const pending = spawnSync(
        process.execPath,
        [
          cli,
          "verify",
          "--evidence",
          evidencePath,
          "--policy",
          policyPath,
          "--commit",
          runInputs.commit,
          "--version",
          runInputs.version,
          "--package-digest",
          runInputs.packageDigestSha256,
        ],
        { encoding: "utf8" },
      );
      expect(pending.status).toBe(1);
      expect(JSON.parse(pending.stdout).state).toBe("limits-not-signed-off");

      const missing = spawnSync(
        process.execPath,
        [
          cli,
          "verify",
          "--evidence",
          join(root, "missing.json"),
          "--policy",
          policyPath,
          "--commit",
          runInputs.commit,
          "--version",
          runInputs.version,
          "--package-digest",
          runInputs.packageDigestSha256,
        ],
        { encoding: "utf8" },
      );
      expect(missing.status).toBe(1);
      expect(JSON.parse(missing.stdout).state).toBe("missing-evidence");

      const runPaths = [1, 2, 3].map((index) => {
        const path = join(root, `run-${index}.json`);
        writeFileSync(path, `${evidenceText}\n`);
        return path;
      });
      const outPath = join(root, "signed-limits.json");
      const signoff = spawnSync(
        process.execPath,
        [
          cli,
          "signoff",
          "--policy",
          policyPath,
          "--out",
          outPath,
          "--signed-off-at",
          "2026-12-21T01:00:00.000Z",
          ...runPaths.flatMap((path) => ["--run", path]),
        ],
        { encoding: "utf8" },
      );
      expect(signoff.status).toBe(0);
      const signedPolicy = readDesktopIdleReleaseLimitsPolicy(outPath);
      expect(signedPolicy.status).toBe("signed-off");

      const ready = spawnSync(
        process.execPath,
        [
          cli,
          "verify",
          "--evidence",
          evidencePath,
          "--policy",
          outPath,
          "--commit",
          runInputs.commit,
          "--version",
          runInputs.version,
          "--package-digest",
          runInputs.packageDigestSha256,
        ],
        { encoding: "utf8" },
      );
      expect(ready.status).toBe(0);
      expect(JSON.parse(ready.stdout)).toEqual({ valid: true, state: "ready", reasons: [] });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("waives missing evidence for 0.1.32 and no other version", () => {
    for (const version of ["0.1.31", "0.1.33", "0.1.320", "0.2.0", ""]) {
      expect(isDesktopIdleReleaseWaived(version)).toBe(false);
    }
    const verifyMissing = (version: string) =>
      spawnSync(
        process.execPath,
        [
          resolve(import.meta.dirname, "../release-evidence.mjs"),
          "verify",
          "--evidence",
          join(tmpdir(), "sigo-no-such-release-evidence.json"),
          "--commit",
          IDLE_RELEASE_TEST_COMMIT,
          "--version",
          version,
          "--package-digest",
          IDLE_RELEASE_TEST_PACKAGE_DIGEST,
        ],
        { encoding: "utf8" },
      );
    const waived = verifyMissing("0.1.32");
    expect(waived.status).toBe(0);
    expect(JSON.parse(waived.stdout).state).toBe("waived");
    const next = verifyMissing("0.1.33");
    expect(next.status).toBe(1);
    expect(JSON.parse(next.stdout).state).toBe("missing-evidence");
  });

  it("throws a publication error with reasons through assertDesktopIdleReleaseEvidence", () => {
    expect(() =>
      assertDesktopIdleReleaseEvidence({
        evidence: undefined,
        policy: signedOffPolicy(),
        expected: makeGate10FixtureInputs(),
      }),
    ).toThrow(/missing-evidence[\s\S]*evidence is missing/);

    const evidence = evidenceFromGate10();
    expect(evidence.candidate.candidateCommit).toBe(IDLE_RELEASE_TEST_COMMIT);
    expect(evidence.candidate.packageVersion).toBe(IDLE_RELEASE_TEST_VERSION);
    expect(evidence.candidate.packageDigestSha256).toBe(IDLE_RELEASE_TEST_PACKAGE_DIGEST);
    expect(() =>
      assertDesktopIdleReleaseEvidence({
        evidence,
        policy: signedOffPolicy(),
        expected: makeGate10FixtureInputs(),
      }),
    ).not.toThrow();
  });
});
