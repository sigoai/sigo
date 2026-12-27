# Desktop Release Operations

## Auto-update feed (`updates.sigo.sh`)

Desktop in-app updates are served anonymously over HTTPS from Cloudflare R2 bucket `sigo-desktop-updates` bound to custom domain `https://updates.sigo.sh` (`minTLS: 1.2`). This feed is isolated from `sigo.sh`, `api.sigo.sh`, and `relay.sigo.sh` and requires no Account Service or Worker runtime. The NSH feed lives under the `nsh/` prefix.

### Infrastructure provisioning (`cf` CLI)

If recreating or auditing the bucket in the Sigo Cloudflare account:

```sh
cf r2 buckets create --name sigo-desktop-updates
cf r2 buckets domains custom create sigo-desktop-updates \
  --domain updates.sigo.sh \
  --zone-id <sigo.sh-zone-id> \
  --enabled \
  --min-tls 1.2
cf r2 buckets domains custom get updates.sigo.sh --bucket-name sigo-desktop-updates
```

### Credentials

The protected `desktop-signing` environment holds `MAC_CSC_LINK` (Developer ID Application certificate and private key as a base64 PKCS#12 file), `MAC_CSC_KEY_PASSWORD`, `APPLE_API_KEY_BASE64`, `APPLE_API_KEY_ID`, and `APPLE_API_ISSUER`. Configure `SIGO_RUNTIME_PUBLIC_KEY` at repository scope for the bundled Host daemon.

Create an R2 API token scoped to **Object Read & Write** on the single bucket **`sigo-desktop-updates`** (never grant account-wide or bucket-admin permissions) and store these in the GitHub `desktop-release` environment:

- `CLOUDFLARE_ACCOUNT_ID`: Cloudflare account ID owning `sigo-desktop-updates`.
- `R2_UPDATES_ACCESS_KEY_ID` and `R2_UPDATES_SECRET_ACCESS_KEY`: bucket-scoped R2 S3 credentials.
- `SIGO_DESKTOP_UPDATE_SIGNING_KEY` (secret): Ed25519 PKCS#8 key that signs `latest.json`.
- `SIGO_DESKTOP_UPDATE_PUBLIC_KEY` (variable): public key pin. Set the same value in `desktop-signing`, in `desktop-release` and at repository scope, which is where the candidate build reads it.

Optional: `R2_UPDATES_BUCKET` (defaults to `sigo-desktop-updates`) and `R2_UPDATES_ENDPOINT` (`apps/desktop/scripts/r2-nsh-transport.ts`).

### Releases that raise the Workspace sync contract

When `pnpm check:sync-contract` prints `RELEASE-COUPLED`, the Service, Web, Desktop and CLI go out together ([ADR-0090](../adr/0090-versioned-workspace-sync-contract.md)). The Service accepts one version only: once it changes, every installed Desktop and CLI stops syncing until it is updated. Version 3 (Task comments, SIGO-1369) is such a release.

**A push to `main` deploys the Service and Web by itself** as soon as `ci-ok` passes. Desktop and the CLI, which share one signed feed, only go out with a `desktop-vX.Y.Z` tag. So have them ready first:

1. Set `RELEASE_PAUSED=true` before the push, which holds the automatic deployment. CI still runs.
2. Push `main`. Wait for `ci-ok`, the macOS checks and the Desktop preview of that exact commit, until the `release-desktop` preflight says `ready`.
3. Dispatch **Release** with `action=release` and that commit, and push the Desktop tag for the same commit as soon as production serves it. The time until the tagged workflow has published is the time in which installed versions cannot sync.
4. Check that `updates.sigo.sh` offers the new Desktop and CLI, then remove `RELEASE_PAUSED`.

Neither side can go back alone. A rollback of the Service would refuse the new clients, and Durable Object migrations stay.

What people see: the Web app needs a reload, Desktop updates itself, and the CLI says to run `sigo update`. Changes that an older version had not sent are kept and never sent. Web and Desktop offer to copy them. The CLI keeps them in `workspace-replica.sqlite` and has no command that shows them, so its users should be online once before they update. Whoever hosts Sigo themselves has to update the bundle with the clients. The text of the GitHub Release in `apps/desktop/scripts/publish-desktop-release.sh` says this to users.

### Signed-candidate idle/recovery gate (ADR-0093)

Before any publication, the tagged workflow's `idle-recovery-runner` preflight job requires `vars.SIGO_DESKTOP_BENCH_RUNNER` to name a fixed quiet self-hosted Apple Silicon reference runner and fails closed when it is empty or a hosted `macos-*`/`ubuntu-*`/`windows-*` label; there is no hosted fallback. The `idle-recovery-gate` job then checks out the protected tag commit, downloads the signed release archive and `release-manifest.json`, extracts the signed app, verifies the manifest commit/version/tag and archive size/SHA-256, and runs `verify-nsh-bundle.sh --mode release` (arm64, Hardened Runtime, Developer ID signature, notarization/staple, and no automation/dev markers). It builds the automation-feature benchmark app from the same candidate commit, passing the signed archive's bundled Host daemon into packaging, and runs Gate 10 with `--daemon-bin <extracted signed Host daemon> --signed-package-app <extracted signed Sigo.app> --signed-package-manifest <release-manifest.json> --package-archive <Sigo-X.Y.Z-macos-aarch64.tar.gz> --package-version <version> --candidate-commit <commit>` on that fixed runner.

Desktop 0.1.32 alone skips this gate under the second one-time waiver in [ADR-0093](../adr/0093-event-driven-desktop-and-idle-release-gate.md#release-evidence-p1-p5). Verification reports `waived` for it.

**What is measured vs signed.** The signed release executable intentionally strips `sigo.automation.v1` and all automation hooks, and `verify-nsh-bundle.sh` rejects them if present, so Gate 10 cannot attach its measurement seam to that binary. Gate 10 therefore measures the unsigned automation-feature `Sigo.app` built from the same candidate commit/version while executing the exact Host daemon extracted from the verified signed release archive. Evidence binds both identities in `candidate`: the measured automation app's bundle/executable digests and `appMode: "automation"`, plus `signedPackage` with the verified manifest commit/version/tag, exact signed archive name/SHA-256, signed release app bundle/executable digests, the signed bundled Host daemon digest, and the measured Host daemon digest (required equal). A release verifier rejects evidence missing or mismatching either the automation app or signed package binding. This builds automation hooks only in the benchmark app; production release verification and signing remain unchanged. Hardware/fixed-runner execution, signed notification/notarization, and final numeric signoff remain explicit manual/reference-runner gates until executed and recorded; do not treat local unit tests as signed-candidate evidence.

The workflow uploads `desktop-nsh-idle-recovery-evidence` (`release-evidence.json`, `gate10.json`, `summary.json`, `REPORT.md`). `publish-nsh` downloads it, verifies it before stage/publish/feed advance, and the publisher plus `publish-desktop-release.sh` independently fail closed if verification does not pass. Verify locally with:

```sh
node tooling/bench/desktop-nsh/release-evidence.mjs verify \
  --evidence idle-evidence/release-evidence.json \
  --policy tooling/bench/desktop-nsh/release-limits.json \
  --commit "$(git rev-parse HEAD)" \
  --version <X.Y.Z> \
  --archive nsh-artifacts/Sigo-<X.Y.Z>-macos-aarch64.tar.gz
```

Publication is rejected with explicit reasons when evidence is missing, evidence JSON is invalid, the candidate commit/version/package digest differs, the runner differs from the signed-off reference runner, required scenarios are missing/duplicated or shorter than their window (300 seconds for the four idle scenarios, 60 for the six recovery ones), quiet validity fails, or any scenario regresses. Regression checks cover zero equal-state menu commits, zero periodic liveness probes on a healthy local connection (and zero extra tray commits in an unchanged window), zero hidden-pane render/frame submissions, disconnected idle Host daemon wakeups `<= 1/min`, ADR-0072 local/sleep recovery budgets, active multi-pane present p95 `<= 8.3 ms` (with existing Gate 1/2/5/7/8/9 key-to-pixel/frame/memory budgets preserved), and signed-off Desktop/Host daemon idle CPU limits. A noisy measurement (`quiet.valid=false`) is never accepted; rerun Gate 10 on the quiet reference runner and re-upload the evidence.

Initial engineering targets are a mean of at most 1% of one core for Desktop and the idle Host daemon (`tooling/bench/desktop-nsh/release-limits.json`). The committed policy starts as `pending-reference-signoff` and blocks publication until a maintainer records repeated controlled reference measurements from the fixed runner. The signoff tool requires at least three passing, quiet, complete Gate 10 reference runs of the same candidate commit/version/package digest on the same fixed Apple Silicon runner (including hc and Node versions), records each evidence SHA-256 and observed values, and derives numeric release limits from the worst observed value across all runs times a documented **1.5 margin**, rounded up to 0.01 (milliseconds or percent as applicable), with a small minimum reporting floor and hard-capped by the 1% engineering targets, 1/min wakeup budget, and ADR-0072/0087 recovery/present budgets. Any observed worst above a cap fails signoff instead of being hidden by clamping. It writes the signed-off limits policy:

```sh
node tooling/bench/desktop-nsh/release-evidence.mjs signoff \
  --policy tooling/bench/desktop-nsh/release-limits.json \
  --out tooling/bench/desktop-nsh/release-limits.json \
  --run <run1>/release-evidence.json \
  --run <run2>/release-evidence.json \
  --run <run3>/release-evidence.json
```

Commit the signed-off `release-limits.json` with the signoff evidence before the first ADR-0093 Desktop publication. `gh workflow run desktop-candidate.yml --ref main -f reference-runs=true` measures one signed archive three times on the reference runner and uploads the three files; it seals no candidate. Never edit signed-off limits by hand or lower them to accept a noisy or regressing candidate; rerun the gate or investigate the regression.

### Terminal control evidence (ADR-0095)

Gate 10 does not measure terminal control. Before you push the release tag, run this spec on the candidate commit, against a real isolated core:

```sh
SIGO_TEST_HC="$(command -v hc)" pnpm test:e2e --project=desktop-native tooling/tests/desktop-native-control-grace.spec.ts
```

All its tests must pass, and a skipped test is not evidence. Two of them are the release evidence that [ADR-0095](../adr/0095-control-survives-channel-reconnect.md#consequences) requires:

- `a reconnect inside the grace keeps control with zero size changes and zero input bytes`: zero core size events, and the probe `keys` do not change.
- `a phone that already holds control keeps it and its size when Desktop reconnects`.

### Archive binding

Every job in a workflow run can replace the run's artifacts, including `upgrade-gate` and the self-hosted `idle-recovery-gate`. The files in an artifact, the Gate 10 evidence, and `release-manifest.json` therefore cannot prove which archive was built. `package-macos-arm64` reports `artifact-id`, `archive-sha256`, and `manifest-sha256` as job outputs. `upgrade-gate` and `publish-nsh` download by that id and compare both digests, so the archive that passed the gate is the published one. `publish-nsh` does so before it uses the update signing key, and `stage` and `publish` compare the archive again. The manifest digest covers the DMG.

Rerunning only the failed jobs keeps the package job's outputs, so a resumed publication uses the same binding. If the artifact was replaced or has expired, the download or the digest check fails: do not bypass it. Find out what replaced the artifact, then release a new version.

### Upgrade gate and signed rehearsal (ADR-0101)

Only a signed release of Desktop upgrades the Host daemon, so the `upgrade-gate` job of `desktop-nsh-package.yml` installs the signed candidate over the published 0.1.25 and 0.1.30 on a hosted Mac before `publish-nsh`. Every computer in `tooling/tests/desktop-upgrade-gate.spec.ts` has a private `HOME`, launchd label and `herdr-core`.

To run the gate before a release, dispatch a signed rehearsal. It signs and notarizes the candidate, runs the gate, and publishes nothing. It uses the signing credentials, so get approval for every run:

```sh
gh workflow run desktop-nsh-package.yml --ref <ref> -f version=<version above 0.1.30> -f signed-rehearsal=true
```

The `desktop-signing` environment accepts only the refs of its deployment policy, today the tags `desktop-v*`. A maintainer either adds the branch to that policy for the rehearsal, or dispatches from a tag such as `desktop-v0.1.31-rehearsal.1`, which matches the policy and does not start a release.

Without a signed app, `SIGO_GATE_DRIVER=updater` runs the same scenarios with the bundled updater. It proves the updater and not Desktop, so it does not replace the gate:

```sh
SIGO_GATE_DRIVER=updater SIGO_TEST_HC="$(command -v hc)" \
  SIGO_GATE_PUBLISHED_DIR=<folder with both DMGs> SIGO_GATE_CANDIDATE=<sigo> \
  SIGO_GATE_OLDER_RUNTIME=<sigo> SIGO_GATE_NEWER_RUNTIME=<sigo> \
  pnpm test:e2e --project=desktop-upgrade
```

### Release candidates (ADR-0106)

[desktop-candidate.yml](../../.github/workflows/desktop-candidate.yml) makes a signed package from `main` and proves it before a tag exists. It publishes nothing. Until the cutover in [ADR-0106](../adr/0106-desktop-release-candidates-before-the-tag.md) a release still goes through the tagged workflow, and no schedule starts this one.

```sh
gh workflow run desktop-candidate.yml --ref main                     # the next version
gh workflow run desktop-candidate.yml --ref main -f version=<X.Y.Z>
```

| Job                  | What it does                                                                                                      |
| -------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `plan`               | Chooses the version and the commit, and starts `macos.yml` for that commit                                        |
| `build`              | Compiles the Host daemon and the app without any secret (`build-nsh-mac.sh`)                                      |
| `test-builds`        | Compiles the automation app and the two extra Host daemons that the tests need                                    |
| `sign`               | Checks the digest, signs and notarizes (`sign-nsh-mac.sh`). Only this job has credentials; it compiles nothing    |
| `upgrade-gate`       | Takes over computers that run a published Sigo                                                                    |
| `native-tests`       | Runs the Desktop smoke test and the terminal control evidence                                                     |
| `idle-recovery-gate` | Judges the 1 ms terminal hop budget and runs Gate 10 on the reference runner                                      |
| `seal`               | Waits for `ci-ok` and the macOS checks, then writes `candidate.json`. Without that artifact there is no candidate |

`desktop-candidate-retry.yml` reruns the failed jobs, three times at most, when every one of them lacked a hosted machine. `-f idle-exception=<reason>` skips the idle gate. Use it only for a security or data-loss fix while the reference runner is unavailable; the reason is published.

The workflow needs two settings that a maintainer makes once:

- The deployment policy of `desktop-signing` allows the branch `main` besides the tags `desktop-v*`.
- `SIGO_DESKTOP_UPDATE_PUBLIC_KEY` exists as a repository variable with the value it has in `desktop-signing`. It is a public key, and `build` runs outside that environment.

### Signed two-phase publication

`apps/desktop/scripts/publish-nsh-update.ts` has three commands (the CLI implementation is `publish-nsh-update-cli.ts`):

- `stage` signs `latest.json` and writes `latest.json.sig` for a packaged archive (needs `SIGO_DESKTOP_UPDATE_SIGNING_KEY`). It signs nothing unless the archive matches `--archive-sha256`.
- `publish` verifies the signature, schema, archive SHA-256, size, and signed-candidate Gate 10 evidence before any upload. Phase 1 uploads immutable `nsh/releases/v<version>/{Sigo-<version>-macos-aarch64.tar.gz,latest.json,latest.json.sig}` (`Cache-Control: public, max-age=31536000, immutable`). The publisher checks new objects with `HEAD` and compares existing content before reuse. Phase 2 then overwrites `nsh/stable/latest.json` and `.sig` (`public, max-age=60, must-revalidate`). `--pause` performs Phase 1 only, and `--dry-run` uploads nothing. `publish` requires `--archive-sha256 <digest>` and `--evidence <release-evidence.json> --commit <40-char SHA>` (`--limits` defaults to `tooling/bench/desktop-nsh/release-limits.json`).
- `set-minimum-version` signs and publishes `nsh/stable/minimum-version.json` (`--minimum-version`, `--download-url`, `--ttl-days`, default 90), which makes older clients require an update.

```sh
SIGO_DESKTOP_UPDATE_SIGNING_KEY=... node apps/desktop/scripts/publish-nsh-update.ts stage \
  --version <X.Y.Z> --archive <Sigo-X.Y.Z-macos-aarch64.tar.gz> \
  --archive-sha256 <package job digest> --out <stage-dir> --base-url https://updates.sigo.sh
node apps/desktop/scripts/publish-nsh-update.ts publish --version <X.Y.Z> --archive <archive> \
  --archive-sha256 <package job digest> \
  --manifest <stage-dir>/latest.json --signature <stage-dir>/latest.json.sig --public-key <pin> \
  --evidence <release-evidence.json> --limits tooling/bench/desktop-nsh/release-limits.json \
  --commit <40-char SHA> --dry-run
curl -fsSi https://updates.sigo.sh/nsh/stable/latest.json
```

Confirm HTTP `200`, `cache-control: public, max-age=60, must-revalidate`, and the expected `version`.

### Holding or rolling back a release

Never rewrite objects under `nsh/releases/v<version>/`; they are immutable. There is no dedicated pause or rollback command. To hold a release, publish it with `--pause` so the stable feed does not advance. To point the stable feed back at an earlier version, rerun `publish` with that version's archive, `latest.json`, `latest.json.sig`, and its bound `--archive-sha256`, `--evidence`, `--limits`, and `--commit` inputs (all downloadable or recorded from that release; keep its verification artifact). Take the archive digest from the package job log (`Record verified release artifacts`) or from `release-manifest.json` on that GitHub Release, not from the archive you are about to publish. Run maintenance when the stable publication job is idle. Record which command ran and verify the live feed afterwards. Rolling the feed back stops offering the newer update and leaves already-upgraded installs at their current version.

### Post-release cross-version acceptance

After shipping a release `vN+1` while `vN` is installed on a real Apple Silicon Mac:

1. Confirm `https://updates.sigo.sh/nsh/stable/latest.json` reports `v<N+1>` and its signature verifies (the `publish-nsh` job does this with `verifyNshManifestBytes`).
2. Install `Sigo-<N>-macos-aarch64.dmg`, launch Sigo, sign in (Host daemon online, mobile phone connected), and start an active terminal in `herdr-core`.
3. Trigger `Sigo -> Check for Updates...` (or wait for the background check), wait until the update is staged, and restart to update.
4. Confirm Sigo relaunches at `v<N+1>`, the window route and tab are restored from the update handoff, the `herdr-core` terminal stayed alive with uninterrupted output, and the mobile client reconnects through Host daemon or Relay.
