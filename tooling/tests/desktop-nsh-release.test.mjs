import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";

import { afterEach, beforeEach, describe, test } from "vitest";

import {
  NSH_CLI_PINS,
  installPrebuilt,
  prebuiltAsset,
} from "../../apps/desktop/scripts/nsh-cli-prebuilt.mjs";
import {
  DEFAULT_CACHE_BIN,
  NSH_VERSION,
  WHY_REBUILD_CARGO_LOG,
  automationNshConfig,
  nshEnvironment,
  testEnvironment,
} from "../../apps/desktop/scripts/nsh-cli.mjs";
import { enforceDesktopIdleReleaseEvidence } from "../../apps/desktop/scripts/publish-nsh-idle-gate.ts";
import {
  FEED_CACHE_CONTROL,
  IMMUTABLE_CACHE_CONTROL,
  NSH_STABLE_MANIFEST_KEY,
  NSH_STABLE_MIN_VERSION_KEY,
  NSH_STABLE_SIGNATURE_KEY,
  deriveEd25519PublicKeyBase64Url,
  publishMinimumVersion,
  publishNshRelease,
  stageNshUpdateArtifacts,
  verifyMinimumVersionEnvelope,
  verifyNshManifestBytes,
} from "../../apps/desktop/scripts/publish-nsh-update.ts";
import {
  buildDesktopIdleReleaseEvidence,
  WAIVED_DESKTOP_IDLE_RELEASE_VERSION,
} from "../../tooling/bench/desktop-nsh/lib/release-evidence.ts";
import {
  IDLE_RELEASE_TEST_COMMIT,
  makeCandidateIdentity,
  makeGate10Fixture,
  makePendingIdleReleasePolicy,
  makeSignedOffIdleReleasePolicy,
} from "./desktop-idle-release-fixture.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const NSH_WORKFLOW_PATH = join(REPO_ROOT, ".github/workflows/desktop-nsh-package.yml");
const ELECTRON_WORKFLOW_PATH = join(REPO_ROOT, ".github/workflows/desktop-package.yml");
const CANDIDATE_WORKFLOW_PATH = join(REPO_ROOT, ".github/workflows/desktop-candidate.yml");
const PACKAGE_SCRIPT_PATH = join(REPO_ROOT, "apps/desktop/scripts/package-nsh-mac.sh");
const BUILD_SCRIPT_PATH = join(REPO_ROOT, "apps/desktop/scripts/build-nsh-mac.sh");
const SIGN_SCRIPT_PATH = join(REPO_ROOT, "apps/desktop/scripts/sign-nsh-mac.sh");
const VERIFY_SCRIPT_PATH = join(REPO_ROOT, "apps/desktop/scripts/verify-nsh-bundle.sh");
const RUNTIME_TRUST_PATH = join(REPO_ROOT, "crates/sigo-os-service/src/service.rs");
const PUBLISH_RELEASE_SCRIPT_PATH = join(
  REPO_ROOT,
  "apps/desktop/scripts/publish-desktop-release.sh",
);
const DESKTOP_E2E_WORKFLOW_PATH = join(REPO_ROOT, ".github/workflows/desktop-e2e.yml");
const SETUP_NSH_ACTION_PATH = join(REPO_ROOT, ".github/actions/setup-nsh/action.yml");
const NSH_MANIFEST_PATH = join(REPO_ROOT, "apps/desktop/nsh.json");
const NSH_CLI_PATH = join(REPO_ROOT, "apps/desktop/scripts/nsh-cli.mjs");
const WORKSPACE_MANIFEST_PATH = join(REPO_ROOT, "Cargo.toml");

function generatePkcs8Base64Keypair() {
  const { privateKey } = generateKeyPairSync("ed25519");
  const pkcs8Base64 = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
  const publicKeyBase64Url = deriveEd25519PublicKeyBase64Url(pkcs8Base64);
  return { pkcs8Base64, publicKeyBase64Url };
}

class MemoryR2Transport {
  objects = new Map();
  operations = [];

  async putObject(input) {
    this.operations.push({ op: "put", key: input.key });
    this.objects.set(input.key, {
      body: new Uint8Array(input.body),
      cacheControl: input.cacheControl,
      contentType: input.contentType,
    });
  }

  async headObject(key) {
    this.operations.push({ op: "head", key });
    const stored = this.objects.get(key);
    if (!stored) return undefined;
    return {
      contentLength: stored.body.byteLength,
      cacheControl: stored.cacheControl,
      contentType: stored.contentType,
    };
  }

  async getObject(key) {
    this.operations.push({ op: "get", key });
    const stored = this.objects.get(key);
    if (!stored) return undefined;
    return {
      body: new Uint8Array(stored.body),
      contentLength: stored.body.byteLength,
      cacheControl: stored.cacheControl,
      contentType: stored.contentType,
    };
  }
}

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function writeReleaseGateFixtures(
  root,
  {
    version,
    archivePath,
    commit = IDLE_RELEASE_TEST_COMMIT,
    policy = makeSignedOffIdleReleasePolicy(),
    mutateEvidence,
    name = version,
  },
) {
  const archiveBytes = readFileSync(archivePath);
  const archiveSha256 = createHash("sha256").update(archiveBytes).digest("hex");
  const candidate = makeCandidateIdentity({
    candidateCommit: commit,
    repoHead: commit,
    packageVersion: version,
    packageArchivePath: archivePath,
    packageArchiveBytes: archiveBytes.length,
    packageDigestSha256: archiveSha256,
  });
  const evidence = buildDesktopIdleReleaseEvidence(
    makeGate10Fixture({ candidate }),
    "2026-12-21T00:00:00.000Z",
  );
  if (mutateEvidence) mutateEvidence(evidence);
  const evidencePath = join(root, `evidence-${name}.json`);
  writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  const limitsPath = join(root, `release-limits-${name}.json`);
  writeFileSync(limitsPath, `${JSON.stringify(policy, null, 2)}\n`);
  return { evidencePath, limitsPath, evidence, candidate };
}

describe("NSH Desktop update feed publisher and R2 workflow (SIGO-1051)", () => {
  let root;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "sigo-nsh-release-test-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test("stages signed latest.json + latest.json.sig, publishes two-phase to R2, supports pause without advancing feed, and publishes signed minimum-version.json", async () => {
    const { pkcs8Base64, publicKeyBase64Url } = generatePkcs8Base64Keypair();
    const { publicKeyBase64Url: wrongPublicKey } = generatePkcs8Base64Keypair();
    const transport = new MemoryR2Transport();

    // Release v0.1.0: stage and publish advancing feed.
    const archiveV1 = join(root, "Sigo-0.1.0-macos-aarch64.tar.gz");
    writeFileSync(archiveV1, Buffer.from("tar-gz-complete-app-v0.1.0", "utf8"));
    const stageV1 = stageNshUpdateArtifacts({
      version: "0.1.0",
      archivePath: archiveV1,
      packagedArchiveSha256: sha256File(archiveV1),
      outputDir: join(root, "stage-0.1.0"),
      signingKeyPkcs8Base64: pkcs8Base64,
      notes: "Initial native release",
      baseUrl: "https://updates.sigo.sh",
    });
    const gateV1 = writeReleaseGateFixtures(root, { version: "0.1.0", archivePath: archiveV1 });

    // Verified manifest contains only macos-aarch64 and zero `.nshpkg` OTA package field.
    const verifiedV1 = verifyNshManifestBytes(
      stageV1.manifestBytes,
      stageV1.signatureBase64,
      publicKeyBase64Url,
    );
    assert.equal(verifiedV1.version, "0.1.0");
    assert.equal(Object.keys(verifiedV1.platforms).join(","), "macos-aarch64");
    assert.equal("package" in verifiedV1, false);

    // Wrong key or tampered bytes fail closed.
    assert.throws(() =>
      verifyNshManifestBytes(stageV1.manifestBytes, stageV1.signatureBase64, wrongPublicKey),
    );
    const tampered = Buffer.concat([Buffer.from(stageV1.manifestBytes), Buffer.from(" ")]);
    assert.throws(() =>
      verifyNshManifestBytes(tampered, stageV1.signatureBase64, publicKeyBase64Url),
    );

    const pubV1 = await publishNshRelease({
      transport,
      version: "0.1.0",
      archivePath: archiveV1,
      packagedArchiveSha256: sha256File(archiveV1),
      manifestPath: stageV1.manifestPath,
      signaturePath: stageV1.signaturePath,
      publicKeyPin: publicKeyBase64Url,
      idleReleaseEvidencePath: gateV1.evidencePath,
      idleReleaseLimitsPolicyPath: gateV1.limitsPath,
      expectedCommit: IDLE_RELEASE_TEST_COMMIT,
    });
    assert.equal(pubV1.advancedFeed, true);
    assert.equal(pubV1.uploadedImmutableKeys.length, 3);
    assert.equal(
      transport.objects.get("nsh/releases/v0.1.0/Sigo-0.1.0-macos-aarch64.tar.gz")?.cacheControl,
      IMMUTABLE_CACHE_CONTROL,
    );
    assert.equal(transport.objects.get(NSH_STABLE_MANIFEST_KEY)?.cacheControl, FEED_CACHE_CONTROL);
    assert.equal(transport.objects.get(NSH_STABLE_SIGNATURE_KEY)?.cacheControl, FEED_CACHE_CONTROL);

    // Release v0.2.0 PAUSED (advanceFeed: false): immutable objects uploaded, stable feed stays at 0.1.0!
    const archiveV2 = join(root, "Sigo-0.2.0-macos-aarch64.tar.gz");
    writeFileSync(archiveV2, Buffer.from("tar-gz-complete-app-v0.2.0", "utf8"));
    const stageV2 = stageNshUpdateArtifacts({
      version: "0.2.0",
      archivePath: archiveV2,
      packagedArchiveSha256: sha256File(archiveV2),
      outputDir: join(root, "stage-0.2.0"),
      signingKeyPkcs8Base64: pkcs8Base64,
      baseUrl: "https://updates.sigo.sh",
    });
    const gateV2 = writeReleaseGateFixtures(root, { version: "0.2.0", archivePath: archiveV2 });

    const pausedPub = await publishNshRelease({
      transport,
      version: "0.2.0",
      archivePath: archiveV2,
      packagedArchiveSha256: sha256File(archiveV2),
      manifestPath: stageV2.manifestPath,
      signaturePath: stageV2.signaturePath,
      publicKeyPin: publicKeyBase64Url,
      advanceFeed: false,
      idleReleaseEvidencePath: gateV2.evidencePath,
      idleReleaseLimitsPolicyPath: gateV2.limitsPath,
      expectedCommit: IDLE_RELEASE_TEST_COMMIT,
    });
    assert.equal(pausedPub.advancedFeed, false);
    assert.equal(pausedPub.feedKeys.length, 0);
    assert.ok(transport.objects.has("nsh/releases/v0.2.0/Sigo-0.2.0-macos-aarch64.tar.gz"));

    const liveAfterPause = verifyNshManifestBytes(
      transport.objects.get(NSH_STABLE_MANIFEST_KEY).body,
      new TextDecoder().decode(transport.objects.get(NSH_STABLE_SIGNATURE_KEY).body),
      publicKeyBase64Url,
    );
    assert.equal(liveAfterPause.version, "0.1.0");

    const retryOptions = {
      transport,
      version: "0.2.0",
      archivePath: archiveV2,
      packagedArchiveSha256: sha256File(archiveV2),
      manifestPath: stageV2.manifestPath,
      signaturePath: stageV2.signaturePath,
      publicKeyPin: publicKeyBase64Url,
      requireCurrentOrNewer: true,
      idleReleaseEvidencePath: gateV2.evidencePath,
      idleReleaseLimitsPolicyPath: gateV2.limitsPath,
      expectedCommit: IDLE_RELEASE_TEST_COMMIT,
    };
    transport.operations.length = 0;
    await publishNshRelease(retryOptions);
    assert.deepEqual(
      transport.operations.filter(({ op }) => op === "put").map(({ key }) => key),
      [NSH_STABLE_SIGNATURE_KEY, NSH_STABLE_MANIFEST_KEY],
    );
    await assert.rejects(
      publishNshRelease({
        ...retryOptions,
        version: "0.1.0",
        archivePath: archiveV1,
        packagedArchiveSha256: sha256File(archiveV1),
        manifestPath: stageV1.manifestPath,
        signaturePath: stageV1.signaturePath,
        advanceFeed: false,
        idleReleaseEvidencePath: gateV1.evidencePath,
        idleReleaseLimitsPolicyPath: gateV1.limitsPath,
      }),
      /Stable NSH version 0.2.0 is newer/,
    );
    transport.objects.get("nsh/releases/v0.2.0/Sigo-0.2.0-macos-aarch64.tar.gz").body[0] ^= 1;
    await assert.rejects(publishNshRelease(retryOptions), /Existing versioned object differs/);

    // Publish Sigo-owned signed minimum-version.json beside the feed.
    const minResult = await publishMinimumVersion({
      transport,
      policy: {
        schemaVersion: 1,
        channel: "stable",
        minimumVersion: "0.2.0",
        publishedAt: "2026-12-18T00:00:00Z",
        expiresAt: "2027-03-18T00:00:00Z",
        downloadUrl: "https://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0",
        releaseNotesUrl: "https://github.com/sigoai/sigo/releases/tag/desktop-v0.2.0",
        reason: "Critical security update",
      },
      signingKeyPkcs8Base64: pkcs8Base64,
    });
    assert.equal(minResult.key, NSH_STABLE_MIN_VERSION_KEY);
    const storedMin = JSON.parse(
      new TextDecoder().decode(transport.objects.get(NSH_STABLE_MIN_VERSION_KEY).body),
    );
    const verifiedMin = verifyMinimumVersionEnvelope(storedMin, publicKeyBase64Url);
    assert.equal(verifiedMin.minimumVersion, "0.2.0");
    assert.throws(() => verifyMinimumVersionEnvelope(storedMin, wrongPublicKey));
  });

  test("rejects publication before touching R2 when signed-candidate idle/recovery evidence is missing, mismatched, incomplete, noisy, pending, or regressing", async () => {
    const { pkcs8Base64, publicKeyBase64Url } = generatePkcs8Base64Keypair();
    const transport = new MemoryR2Transport();
    const archive = join(root, "Sigo-0.1.27-macos-aarch64.tar.gz");
    writeFileSync(archive, Buffer.from("tar-gz-complete-app-v0.1.27", "utf8"));
    const stage = stageNshUpdateArtifacts({
      version: "0.1.27",
      archivePath: archive,
      packagedArchiveSha256: sha256File(archive),
      outputDir: join(root, "stage-0.1.27"),
      signingKeyPkcs8Base64: pkcs8Base64,
      baseUrl: "https://updates.sigo.sh",
    });
    const base = {
      transport,
      version: "0.1.27",
      archivePath: archive,
      packagedArchiveSha256: sha256File(archive),
      manifestPath: stage.manifestPath,
      signaturePath: stage.signaturePath,
      publicKeyPin: publicKeyBase64Url,
    };
    const { evidencePath, limitsPath, evidence } = writeReleaseGateFixtures(root, {
      version: "0.1.27",
      archivePath: archive,
    });

    await assert.rejects(
      publishNshRelease({
        ...base,
        idleReleaseEvidencePath: join(root, "missing-evidence.json"),
        idleReleaseLimitsPolicyPath: limitsPath,
        expectedCommit: IDLE_RELEASE_TEST_COMMIT,
      }),
      /missing-evidence[\s\S]*evidence is missing/,
    );

    await assert.rejects(
      publishNshRelease({
        ...base,
        idleReleaseEvidencePath: evidencePath,
        idleReleaseLimitsPolicyPath: limitsPath,
        expectedCommit: "b".repeat(40),
      }),
      /mismatched-candidate[\s\S]*Candidate commit mismatch/,
    );

    const badDigestPath = join(root, "bad-digest.json");
    const badDigest = structuredClone(evidence);
    badDigest.candidate.packageDigestSha256 = "f".repeat(64);
    writeFileSync(badDigestPath, JSON.stringify(badDigest));
    await assert.rejects(
      publishNshRelease({
        ...base,
        idleReleaseEvidencePath: badDigestPath,
        idleReleaseLimitsPolicyPath: limitsPath,
        expectedCommit: IDLE_RELEASE_TEST_COMMIT,
      }),
      /mismatched-candidate[\s\S]*Package digest mismatch/,
    );

    const pendingPolicyPath = join(root, "pending-limits.json");
    writeFileSync(pendingPolicyPath, JSON.stringify(makePendingIdleReleasePolicy()));
    await assert.rejects(
      publishNshRelease({
        ...base,
        idleReleaseEvidencePath: evidencePath,
        idleReleaseLimitsPolicyPath: pendingPolicyPath,
        expectedCommit: IDLE_RELEASE_TEST_COMMIT,
      }),
      /limits-not-signed-off[\s\S]*not signed off/,
    );

    const incompletePath = join(root, "incomplete.json");
    const incomplete = structuredClone(evidence);
    incomplete.scenarios = incomplete.scenarios.filter(
      (scenario) => scenario.scenario !== "cold-web-open",
    );
    writeFileSync(incompletePath, JSON.stringify(incomplete));
    await assert.rejects(
      publishNshRelease({
        ...base,
        idleReleaseEvidencePath: incompletePath,
        idleReleaseLimitsPolicyPath: limitsPath,
        expectedCommit: IDLE_RELEASE_TEST_COMMIT,
      }),
      /incomplete-scenarios[\s\S]*cold-web-open/,
    );

    const noisyPath = join(root, "noisy.json");
    const noisy = structuredClone(evidence);
    noisy.quiet = {
      ...noisy.quiet,
      valid: false,
      violations: ["load_before 5.40 exceeded threshold 4.00"],
    };
    writeFileSync(noisyPath, JSON.stringify(noisy));
    await assert.rejects(
      publishNshRelease({
        ...base,
        idleReleaseEvidencePath: noisyPath,
        idleReleaseLimitsPolicyPath: limitsPath,
        expectedCommit: IDLE_RELEASE_TEST_COMMIT,
      }),
      /noisy-rerun-required[\s\S]*rerun/,
    );

    const regressionPath = join(root, "regression.json");
    const regression = structuredClone(evidence);
    const menuOnly = regression.scenarios.find(
      (scenario) => scenario.scenario === "menu-only-desktop",
    );
    menuOnly.measurement.instrumentationDelta.trayEquivalentCommits = 1200;
    writeFileSync(regressionPath, JSON.stringify(regression));
    await assert.rejects(
      publishNshRelease({
        ...base,
        idleReleaseEvidencePath: regressionPath,
        idleReleaseLimitsPolicyPath: limitsPath,
        expectedCommit: IDLE_RELEASE_TEST_COMMIT,
      }),
      /regression[\s\S]*Equal-state menu projections triggered 1200/,
    );

    assert.equal(transport.objects.size, 0);
    assert.equal(transport.operations.length, 0);
  });

  test("binds signing and publication to the archive digest the package job reported", async () => {
    const { pkcs8Base64, publicKeyBase64Url } = generatePkcs8Base64Keypair();
    const transport = new MemoryR2Transport();
    const version = "0.1.27";
    const archivePath = join(root, `Sigo-${version}-macos-aarch64.tar.gz`);
    writeFileSync(archivePath, "abc");
    // SHA-256 of "abc" from FIPS 180-2.
    const packagedArchiveSha256 =
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    const stage = () =>
      stageNshUpdateArtifacts({
        version,
        archivePath,
        outputDir: join(root, "stage"),
        signingKeyPkcs8Base64: pkcs8Base64,
        packagedArchiveSha256,
      });
    const publish = () => {
      // The replaced archive comes with evidence and a signed manifest that agree with it.
      const { evidencePath, limitsPath } = writeReleaseGateFixtures(root, { version, archivePath });
      return publishNshRelease({
        transport,
        version,
        archivePath,
        packagedArchiveSha256,
        manifestPath: join(root, "stage/latest.json"),
        signaturePath: join(root, "stage/latest.json.sig"),
        publicKeyPin: publicKeyBase64Url,
        idleReleaseEvidencePath: evidencePath,
        idleReleaseLimitsPolicyPath: limitsPath,
        expectedCommit: IDLE_RELEASE_TEST_COMMIT,
        dryRun: true,
      });
    };

    stage();
    assert.equal((await publish()).version, version);

    writeFileSync(archivePath, "replaced after packaging");
    rmSync(join(root, "stage"), { recursive: true });
    assert.throws(stage, /does not match the package job digest/);
    assert.equal(existsSync(join(root, "stage")), false);

    stageNshUpdateArtifacts({
      version,
      archivePath,
      outputDir: join(root, "stage"),
      signingKeyPkcs8Base64: pkcs8Base64,
      packagedArchiveSha256: sha256File(archivePath),
    });
    await assert.rejects(publish(), /does not match the package job digest/);
    assert.equal(transport.operations.length, 0);
  });

  test("desktop-nsh-package.yml publishes only the package set its package job uploaded", () => {
    const workflow = readFileSync(NSH_WORKFLOW_PATH, "utf8");
    const job = (name) => {
      const [, body] = workflow.split(`\n  ${name}:\n`);
      assert.ok(body, `missing job ${name}`);
      return body.split(/\n  [a-z][a-z0-9-]*:\n/)[0];
    };
    const packageJob = job("package-macos-arm64");
    const publishJob = job("publish-nsh");

    assert.match(packageJob, /artifact-id: \$\{\{ steps\.upload\.outputs\.artifact-id \}\}/);
    for (const name of ["archive-sha256", "manifest-sha256"]) {
      assert.ok(packageJob.includes(`${name}: \${{ steps.record.outputs.${name} }}`), name);
    }
    assert.ok(packageJob.indexOf("id: record") < packageJob.indexOf("id: upload"));

    // merge-multiple keeps the files directly in nsh-artifacts/ for a download by id.
    const upgradeGate = job("upgrade-gate");
    for (const consumer of [job("idle-recovery-gate"), upgradeGate, publishJob]) {
      assert.match(
        consumer,
        /artifact-ids: \$\{\{ needs\.package-macos-arm64\.outputs\.artifact-id \}\}\n\s+merge-multiple: true\n\s+path: nsh-artifacts/,
      );
      assert.doesNotMatch(consumer, /^ +name: desktop-nsh-.*-macos-aarch64$/m);
    }
    // Only the evidence is downloaded by name: no job takes the package set from a shared name.
    const downloads = [
      ...workflow.matchAll(/uses: actions\/download-artifact@.*\n +with:\n +(.*)/g),
    ];
    assert.deepEqual(
      downloads.map(([, input]) => input).filter((input) => !input.startsWith("artifact-ids:")),
      ["name: desktop-nsh-idle-recovery-evidence"],
    );

    for (const [variable, output] of [
      ["ARCHIVE_SHA256", "archive-sha256"],
      ["MANIFEST_SHA256", "manifest-sha256"],
    ]) {
      // The upgrade gate proves the archive that is published, not another one under its name.
      for (const consumer of [upgradeGate, publishJob]) {
        assert.ok(
          consumer.includes(`${variable}: \${{ needs.package-macos-arm64.outputs.${output} }}`),
          variable,
        );
      }
    }
    const gateDigestCheck = upgradeGate.indexOf("shasum -a 256 --check --strict");
    assert.ok(gateDigestCheck > -1);
    assert.ok(gateDigestCheck < upgradeGate.indexOf("tar -xzf"));
    const digestCheck = publishJob.indexOf("shasum -a 256 --check --strict");
    assert.ok(digestCheck > -1);
    assert.ok(digestCheck < publishJob.indexOf("release-evidence.mjs verify"));
    assert.ok(digestCheck < publishJob.indexOf("SIGO_DESKTOP_UPDATE_SIGNING_KEY"));
    const commands = publishJob.split("publish-nsh-update.ts ").slice(1);
    const signingAndPublishing = commands.filter((text) => /^(stage|publish) /.test(text));
    assert.equal(signingAndPublishing.length, 3);
    for (const command of signingAndPublishing) {
      assert.ok(command.split("- name:")[0].includes('--archive-sha256 "$ARCHIVE_SHA256"'));
    }
  });

  test("desktop-nsh-package.yml targets Apple Silicon macOS arm64 only, orders sign -> notarize -> staple -> archive, and replaces retired Electron workflow", () => {
    const workflow = readFileSync(NSH_WORKFLOW_PATH, "utf8");
    const buildScript = readFileSync(BUILD_SCRIPT_PATH, "utf8");
    const signScript = readFileSync(SIGN_SCRIPT_PATH, "utf8");

    // Top-level read-only permissions so preview workflow_dispatch never gains write access.
    assert.match(workflow, /^permissions:\n  contents: read$/m);

    // Apple Silicon arm64 ONLY (ADR-0087 section 1): no Intel x64, no Linux AppImage, no Windows exe.
    assert.ok(workflow.includes("aarch64-apple-darwin"));
    assert.ok(workflow.includes("macos-15"));
    assert.equal(workflow.includes("macos-15-intel"), false);
    assert.equal(workflow.includes("x86_64-apple-darwin"), false);
    assert.equal(workflow.includes("AppImage"), false);
    assert.equal(workflow.includes("win-x64"), false);
    assert.equal(workflow.includes(".nshpkg"), false);

    // Post-cutover: Electron release workflow is deleted and NSH release handles desktop-vX.Y.Z tags.
    assert.equal(existsSync(ELECTRON_WORKFLOW_PATH), false);
    assert.ok(workflow.includes("desktop-v[0-9]+.[0-9]+.[0-9]+"));
    assert.ok(!workflow.includes("desktop-nsh-v"));
    assert.match(workflow, /--candidate "\$commit"/);
    assert.match(workflow, /concurrency: desktop-nsh-stable/);
    assert.match(
      workflow,
      /--pause --require-current-or-newer[\s\S]+publish-desktop-release\.sh[\s\S]+name: Advance NSH stable update feed[\s\S]+name: Record completed Desktop publication/,
    );

    // SIGO-1144: signed-candidate idle/recovery Gate 10 evidence gates publication.
    assert.match(
      workflow,
      /idle-recovery-runner:[\s\S]*?SIGO_DESKTOP_BENCH_RUNNER[\s\S]*?hosted runner fallback is not allowed/,
    );
    assert.match(
      workflow,
      /idle-recovery-gate:[\s\S]*?runs-on: \$\{\{ needs\.idle-recovery-runner\.outputs\.runner \}\}/,
    );
    assert.equal(workflow.includes("vars.SIGO_DESKTOP_BENCH_RUNNER || 'macos-15'"), false);
    assert.match(
      workflow,
      /idle-recovery-gate:[\s\S]*?needs: \[release-tag, package-macos-arm64, idle-recovery-runner\][\s\S]*?Verify signed release candidate archive and extract signed app[\s\S]*?verify-nsh-bundle\.sh[\s\S]*?--gates gate10[\s\S]*?--steady-duration 300[\s\S]*?--candidate-commit[\s\S]*?--package-archive[\s\S]*?--package-version[\s\S]*?--signed-package-app "\.scratch\/desktop-nsh-bench\/signed-package\/Sigo\.app"[\s\S]*?--signed-package-manifest "nsh-artifacts\/release-manifest\.json"[\s\S]*?name: desktop-nsh-idle-recovery-evidence/,
    );
    assert.match(
      workflow,
      /idle-recovery-gate:[\s\S]*?--daemon-bin "\.scratch\/desktop-nsh-bench\/signed-package\/Sigo\.app\/Contents\/Resources\/host-daemon\/sigo"/,
    );
    const publishJob = workflow.slice(workflow.indexOf("  publish-nsh:"));
    // The ADR-0093 waiver names one version, and a skipped gate publishes only for it.
    const waivedVersions = [
      ...workflow.matchAll(/release-tag\.outputs\.version [!=]= '([^']*)'/g),
    ].map(([, version]) => version);
    assert.deepEqual(waivedVersions, Array(3).fill(WAIVED_DESKTOP_IDLE_RELEASE_VERSION));
    assert.match(
      publishJob,
      /\(needs\.idle-recovery-gate\.result == 'success' \|\|\s+\(needs\.release-tag\.outputs\.version == '0\.1\.33' &&\s+needs\.idle-recovery-gate\.result == 'skipped'\)\)/,
    );
    const publishWithoutEvidence = (version) =>
      enforceDesktopIdleReleaseEvidence({
        evidencePath: join(tmpdir(), "sigo-no-such-release-evidence.json"),
        limitsPolicyPath: resolve("tooling/bench/desktop-nsh/release-limits.json"),
        expectedCommit: "a".repeat(40),
        version,
        packageDigestSha256: "b".repeat(64),
      });
    assert.doesNotThrow(() => publishWithoutEvidence("0.1.33"));
    assert.throws(() => publishWithoutEvidence("0.1.34"), /missing-evidence/);
    assert.match(
      publishJob,
      /needs: \[release-tag, package-macos-arm64, idle-recovery-gate, upgrade-gate\]/,
    );
    // ADR-0101: the signed app takes over published versions before anything is published.
    assert.match(publishJob, /needs\.upgrade-gate\.result == 'success' &&/);
    assert.match(publishJob, /github\.event_name == 'push' &&/);
    const upgradeGate = workflow.slice(
      workflow.indexOf("  upgrade-gate:"),
      workflow.indexOf("  publish-nsh:"),
    );
    assert.match(upgradeGate, /!cancelled\(\) && github\.event_name == 'push' &&/);
    // Only the protected tag signs: a manual run builds an unsigned preview.
    assert.doesNotMatch(workflow, /rehearsal/);
    // Without built workspace packages Playwright loads no spec, and the gate finds no tests.
    const build = upgradeGate.indexOf("turbo run build --filter=@sigo/server...");
    assert.ok(build > 0 && build < upgradeGate.indexOf("--project=desktop-upgrade"));
    assert.match(upgradeGate, /SIGO_GATE_DRIVER: desktop/);
    assert.match(upgradeGate, /--project=desktop-upgrade --forbid-only/);
    assert.match(upgradeGate, /\.skipped == 0 and \.flaky == 0 and \.unexpected == 0/);
    assert.equal(upgradeGate.includes("secrets."), false);
    assert.match(publishJob, /name: desktop-nsh-idle-recovery-evidence/);
    assert.match(
      publishJob,
      /node tooling\/bench\/desktop-nsh\/release-evidence\.mjs verify[\s\S]*?--evidence "idle-evidence\/release-evidence\.json"[\s\S]*?--policy "tooling\/bench\/desktop-nsh\/release-limits\.json"[\s\S]*?--commit[\s\S]*?--version[\s\S]*?--archive/,
    );
    const verifyIdx = publishJob.indexOf("release-evidence.mjs verify");
    const stageIdx = publishJob.indexOf("publish-nsh-update.ts stage");
    const publishIdx = publishJob.indexOf("publish-nsh-update.ts publish");
    const githubReleaseIdx = publishJob.indexOf("publish-desktop-release.sh");
    assert.ok(verifyIdx > -1);
    assert.ok(verifyIdx < stageIdx);
    assert.ok(stageIdx < publishIdx);
    assert.ok(publishIdx < githubReleaseIdx);
    assert.match(publishJob, /--evidence "?idle-evidence\/release-evidence\.json/);
    assert.match(publishJob, /--limits "?tooling\/bench\/desktop-nsh\/release-limits\.json/);
    assert.match(publishJob, /IDLE_EVIDENCE_PATH: idle-evidence\/release-evidence\.json/);
    assert.match(publishJob, /IDLE_LIMITS_PATH: tooling\/bench\/desktop-nsh\/release-limits\.json/);

    const publishReleaseScript = readFileSync(PUBLISH_RELEASE_SCRIPT_PATH, "utf8");
    assert.match(
      publishReleaseScript,
      /release-evidence\.mjs" verify[\s\S]*--evidence "\$evidence"[\s\S]*--policy "\$limits"[\s\S]*--commit "\$commit"[\s\S]*--version "\$version"[\s\S]*--archive/,
    );

    assert.match(
      buildScript,
      /SIGO_DESKTOP_RELEASE_VERSION="\$VERSION"[^\n]*\n[^\n]*--app-version "\$VERSION"/,
    );
    // The signed release marker is compiled in, and the bundle check proves both runtime rules.
    assert.match(
      buildScript,
      /SIGO_DESKTOP_SIGNED="\$SIGNED" SIGO_DESKTOP_RELEASE_VERSION="\$VERSION" node /,
    );
    const verifyScript = readFileSync(VERIFY_SCRIPT_PATH, "utf8");
    assert.ok(verifyScript.includes('"SIGO_HOST_DAEMON_BIN"'));
    const teamClause = "certificate leaf[subject.OU]";
    assert.ok(verifyScript.includes(teamClause));
    assert.ok(readFileSync(RUNTIME_TRUST_PATH, "utf8").includes(teamClause));
    assert.ok(buildScript.includes('cp "$APP_DIR/theme.json" "$STAGE_APP/theme.json"'));
    assert.ok(buildScript.includes("pnpm exec turbo run build:desktop --filter=@sigo/web"));

    // The build strictly orders nsh package --arch arm64 -> daemon copy, and signing the inside-out
    // codesign -> notarytool -> stapler -> tar.gz update archive.
    const inOrder = (script, steps) => {
      const found = steps.map((step) => script.indexOf(step));
      for (const [index, at] of found.entries()) {
        assert.ok(at > (index === 0 ? -1 : found[index - 1]), steps[index]);
      }
    };
    inOrder(buildScript, ["--target macos --arch arm64", 'Contents/Resources/host-daemon"']);
    inOrder(signScript, [
      'sign_item "$DAEMON_DEST"',
      'sign_item "$APP_BUNDLE"',
      "xcrun notarytool submit",
      'xcrun stapler staple "$APP_BUNDLE"',
      'tar -czf "$UPDATE_ARCHIVE"',
    ]);
  });

  describe("compiling and signing never meet (ADR-0106)", () => {
    const credentials = ["CSC_LINK", "CSC_KEY_PASSWORD", "APPLE_API_KEY", "APPLE_API_KEY_BASE64"];
    const run = (script, args, env) =>
      spawnSync("bash", [script, ...args], {
        env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env },
        encoding: "utf8",
      });

    test("the build script refuses to start next to a signing credential", () => {
      for (const name of credentials) {
        const result = run(BUILD_SCRIPT_PATH, ["--version", "1.2.3"], { [name]: "value" });
        assert.equal(result.status, 1);
        assert.ok(result.stderr.includes(`Refusing to compile with ${name}`), result.stderr);
        assert.equal(result.stderr.includes("value"), false);
      }
    });

    test("packaging in one go hides every credential from the build", () => {
      const env = Object.fromEntries(credentials.map((name) => [name, "value"]));
      const args = ["--version", "1.2.3", "--daemon", "/no/such/daemon", "--signed", "true"];
      const result = run(PACKAGE_SCRIPT_PATH, args, env);
      assert.equal(result.status, 1);
      assert.equal(result.stderr.includes("Refusing to compile"), false, result.stderr);
    });

    test("only the sign job of a candidate has credentials, and it compiles nothing", () => {
      const workflow = readFileSync(CANDIDATE_WORKFLOW_PATH, "utf8");
      const jobs = new Map(
        workflow
          .slice(workflow.indexOf("\njobs:\n"))
          .split(/\n(?= {2}[a-z][a-z0-9-]*:\n)/)
          .slice(1)
          .map((block) => [block.match(/^ {2}([a-z0-9-]+):/)[1], block]),
      );
      for (const [name, block] of jobs) {
        const privileged = name === "sign";
        assert.equal(/^ {4}environment:/m.test(block), privileged, name);
        assert.equal(block.includes("${{ secrets."), privileged, name);
      }
      const sign = jobs.get("sign");
      assert.doesNotMatch(sign, /cargo|pnpm|npm |nsh-cli|\.\/\.github\/actions|build-nsh-mac/);
      const check = sign.indexOf("shasum -a 256 --check --strict");
      assert.ok(check > -1 && check < sign.indexOf("tar -xpf"));
      assert.ok(check < sign.indexOf("${{ secrets."));

      // Every artifact is taken by the id that its job reported, never by a name others can write.
      const downloads = [
        ...workflow.matchAll(/uses: actions\/download-artifact@.*\n +with:\n +(.*)/g),
      ];
      assert.ok(downloads.length > 0);
      for (const [, input] of downloads) {
        assert.match(input, /^artifact-ids: \$\{\{ needs\.[a-z-]+\.outputs\.artifact-id \}\}$/);
      }
      for (const name of ["upgrade-gate", "native-tests", "idle-recovery-gate"]) {
        const gate = jobs.get(name);
        for (const output of ["archive-sha256", "manifest-sha256"]) {
          assert.ok(gate.includes(`needs.sign.outputs.${output}`), name);
        }
        assert.ok(gate.indexOf("shasum -a 256 --check --strict") < gate.indexOf("tar -xzf"), name);
        assert.ok(jobs.get("seal").includes(`needs.${name}.result == 'success'`), name);
      }
    });
  });

  test("apps/desktop/nsh.json pins NSH exactly and is the single version source for Cargo, the CLI cache, and CI", () => {
    const manifest = JSON.parse(readFileSync(NSH_MANIFEST_PATH, "utf8"));
    assert.match(manifest.nsh, /^=\d+\.\d+\.\d+$/);
    assert.equal(`=${NSH_VERSION}`, manifest.nsh);

    const printed = spawnSync(process.execPath, [NSH_CLI_PATH, "version"], { encoding: "utf8" });
    assert.equal(printed.status, 0, printed.stderr);
    assert.equal(printed.stdout, `${NSH_VERSION}\n`);

    const workspace = readFileSync(WORKSPACE_MANIFEST_PATH, "utf8");
    const nshDeps = [...workspace.matchAll(/^(nsh-[a-z-]+) = (.+)$/gm)];
    assert.ok(nshDeps.length > 0);
    for (const [line, , spec] of nshDeps) {
      const version = spec.startsWith("{")
        ? spec.match(/version = "([^"]+)"/)?.[1]
        : JSON.parse(spec);
      assert.equal(version, `=${NSH_VERSION}`, line);
    }
  });

  test("desktop workflows install the pinned NSH CLI from crates.io through setup-nsh at the path nsh-cli.mjs resolves by default", () => {
    const action = readFileSync(SETUP_NSH_ACTION_PATH, "utf8");
    assert.ok(action.includes("node apps/desktop/scripts/nsh-cli.mjs version"));
    assert.equal(
      /NSH_VERSION: "\d/.test(action),
      false,
      "setup-nsh must not hard-code the NSH version",
    );
    assert.ok(action.includes('cargo install --locked nsh-cli --version "=$NSH_VERSION"'));
    assert.equal(action.includes("--git"), false);
    assert.ok(action.includes('root="$HOME/.cache/sigo-nsh/nsh-v$NSH_VERSION"'));
    assert.ok(
      DEFAULT_CACHE_BIN.endsWith(join(".cache", "sigo-nsh", `nsh-v${NSH_VERSION}`, "bin", "nsh")),
    );
    assert.ok(action.includes('executable="$NSH_ROOT/bin/nsh"'));

    for (const path of [NSH_WORKFLOW_PATH, DESKTOP_E2E_WORKFLOW_PATH]) {
      const workflow = readFileSync(path, "utf8");
      assert.ok(workflow.includes("uses: ./.github/actions/setup-nsh"), path);
      assert.equal(workflow.includes("cargo install --locked --git"), false, path);
    }
  });

  describe("the prebuilt NSH CLI (ADR-0106)", () => {
    const archiveOf = (content) => {
      const dir = mkdtempSync(join(tmpdir(), "sigo-nsh-prebuilt-"));
      try {
        writeFileSync(join(dir, "nsh"), content, { mode: 0o755 });
        const packed = spawnSync("tar", ["-czf", "-", "-C", dir, "nsh"]);
        assert.equal(packed.status, 0);
        return packed.stdout;
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };
    const withRoot = async (run) => {
      const root = mkdtempSync(join(tmpdir(), "sigo-nsh-root-"));
      try {
        await run(root, join(root, "bin", "nsh"));
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    };
    const archive = archiveOf("#!/bin/sh\necho nsh\n");
    const asset = {
      url: "https://example.test/nsh.tar.gz",
      sha256: createHash("sha256").update(archive).digest("hex"),
    };

    test("the pins name the NSH version of nsh.json, so an upgrade cannot leave them behind", () => {
      assert.equal(NSH_CLI_PINS.version, NSH_VERSION);
      for (const platform of Object.keys(NSH_CLI_PINS.sha256)) prebuiltAsset(platform);
    });

    test("a pin applies to its own version and platform only, and must be a SHA-256", () => {
      const pins = { version: "1.2.3", sha256: { "macOS-ARM64": "a".repeat(64), bad: "abc" } };
      assert.deepEqual(prebuiltAsset("macOS-ARM64", "1.2.3", pins), {
        sha256: "a".repeat(64),
        url: "https://github.com/sigoai/sigo/releases/download/nsh-cli-v1.2.3/nsh-cli-v1.2.3-macOS-ARM64.tar.gz",
      });
      assert.equal(prebuiltAsset("macOS-ARM64", "1.2.4", pins), undefined);
      assert.equal(prebuiltAsset("Linux-X64", "1.2.3", pins), undefined);
      assert.throws(() => prebuiltAsset("bad", "1.2.3", pins), /invalid SHA-256/);
    });

    test("the pinned archive is installed as an executable", async () => {
      await withRoot(async (root, executable) => {
        assert.equal(await installPrebuilt(asset, root, async () => new Response(archive)), true);
        assert.equal(spawnSync(executable, { encoding: "utf8" }).stdout, "nsh\n");
      });
    });

    test("other content stops the job and installs nothing", async () => {
      await withRoot(async (root, executable) => {
        const other = archiveOf("#!/bin/sh\necho other\n");
        await assert.rejects(
          installPrebuilt(asset, root, async () => new Response(other)),
          /expected/,
        );
        assert.equal(existsSync(executable), false);
      });
    });

    test("a failed download is tried three times and then left to the source build", async () => {
      await withRoot(async (root, executable) => {
        let calls = 0;
        const failing = async () => {
          calls += 1;
          if (calls === 1) throw new Error("offline");
          return new Response("", { status: 503 });
        };
        assert.equal(await installPrebuilt(asset, root, failing), false);
        assert.equal(calls, 3);
        assert.equal(existsSync(executable), false);
      });
    });
  });

  test('nsh.json declares sigo-native as the app\'s own crate under "rust", not as a "dependencies" nshm (ADR-0097)', () => {
    const manifest = JSON.parse(readFileSync(NSH_MANIFEST_PATH, "utf8"));
    assert.equal(manifest.rust, "ext/sigo-native");
    assert.equal(manifest.dependencies?.["sigo-native"], undefined);
  });

  test('the automation build moves sigo-native to a "dependencies" entry, the only nsh.json form that turns on the automation feature', () => {
    const release = {
      name: "Sigo",
      nsh: "=0.10.1",
      rust: "ext/sigo-native",
      window: { title: "Sigo" },
      macos: { infoPlist: { LSMinimumSystemVersion: "14.0" } },
    };
    const staged = automationNshConfig(release, "/repo/apps/desktop");
    assert.deepEqual(staged, {
      name: "Sigo",
      nsh: "=0.10.1",
      window: { title: "Sigo" },
      dependencies: {
        "sigo-native": {
          path: "/repo/apps/desktop/ext/sigo-native",
          features: ["automation"],
        },
      },
      macos: { infoPlist: { LSMinimumSystemVersion: "14.0", LSBackgroundOnly: true } },
    });
    assert.throws(
      () => automationNshConfig({ name: "Sigo" }, "/repo/apps/desktop"),
      /"rust" must name the sigo-native crate/,
    );
  });
});

test("nsh test runs on throwaway state without the developer's core, account or Host daemon", () => {
  const env = testEnvironment("/tmp/run", {
    PATH: "/bin",
    HC_SOCKET: "/tmp/daily.sock",
    SIGO_TOKEN: "inherited",
    SIGO_DEV_KEYCHAIN: "system",
    SIGO_STATE_DIR: "/tmp/daily",
  });
  assert.deepEqual(env, {
    PATH: "/bin",
    SIGO_STATE_DIR: "/tmp/run/state",
    SIGO_TEST_DATA_DIR: "/tmp/run/data",
  });
});

describe("rebuild diagnosis switch", () => {
  test("leaves the environment untouched unless SIGO_NSH_WHY_REBUILD is 1", () => {
    for (const env of [{ PATH: "/bin" }, { PATH: "/bin", SIGO_NSH_WHY_REBUILD: "true" }]) {
      assert.equal(nshEnvironment(env), env);
    }
  });

  test("runs NSH verbose with cargo's fingerprint log", () => {
    assert.deepEqual(nshEnvironment({ PATH: "/bin", SIGO_NSH_WHY_REBUILD: "1" }), {
      PATH: "/bin",
      SIGO_NSH_WHY_REBUILD: "1",
      NSH_VERBOSE: "1",
      CARGO_LOG: WHY_REBUILD_CARGO_LOG,
    });
  });

  test("keeps a CARGO_LOG the developer already set", () => {
    const env = nshEnvironment({ SIGO_NSH_WHY_REBUILD: "1", CARGO_LOG: "cargo=debug" });
    assert.equal(env.CARGO_LOG, "cargo=debug");
    assert.equal(env.NSH_VERBOSE, "1");
  });
});
