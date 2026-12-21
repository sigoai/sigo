# SIGO-1144 Signed-Candidate Release Gate Notes

Date: 2026-12-21
Ticket: SIGO-1144 (parent SIGO-1138; ADR-0093 release evidence; ADR-0043 publication; ADR-0072 budgets)

## Delivered gate and evidence contract

- `tooling/bench/desktop-nsh/lib/release-evidence-schema.ts` defines strict versioned
  (`schemaVersion: 1`) `DesktopIdleReleaseEvidence` and `DesktopIdleReleaseLimitsPolicy` Zod
  schemas. Evidence binds full 40-character candidate commit, clean repository match, package
  version, explicit release archive SHA-256 (or provided package digest), benchmark app mode and
  digests, runner machine/chip/OS/hc/Node/arch, quiet metadata, steady duration, all ten ADR-0093
  scenarios, and per-role CPU/wakeup/physical-footprint metrics.
- Gate 10 writes `release-evidence.json` next to `gate10.json` in its output directory. The
  release workflow runs Gate 10 with `--package-archive` pointing at the verified signed release
  archive and `--candidate-commit`/`--package-version` pinned to the protected tag.
- `tooling/bench/desktop-nsh/lib/release-evidence-verify.ts` evaluates evidence with explicit
  states and reasons: `missing-evidence`, `invalid-evidence`, `invalid-policy`,
  `limits-not-signed-off`, `mismatched-candidate` (commit, version, package digest, dirty tree,
  app-bundle-only digest, non-Apple-Silicon runner, reference runner mismatch),
  `incomplete-scenarios` (missing/duplicate/under-300s), `noisy-rerun-required` (gate or scenario
  `quiet.valid=false` requiring remeasurement), and `regression` (equal-state menu commits,
  periodic liveness probes on a healthy local connection, hidden pane renders/frame submissions,
  disconnected idle Host daemon wakeups above 1/min, ADR-0072 local/sleep/core recovery budgets,
  active multi-pane present p95 above 8.3 ms, CPU limits, or recorded failed verdict).
- Limits are parameterized through the existing ADR-0093 evaluator (`evaluateGate10` /
  `evaluateIdleScenario`) without changing default ADR-0087/0093 thresholds or existing Gates
  1/2/5/7/8/9 schemas. Active multi-pane key-to-pixel/frame metrics remain owned by the existing
  gates; Gate 10 retains active present p95 <= 8.3 ms and records key-to-echo.
- `tooling/bench/desktop-nsh/release-limits.json` is the committed policy file. It starts in
  `pending-reference-signoff` with 1% mean-of-one-core initial engineering targets for Desktop and
  the idle Host daemon and ADR-0072/0087 numeric limits. `signOffDesktopIdleReleaseLimits` /
  `release-evidence.mjs signoff` requires at least three passing quiet complete runs of the same
  candidate commit/version/package digest on the same fixed Apple Silicon runner (including hc and
  Node versions), records each evidence SHA-256 and observed worst metrics, and derives numeric
  limits from the worst observed value times a 1.5 margin, rounded up to 0.01 and hard-capped by
  the engineering/ADR limits; an observed value above a cap rejects signoff. Release validation
  rejects pending or under-evidenced signoff.
- `.github/workflows/desktop-nsh-package.yml` adds `idle-recovery-runner` (fail-closed runner
  preflight), `idle-recovery-gate` between `package-macos-arm64` and `publish-nsh`, and evidence
  binding. The runner preflight requires a configured fixed quiet self-hosted Apple Silicon
  reference runner in `vars.SIGO_DESKTOP_BENCH_RUNNER` and rejects empty or hosted labels with no
  `macos-15` fallback. The gate job verifies the release manifest and extracted signed archive with
  `verify-nsh-bundle.sh`, builds the automation-feature benchmark app from the tag commit using
  the extracted signed Host daemon, and runs Gate 10 with `--daemon-bin` set to that signed daemon
  plus `--signed-package-app`, `--signed-package-manifest`, `--package-archive`,
  `--package-version`, and `--candidate-commit`. It uploads `desktop-nsh-idle-recovery-evidence`.
  `publish-nsh` requires that job, downloads the evidence, verifies it before
  stage/upload/publication, and passes `--evidence`/`--limits`/`--commit` to
  `publish-nsh-update.ts publish`; `publish-desktop-release.sh` re-verifies with
  `IDLE_EVIDENCE_PATH`/`IDLE_LIMITS_PATH`. `publishNshRelease` itself fails closed before any R2
  read/write when evidence is missing or rejected. The existing signed feed, immutable release
  path, pause/advance phases, minimum-version policy, GitHub Release publication, and publication
  receipt remain unchanged.

## Measured automation app vs signed release candidate

The signed release binary intentionally omits `sigo.automation.v1`, and release verification
rejects automation/dev markers, so Gate 10 cannot run with its measurement hooks inside that
binary. The gate runs the unsigned automation-feature `Sigo.app` built from the same candidate
commit/version, but measures the exact Host daemon extracted from the verified signed archive.
`candidate.signedPackage` records the verified release manifest commit/version/tag, archive
name/SHA-256, signed release app/executable digests, signed bundled daemon digest, and measured
daemon digest (checked equal). Evidence also records the measured automation app digests and
`appMode: "automation"`. Validation rejects missing or inconsistent signed-package binding and
requires the signed package's archive digest to match `candidate.packageDigestSha256`. This is an
explicit benchmark-build distinction, not a claim that the signed GUI binary was instrumented;
final signed-candidate execution, hardware quietness, and reference-run signoff remain required
manual/reference-runner steps.

## Policy evidence and verification scope

The committed policy is intentionally `pending-reference-signoff`: no fixed reference runner or
signed Desktop candidate archive exists in this worktree session, and live releases/deployments
must not be touched. The signoff command and schema are covered by unit/fixture tests, and
regression/mismatch/noisy/incomplete/publication-rejection paths are covered by Vitest suites.
A real 300 s x 10 scenario Gate 10 run on the fixed quiet Apple Silicon runner, the repeated
reference signoff runs, the workflow `idle-recovery-gate` execution, and a real signed-candidate
publication remain **Unverified** until run in that environment; record the resulting evidence
SHA-256 values in `release-limits.json` via `release-evidence.mjs signoff` before publication.

## Verification commands

```sh
pnpm vitest run --project tooling tooling/bench/desktop-nsh tooling/tests/desktop-nsh-release.test.mjs tooling/tests/boundaries.test.mjs
node tooling/bench/desktop-nsh/release-evidence.mjs verify --evidence <release-evidence.json> \
  --policy tooling/bench/desktop-nsh/release-limits.json --commit <40-char SHA> --version <X.Y.Z> \
  --archive <Sigo-X.Y.Z-macos-aarch64.tar.gz>
```
